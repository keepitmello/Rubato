import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { acquireDesktopLease, createController, recoverCheckpoint } from "./src/research/cua-v2/controller.mjs";
import { readCuaCheckpoint, saveCuaCheckpoint } from "./src/research/worker-control.mjs";

function scratch(t) {
	const dir = mkdtempSync(join(tmpdir(), "cua-crash-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}
const fill = { op: "fill", ref: "e0", text: "new" };
const wait = { wait_for: { role: "sheet", name: "Save" } };
async function fixture(hook = () => {}, effect = "confirmed") {
	const abort = new AbortController();
	const f = { calls: 0, writes: 0, polls: 0, now: 0, value: "old", stop: () => abort.abort() };
	const event = (name) => hook(name, f);
	const driver = {
		async observe(target, { wait }) {
			f.calls++;
			if (wait) f.polls++;
			const id = "s" + f.calls;
			return { snapshot_id: id, elements: [{ role: "AXTextArea", value: f.value, element_token: id + ":0" }] };
		},
		async perform(target, step) {
			f.writes++;
			event("dispatch");
			if (effect === "confirmed") f.value = step.text;
			return { effect };
		},
	};
	const controller = createController({ driver, signal: abort.signal, lease: { held: true }, clock: () => f.now,
		grant: { id: "grant", app: "TextEdit", editDraft: true, expiresAt: 1e6, budget: 50 },
		checkpoint(state) {
			event(state.pending ? "before" : "verified");
			f.state = state;
			event(state.pending ? "pending" : "cleared");
		},
		emitProgress(phase) { if (phase === "verifying") event("response"); },
		delay: async (ms) => { f.now += ms; event("poll"); },
	});
	const { observation } = await controller.handleRequest({ tool: "observe", args: {} });
	return Object.assign(f, { controller, act: (...steps) => controller.handleRequest({ tool: "act", args: { observation, steps } }) });
}

if (process.argv[2] === "owner") {
	const lease = await acquireDesktopLease({ lockPath: process.argv[3], signal: new AbortController().signal });
	process.send(lease.held);
	process.on("message", () => lease.release());
} else if (process.argv[2] === "crash") {
	const f = await fixture((at, state) => {
		if (at === "pending" || at === "cleared") saveCuaCheckpoint(process.argv[4], state.state);
		if (at === "dispatch") writeFileSync(join(process.argv[4], "sent"), "1", { flag: "wx" });
		if (at === process.argv[3]) process.kill(process.pid, "SIGKILL");
	});
	await f.act(fill);
} else {
	test("stop 1: waiting process cannot steal; re-acquire only after owner dies", async (t) => {
		const lockPath = join(scratch(t), "desktop.sqlite");
		const child = fork(import.meta.filename, ["owner", lockPath]);
		t.after(() => child.kill());
		assert.equal((await once(child, "message"))[0], true);
		await assert.rejects(acquireDesktopLease({ lockPath, signal: AbortSignal.timeout(350) }), /abort/i);
		const exit = once(child, "exit");
		child.kill("SIGKILL");
		await exit;
		const lease = await acquireDesktopLease({ lockPath, signal: AbortSignal.timeout(1000) });
		assert.ok(lease.held);
		lease.release();
	});
	for (const point of ["before", "pending", "dispatch", "response", "verified", "cleared"]) {
		test("kill at " + point + " preserves recovery boundary", (t) => {
			const dir = scratch(t);
			const child = spawnSync(process.execPath, [import.meta.filename, "crash", point, dir]);
			assert.equal(child.signal, "SIGKILL", child.stderr.toString());
			const status = recoverCheckpoint(readCuaCheckpoint(dir));
			assert.equal(status, point === "before" ? "Fresh" : point === "cleared" ? "Verified" : "Uncertain");
			assert.equal(readdirSync(dir).includes("sent"), !["before", "pending"].includes(point));
		});
	}
	for (const [name, point, writes] of [["inference", "planning", 0], ["poll", "poll", 0], ["before dispatch", "pending", 0],
		["between steps", "cleared", 1], ["in flight", "dispatch", 1], ["completion write", "verified", 1]]) {
		test("stop during " + name + " prevents subsequent delivery", async () => {
			const f = await fixture((at, state) => { if (at === point) state.stop(); });
			if (point === "planning") f.stop();
			await assert.rejects(f.act(point === "poll" ? wait : fill, fill));
			assert.equal(f.writes, writes);
			assert.equal(f.controller.unresolved, point === "dispatch");
		});
	}
	test("plan bounds, user edits, stale plan, wait budget and no automatic foreground", async () => {
		const large = await fixture();
		await assert.rejects(large.act(...Array(9).fill(fill)), /Invalid/);
		assert.equal(large.writes, 0);
		const edit = await fixture();
		edit.value = "user edit";
		await assert.rejects(edit.act(fill), /changed/);
		const slow = await fixture((at, state) => { if (at === "pending") state.now += 10001; });
		await assert.rejects(slow.act(fill), /deadline/);
		assert.equal(slow.writes, 0);
		const polling = await fixture();
		await assert.rejects(polling.act(wait), /Wait/);
		assert.equal(polling.polls, 4);
		const refused = await fixture(undefined, "refused");
		await assert.rejects(refused.act(fill), /foreground/);
		assert.equal(refused.writes, 1);
		const bad = await fixture(undefined, "suspected_noop");
		await assert.rejects(bad.act(fill), /Unverified/);
		assert.equal(bad.controller.finish(), undefined);
		const normal = await fixture();
		await normal.act(fill, { ...fill, text: "restored" });
		assert.equal(normal.value, "restored");
		await assert.rejects(normal.act(fill), /Stale/);
	});
	test("verifies TextEdit edits when localized app uses bundleId and AXTextArea label mirrors value", async () => {
		let value = "draft";
		let n = 0;
		const driver = {
			observe: async () => ({
				snapshot_id: "s" + ++n,
				truncated: false,
				elements_complete: false,
				returned_element_count: 1,
				total_element_count: 1,
				elements: [{ role: "AXTextArea", label: value, value, element_token: "s" + n + ":0", parent_index: 0 }],
			}),
			perform: async (_target, step) => { value = step.text; return { effect: "confirmed" }; },
		};
		const controller = createController({
			grant: { id: "g-loc", app: "텍스트 편집기", bundleId: "com.apple.TextEdit", editDraft: true, budget: 4, expiresAt: Date.now() + 60_000 },
			driver, target: {}, lease: { held: true }, checkpoint() {}, signal: new AbortController().signal,
		});
		const initial = await controller.handleRequest({ tool: "observe", args: {} });
		const edited = await controller.handleRequest({ tool: "act", args: { observation: initial.observation, steps: [{ op: "fill", ref: "e0", text: "draft-edited" }] } });
		assert.equal(edited.controls[0].value, "draft-edited");
		assert.equal(edited.controls[0].name, "draft-edited");
	});
	test("accepts confirmed multi-line AXTextArea not_committed with readback while rejecting unproven", async () => {
		let value = "안녕하세요 123 🎯";
		let n = 0;
		const makeDriver = (committed) => ({
			observe: async () => ({
				snapshot_id: "s" + ++n,
				truncated: false,
				elements_complete: false,
				returned_element_count: 1,
				total_element_count: 1,
				elements: [{ role: "AXTextArea", label: value, value, element_token: "s" + n + ":0", parent_index: 0 }],
			}),
			perform: async (_target, step) => { value = step.text; return { effect: "confirmed", data: { committed } }; },
		});
		const okCtrl = createController({
			grant: { id: "g-ko", app: "텍스트 편집기", bundleId: "com.apple.TextEdit", editDraft: true, budget: 4, expiresAt: Date.now() + 60_000 },
			driver: makeDriver("not_committed"), target: {}, lease: { held: true }, checkpoint() {}, signal: new AbortController().signal,
		});
		const s0 = await okCtrl.handleRequest({ tool: "observe", args: {} });
		const s1 = await okCtrl.handleRequest({ tool: "act", args: { observation: s0.observation, steps: [{ op: "fill", ref: "e0", text: "안녕하세요 123 🎯 수정됨" }] } });
		assert.equal(s1.controls[0].value, "안녕하세요 123 🎯 수정됨");
		const badCtrl = createController({
			grant: { id: "g-ko2", app: "텍스트 편집기", bundleId: "com.apple.TextEdit", editDraft: true, budget: 4, expiresAt: Date.now() + 60_000 },
			driver: makeDriver("unproven"), target: {}, lease: { held: true }, checkpoint() {}, signal: new AbortController().signal,
		});
		const b0 = await badCtrl.handleRequest({ tool: "observe", args: {} });
		await assert.rejects(badCtrl.handleRequest({ tool: "act", args: { observation: b0.observation, steps: [{ op: "fill", ref: "e0", text: "x" }] } }), /Unverified/);
	});
}

test("scope foreground separately, approve logical type once, reapprove Send after prefix", async () => {
	const log = [];
	let value = "", sent = false;
	const target = { app: "Chat", pid: 1, window_id: 2, title: "Room" };
	const driver = {
		observe: () => ({ snapshot_id: "s", elements: [
			{ role: "AXSearchField", element_token: "s:0", value: log.length ? "abc" : "" },
			{ role: "AXTextArea", element_token: "s:1", value, selected_text_range: { location: value.length, length: 0 } },
			{ role: sent ? "AXStaticText" : "AXButton", label: sent ? "Sent" : "Send", element_token: "s:2" },
		] }),
		perform(_, step, signal, fg) {
			log.push(step.op);
			if (step.op === "type" && !fg) return { effect: "refused", data: { code: "background_unavailable" } };
			if (step.op === "type") value += step.text;
			if (step.op === "click") sent = true;
			return { effect: "confirmed" };
		},
	};
	const lease = { held: true };
	const controller = createController({ driver, target, lease, signal: new AbortController().signal,
		grant: { navigate: true, budget: 10, expiresAt: Infinity }, checkpoint() {},
		park(approval) {
			log.push("approve:" + approval.kind);
			return { driver, target, lease, approval: { ...approval, expiresAt: Infinity } };
		},
	});
	const { observation } = await controller.handleRequest({ tool: "observe", args: {} });
	await controller.handleRequest({ tool: "act", args: { observation, steps: [
		{ ...fill, text: "abc" }, { op: "type", ref: "e1", text: "a".repeat(150) },
		{ op: "click", ref: "e2", expect: { role: "AXStaticText", name: "Sent" } },
	] } });
	assert.deepEqual(log, ["fill", "approve:type", "type", "approve:foreground", "approve:type", "type", "type", "approve:click", "click"]);
	assert.equal(value.length, 150);
});

test("native observations survive direct-capture refusal; only fresh AX evidence can finish", async () => {
	const { captureRefusal } = await import("./src/research/cua-v2/driver.mjs");
	for (const drift of [false, true]) {
		let captures = 0, value = "56";
		const target = { pid: 2, window_id: 3, is_on_screen: true, bounds: {} };
		const driver = {
			windows: () => [target],
			capture() {
				captures++;
				throw captureRefusal({ screenshot_error: { code: "px_capture_unavailable", reason: "direct_capture_consent_required: hidden" } });
			},
			observe: () => ({ elements: [], observations: [
				{ role: "AXStaticText", label: "필드 편집", value, secret: "omit" }, { value: 0 }, { value: false },
				{ secure: true, value: "private" }, {}, { text: "" },
			] }),
		};
		const client = createController({ driver, target, signal: new AbortController().signal, lease: { held: true },
			grant: { expiresAt: Infinity }, allowVisualCrops: () => true });
		const call = (tool, args = {}) => client.handleRequest({ tool, args });
		const { observation, observations, signal } = await call("observe");
		assert.deepEqual(observations, [{ role: "AXStaticText", label: "필드 편집", value }, { value: 0 }, { value: false }]);
		assert.equal(signal, undefined);
		for (let i = 0; i < 2; i++) assert.equal((await call("inspect", { observation, regions: true })).signal, "visual_unavailable");
		assert.equal(captures, 1);
		if (drift) value = "57";
		const finish = call("finish", { observation, answer: "56" });
		if (drift) await assert.rejects(finish, /not verified/);
		else assert.ok((await finish).verified);
	}
});

test("native Korean draft preparation preserves the selection without clicking or parking", async () => {
	for (const op of ["fill", "type", "unknown"]) {
		let value = "가나";
		const calls = [];
		const driver = {
			observe: () => ({ snapshot_id: "s", elements: [{ role: "AXTextArea", value, element_token: "s:0",
				selected_text_range: op === "type" ? { location: 1, length: 0 } : undefined }] }),
			perform(_, step) {
				calls.push(step.op);
				value = step.op === "type" ? `가${step.text}나` : step.text;
				return { effect: "confirmed" };
			},
		};
		const client = createController({ driver, signal: new AbortController().signal, lease: { held: true }, park: assert.fail,
			grant: { editDraft: true, budget: 5, expiresAt: Infinity }, checkpoint() {} });
		const { observation } = await client.handleRequest({ tool: "observe", args: {} });
		const result = await client.handleRequest({ tool: "act", args: { observation, steps: [
			{ op: "click", ref: "e0" }, { op: op === "unknown" ? "type" : op, text: "한글", ref: "e0" },
		] } });
		assert.deepEqual(calls, op === "unknown" ? [] : [op]);
		if (op === "unknown") assert.equal(result.signal, "selection_unknown");
	}
});
