import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeDesktopJob } from "./src/research/cua-worker-run.mjs";
import { COMPUTER_USE, researchJobs } from "./src/research/jobs.mjs";
import { requestWorkerStop, saveCuaCheckpoint } from "./src/research/worker-control.mjs";

function scratch(t) {
	const home = mkdtempSync(join(tmpdir(), "desktop-jobs-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const promptFile = join(home, "prompt.md");
	writeFileSync(promptFile, JSON.stringify({ app: "TextEdit", prompt: "Read the draft" }));
	return { home, opts: { model: "fixture/eco", promptFile, timeoutMs: 5000, session: "fixture" } };
}

test("Agy fallbacks and empty candidate lists never open the driver", async (t) => {
	for (const invalid of [{ fallbackModels: "agy/main/model@low" }, { model: "" }]) {
		const { home, opts } = scratch(t);
		await assert.rejects(executeDesktopJob({ ...opts, ...invalid }, { home, driverFactory: assert.fail }), /Eligible Pi/);
	}
});

test("controller evidence, not Pi exit, gates completion and driver shutdown", async (t) => {
	for (const finish of [true, false]) {
		const { home, opts } = scratch(t);
		const events = [];
		const result = await executeDesktopJob(opts, { home,
			driverFactory: () => ({ connect() {}, discoverTarget: (task) => task,
				observe: () => ({ snapshot_id: "s1", elements: [{ role: "AXTextArea", value: "draft" }] }),
				endSession: () => events.push("end"), close: () => events.push("close") }),
			launch: async ({ controller }) => {
				const { observation } = await controller.handleRequest({ tool: "observe", args: {} });
				if (finish) await controller.handleRequest({ tool: "finish", args: { observation, answer: "draft" } });
				return { ok: true, answer: "ungrounded" };
			},
		});
		assert.equal(readdirSync(home).includes("prompt.md"), false);
		assert.equal(result.ok, finish);
		if (finish) assert.equal(result.answer, "draft");
		assert.deepEqual(events, ["end", "close"]);
	}
});

test("reopening an interrupted mutation returns Uncertain without starting a worker", { skip: process.platform === "linux" }, async (t) => {
	const { home } = scratch(t);
	const path = join(home, "thread.jsonl");
	let starts = 0;
	const jobs = researchJobs({ interval: 5, isAlive: () => false, start(_cmd, args) {
		starts++;
		const file = args[args.indexOf("--prompt-file") + 1];
		saveCuaCheckpoint(join(file, ".."), { version: 1, pending: { kind: "fill" }, unresolved: true });
		return 123;
	} });
	jobs.open(path, assert.fail);
	await jobs.submit(path, COMPUTER_USE, { app: "TextEdit", prompt: "read", model: "fixture/eco" }, home);
	jobs.close();
	const result = await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("missing receipt")), 1000);
		jobs.open(path, (_job, receipt) => { clearTimeout(timer); resolve(receipt); });
	});
	jobs.close();
	assert.equal(result.uncertain, true);
	assert.equal(starts, 1);
});

test("desktop stop during inference cancels before driver cleanup", async (t) => {
	const { home, opts } = scratch(t);
	const events = [];
	const result = await executeDesktopJob(opts, { home,
		driverFactory: () => ({ connect() {}, discoverTarget: (task) => task,
			endSession: () => events.push("end"), close: () => events.push("close") }),
		launch: async ({ signal }) => {
			requestWorkerStop(home);
			await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
			events.push("cancelled");
			return { ok: false, stopped: true };
		},
	});
	assert.equal(result.stopped, true);
	assert.deepEqual(events, ["cancelled", "end", "close"]);
});
