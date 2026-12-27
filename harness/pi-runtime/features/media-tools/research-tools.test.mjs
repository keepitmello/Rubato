import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { collectPendingWork } from "../extension-rpc/runtime.mjs";
import { ToolSearchService } from "../tool-search/service.mjs";
import { buildToolSearchResultText } from "../tool-search/tool.mjs";
import { computerUseSupportedOnPlatform } from "./src/research/computer-use-config.mjs";
import { registerResearchTools } from "./src/research/index.mjs";
import { saveWorkerResult, workerFiles } from "./src/research/worker-control.mjs";
import { importHarnessModule, resolveHarnessRoot } from "./src/harness-root.mjs";
import { COMPUTER_USE, DEEP_RESEARCH, DEEP_RESEARCH_RUNNER, GEMINI_TASK, GEMINI_TASK_RUNNER, RESEARCH_COMPLETION, BROWSER_AGENT, WORKER_STOP, researchArtifacts, researchJobs } from "./src/research/jobs.mjs";

const asideId = "OKVEKoXp6OTEmbpS";
const outpostId = "outpost-fixture-request";
const receipt = (overrides = {}) => ({
	id: outpostId, quality: "pro", ok: true, modelOk: true, ...overrides,
});
const put = (path, object) => writeFileSync(path, JSON.stringify(object));

