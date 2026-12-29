import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createBrowserWorker } from "../../../t3-integration/src/browser-agent/relay.mjs";
import { writeBrowserAgentSettings } from "./src/research/browser-agent-config.mjs";
import { registerResearchTools } from "./src/research/index.mjs";
import { BROWSER_AGENT, EGO_BROWSER_RUNNER, RESEARCH_COMPLETION, WORKER_STOP, researchJobs } from "./src/research/jobs.mjs";
import { saveWorkerResult, workerFiles } from "./src/research/worker-control.mjs";

async function until(fn) {
	for (let i = 0; i < 200; i++) {
		if (fn()) return;
		await delay(10);
	}
	assert.fail("Timed out waiting for worker");
}

function fixture(t, backend, platform = "linux") {
	const root = mkdtempSync(join(tmpdir(), "relay-"));
	t.after(() => rmSync(root, { force: true, recursive: true }));
	const browserOptions = { platform, env: { HOME: root, PATH: "" } };
	const calls = [], launches = [], messages = [], tools = new Map(), hooks = {};
	const host = createBrowserWorker({
		detect: () => ({ [backend]: true }), settings: () => ({ effectiveBackend: "ego" }),
		createJobs(options) {
			const jobs = researchJobs({ ...options, interval: 5, notifyMirror: null, isAlive: () => true,
				start(command, args, cwd, out, _err, done) {
					launches.push({ command, args, cwd, out, done, dir: dirname(out) });
					return 1234;
				},
				queryAside(action, job) {
					const session = { title: job.asideTitle, id: "session123", status: action === "stop" ? "stopped" : "running" };
					return { session, sessions: [session] };
				},
			});
			t.after(() => jobs.close());
			return jobs;
		},
	});
	async function relay(input) {
		calls.push(input);
		if (input.action === "discover") return { peers: [{ environmentId: "offline", backend: null },
			{ environmentId: "mac", ...await host(root, "link", { action: "probe" }) }] };
		assert.equal(input.environmentId, "mac");
		return host(root, "link", JSON.parse(JSON.stringify(input)));
	}
	const jobs = researchJobs({ browserOptions, interval: 5, relay, notifyMirror: null,
		start(command) { launches.push({ command }); return 123; }, isAlive: () => true });
	t.after(() => jobs.close());
	const ctx = { cwd: root, sessionManager: { getSessionFile: () => join(root, "thread.jsonl"), getEntries: () => [] } };
	registerResearchTools({ registerTool: tool => tools.set(tool.name, tool), on: (name, fn) => { hooks[name] = fn; },
		sendMessage: (message, options) => messages.push({ ...message, options }) }, jobs, { platform });
	const open = () => hooks.session_start({}, ctx);
	open();
	const execute = (params = {}, name = BROWSER_AGENT) => tools.get(name).execute("call", name === BROWSER_AGENT
		? { prompt: "Read docs", model: "anthropic/test", ...params } : params, undefined, undefined, ctx);
	return { root, calls, launches, messages, execute, open, browserOptions, host };
}

for (const platform of ["darwin", "win32"]) test(`${platform} keeps the direct local browser path`, async t => {
	const f = fixture(t, "ego", platform);
	const job = await f.execute();
	assert.equal(job.details.status, "running");
	assert.equal(f.launches.length, 1);
	assert.deepEqual(f.calls, []);
});

