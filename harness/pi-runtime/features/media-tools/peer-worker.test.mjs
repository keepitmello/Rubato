import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createPeerWorker } from "../../../t3-integration/src/peer-worker.mjs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { MAX_INPUT_BYTES, MAX_INPUT_FILES } from "./src/research/worker-inputs.mjs";
import { COMPUTER_USE, DEEP_RESEARCH, GEMINI_TASK, CUA_WORKER_RUNNER, GEMINI_TASK_RUNNER, DEEP_RESEARCH_RUNNER } from "./src/research/jobs.mjs";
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
	const workerOptions = { platform, env: { HOME: root, PATH: "" } };
	const calls = [], launches = [], messages = [], tools = new Map(), hooks = {};
	const host = createPeerWorker({
		probe: () => backend === "missing" ? {} : { browser_agent: backend, computer_use: "cua", deep_research: backend, gemini_task: "gemini" },
		createJobs(options) {
			const jobs = researchJobs({ ...options, workerOptions: { platform: "darwin" }, interval: 5, notifyMirror: null, isAlive: () => true,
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
	const jobs = researchJobs({ workerOptions, interval: 5, relay, notifyMirror: null,
		start(command) { launches.push({ command }); return 123; }, isAlive: () => true });
	t.after(() => jobs.close());
	const ctx = { cwd: root, sessionManager: { getSessionFile: () => join(root, "thread.jsonl"), getEntries: () => [] } };
	registerResearchTools({ registerTool: tool => tools.set(tool.name, tool), on: (name, fn) => { hooks[name] = fn; },
		sendMessage: (message, options) => messages.push({ ...message, options }) }, jobs, { platform });
	const open = () => hooks.session_start({}, ctx);
	open();
	const execute = (params = {}, name = BROWSER_AGENT) => tools.get(name).execute(randomUUID(), name === BROWSER_AGENT
		? { prompt: "Read docs", model: "anthropic/test", ...params } : params, undefined, undefined, ctx);
	return { root, calls, launches, messages, execute, open, workerOptions, host, tools };
}

for (const platform of ["darwin", "win32"]) test(`${platform} keeps the direct local browser path`, async t => {
	const f = fixture(t, "ego", platform);
	f.workerOptions.env.PATH = f.root;
	for (const cli of ["ego-browser", "cua-driver", "gemini-task-bridge"]) writeFileSync(join(f.root, platform === "win32" ? cli + ".exe" : cli), "", { mode: 0o700 });
	const job = await f.execute();
	assert.equal(job.details.status, "running");
	await f.execute({ prompt: "test", model: "anthropic/test" }, COMPUTER_USE);
	await f.execute({ question: "review" }, DEEP_RESEARCH);
	if (platform === "darwin") await f.execute({ prompt: "edit", workspace: f.root }, GEMINI_TASK);
	assert.equal(f.launches.length, platform === "darwin" ? 4 : 3);
	assert.deepEqual(f.calls, []);
});

for (const backend of ["aside", "ego"]) test(`headless Linux runs ${backend} on a peer, reopens and delivers one local result`, async t => {
	const f = fixture(t, backend);
	const job = await f.execute();
	assert.equal(job.details.status, "running", job.content[0].text);
	assert.doesNotMatch(job.content[0].text, /routing|peer|relay/i);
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
	f.workerOptions.installed = { ego: true };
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

for (const backend of ["aside", "ego"]) test(`missing local tool and ${WORKER_STOP} require the ${backend} peer receipt`, async t => {
	const f = fixture(t, backend, "darwin");

	const job = await f.execute();
	assert.equal(f.calls[0].action, "discover");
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

test("no eligible peer and remote host injection fail before any worker launches", async t => {
	const f = fixture(t, "missing");
	assert.equal((await f.execute()).details.status, "running");
	await until(() => f.messages.length === 1);
	assert.match(f.messages[0].content, /requires ego-browser or Aside/);
	await assert.rejects(f.host(f.root, "link", { action: "status", id: "../other" }), /Invalid/);
	assert.equal((await f.execute({ host: "https://other" })).isError, true);
	assert.deepEqual(f.launches, []);
});

test("a job ID is available during discovery and stopping it never sends the task", async t => {
	const root = mkdtempSync(join(tmpdir(), "relay-pending-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "thread.jsonl");
	const actions = [];
	const jobs = researchJobs({ workerOptions: { platform: "linux", env: { HOME: root, PATH: "" } },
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

test("Linux exposes desktop control directly and reuses the same host session for continuation and cancellation", async t => {
	const f = fixture(t, "ego");
	assert.equal(f.tools.get(COMPUTER_USE).exposure, "direct");
	const params = { prompt: "verify", model: "anthropic/test" };
	const job = await f.execute(params, COMPUTER_USE);
	await until(() => f.launches.length === 1);
	const first = f.launches[0];
	assert.equal(first.args[0], CUA_WORKER_RUNNER);
	saveWorkerResult(first.dir, { backend: "cua", model: params.model, answer: "verified", ok: true, shutdownConfirmed: true });
	writeFileSync(workerFiles(first.dir).session, '{"type":"session","id":"session"}\n{"type":"message","message":{"role":"assistant","content":["answer"]}}\n');
	first.done({ code: 0 });
	await until(() => f.messages.length === 1);
	assert.equal(f.messages[0].details.id, job.details.id);
	assert.match(f.messages[0].content, /verified/);
	const next = await f.execute({ ...params, continue_id: job.details.id }, COMPUTER_USE);
	await until(() => f.launches.length === 2);
	const second = f.launches[1];
	assert.ok(second.args.some(arg => arg.startsWith("--session-file=")));
	const stopping = f.execute({ id: next.details.id }, WORKER_STOP);
	await until(() => existsSync(workerFiles(second.dir).stop));
	saveWorkerResult(second.dir, { backend: "cua", ok: false, stopped: true, shutdownConfirmed: true });
	second.done({ code: 1 });
	assert.equal((await stopping).details.shutdownConfirmed, true);
	await until(() => f.messages.length === 2);
	assert.equal(f.messages[1].details.stopped, true);
});

test("research packs evidence under the host job, cleans staging and returns a local report and conversation", async t => {
	const f = fixture(t, "aside");
	const thread = "https://chatgpt.com/c/12345678-abcd";
	const question = "Check the evidence";
	const source = join(f.root, "sensitive name.txt");
	writeFileSync(source, "document");
	writeFileSync(join(f.root, "packet.md"), "additional context");
	const job = await f.execute({ question, files: [source], packet: "packet.md", follow_up: thread, quality: "xhigh" }, DEEP_RESEARCH);
	await until(() => f.launches.length === 1);
	const { args, dir, done } = f.launches[0];
	assert.equal(args[0], DEEP_RESEARCH_RUNNER);
	assert.ok(args.includes(`--thread=${thread}`));
	assert.match(readFileSync(join(dir, "packet.md"), "utf8"), /Check the evidence[^]*additional context/);
	assert.equal(existsSync(join(dir, "inputs")), false);
	assert.equal(execFileSync("unzip", ["-p", join(dir, "evidence.zip")], { encoding: "utf8" }), "document");
	assert.ok(!JSON.stringify(f.calls).includes(source));
	writeFileSync(join(dir, "response.md"), "report");
	writeFileSync(join(dir, "result.json"), JSON.stringify({ id: "outpost1234", ok: true, quality: "xhigh", modelOk: true, conversationUrl: thread }));
	done({ code: 0 });
	await until(() => f.messages.length === 1);
	const [message] = f.messages;
	assert.equal(message.customType, RESEARCH_COMPLETION);
	assert.equal(message.details.id, job.details.id);
	assert.equal(readFileSync(message.details.response, "utf8"), "report");
	assert.equal(JSON.parse(readFileSync(message.details.receipt)).conversationUrl, thread);
	assert.ok(message.content.includes(thread));
});

test("file inputs reject traversal, malformed data, count and byte overflow and URL overrides before launch", async t => {
	const f = fixture(t, "aside");
	const scope = randomUUID();
	const submit = params => f.host(f.root, "link", { action: "start", scope, backend: "aside", name: DEEP_RESEARCH, params: { question: "review", ...params } });
	for (const attachments of [["/etc/passwd"], [{ name: "../x", data: "" }], [{ name: "C:\\host", data: "" }],
		[{ name: "x", data: "!" }], Array(MAX_INPUT_FILES + 1).fill({ name: "x", data: "" }),
		[{ name: "x", data: Buffer.alloc(MAX_INPUT_BYTES + 1).toString("base64") }]]) {
		await assert.rejects(submit({ attachments }), /Invalid worker attachment|Too many/);
	}
	await assert.rejects(submit({ thread: "https://untrusted/c/12345678" }), /Invalid worker argument/);
	await assert.rejects(submit({ packet: "/etc/passwd" }), /Invalid worker attachment/);
	writeFileSync(join(f.root, "huge"), Buffer.alloc(MAX_INPUT_BYTES + 1));
	for (const source of ["huge", "../other"]) assert.equal((await f.execute({ question: "q", attachments: [source] }, DEEP_RESEARCH)).isError, true);
	assert.deepEqual(f.launches, []);
});

test("Gemini accepts prompt-only tasks with model, title and timeout, never a caller workspace", async t => {
	const f = fixture(t, "ego");
	const params = { prompt: "verify", title: "Review", model: "carbon", timeout: 300 };
	const error = await f.execute({ ...params, workspace: "/linux" }, GEMINI_TASK);
	assert.match(error.content[0].text, /cannot edit this local folder/);
	assert.deepEqual(f.calls, []);
	const job = await f.execute(params, GEMINI_TASK);
	await until(() => f.launches.length === 1);
	const { args, dir, out, done } = f.launches[0];
	assert.equal(args[0], GEMINI_TASK_RUNNER);
	for (const flag of ["--model=carbon", "--title=Review", "--timeout=300"]) assert.ok(args.includes(flag));
	assert.equal(readFileSync(join(dir, "prompt.md"), "utf8"), params.prompt);
	writeFileSync(out, JSON.stringify({ ok: true, answer: "complete", pairId: "pair1", taskId: "task1" }));
	done({ code: 0 });
	await until(() => f.messages.length === 1);
	assert.equal(f.messages[0].details.id, job.details.id);
	assert.match(f.messages[0].content, /pair1.*task1/);
});

for (const [name, expected] of [[COMPUTER_USE, /cua-driver/], [GEMINI_TASK, /gemini-task-bridge/]]) {
	test(`${name} reports the missing executable without launching`, async t => {
		const f = fixture(t, "missing");
		await f.execute({ prompt: "task" }, name);
		await until(() => f.messages.length === 1);
		assert.match(f.messages[0].content, expected);
		assert.deepEqual(f.launches, []);
	});
}