function fixture(t) {
	const cwd = realpathSync(mkdtempSync(join(tmpdir(), "rubato-research-")));
	const browserConfig = join(cwd, "browser-agent.json");
	put(browserConfig, { backend: "aside" });
	const savedConfig = process.env.RUBATO_BROWSER_AGENT_CONFIG;
	process.env.RUBATO_BROWSER_AGENT_CONFIG = browserConfig;
	t.after(() => {
		if (savedConfig === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
		else process.env.RUBATO_BROWSER_AGENT_CONFIG = savedConfig;
	});
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const transcript = join(cwd, "conversation.jsonl");
	const otherTranscript = join(cwd, "another.jsonl");
	const calls = [];
	const pids = new Set();
	const jobHarness = (notifyMirror = null) => {
		const harness = researchJobs({
			notifyMirror,
			interval: 10,
			inlineRoot: () => join(cwd, "inline"),
			isAlive: (pid) => pids.has(pid),
			start(command, args, _cwd, out, err, done) {
				const pid = calls.length + 100;
				pids.add(pid);
				calls.push({
					command, args, out, err, pid,
					finish(code = 0) { pids.delete(pid); done({ code }); },
				});
				return pid;
			},
		});
		t.after(() => harness.close());
		return harness;
	};
	return { cwd, transcript, otherTranscript, calls, pids, jobHarness };
}

async function until(predicate) {
	for (let i = 0; i < 200; i++) {
		if (predicate()) return;
		await sleep(10);
	}
	assert.fail("timed out waiting for research result");
}

test("native research tools expose browser_agent and supported-OS computer_use directly, keep other workers search-exposed, and hold one-shot sessions", async (t) => {
	const { cwd, transcript, calls, jobHarness } = fixture(t);
	const hooks = new Map();
	const tools = new Map();
	const rpcHandlers = new Map();
	const entries = [];
	const sent = [];
	const ctx = { cwd, sessionManager: { getSessionFile: () => transcript, getEntries: () => entries } };
	registerResearchTools({
		on: (event, cb) => hooks.set(event, cb),
		registerTool: (value) => tools.set(value.name, value),
		rpc: { handle: (name, callback) => rpcHandlers.set(name, callback) },
		sendMessage(message, options) {
			sent.push({ message, options });
			entries.push({ type: "custom_message", ...message });
		},
	}, jobHarness());
	assert.deepEqual([...tools.keys()], [WORKER_STOP, BROWSER_AGENT, COMPUTER_USE, DEEP_RESEARCH, GEMINI_TASK, "device_list", "device_open", "device_screenshot", "device_close", "peer_links", "peer_capabilities", "peer_delegate", "peer_task_status", "peer_task_cancel", "peer_thread_read", "peer_thread_send", "peer_projects", "peer_work_location"]);
	const directNames = new Set([BROWSER_AGENT, ...(computerUseSupportedOnPlatform() ? [COMPUTER_USE] : [])]);
	for (const tool of tools.values()) {
		assert.equal(tool.exposure, directNames.has(tool.name) ? "direct" : "search", `unexpected exposure for ${tool.name}`);
	}
	assert.match(tools.get(BROWSER_AGENT).description, /Run web research or browser automation asynchronously on the configured browser backend/);
	assert.match(tools.get(BROWSER_AGENT).description, /omit 'tier' for Research or choose 'light' for quick lookups and browser automation/);
	assert.doesNotMatch(tools.get(BROWSER_AGENT).description, /unrequested posts/);
	const search = new ToolSearchService();
	search.bindRuntime({
		getAllTools: () => [...tools.values()].map((tool) => ({
			...tool, sourceInfo: { path: "research/index.mjs" }, searchKeywords: tool.searchKeywords ?? [], allowLazyActivation: true,
		})),
		getActiveTools: () => [],
	});
	const deepMatches = search.search("deep_research");
	assert.equal(deepMatches[0]?.name, DEEP_RESEARCH);
	assert.match(
		buildToolSearchResultText("deep_research", deepMatches),
		/^- deep_research — Ask ChatGPT Pro for deep research/m,
	);
	hooks.get("session_start")({}, ctx);
	const task = "find the source; echo do not run this as shell";
	const result = await tools.get(BROWSER_AGENT).execute("call-1", { prompt: task, effort: "high" }, undefined, undefined, ctx);
	assert.equal(result.details.status, "running");
	assert.doesNotMatch(result.content[0].text, /worker_stop|continue_id/);
	const stop = () => tools.get(WORKER_STOP).execute("stop", { id: result.details.id });
	const unsupported = await stop();
	assert.equal(unsupported.isError, true);
	assert.match(unsupported.content[0].text, /Aside/);
	assert.equal(calls[0].command, "aside");
	assert.deepEqual(calls[0].args.slice(-3), ["--effort=high", "--", task]);
	assert.deepEqual(await collectPendingWork([{ rpcHandlers }], () => {}), { active: 1, undelivered: 0 });
	put(calls[0].out, { session: { id: asideId, status: "idle" }, answer: "[Source](https://example.org)" });
	calls[0].finish();
	assert.equal(sent.length, 1);
	assert.equal(sent[0].message.customType, RESEARCH_COMPLETION);
	assert.equal(sent[0].message.details.id, result.details.id);
	assert.match(sent[0].message.content, /\[Source\]\(https:\/\/example.org\)/);
	assert.deepEqual(sent[0].options, { triggerTurn: true, deliverAs: "followUp" });
	assert.deepEqual(await collectPendingWork([{ rpcHandlers }], () => {}), { active: 0, undelivered: 0 });
	hooks.get("session_shutdown")();
	hooks.get("session_start")({}, ctx);
	await sleep(30);
	assert.equal(sent.length, 1);
	assert.equal((await stop()).details.status, "completed");
	assert.ok(!existsSync(workerFiles(dirname(calls[0].out)).stop));
});

test("stop uses only local, verified receipts, even after reopening a conversation", async (t) => {
	const { transcript, otherTranscript, jobHarness } = fixture(t);
	const jobs = jobHarness();
	const id = "desktop-job";
	const dir = join(researchArtifacts(transcript), id);
	const other = join(researchArtifacts(otherTranscript), id);
	for (const path of [dir, other]) mkdirSync(path, { recursive: true });
	jobs.open(transcript, assert.fail, new Set([id]));
	const record = { id, dir, name: COMPUTER_USE, backend: "cua" };
	put(join(other, "job.json"), { ...record, dir: other });
	saveWorkerResult(other, { stopped: true });
	for (const invalid of [null, { ...record, dir: other }, { ...record, id: "wrong-job" }]) {
		put(join(dir, "job.json"), invalid);
		await assert.rejects(jobs.stop(id), /belongs to this conversation/);
	}
	await assert.rejects(jobs.stop("../desktop-job"), /valid worker/);
	put(join(dir, "job.json"), record);
	if (process.platform !== "win32") {
		symlinkSync(workerFiles(other).result, workerFiles(dir).result);
		await assert.rejects(jobs.stop(id), /belongs to this conversation/);
		rmSync(workerFiles(dir).result);
	}
	const final = join(dir, "final.json");
	for (const result of [{ ok: true }, { stopped: true }]) {
		put(final, { ...result, shutdownConfirmed: true });
		assert.equal((await jobs.stop(id)).status, result.ok ? "completed" : "stopped");
	}
	put(final, { stopped: true, shutdownConfirmed: false });
	assert.equal((await jobs.stop(id)).shutdownConfirmed, false);
	put(final, { ok: false, error: "missing receipt" });
	assert.equal((await jobs.stop(id)).shutdownConfirmed, false);
	saveWorkerResult(dir, { ok: true });
	assert.equal((await jobs.stop(id)).status, "completed");
	assert.equal(existsSync(workerFiles(dir).stop), false);
	assert.equal(existsSync(workerFiles(other).stop), false);
	jobs.open(otherTranscript, assert.fail, new Set([id]));
	assert.equal((await jobs.stop(id)).status, "stopped");
	jobs.close();
	await assert.rejects(jobs.stop(id), /belongs to this conversation/);
});

test("stopping an ego worker for CLI takeover leaves its browser open", async (t) => {
	const { transcript, jobHarness } = fixture(t);
	const jobs = jobHarness();
	const id = "browser-takeover";
	const dir = join(researchArtifacts(transcript), id);
	mkdirSync(dir, { recursive: true });
	put(join(dir, "job.json"), { id, dir, name: BROWSER_AGENT, backend: "ego" });
	jobs.open(transcript, () => {});
	const stopping = jobs.stop(id);
	assert.equal(readFileSync(workerFiles(dir).stop, "utf8"), "keep-browser");
	saveWorkerResult(dir, { stopped: true });
	assert.equal((await stopping).status, "stopped");
});

test("recovered ego stops preserve exit evidence when only runner stdout survives", async (t) => {
	const { transcript, jobHarness } = fixture(t);
	const jobs = jobHarness();
	const id = "browser-job";
	const dir = join(researchArtifacts(transcript), id);
	mkdirSync(dir, { recursive: true });
	put(join(dir, "job.json"), { id, dir, name: BROWSER_AGENT, backend: "ego", phase: "send" });
	put(join(dir, "send.exit.json"), { code: 1 });
	for (const confirmed of [true, false]) {
		put(join(dir, "send.stdout"), { stopped: true, ...(confirmed ? {} : { shutdownConfirmed: false }) });
		jobs.open(transcript, () => {});
		await until(() => !jobs.active);
		assert.equal((await jobs.stop(id)).status, confirmed ? "stopped" : "unconfirmed");
		assert.equal(existsSync(workerFiles(dir).stop), false);
		rmSync(join(dir, "final.json"));
	}
});

test("separate research questions in one conversation run in parallel", async (t) => {
	const { cwd, transcript, calls, jobHarness } = fixture(t);
	const tools = new Map();
	const ctx = { cwd, sessionManager: { getSessionFile: () => transcript, getEntries: () => [] } };
	const hooks = new Map();
	registerResearchTools({
		on: (event, cb) => hooks.set(event, cb),
		registerTool: (value) => tools.set(value.name, value),
		sendMessage() {},
	}, jobHarness());
	hooks.get("session_start")({}, ctx);
	const deep = tools.get(DEEP_RESEARCH);
	const web = tools.get(BROWSER_AGENT);
	const started = await Promise.all([
		deep.execute("call-a", { question: "first topic" }, undefined, undefined, ctx),
		deep.execute("call-b", { question: "second topic" }, undefined, undefined, ctx),
		web.execute("call-c", { prompt: "third topic" }, undefined, undefined, ctx),
		web.execute("call-d", { prompt: "fourth topic" }, undefined, undefined, ctx),
	]);
	assert.ok(started.every((result) => result.details.status === "running"));
	assert.equal(new Set(started.map((result) => result.details.id)).size, 4);
	assert.deepEqual(
		calls.map((call) => (call.args[0] === DEEP_RESEARCH_RUNNER ? "deep-research-run" : `${call.command} ${call.args[0]}`)).sort(),
		["aside exec", "aside exec", "deep-research-run", "deep-research-run"],
	);
	for (const result of started) {
		assert.doesNotMatch(result.content[0].text, /second run/);
		assert.match(result.content[0].text, /different question can run alongside/);
	}
});

test("Aside interruption inspects the same session without a second exec", async (t) => {
	const { cwd, transcript, calls, jobHarness } = fixture(t);
	const harness = jobHarness();
	const results = [];
	harness.open(transcript, (_, result) => results.push(result));
	await harness.submit(transcript, BROWSER_AGENT, { prompt: "read", account: "u1", host: "local" }, cwd);
	writeFileSync(calls[0].err, `\x1b[90mSession: ${asideId}\x1b[0m\n`);
	calls[0].finish(1);
	assert.deepEqual(calls[1].args, ["session", "inspect", "--json", "--account=u1", "--host=local", asideId]);
	put(calls[1].out, { session: { id: asideId, status: "idle" }, answer: "original answer" });
	calls[1].finish();
	assert.equal(results.length, 1);
	assert.equal(results[0].sessionId, asideId);
	assert.equal(readFileSync(results[0].response, "utf8"), "original answer");
	assert.equal(calls.filter((call) => call.args[0] === "exec").length, 1);
});

test("an interrupted Outpost reopens on its original conversation and only recovers", async (t) => {
	const { cwd, transcript, otherTranscript, calls, pids, jobHarness } = fixture(t);
	const first = jobHarness();
	const attachment = join(cwd, "explicit input.txt");
	writeFileSync(attachment, "evidence");
	first.open(transcript, () => assert.fail("closed conversation was notified"));
	const params = { question: "Which approach?\n\nResearch scope", attachments: [attachment], artifact: true };
	const job = await first.submit(transcript, DEEP_RESEARCH, params, cwd, "research-call");
	const { run } = job;
	assert.equal(readFileSync(join(run, "packet.md"), "utf8"), "# Which approach?\n\nWhich approach?\n\nResearch scope\n");
	const archive = join(run, "evidence.zip");
	assert.ok(calls[0].args.includes(`--attach=${archive}`));
	assert.equal(execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).trim(), "1-explicit input.txt");
	assert.equal(execFileSync("unzip", ["-p", archive, "1-explicit input.txt"], { encoding: "utf8" }), "evidence");
	assert.equal(calls[0].args[0], DEEP_RESEARCH_RUNNER);
	assert.ok(calls[0].args.includes(`--run=${run}`));
	assert.ok(calls[0].args.includes("--quality=pro"));
	assert.equal((await first.submit(transcript, DEEP_RESEARCH, params, cwd, "research-call")).existing, true);
	const path = join(run, "result.json");
	put(path, receipt({ ok: false, status: "submitted_pending" }));
	first.close();
	const afterRestart = jobHarness();
	afterRestart.open(otherTranscript, () => assert.fail("wrong conversation was notified"));
	await sleep(30);
	assert.equal(calls.length, 1);
	const deliveries = [];
	afterRestart.open(transcript, (owner, result) => deliveries.push({ owner, result }));
	await sleep(30);
	assert.equal(calls.length, 1, "must not recover while the sender is still alive");
	pids.delete(calls[0].pid);
	await until(() => calls.length === 2);
	assert.deepEqual(calls[1].args, [DEEP_RESEARCH_RUNNER, "--recover", path]);
	writeFileSync(join(run, "response.md"), "original Pro response");
	put(path, receipt());
	calls[1].finish();
	assert.equal(deliveries.length, 1);
	assert.equal(deliveries[0].owner.id, job.id);
	assert.equal(readFileSync(deliveries[0].result.response, "utf8"), "original Pro response");
	assert.equal(calls.filter((call) => !call.args.includes("--recover")).length, 1);
	assert.equal((await afterRestart.submit(transcript, DEEP_RESEARCH, params, cwd, "research-call")).existing, true);
	assert.equal(calls.length, 2);
});

