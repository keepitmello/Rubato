import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { BROWSER_AGENT, EGO_BROWSER_RUNNER, CUA_WORKER_RUNNER, researchJobs, researchArtifacts } from "./src/research/jobs.mjs";
import { parsePiJsonOutput } from "./src/research/ego-browser-run.mjs";
import { saveWorkerResult, stopWorker, workerFiles, workerProgress } from "./src/research/worker-control.mjs";

const final = (text = "Verified result") => ({ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] });
const end = (...messages) => ({ type: "agent_end", messages });
const encode = (...events) => events.map((event) => JSON.stringify(event)).join("\n");
function fixture(t, program) {
	const dir = mkdtempSync(join(tmpdir(), "rubato-worker-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const cli = join(dir, "pi-fixture.mjs"), prompt = join(dir, "prompt.md");
	writeFileSync(cli, program);
	writeFileSync(prompt, "Read-only worker fixture; no network or UI.");
	return { dir, cli, prompt };
}
function run(t, runner, f) {
	// Lifecycle calls must never reach the real driver during tests.
	const env = { ...process.env, RUBATO_PI_BIN: f.cli };
	const imports = [];
	if (runner === CUA_WORKER_RUNNER) {
		env.HOME = f.dir;
		// Mock at the Node boundary: no shell scripts, PATH fallback or real daemon on Windows.
		const mock = join(f.dir, "driver.cjs");
		writeFileSync(mock, `
			const cp = require("node:child_process"), exec = cp.execFile;
			const custom = require("node:util").promisify.custom;
			const original = exec[custom];
			cp.execFile = (...args) => { throw new Error("Unexpected unmocked driver request"); };
			cp.execFile[custom] = async (file, args, opts) => {
				if (file !== "cua-driver") return original(file, args, opts);
				if (args[0] !== "call" || typeof JSON.parse(args[2]) !== "object") throw new Error("bad driver args");
				return { stdout: "{}" };
			};
			require("node:module").syncBuiltinESMExports();
			if (cp.execFile === exec) throw new Error("Driver fixture unavailable");
		`);
		imports.push("--require", mock);
	}
	if (runner === EGO_BROWSER_RUNNER) {
		// Import the real runner without calling vendor commands or touching the
		// machine's browser profile. The browser adapter is exercised separately.
		const wrapper = join(f.dir, "ego-fixture.mjs");
		writeFileSync(wrapper, `
			import { runEgoBrowserWorker } from ${JSON.stringify(new URL("./src/research/ego-browser-run.mjs", import.meta.url).href)};
			await runEgoBrowserWorker({ acquireApp: async () => ({ space: "fixture", release: async () => {} }) });
		`);
		runner = wrapper;
	}
	const child = spawn(process.execPath, [...imports, runner, "--prompt-file", f.prompt, "--model", "fixture/model", "--timeout-ms", "30000"], {
		env, stdio: ["ignore", "pipe", "pipe"],
	});
	t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
	let stdout = "", stderr = "";
	child.stdout.on("data", (data) => { stdout += data; });
	child.stderr.on("data", (data) => { stderr += data; });
	return new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code) => {
			try { resolve({ code, result: JSON.parse(stdout), stderr }); }
			catch { reject(new Error(`Worker exited ${code}: ${stderr} ${stdout}`)); }
		});
	});
}
async function until(check, running) {
	const deadline = Date.now() + 30_000;
	let exited;
	running?.then(result => { exited = result; }, error => { exited = { error: error.message }; });
	while (!check()) {
		if (exited) assert.fail("Worker exited before readiness: " + JSON.stringify(exited));
		if (Date.now() >= deadline) assert.fail("Worker fixture did not become ready in 30s");
		await sleep(25);
	}
}

test("readiness reports captured startup diagnostics instead of a polling timeout", async () => {
	await assert.rejects(until(() => false, Promise.resolve({ code: 1, stderr: "startup failure" })), /startup failure/);
});

test("only the final completed assistant message is an answer", () => {
	const commentary = { ...final("I will inspect now"), stopReason: "toolUse" };
	for (const last of [
		{ role: "assistant", content: [], stopReason: "error", errorMessage: "provider disconnected" },
		{ ...final("partial"), stopReason: "aborted" },
		{ ...final("partial"), stopReason: "length" },
		commentary,
		{ role: "toolResult", content: [{ type: "text", text: "tool output" }] },
	]) {
		const parsed = parsePiJsonOutput(encode(end(commentary, last)));
		assert.equal(parsed.answer, "");
		assert.ok(parsed.error);
	}
	assert.equal(parsePiJsonOutput(encode(end(commentary, final()))).answer, "Verified result");
	const recovered = parsePiJsonOutput(encode(
		{ type: "turn_end", message: { stopReason: "error", errorMessage: "transient" } }, end(final()),
	));
	assert.equal(recovered.error, undefined);
});