for (const backend of ["aside", "ego"]) test(`headless Linux runs ${backend} on a peer, reopens and delivers one local result`, async t => {
	const f = fixture(t, backend);
	const job = await f.execute();
	assert.equal(job.details.status, "running", job.content[0].text);
	assert.equal(job.details.relayed, true);
	await until(() => f.launches.length === 1);
	assert.equal(f.messages.length, 0);
	const first = f.launches[0];
	assert.equal(backend === "ego" ? first.args[0] : first.command, backend === "ego" ? EGO_BROWSER_RUNNER : "aside");
	assert.notEqual(first.cwd, f.root);
	f.open();
	const result = { backend, ok: true, answer: "peer evidence", model: "anthropic/test" };
	writeFileSync(first.out, JSON.stringify(result));
	if (backend === "ego") {
		saveWorkerResult(first.dir, result);
		writeFileSync(workerFiles(first.dir).session, '{"type":"session","id":"session"}\n{"type":"message","message":{"role":"assistant","content":["answer"]}}\n');
	}
	first.done({ code: 0 });
	await until(() => f.messages.length === 1);
	const [message] = f.messages;
	assert.equal(message.customType, RESEARCH_COMPLETION);
	assert.equal(message.options.triggerTurn, true);
	assert.equal(message.details.id, job.details.id);
	assert.equal(readFileSync(message.details.response, "utf8"), result.answer);
	assert.match(message.content, /peer evidence/);
	assert.ok(!message.details.response.startsWith(first.dir));
	const ref = f.calls.find(call => call.action === "status");
	await assert.rejects(f.host(f.root, "another-link", ref), /not found/);
	writeBrowserAgentSettings({ remotePeer: "another-desktop" }, f.browserOptions);
	const next = await f.execute({ continue_id: job.details.id });
	if (backend === "aside") return assert.equal(next.isError, true);
	assert.equal(next.details.status, "running", next.content[0].text);
	assert.equal(f.calls.filter(c => c.action === "discover").length, 1);
	const resume = f.calls.filter(c => c.action === "start").at(-1);
	assert.equal(resume.params.continue_id, ref.id);
	assert.equal(resume.scope, ref.scope);
	await until(() => f.launches.length === 2);
	assert.ok(f.launches[1].args.some(arg => arg.startsWith("--session-file=")));
});

for (const backend of ["aside", "ego"]) test(`explicit override and ${WORKER_STOP} require the ${backend} peer receipt`, async t => {
	const f = fixture(t, backend, "darwin");
	writeBrowserAgentSettings({ remotePeer: "mac" }, f.browserOptions);
	const job = await f.execute();
	assert.equal(f.calls[0].environmentId, "mac");
	await until(() => f.launches.length === 1);
	const stop = f.execute({ id: job.details.id }, WORKER_STOP);
	if (backend === "ego") {
		const { dir, out, done } = f.launches[0];
		await until(() => existsSync(workerFiles(dir).stop));
		const result = { ok: false, stopped: true };
		saveWorkerResult(dir, result);
		writeFileSync(out, JSON.stringify(result));
		done({ code: 1 });
	}
	const receipt = await stop;
	assert.equal(receipt.details?.shutdownConfirmed, true, receipt.content[0].text);
	assert.equal(receipt.details.status, "stopped");
	await until(() => f.messages.length === 1);
	assert.equal(f.messages[0].details.stopped, true);
});

test("no eligible peer, invalid config and remote host injection fail before any worker launches", async t => {
	const f = fixture(t, "missing");
	assert.equal((await f.execute()).details.status, "running");
	await until(() => f.messages.length === 1);
	assert.match(f.messages[0].content, /No reachable browser peer.*full access/);
	assert.throws(() => writeBrowserAgentSettings({ remotePeer: "https://other" }, f.browserOptions), /environment ID/);
	await assert.rejects(f.host(f.root, "link", { action: "status", id: "../other" }), /Invalid/);
	assert.equal((await f.execute({ host: "https://other" })).isError, true);
	assert.deepEqual(f.launches, []);
});

test("a job ID is available during discovery and stopping it never sends the task", async t => {
	const root = mkdtempSync(join(tmpdir(), "relay-pending-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "thread.jsonl");
	const actions = [];
	const jobs = researchJobs({ browserOptions: { platform: "linux", env: { HOME: root, PATH: "" } },
		relay: (input, signal) => new Promise((_, reject) => {
			actions.push(input.action);
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		}) });
	t.after(() => jobs.close());
	jobs.open(path, () => {});
	const { id } = await jobs.submit(path, BROWSER_AGENT, { prompt: "peer" }, root);
	assert.equal((await jobs.stop(id)).shutdownConfirmed, true);
	assert.deepEqual(actions, ["discover"]);
});