test("a browser task saved under the old web_agent name still reports back", async (t) => {
	const { cwd, transcript, calls, pids, jobHarness } = fixture(t);
	const first = jobHarness();
	first.open(transcript, () => assert.fail("closed conversation was notified"));
	const { id } = await first.submit(transcript, BROWSER_AGENT, { prompt: "read" }, cwd);
	const saved = join(researchArtifacts(transcript), id, "job.json");
	put(saved, { ...JSON.parse(readFileSync(saved, "utf8")), name: "web_agent" });
	first.close();
	put(calls[0].out, { session: { id: asideId, status: "idle" }, answer: "answer from before the rename" });
	pids.delete(calls[0].pid);
	const deliveries = [];
	jobHarness().open(transcript, (owner, result) => deliveries.push({ owner, result }));
	await until(() => deliveries.length === 1);
	assert.equal(deliveries[0].owner.name, BROWSER_AGENT);
	assert.equal(readFileSync(deliveries[0].result.response, "utf8"), "answer from before the rename");
	assert.equal(calls.length, 1);
});

test("an unverified Outpost result is a failure and never resubmits", async (t) => {
	const { cwd, transcript, calls, jobHarness } = fixture(t);
	const results = [];
	const harness = jobHarness();
	harness.open(transcript, (_, result) => results.push(result));
	await assert.rejects(harness.submit(transcript, DEEP_RESEARCH,
		{ question: "question", attachments: ["unknown.txt"] }, cwd), /ENOENT/);
	assert.equal(calls.length, 0);
	const { id, run } = await harness.submit(transcript, DEEP_RESEARCH, { question: "question" }, cwd);
	assert.ok(!calls[0].args.some((arg) => arg.startsWith("--attach")));
	assert.ok(existsSync(join(researchArtifacts(transcript), id, "job.json")));
	const state = join(run, "result.json");
	put(state, receipt({ ok: false, modelOk: false }));
	writeFileSync(join(dirname(state), "response.md"), "not the requested model");
	calls[0].finish(78);
	assert.equal(results[0].ok, false);
	assert.match(results[0].error, /unverified/);
	assert.equal(calls.length, 1);
});

