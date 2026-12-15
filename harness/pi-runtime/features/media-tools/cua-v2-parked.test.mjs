import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileDesktop, executeDesktopJob } from "./src/research/cua-worker-run.mjs";
import { requestWorkerStop, readCuaCheckpoint, workerFiles } from "./src/research/worker-control.mjs";

for (const scenario of ["warm", "cold", "expire", "reject", "drift", "release", "park", "waiting", "connect", "observe", "resumed", "crash", "uncertain"]) {
	test(`parked desktop: ${scenario}`, async t => {
		const home = mkdtempSync(join(tmpdir(), "park-"));
		t.after(() => rmSync(home, { recursive: true, force: true }));
		const promptFile = join(home, "prompt");
		writeFileSync(promptFile, JSON.stringify({ app: "Notes" }));
		const opts = { model: "fixture/eco", fallbackModels: "fixture/other", session: "s", promptFile, timeoutMs: 5000 };
		let now = 0, sessions = 0, launches = 0, actions = 0, value = "before", parked = false;
		const alarms = new Map(), phases = [];
		const timers = { setTimeout(fn, ms) { alarms.set(fn, now + ms); return fn; }, clearTimeout(fn) { alarms.delete(fn); } };
		function tick(ms) {
			now += ms;
			for (const [fn, at] of alarms) if (at <= now) { alarms.delete(fn); fn(); }
		}
		function stop(at) { if (scenario === at) requestWorkerStop(home); }
		const result = await executeDesktopJob(opts, { home, wall: () => now, timers, approvalMs: 120_000,
			driverFactory: () => ({
				connect() { if (++sessions === 2) stop("connect"); },
				discoverTarget: () => ({ app: "Notes", pid: 1, window_id: 2 }),
				observe() {
					if (sessions === 2) stop("observe");
					return { snapshot_id: "s", elements: [{ role: "AXTextArea", element_token: "s:0", value }] };
				},
				perform(_target, step) { actions++; value = step.text; if (scenario === "uncertain") throw new Error("lost reply"); return { effect: "confirmed" }; },
				endSession() { stop("release"); }, close() {},
			}),
			decide(approval) {
				const db = new DatabaseSync(join(home, ".rubato/desktop.sqlite"));
				db.exec("BEGIN IMMEDIATE");
				if (scenario === "waiting") setTimeout(() => { stop("waiting"); db.close(); }, 20);
				else db.close();
				assert.equal(existsSync(workerFiles(home).result), false);
				assert.deepEqual(readCuaCheckpoint(home).approval, approval);
				assert.doesNotMatch(JSON.stringify(approval), /private|before/);
				parked = true;
				stop("park");
				if (scenario === "crash") throw new Error("runner lost");
				if (scenario === "drift") value = "changed";
				tick(scenario === "cold" ? 90000 : scenario === "expire" ? 120000 : 89999);
				return scenario === "reject" ? "reject" : "approve";
			},
			async launch({ controller }) {
				launches++;
				const { observation } = await controller.handleRequest({ tool: "observe", args: {} });
				const post = await controller.handleRequest({ tool: "act", args: { observation,
					steps: [{ op: "fill", ref: "e0", text: "private" }] } }, phase => { phases.push(phase); if (phase === "resumed") stop(phase); });
				await controller.handleRequest({ tool: "finish", args: { observation: post.observation, answer: "done" } });
				return { ok: true };
			},
		});
		assert.equal(parked, scenario !== "release");
		assert.equal(launches, 1);
		assert.equal(alarms.size, 0);
		const success = ["warm", "cold"].includes(scenario);
		assert.equal(actions, Number(success || scenario === "uncertain"));
		if (scenario === "uncertain") {
			assert.equal(result.uncertain, true);
			const { pending } = readCuaCheckpoint(home);
			assert.doesNotMatch(JSON.stringify(pending), /private|before/);
			const target = { app: "Notes", app_name: "Notes", window_id: 2, pid: 1 };
			const driverFactory = () => ({ connect() {}, windows: () => [target], discoverTarget: () => target,
				observe: () => ({ snapshot_id: "r", elements: [{ role: "AXTextArea", value }] }),
				perform: assert.fail, endSession() {}, close() {} });
			assert.ok(await reconcileDesktop(pending, { home, driverFactory }));
			value = "different";
			assert.equal(await reconcileDesktop(pending, { home, driverFactory }), false);
		}
		assert.equal(result.ok, success);
		if (success) assert.deepEqual(phases, scenario === "cold" ? ["parked", "cold", "resumed"] : ["parked", "resumed"]);
		if (scenario === "crash") await assert.rejects(executeDesktopJob(opts, { home }), /clean checkpoint/);
	});
}
