import assert from "node:assert/strict";
import test from "node:test";
import { createCuaDriver, preflight } from "./src/research/cua-v2/driver.mjs";
import { projectObservation, resolveReference, actionGuard, rematch, evaluatePostcondition, redactObservation } from "./src/research/cua-v2/observation.mjs";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

if (process.argv[2] === "fake") {
	const server = new Server({ name: "fake", version: "1" }, { capabilities: { tools: {} } });
	let count = 0, started = false;
	server.setRequestHandler(CallToolRequestSchema, ({ params: { name, arguments: args } }) => {
		assert.equal(args.session, "fake");
		let data = {};
		if (name === "start_session") {
			if (process.argv[3] === "windows") assert.deepEqual(args, { session: "fake" });
			else {
			assert.equal(args.cursor_badge.show_session_label, false);
			assert.equal(args.cursor_motion.idle_hide_ms, 3000);
			}
		}
		if (name === "list_apps") {
			data.apps = [
				{ pid: started ? 44 : 0, name: "Cold", bundle_id: "org.example.cold", running: started },
				{ pid: 42, name: "Notes", bundle_id: "com.apple.Notes", running: true },
				{ pid: 77, name: "TextEdit", bundle_id: "com.apple.TextEdit", running: true },
				{ pid: 88, name: "Calculator", bundle_id: "com.apple.calculator", running: true },
				{ pid: 99, name: "DualApp", bundle_id: "com.example.dual", running: true },
			];
		}
		if (name === "launch_app") started = JSON.stringify(args) === JSON.stringify({ bundle_id: "org.example.cold", session: "fake" });
		if (name === "list_windows") {
			const all = [
				{ pid: 44, window_id: 6, app_name: "Cold" },
				{ pid: 42, window_id: 8, app_name: "Notes" },
				{ pid: 77, window_id: 9, app_name: "텍스트 편집기", title: "draft.txt" },
				{ pid: 88, window_id: 10, app_name: "계산기", title: "", is_on_screen: true, layer: 0 },
				{ pid: 88, window_id: 11, app_name: "계산기", title: "계산기", is_on_screen: true, layer: 0 },
				{ pid: 99, window_id: 12, app_name: "DualApp", title: "Doc A", is_on_screen: true, layer: 0 },
				{ pid: 99, window_id: 13, app_name: "DualApp", title: "Doc B", is_on_screen: true, layer: 0 },
			];
			data.windows = args.pid ? all.filter((w) => w.pid === args.pid) : all;
		}
		if (name === "get_window_state") {
			assert.equal(args.include_screenshot, false);
			assert.ok(args.window_id === 8 || args.window_id === 9);
			data = { snapshot_id: "s" + ++count, elements: [] };
			if (args.since) {
				assert.equal(args.since, "s" + (count - 1));
				data.since_status = "no_change";
			} else data.elements.push({role:"AXTextArea", value:"draft", element_token:data.snapshot_id+":0"});
		}
		if (name === "click") {
			assert.equal(args.delivery_mode, "background");
			data.effect = "refused";
		}
		return { content: [], structuredContent: data };
	});
	await server.connect(new StdioServerTransport());
} else {
	test("Windows session does not require macOS cursor or TCC", async () => {
		const driver = createCuaDriver({ platform: "win32", executable: process.execPath, args: [import.meta.filename, "fake", "windows"], session: "fake" });
		try {
			await driver.connect();
			await driver.startSession();
			await driver.endSession();
		} finally { await driver.close(); }
	});
	test("persistent stdio MCP uses one named AX session and never escalates", async (t) => {
		const driver = createCuaDriver({ platform: "darwin", executable: process.execPath, args: [import.meta.filename, "fake"], session: "fake" });
		t.after(() => driver.close());
		await driver.connect();
		await driver.startSession();
		const target = await driver.discoverTarget({ app: "Notes" });
		await driver.checkBoundary(target, false);
		await assert.rejects(driver.checkBoundary(target, true), { desktopCode: "target_changed" });
		assert.equal((await driver.observe(target)).snapshot_id, "s1");
		assert.equal((await driver.observe(target, { wait: true })).snapshot_id, "s2");
		assert.equal((await driver.perform(target, { op: "click", token: "s2:1" })).effect, "refused");
		const localized = await driver.discoverTarget({ app: "TextEdit" });
		assert.equal(localized.app, "TextEdit");
		assert.equal(localized.displayApp, "텍스트 편집기");
		assert.equal(localized.bundleId, "com.apple.TextEdit");
		assert.equal((await driver.observe(localized)).snapshot_id, "s3");
		const unchanged = await driver.observe(localized, { incremental: true });
		assert.equal(unchanged.since_status, "no_change");
		assert.equal(projectObservation(unchanged).coverage.content, "semantic");
		assert.equal(projectObservation(unchanged).controls[0].token, null);
		const calc = await driver.discoverTarget({ app: "com.apple.calculator" });
		assert.equal(calc.window_id, 11);
		assert.equal(calc.displayApp, "계산기");
		await assert.rejects(() => driver.discoverTarget({ app: "DualApp" }), { desktopCode: "target_ambiguous", candidates: [{ title: "Doc A", windowId: 12 }, { title: "Doc B", windowId: 13 }] });
		await assert.rejects(driver.discoverTarget({ app: "Cold" }), { desktopCode: "app_not_running" });
		assert.equal((await driver.discoverTarget({ app: "Cold", launchIfClosed: true })).pid, 44);
		await driver.endSession();
	});
	test("peeking or changing focus is harmless; stale tokens, edits and modals are not", () => {
		const raw = { snapshot_id: "s1", elements: [{ role: "AXTextArea", value: "draft", element_token: "s1:0" },
			{ role: "AXSecureTextField", value: "secret" }] };
		const a = projectObservation(raw);
		const b = projectObservation({ ...raw, frontmost: true, focus: 99 }, a);
		const guard = actionGuard(a, "e0");
		assert.equal(rematch(b, guard).value, "draft");
		assert.throws(() => resolveReference(b, a.id, "e0"), /Stale/);
		assert.doesNotMatch(JSON.stringify(redactObservation(b)), /secret|s1:0/);
		raw.elements[0].value = "user edit";
		const c = projectObservation({ ...raw, truncated: true }, b);
		assert.throws(() => rematch(c, guard), /changed/);
		assert.equal(evaluatePostcondition(c, { role: "button", name: "missing" }), "unknown");
		assert.throws(() => projectObservation({ elements: [{ role: "AXSheet" }] }), /modal/);
		assert.equal(projectObservation({ ...raw, truncated: false, elements_complete: false, returned_element_count: 15, total_element_count: 15 }).truncated, false);
		assert.equal(projectObservation({ ...raw, truncated: false, elements_complete: false, returned_element_count: 10, total_element_count: 15 }).truncated, true);
		assert.equal(projectObservation({ ...raw, truncated: false, elements_complete: false }).truncated, true);
	});
}

test("daemon recovery is background only; AX-only remains usable", async () => {
	let started = false;
	const run = async (bin, args) => {
		if (bin === "/usr/bin/open") {
			assert.deepEqual(args, ["-g", "-a", "/Applications/CuaDriver.app"]);
			started = true;
		}
		return { stdout: args[0] === "permissions" ? '{"accessibility":{"granted":true}}' : started ? "daemon is running" : "" };
	};
	assert.equal(await preflight("driver", undefined, run, async () => {}), false);
	await assert.rejects(preflight("driver", undefined, () => { throw { code: "ENOENT" }; }), { desktopCode: "driver_missing" });
});