test("a real subprocess can complete after its original job watcher closes", {
	skip: process.platform === "win32",
}, async (t) => {
	const { cwd, transcript } = fixture(t);
	const bin = join(cwd, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "aside"), `#!/bin/sh
test "$1" = exec || exit 2
sleep 0.05
printf '%s\\n' '${JSON.stringify({ session: { id: asideId, status: "idle" }, answer: "durable answer" })}'
`, { mode: 0o700 });
	const previousPath = process.env.PATH;
	process.env.PATH = `${bin}:${previousPath ?? ""}`;
	t.after(() => { process.env.PATH = previousPath; });
	const before = researchJobs({ interval: 10 });
	const after = researchJobs({ interval: 10 });
	t.after(() => { before.close(); after.close(); });
	before.open(transcript, () => assert.fail("the original watcher is closed"));
	const { id } = await before.submit(transcript, BROWSER_AGENT, { prompt: "check persistence" }, cwd);
	before.close();
	const delivered = [];
	after.open(transcript, (job, result) => delivered.push({ job, result }));
	await until(() => delivered.length === 1);
	assert.equal(delivered[0].job.id, id);
	assert.equal(readFileSync(delivered[0].result.response, "utf8"), "durable answer");
});

function inlineTools(t, notifyMirror) {
	const f = fixture(t);
	const tools = new Map();
	registerResearchTools({
		on() {}, registerTool: (value) => tools.set(value.name, value), sendMessage() {},
	}, f.jobHarness(notifyMirror));
	// A session without a transcript file, as in the MCP bridge.
	const ctx = { cwd: f.cwd, sessionManager: { getSessionFile: () => undefined, getEntries: () => [] } };
	return { ...f, tools, ctx };
}

