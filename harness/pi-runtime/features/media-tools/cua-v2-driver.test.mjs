import assert from "node:assert/strict";
import test from "node:test";
import { createCuaDriver } from "./src/research/cua-v2/driver.mjs";
import { projectObservation, resolveReference, comparePreconditions, evaluatePostcondition, redactObservation } from "./src/research/cua-v2/observation.mjs";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

if (process.argv[2] === "fake") {
	const server = new Server({ name: "fake", version: "1" }, { capabilities: { tools: {} } });
	let count = 0;
	server.setRequestHandler(CallToolRequestSchema, ({ params: { name, arguments: args } }) => {
		assert.equal(args.session, "fake");
		let data = {};
		if (name === "list_windows") data.windows = [{ pid: 42, window_id: 8, app_name: "Notes" }];
		if (name === "get_window_state") {
			assert.equal(args.include_screenshot, false);
			assert.equal(args.window_id, 8);
			data = { snapshot_id: "s" + ++count, elements: [] };
		}
		if (name === "click") {
			assert.equal(args.delivery_mode, "background");
			data.effect = "refused";
		}
		return { content: [], structuredContent: data };
	});
	await server.connect(new StdioServerTransport());
} else {
	test("persistent stdio MCP uses one named AX session and never escalates", async (t) => {
		const driver = createCuaDriver({ executable: process.execPath, args: [import.meta.filename, "fake"], session: "fake" });
		t.after(() => driver.close());
		await driver.connect();
		const target = await driver.discoverTarget({ app: "Notes" });
		assert.equal((await driver.observe(target)).snapshot_id, "s1");
		assert.equal((await driver.observe(target, { wait: true })).snapshot_id, "s2");
		assert.equal((await driver.perform(target, { op: "click", token: "s2:1" })).effect, "refused");
		await driver.endSession();
	});
	test("peeking or changing focus is harmless; stale tokens, edits and modals are not", () => {
		const raw = { snapshot_id: "s1", elements: [{ role: "AXTextArea", value: "draft", element_token: "s1:0" },
			{ role: "AXSecureTextField", value: "secret" }] };
		const a = projectObservation(raw);
		const b = projectObservation({ ...raw, frontmost: true, focus: 99 }, a);
		assert.ok(comparePreconditions(a, b));
		assert.throws(() => resolveReference(b, a.id, "e0"), /Stale/);
		assert.doesNotMatch(JSON.stringify(redactObservation(b)), /secret|s1:0/);
		raw.elements[0].value = "user edit";
		const c = projectObservation({ ...raw, truncated: true }, b);
		assert.ok(!comparePreconditions(b, c));
		assert.equal(evaluatePostcondition(c, { role: "button", name: "missing" }), "unknown");
		assert.throws(() => projectObservation({ elements: [{ role: "AXSheet" }] }), /modal/);
	});
}
