import baseline from "./test-fixtures/cua-benchmark/stage1.json" with { type: "json" };
import { createExecution } from "./src/research/cua-v2/execution.mjs";
import tasks from "./test-fixtures/cua-benchmark/tasks.json" with { type: "json" };
import { createController } from "./src/research/cua-v2/controller.mjs";

// Deterministic replay: virtual time and independently observed application state, not model latency.
async function replay(task, options) {
	let diffs = 0, now = 0, reads = 0, writes = 0, value = "", pending;
	const driver = {
		async observe(_, {incremental}) {
			if (incremental) diffs++;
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
	} catch (error) { if (!c.unresolved || error.message !== "Unverified delivery") throw error; }
	return { task: task.case, reads, writes, diffs, settledMs: now, verified: value === task.values.at(-1), uncertain: c.unresolved };
}
function report(mode, rows) {
	const sum = key => rows.reduce((n, r) => n + Number(r[key] ?? 0), 0);
	console.log(mode, { reads: sum("reads"), incrementalRequests: sum("diffs"), writes: sum("writes"), verified: sum("verified"), uncertain: sum("uncertain") });
}
report("Stage 1", baseline);
for (const reusePost of [false, true]) for (const incremental of [false, true]) {
	const rows = await Promise.all(tasks.map(task => replay(task, { reusePost, incremental })));
	report(`post=${reusePost} incremental=${incremental}`, rows);
}
// Policy replay is separate from controller work; no simulated inference cost or cache-hit claims.
for (const mode of ["low", "high", "adaptive"]) {
	const execution = createExecution();
	const levels = [false, true, true, false].map((difficult, i) => mode === "adaptive" ? execution.step({ difficult, progress: i === 0 || i === 3 }) : mode);
	console.log(mode, levels.join(" → "));
}