test("a session with no saved transcript waits and returns the browser result", async (t) => {
	const { calls, tools, ctx } = inlineTools(t);
	const pending = tools.get(BROWSER_AGENT).execute("call", { prompt: "read the page" }, undefined, undefined, ctx);
	await until(() => calls.length === 1);
	put(calls[0].out, { session: { id: asideId, status: "idle" }, answer: "page says hello" });
	calls[0].finish();
	const result = await pending;
	assert.equal(result.isError, undefined);
	assert.match(result.content[0].text, /browser_agent completed\./);
	assert.match(result.content[0].text, /page says hello/);
	assert.equal(calls.length, 1);
});

test("a failed research run without a transcript is an error result, not a hang", async (t) => {
	const { calls, tools, ctx } = inlineTools(t);
	const pending = tools.get(BROWSER_AGENT).execute("call", { prompt: "read" }, undefined, undefined, ctx);
	await until(() => calls.length === 1);
	calls[0].finish(1);
	const result = await pending;
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /did not complete/);
});

test("cancelling a waiting browser task does not wait for mirror registration", { timeout: 2000 }, async (t) => {
	const { calls, tools, ctx } = inlineTools(t, () => new Promise(() => {}));
	const abort = new AbortController();
	const pending = tools.get(BROWSER_AGENT).execute("call", { prompt: "read" }, abort.signal, undefined, ctx);
	await until(() => calls.length === 1);
	abort.abort();
	const result = await pending;
	assert.equal(result.isError, true);
});