for (const runner of [EGO_BROWSER_RUNNER, CUA_WORKER_RUNNER]) {
	const skip = runner === CUA_WORKER_RUNNER && !["darwin", "win32"].includes(process.platform);
	test(`${runner.split("/").at(-1)} rejects failure even when Pi exits zero`, { skip }, async (t) => {
		const events = encode(end(final("Old commentary"), { role: "assistant", content: [], stopReason: "error", errorMessage: "fixture failure" }));
		const f = fixture(t, `console.log(${JSON.stringify(events)});`);
		const result = await run(t, runner, f);
		assert.equal(result.code, 1);
		assert.equal(result.result.ok, false);
		assert.match(result.result.error, /fixture failure/);
		assert.deepEqual(JSON.parse(readFileSync(workerFiles(f.dir).result, "utf8")), result.result);
	});
	test(`${runner.split("/").at(-1)} retains a successful final answer`, { skip }, async (t) => {
		const f = fixture(t, `console.log(${JSON.stringify(encode(end(final())))});`);
		const result = await run(t, runner, f);
		assert.equal(result.code, 0);
		assert.equal(result.result.ok, true);
		assert.equal(result.result.answer, "Verified result");
		if (runner === CUA_WORKER_RUNNER) assert.match(result.result.session, /^rubato-[a-f0-9]{32}$/);
	});
	test(`${runner.split("/").at(-1)} logs live actions and confirms a hard stop`, { skip }, async (t) => {
		const f = fixture(t, `
			process.on("SIGTERM", () => {});
			console.log(JSON.stringify({ type: "tool_execution_start", toolName: "bash", toolCallId: "one", args: { command: "fixture" } }));
			setInterval(() => {}, 1000);
		`);
		const running = run(t, runner, f);
		const files = workerFiles(f.dir);
		await until(() => existsSync(files.progress) && readFileSync(files.progress, "utf8").includes("tool_execution_start"), running);
		assert.equal(existsSync(files.result), false);
		const result = await stopWorker(f.dir);
		assert.equal(result.stopped, true);
		assert.equal(result.ok, false);
		assert.equal((await running).code, 1);
		assert.deepEqual(await stopWorker(f.dir), result);
	});
	test(`${runner.split("/").at(-1)} does not start a pre-cancelled task`, { skip }, async (t) => {
		const f = fixture(t, `throw new Error("must not execute");`);
		writeFileSync(workerFiles(f.dir).stop, "");
		const result = await run(t, runner, f);
		assert.equal(result.result.stopped, true);
		assert.doesNotMatch(result.stderr, /must not execute/);
	});
}

test("stop also terminates a detached tool process before acknowledging", { skip: process.platform === "win32" }, async (t) => {
	const f = fixture(t, `
		import { spawn } from "node:child_process";
		import { writeFileSync } from "node:fs";
		const child = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
		writeFileSync(new URL("./tool.pid", import.meta.url), String(child.pid));
		child.unref();
		process.on("SIGTERM", () => {});
		setInterval(() => {}, 1000);
	`);
	const running = run(t, EGO_BROWSER_RUNNER, f);
	const pidFile = join(f.dir, "tool.pid");
	await until(() => existsSync(pidFile), running);
	const pid = Number(readFileSync(pidFile, "utf8"));
	t.after(() => { try { process.kill(-pid, "SIGKILL"); } catch {} });
	await stopWorker(f.dir);
	await running;
	await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
});

test("progress handles split UTF-8 and omits private thinking and images", (t) => {
	const f = fixture(t, "");
	const record = workerProgress(f.dir);
	const bytes = Buffer.from(encode(
		{ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "PRIVATE_THINKING" } },
		{ type: "tool_execution_end", toolName: "read", toolCallId: "one", result: { content: [{ type: "text", text: "화면 확인" }, { type: "image", data: "PRIVATE_IMAGE" }] } },
		end(final("PRIVATE_FINAL_HISTORY")),
	) + "\n");
	for (const byte of bytes) record(Buffer.from([byte]));
	const log = readFileSync(workerFiles(f.dir).progress, "utf8");
	assert.match(log, /화면 확인/);
	assert.doesNotMatch(log, /PRIVATE_/);
});

test("stop without a receipt fails closed", async (t) => {
	const f = fixture(t, "");
	await assert.rejects(stopWorker(f.dir, { timeoutMs: 20 }), /stop is not confirmed/);
	assert.equal(existsSync(workerFiles(f.dir).stop), true);
});

test("a saved job returns a progress path and stops only its own worker", async (t) => {
	const f = fixture(t, "");
	const config = join(f.dir, "browser.json");
	writeFileSync(config, JSON.stringify({ backend: "ego" }));
	const previous = process.env.RUBATO_BROWSER_AGENT_CONFIG;
	process.env.RUBATO_BROWSER_AGENT_CONFIG = config;
	t.after(() => {
		if (previous === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
		else process.env.RUBATO_BROWSER_AGENT_CONFIG = previous;
	});
	let started;
	const jobs = researchJobs({
		workerOptions: { platform: "darwin", installed: { ego: true, aside: true } },
		start(_command, args) { started = dirname(args[args.indexOf("--prompt-file") + 1]); return 100; },
		isAlive: () => true, notifyMirror: async () => {},
	});
	t.after(() => jobs.close());
	const transcript = join(f.dir, "session.jsonl");
	jobs.open(transcript, () => {});
	const job = await jobs.submit(transcript, BROWSER_AGENT, { prompt: "Inspect" }, f.dir);
	assert.equal(job.progress, workerFiles(started).progress);
	assert.equal(existsSync(job.progress), true);
	await assert.rejects(jobs.stop("../other"), /valid worker/);
	await assert.rejects(jobs.stop("other-worker"), /belongs to this conversation/);
	saveWorkerResult(started, { ok: false, stopped: true });
	assert.equal((await jobs.stop(job.id)).status, "stopped");
	assert.ok(started.startsWith(researchArtifacts(transcript)));
});
