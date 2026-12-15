import tasks from "./test-fixtures/cua-benchmark/tasks.json" with { type: "json" };
import { createController } from "./src/research/cua-v2/controller.mjs";

// Deterministic replay: virtual time and independently observed application state, not model latency.
async function replay(task, options) {
	let now = 0, reads = 0, writes = 0, value = "", pending;
	const driver = {
		async observe() {
			if (pending && now >= pending.at) value = pending.value;
			const snapshot_id = "s" + ++reads;
			return { snapshot_id, elements: [{ role: "AXTextArea", value, element_token: snapshot_id + ":0" }] };
		},
		async perform(_, step) {
			writes++;
			pending = { at: now + (task.lag ?? 0), value: step.text };
			return { effect: "confirmed" };
		},
	};
	const c = createController({ driver, signal: new AbortController().signal, lease: { held: true },
		grant: { app: "TextEdit", editDraft: true, expiresAt: 60000, budget: 8 }, checkpoint() {},
		clock: () => now, delay: async ms => { now += ms; }, ...options });
	const { observation } = await c.handleRequest({ tool: "observe", args: {} });
	try {
		await c.handleRequest({ tool: "act", args: { observation, steps: task.values.map(text => ({ op: "fill", ref: "e0", text })) } });
	} catch (error) { if (!c.unresolved) throw error; }
	return { task: task.case, reads, writes, settledMs: now, verified: value === task.values.at(-1), uncertain: c.unresolved };
}
console.log(JSON.stringify(await Promise.all(tasks.map(task => replay(task)))));