test("the browser tool steers models to choose a tier instead of guessing raw model IDs", () => {
	const tools = new Map();
	registerResearchTools({ on() {}, registerTool: (value) => tools.set(value.name, value), sendMessage() {} });
	const tool = tools.get(BROWSER_AGENT);
	assert.match(tool.description, /tier/);
	assert.match(JSON.stringify(tool.parameters.properties.model), /Explicit provider\/model ID override/);
});

test("gemini_task runs the one-shot runner with model and workspace and returns the answer", async (t) => {
	const { calls, tools, ctx, cwd } = inlineTools(t);
	const pending = tools.get(GEMINI_TASK).execute(
		"call-gt-1",
		{ prompt: "Summarize the diff", model: "carbon", workspace: "sub", title: "Diff Review" },
		undefined,
		undefined,
		ctx,
	);
	await until(() => calls.length === 1);
	assert.equal(calls[0].command, process.execPath);
	assert.equal(calls[0].args[0], GEMINI_TASK_RUNNER);
	assert.ok(calls[0].args.includes("--model=carbon"));
	assert.ok(calls[0].args.includes(`--workspace=${join(cwd, "sub")}`));
	assert.ok(calls[0].args.includes("--title=Diff Review"));
	put(calls[0].out, {
		ok: true,
		pairId: "rt_carbon_abc123",
		taskId: "20261130-070000-111111",
		model: "carbon",
		effortSetting: "low",
		status: "sent",
		answer: "All checks look clean.",
	});
	calls[0].finish(0);
	const result = await pending;
	assert.equal(result.isError, undefined);
	assert.match(result.content[0].text, /gemini_task completed \(pair: rt_carbon_abc123, task: 20261130-070000-111111, model: carbon, effort setting: low\)/);
	assert.match(result.content[0].text, /All checks look clean\./);
});

