import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { createBrowserMirrorService } from "../src/browser-mirror/service.mjs";
import { formatAgyBackgroundNotice, installAgyBackgroundNotifier } from "../agy-native-tools.mjs";
import { BROWSER_AGENT, RESEARCH_COMPLETION, researchArtifacts, researchJobs } from "../../pi-runtime/features/media-tools/src/research/jobs.mjs";
import { registerResearchTools } from "../../pi-runtime/features/media-tools/src/research/index.mjs";

const origin = { threadId: "fixture-thread", runId: "fixture-run" };
const message = { customType: RESEARCH_COMPLETION, content: "browser result", details: { id: "fixture-job", ok: false } };

test("AGY research failure and stop retain their outcome", () => {
	assert.equal(formatAgyBackgroundNotice(message, origin).outcome, "failed");
	assert.equal(formatAgyBackgroundNotice({ ...message, details: { ...message.details, stopped: true } }, origin).outcome, "stopped");
	assert.equal(formatAgyBackgroundNotice({ ...message, details: { ok: true } }, origin).outcome, "completed");
});

test("AGY retries the same notice id and records only durable acceptance", async () => {
	const entries = [], attempts = [], errors = [];
	const session = { sessionManager: { appendCustomMessageEntry: (...args) => entries.push(args) } };
	installAgyBackgroundNotifier({
		session, getOrigin: async () => origin,
		notify: async (notice) => {
			assert.equal(entries.length, 0);
			attempts.push(notice);
			if (attempts.length === 1) throw new Error("transport disconnected");
		},
		onError: (error) => errors.push(error.message),
	});
	await session.sendCustomMessage(message, { triggerTurn: true });
	assert.equal(attempts.length, 2);
	assert.equal(attempts[0].id, attempts[1].id);
	assert.equal(entries.length, 1);
	assert.equal(entries[0][0], RESEARCH_COMPLETION);
	assert.deepEqual(errors, ["transport disconnected"]);
});

test("a shutdown during failed delivery leaves the result recoverable on reopen", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rubato-research-reopen-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const transcript = join(dir, "bridge.jsonl");
	const id = message.details.id;
	const jobDir = join(researchArtifacts(transcript), id);
	mkdirSync(jobDir, { recursive: true });
	const response = join(jobDir, "response.md");
	writeFileSync(response, "retained answer");
	writeFileSync(join(jobDir, "job.json"), JSON.stringify({ id, name: BROWSER_AGENT, backend: "ego", dir: jobDir }));
	writeFileSync(join(jobDir, "final.json"), JSON.stringify({ ok: true, backend: "ego", response }));
	const entries = [], delivered = [];
	const sessionManager = {
		getSessionFile: () => transcript, getEntries: () => entries,
		appendCustomMessageEntry: (customType, content, display, details) => entries.push({ type: "custom_message", customType, content, display, details }),
	};
	async function open(fail) {
		const controller = new AbortController();
		const hooks = new Map();
		const session = { sessionManager };
		const pending = [];
		let resolveAttempt;
		const attempted = new Promise((resolve) => { resolveAttempt = resolve; });
		installAgyBackgroundNotifier({
			session, signal: controller.signal, getOrigin: async () => origin,
			notify: async (notice) => {
				if (fail) throw new Error("offline");
				delivered.push(notice);
				resolveAttempt();
			},
			onError: () => { controller.abort(); resolveAttempt(); },
		});
		const jobs = researchJobs({ interval: 5, notifyMirror: async () => {} });
		registerResearchTools({
			on: (name, callback) => hooks.set(name, callback), registerTool() {},
			sendMessage: (...args) => { pending.push(session.sendCustomMessage(...args)); },
		}, jobs);
		hooks.get("session_start")({}, { sessionManager });
		// The production watcher is unref'ed; this timer keeps the test alive.
		await Promise.race([attempted, sleep(2000).then(() => { throw new Error("missing delivery"); })]);
		await Promise.all(pending);
		hooks.get("session_shutdown")();
	}
	await open(true);
	assert.equal(entries.length, 0);
	assert.equal(readFileSync(response, "utf8"), "retained answer");
	await open(false);
	assert.equal(entries.length, 1);
	assert.equal(delivered.length, 1);
	assert.match(delivered[0].text, /retained answer/);
});

function browserJobs(t) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "browser-records-")));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const jobs = ["a", "b"].map(letter => {
		const id = letter.repeat(32);
		const dir = join(home, ".rubato", "research", "inline", id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "job.json"), JSON.stringify({ id, dir, pid: process.pid, name: "browser_agent", backend: "ego" }));
		return { id, backend: "ego", workerDir: dir };
	});
	return { env: { HOME: home, LANG: "ko_KR" }, jobs };
}

test("direct input stops every active ego worker and requires a fresh user action", async t => {
	const { env, jobs } = browserJobs(t);
	const calls = [], stopped = [];
	const svc = createBrowserMirrorService({
		env,
		readSettings: () => ({ effectiveBackend: "ego" }),
		stopWorkerFn: async (dir) => { stopped.push(dir); },
		execFile: async (command, args) => { calls.push({ command, args }); return { stdout: 'RUBATO_MIRROR_JSON:{"ok":true}' }; },
	});
	svc.sessionStart(jobs[0]);
	svc.sessionStart(jobs[1]);
	const first = await svc.sendInput({ action: "click", x: 10, y: 20 });
	assert.equal(first.ok, false);
	assert.match(first.error, /새 화면/);
	assert.deepEqual(stopped.sort(), jobs.map(job => job.workerDir));
	assert.equal(calls.length, 0);
	assert.equal((await svc.sendInput({ action: "click", x: 10, y: 20 })).ok, true);
	assert.equal(calls.length, 1);
	await svc.sessionStop({ id: jobs[0].id, status: "failed" });
	assert.equal(svc.getStatus().recentSessions.find((entry) => entry.id === jobs[0].id).status, "stopped");
	svc.dispose();
});

test("an unconfirmed stop never releases browser input", async t => {
	const { env, jobs } = browserJobs(t);
	let calls = 0;
	const svc = createBrowserMirrorService({
		env,
		readSettings: () => ({ effectiveBackend: "ego" }),
		stopWorkerFn: async () => { throw new Error("stop not confirmed"); },
		execFile: async () => { calls++; return {}; },
	});
	svc.sessionStart(jobs[0]);
	for (const action of ["click", "type", "press", "goto", "reload"]) {
		assert.equal((await svc.sendInput({ action })).ok, false);
	}
	assert.equal(calls, 0);
	assert.equal(svc.getStatus().activeSession.status, "running");
	svc.dispose();
});