test("gemini_task reports needs_attention as an actionable error without hanging", async (t) => {
	const { calls, tools, ctx } = inlineTools(t);
	const pending = tools.get(GEMINI_TASK).execute(
		"call-gt-2",
		{ prompt: "Edit files", pair: "existing_pair" },
		undefined,
		undefined,
		ctx,
	);
	await until(() => calls.length === 1);
	assert.ok(calls[0].args.includes("--pair=existing_pair"));
	put(calls[0].out, {
		ok: false,
		pairId: "existing_pair",
		taskId: "20261130-070001-222222",
		status: "needs_attention",
		error: "gemini_task paused for manual confirmation in Gemini.app (pair: existing_pair, task: 20261130-070001-222222).",
	});
	calls[0].finish(1);
	const result = await pending;
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /needs_attention|manual confirmation/);
});

test("resolveHarnessRoot and importHarnessModule find harness modules in both dev checkout and packaged app layouts", async (t) => {
	// 1. Real dev checkout resolves harness/t3-integration/src/device-client.mjs.
	const devRoot = resolveHarnessRoot();
	assert.ok(devRoot, "dev checkout must resolve harness root");
	const devClient = await importHarnessModule("t3-integration/src/device-client.mjs");
	assert.equal(typeof devClient?.callPeerBridge, "function");
	assert.equal(typeof devClient?.callDeviceBridge, "function");

	// 2. Packaged app layout: <bundle>/engine/pi/rubato-features/media-tools/src -> <bundle>/harness/...
	const bundle = realpathSync(mkdtempSync(join(tmpdir(), "rubato-packaged-harness-")));
	t.after(() => rmSync(bundle, { recursive: true, force: true }));
	const packagedSrc = join(bundle, "engine", "pi", "rubato-features", "media-tools", "src");
	const packagedResearch = join(packagedSrc, "research");
	const packagedHarness = join(bundle, "harness");
	const packagedClientDir = join(packagedHarness, "t3-integration", "src");
	mkdirSync(packagedResearch, { recursive: true });
	mkdirSync(packagedClientDir, { recursive: true });
	writeFileSync(
		join(packagedClientDir, "device-client.mjs"),
		"export async function callPeerBridge() { return { ok: true, from: 'packaged' }; }\n",
	);

	assert.equal(resolveHarnessRoot(packagedSrc, {}), packagedHarness);
	assert.equal(resolveHarnessRoot(packagedResearch, {}), packagedHarness);
	const packagedClient = await importHarnessModule("t3-integration/src/device-client.mjs", { fromDir: packagedSrc, env: {} });
	assert.deepEqual(await packagedClient?.callPeerBridge(), { ok: true, from: "packaged" });
});

test("peer tools are discoverable via natural Windows/remote-session tool_search queries", (t) => {
	const { jobHarness } = fixture(t);
	const tools = new Map();
	registerResearchTools({
		on() {},
		registerTool: (value) => tools.set(value.name, value),
		rpc: { handle() {} },
		sendMessage() {},
	}, jobHarness());
	const search = new ToolSearchService();
	search.bindRuntime({
		getAllTools: () => [...tools.values()].map((tool) => ({
			...tool, sourceInfo: { path: "research/index.mjs" }, searchKeywords: tool.searchKeywords ?? [], allowLazyActivation: true,
		})),
		getActiveTools: () => [],
	});
	const launchMatches = search.search("start task on linked windows rubato machine", 5);
	assert.ok(launchMatches.slice(0, 3).some((m) => m.name === "peer_delegate" || m.name === "peer_links"), JSON.stringify(launchMatches.map((m) => m.name)));
	const checkMatches = search.search("check remote windows session thread messages", 5);
	assert.ok(checkMatches.slice(0, 3).some((m) => m.name === "peer_thread_read" || m.name === "peer_task_status"), JSON.stringify(checkMatches.map((m) => m.name)));
	const linkMatches = search.search("register project folder on windows and link work location memory", 5);
	assert.ok(linkMatches.slice(0, 3).some((m) => m.name === "peer_work_location" || m.name === "peer_projects"), JSON.stringify(linkMatches.map((m) => m.name)));
});
