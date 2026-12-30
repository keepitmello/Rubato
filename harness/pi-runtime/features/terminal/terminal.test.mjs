import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { stagePiRuntime } from "../../stage-runtime.mjs";
import { loadPiFeatures } from "../../feature-catalog.mjs";
import { files } from "./patches.mjs";
import { TERMINAL_AWAITED_WAKES_REQUEST, UNBOUNDED_BACKGROUND_HOLD_MS } from "./src/pending-work.ts";
import { INTERMEDIATE_WAKE_LIMIT } from "./src/wake-budget.ts";

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function textOf(result) {
	return result.content
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

function sourceFiles(directory) {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? sourceFiles(path) : /\.[cm]?[jt]s$/.test(entry.name) ? [path] : [];
	});
}

async function waitForToolOutput(executeTool, bashId, pattern, timeoutMs = 5_000) {
	const deadline = Date.now() + timeoutMs;
	let last = "";
	while (Date.now() < deadline) {
		const result = await executeTool("bash_output", { bash_id: bashId });
		last = textOf(result);
		if (pattern.test(last)) return last;
		await delay(25);
	}
	assert.fail(`terminal output did not match ${pattern}; last=${JSON.stringify(last)}`);
}

async function waitForScreenOutput(executeTool, bashId, pattern, timeoutMs = 5_000) {
	const deadline = Date.now() + timeoutMs;
	let last = "";
	while (Date.now() < deadline) {
		const result = await executeTool("bash_output", { bash_id: bashId, view: "screen" });
		last = textOf(result);
		if (pattern.test(last)) return last;
		await delay(25);
	}
	assert.fail(`terminal screen did not match ${pattern}; last=${JSON.stringify(last)}`);
}

function isProcessAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if (error?.code === "ESRCH") return false;
		throw error;
	}
}

async function waitForProcessExit(pid, timeoutMs = 5_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!isProcessAlive(pid)) return;
		await delay(20);
	}
	assert.fail(`terminal-owned process ${pid} did not exit`);
}

test("terminal source closure is runtime-owned and has no dependency on the Senpi application package", async () => {
	assert.equal(files.every((entry) => entry.target === "runtime"), true);
	assert.equal(
		files.some((entry) => entry.path.endsWith("native/prebuilds/win32-x64/senpi_pty.win32-x64.node")),
		true,
	);
	for (const sourceFile of sourceFiles(fileURLToPath(new URL("./src", import.meta.url)))) {
		const source = readFileSync(sourceFile, "utf8");
		assert.doesNotMatch(source, /["']@code-yeongyu\/senpi["']/, `Senpi app import in ${sourceFile}`);
		assert.doesNotMatch(source, /(?:^|["'])\.\.(?:\/\.\.)+\//m, `feature-boundary escape in ${sourceFile}`);
	}
	const module = await import("./src/index.ts");
	assert.equal(typeof module.default, "function");
});

test("staged stock SDK binds terminal tools and preserves a native PTY session across reload", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-stage-"));
	let session;
	let interactivePid;
	let monitorPid;
	let killPid;
	t.after(async () => {
		if (session) {
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" }).catch(() => undefined);
			session.dispose();
		}
		for (const pid of [interactivePid, monitorPid, killPid]) {
			if (!Number.isSafeInteger(pid) || pid <= 1 || !isProcessAlive(pid)) continue;
			try {
				process.kill(pid, "SIGKILL");
			} catch (error) {
				if (error?.code !== "ESRCH") throw error;
			}
			await waitForProcessExit(pid);
		}
		rmSync(scratch, { recursive: true, force: true });
	});

	const outputRoot = join(scratch, "engine");
	const staged = await stagePiRuntime({
		sourceRoot: runtimeRoot,
		outputRoot,
		features: await loadPiFeatures(["terminal"]),
	});
	const terminalFiles = staged.receipt.addedFiles.filter((entry) => entry.feature === "terminal");
	assert.equal(terminalFiles.length, files.length);
	assert.equal(terminalFiles.every((entry) => entry.path.startsWith("rubato-features/terminal/")), true);
	assert.equal(
		terminalFiles.some((entry) => entry.path.endsWith("native/prebuilds/win32-x64/senpi_pty.win32-x64.node")),
		true,
	);

	const stagedEntry = join(outputRoot, "rubato-features/terminal/src/index.ts");
	const terminal = await import(pathToFileURL(stagedEntry).href);
	const ptyManifest = findPackageJSON("@code-yeongyu/senpi-pty", pathToFileURL(stagedEntry));
	assert.equal(JSON.parse(readFileSync(ptyManifest, "utf8")).version, "2026.9.4-3");

	const sdk = await import(pathToFileURL(staged.runtime.sdkEntry).href);
	const cwd = join(scratch, "project");
	const agentDir = join(scratch, "agent");
	mkdirSync(cwd, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	let extensionApi;
	const terminalSettings = sdk.SettingsManager.inMemory({
		terminal: {
			defaultCols: 80,
			defaultRows: 24,
			scrollback: 100,
			maxSessions: 4,
			notify: "off",
		},
	});
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager: sdk.SettingsManager.inMemory(),
		extensionFactories: [
			{
				name: "rubato-terminal",
				factory: (pi) => {
					extensionApi = pi;
					terminal.default(pi, {
						createSettingsManager: () => terminalSettings,
						getShellEnv: () => ({
							PATH: process.env.PATH,
							HOME: scratch,
							LANG: "C.UTF-8",
							TERM: "xterm-256color",
						}),
					});
				},
			},
		],
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	({ session } = await sdk.createAgentSession({
		cwd,
		agentDir,
		settingsManager: sdk.SettingsManager.inMemory(),
		resourceLoader,
		sessionManager: sdk.SessionManager.inMemory(cwd),
	}));
	const extensionErrors = [];
	await session.bindExtensions({ onError: (error) => extensionErrors.push(error) });
	assert.deepEqual(extensionErrors, []);
	// Exercise the installed SDK intercept, not just the standalone gate. Stub
	// only the last hop which would otherwise start a paid provider request.
	const prompts = [];
	const originalPrompt = session.agent.prompt;
	session.agent.prompt = async messages => { prompts.push(messages.filter(message => message.role === "custom").map(message => message.content)); };
	try {
		const report = key => session.sendCustomMessage({
			customType: "senpi-terminal:notification", content: key, display: false,
			details: { backgroundNoticeKey: key },
		}, { triggerTurn: true });
		const ready = Promise.all([report("a"), report("b"), report("b"), report("c")]);
		extensionApi.events.emit("rubato.background.consumed", { key: "a" });
		await ready;
		assert.deepEqual(prompts, [["b", "c"]]);
		extensionApi.events.emit("rubato.background.started", { key: "old" });
		await session.abort();
		await Promise.all([report("old"), report("new")]);
		assert.deepEqual(prompts, [["b", "c"], ["new"]]);
		// Hold the actual SDK's input handler across the idle microtask. A
		// handled input must release the gate even without starting a model.
		const input = Promise.withResolvers();
		const originalInput = session._runInputHandlers;
		session._runInputHandlers = () => input.promise;
		const wake = report("during-input");
		const human = session.prompt("human");
		await Promise.resolve();
		assert.equal(prompts.length, 2);
		input.resolve(undefined);
		await Promise.all([human, wake]);
		session._runInputHandlers = originalInput;
		assert.deepEqual(prompts.at(-1), ["during-input"]);

		const notice = key => ({ customType: "senpi-terminal:notification", content: key, details: { backgroundNoticeKey: key } });
		const consumed = key => extensionApi.events.emit("rubato.background.consumed", { key });
		session._isAgentRunActive = true;
		for (const key of ["read", "stop"]) {
			await session.sendCustomMessage(notice(key), { triggerTurn: false });
			await session.sendCustomMessage(notice(key), { deliverAs: "nextTurn" });
		}
		consumed("read");
		await session.sendCustomMessage(notice("read"), { deliverAs: "nextTurn" });
		await session.sendCustomMessage(notice("read"));
		assert.equal(session.agent.hasQueuedMessages(), false);
		for (const list of [session._pendingCustomMessages, session._pendingNextTurnMessages]) {
			assert.deepEqual(list.map(m => m.content), ["stop"]);
		}
		await session.sendCustomMessage(notice("retry"));
		session._isAgentRunActive = false;
		await session.abort();
		assert.deepEqual(session._pendingCustomMessages, []);
		assert.deepEqual(session._pendingNextTurnMessages, []);
		assert.equal(session.agent.hasQueuedMessages(), false);
		await report("retry");
		assert.deepEqual(prompts.at(-1), ["retry"]);
	} finally {
		session.agent.prompt = originalPrompt;
	}
	for (const name of ["bash", "bash_input", "bash_output", "bash_resize", "kill_bash", "monitor"]) {
		assert.equal(typeof session.getToolDefinition(name)?.execute, "function", `${name} definition`);
		assert.equal(session.getActiveToolNames().includes(name), true, `${name} active`);
	}

	const background = await extensionApi.executeTool("bash", {
		command: "bash --noprofile --norc",
		run_in_background: true,
		description: "reload persistence probe",
	});
	const bashId = background.details?.bash_id;
	assert.match(bashId, /^bash_\d+$/);
	await extensionApi.executeTool("bash_input", {
		bash_id: bashId,
		input: "RUBATO_TERM_VALUE=41; printf '__REGISTER__:%s:%s\\n' \"$$\" \"$RUBATO_TERM_VALUE\"",
	});
	const beforeReload = await waitForToolOutput(extensionApi.executeTool.bind(extensionApi), bashId, /__REGISTER__:(\d+):41/);
	interactivePid = Number(/__REGISTER__:(\d+):41/.exec(beforeReload)[1]);
	assert.equal(isProcessAlive(interactivePid), true);

	const priorApi = extensionApi;
	await session.reload();
	assert.notEqual(extensionApi, priorApi);
	await extensionApi.executeTool("bash_input", {
		bash_id: bashId,
		input: "printf '__RELOAD__:%s\\n' \"$((RUBATO_TERM_VALUE + 1))\"",
	});
	await waitForToolOutput(extensionApi.executeTool.bind(extensionApi), bashId, /__RELOAD__:42/);
	const resized = await extensionApi.executeTool("bash_resize", { bash_id: bashId, cols: 100, rows: 31 });
	assert.match(textOf(resized), /100x31/);
	await extensionApi.executeTool("bash_input", {
		bash_id: bashId,
		input: "printf '__SCREEN__:%sx%s\\n' \"$COLUMNS\" \"$LINES\"",
	});
	await waitForScreenOutput(extensionApi.executeTool.bind(extensionApi), bashId, /__SCREEN__:100x31/);
	await extensionApi.executeTool("bash_input", { bash_id: bashId, input: "exit" });
	await waitForProcessExit(interactivePid);

	const monitored = await extensionApi.executeTool("monitor", {
		description: "one-shot monitor probe",
		command: "printf '__MONITOR__:%s\\n' \"$$\"; sleep 0.05",
		filter: "^__MONITOR__:",
		timeout_ms: 2_000,
	});
	assert.match(monitored.details?.monitor_id ?? "", /^mon_[0-9A-Z]{16}$/);
	const monitorBashId = monitored.details?.bash_id;
	assert.match(monitorBashId, /^bash_\d+$/);
	const monitorText = await waitForToolOutput(
		extensionApi.executeTool.bind(extensionApi),
		monitorBashId,
		/__MONITOR__:(\d+)/,
	);
	monitorPid = Number(/__MONITOR__:(\d+)/.exec(monitorText)[1]);
	await waitForProcessExit(monitorPid);

	const killable = await extensionApi.executeTool("bash", {
		command: "printf '__KILL__:%s\\n' \"$$\"; exec sleep 60",
		run_in_background: true,
		description: "single process-group stop probe",
	});
	const killId = killable.details?.bash_id;
	assert.match(killId, /^bash_\d+$/);
	const initialKillText = textOf(killable);
	const killText = /__KILL__:(\d+)/.test(initialKillText)
		? initialKillText
		: `${initialKillText}\n${await waitForToolOutput(extensionApi.executeTool.bind(extensionApi), killId, /__KILL__:(\d+)/)}`;
	killPid = Number(/__KILL__:(\d+)/.exec(killText)[1]);
	assert.equal(isProcessAlive(killPid), true);
	const killed = await extensionApi.executeTool("kill_bash", { bash_id: killId });
	assert.match(textOf(killed), /Killed/);
	await waitForProcessExit(killPid);

	await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" });
	session.dispose();
	session = undefined;
});

test("a one-shot json run is woken by a background completion and holds only while it is pending", async (t) => {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-oneshot-"));
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	let active = [];
	const pi = {
		registerTool() {},
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: { emit() {} },
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => active,
		setActiveTools: (tools) => {
			active = tools;
		},
	};
	const tools = new Map();
	pi.registerTool = (tool) => tools.set(tool.name, tool);
	registerTerminal(pi, {
		createSettingsManager: () => SettingsManager.inMemory({ terminal: { notify: "wake" } }),
		getShellEnv: () => ({ PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", TERM: "xterm-256color" }),
	});
	const ctx = {
		mode: "json",
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
	};
	t.after(async () => {
		await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		rmSync(scratch, { recursive: true, force: true });
	});
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	const pending = () => rpc.get("rubato.terminal.pending-work")();
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 0, runningBackgrounds: 0 });

	const started = await tools.get("bash").execute("call-1", {
		command: "printf 'waiting\\n'; read -t 1 _ || true; printf 'RESULT-X 7\\n'",
		run_in_background: true,
	});
	assert.match(started.details?.bash_id ?? "", /^bash_\d+$/);
	assert.deepEqual(pending(), { active: 1, undelivered: 0, watching: 0, runningBackgrounds: 1 }, "a running background session holds the run");
	const deadline = Date.now() + 5_000;
	while (sent.length === 0 && Date.now() < deadline) await delay(25);
	assert.equal(sent.length, 1, "the completion reaches the agent in json mode");
	assert.match(sent[0].message.content, /RESULT-X 7/);
	assert.equal(sent[0].options.triggerTurn, true);
	assert.deepEqual(pending(), { active: 0, undelivered: 1, watching: 0, runningBackgrounds: 0 }, "exited completion stays undelivered until message_start");
	await handlers.get("message_start")?.({ type: "message_start", message: { role: "custom", ...sent[0].message } }, ctx);
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 0, runningBackgrounds: 0 });
});

test("a session the agent stops with kill_bash sends no completion notice", async (t) => {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-kill-"));
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	const tools = new Map();
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: { emit() {} },
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => [],
		setActiveTools() {},
	};
	registerTerminal(pi, {
		createSettingsManager: () => SettingsManager.inMemory({ terminal: { notify: "wake" } }),
		getShellEnv: () => ({ PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", TERM: "xterm-256color" }),
	});
	const ctx = {
		mode: "json",
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
	};
	t.after(async () => {
		await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		rmSync(scratch, { recursive: true, force: true });
	});
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	const pending = () => rpc.get("rubato.terminal.pending-work")();

	const started = await tools.get("bash").execute("call-1", { command: "exec sleep 30", run_in_background: true });
	const id = started.details?.bash_id;
	assert.deepEqual(pending(), { active: 1, undelivered: 0, watching: 0, runningBackgrounds: 1 });
	await tools.get("kill_bash").execute("call-2", { bash_id: id });
	const deadline = Date.now() + 2_000;
	while (pending().active > 0 && Date.now() < deadline) await delay(25);
	await delay(100);
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 0, runningBackgrounds: 0 }, "the stopped session no longer holds the run");
	assert.equal(sent.length, 0, "the agent already knows it stopped the session");
});

test("a wait (bash sleep or monitor) set while a background session runs ends without a wake once that session reports", async (t) => {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-overtaken-"));
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	const tools = new Map();
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: { emit() {} },
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => [],
		setActiveTools() {},
	};
	registerTerminal(pi, {
		createSettingsManager: () => SettingsManager.inMemory({ terminal: { notify: "wake" } }),
		getShellEnv: () => ({ PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", TERM: "xterm-256color" }),
	});
	const ctx = {
		mode: "json",
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
	};
	const priorWindow = process.env.PI_BASH_FOREGROUND_SECONDS;
	process.env.PI_BASH_FOREGROUND_SECONDS = "0.3";
	t.after(async () => {
		if (priorWindow === undefined) delete process.env.PI_BASH_FOREGROUND_SECONDS;
		else process.env.PI_BASH_FOREGROUND_SECONDS = priorWindow;
		await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		rmSync(scratch, { recursive: true, force: true });
	});
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	const pending = () => rpc.get("rubato.terminal.pending-work")();
	const flag = (name) => join(scratch, name);
	const waitForNotice = async (pattern) => {
		const deadline = Date.now() + 10_000;
		while (Date.now() < deadline) {
			const found = sent.find((entry) => pattern.test(entry.message.content));
			if (found) return found;
			await delay(25);
		}
		assert.fail(`no notice matched ${pattern}`);
	};

	const tests = await tools.get("bash").execute("call-1", {
		command: `while [ ! -f ${flag("tests")} ]; do sleep 0.1; done; echo TESTS-DONE`,
		run_in_background: true,
	});
	const testsId = tests.details?.bash_id;
	const wait = await tools.get("bash").execute("call-2", {
		command: `while [ ! -f ${flag("wait")} ]; do sleep 2; done; echo WAIT-DONE`,
	});
	assert.equal(wait.details?.sleep_wait, true);
	assert.match(textOf(wait), new RegExp(`while ${testsId} still running`));

	writeFileSync(flag("tests"), "");
	const testsNotice = await waitForNotice(/TESTS-DONE/);
	assert.equal(testsNotice.options.triggerTurn, true, "the session the agent waited on wakes it");
	await handlers.get("message_start")?.({ type: "message_start", message: { role: "custom", ...testsNotice.message } }, ctx);
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 0, runningBackgrounds: 0 }, "the overtaken wait no longer holds the run");
	writeFileSync(flag("wait"), "");
	const waitNotice = await waitForNotice(/WAIT-DONE/);
	assert.equal(waitNotice.options.triggerTurn, false, "the wait is recorded without a second wake");

	const alone = await tools.get("bash").execute("call-3", {
		command: `while [ ! -f ${flag("alone")} ]; do sleep 2; done; echo ALONE-DONE`,
	});
	assert.doesNotMatch(textOf(alone), /still running/);
	writeFileSync(flag("alone"), "");
	const aloneNotice = await waitForNotice(/ALONE-DONE/);
	assert.equal(aloneNotice.options.triggerTurn, true, "a wait with nothing else running still wakes the agent");
	await handlers.get("message_start")?.({ type: "message_start", message: { role: "custom", ...aloneNotice.message } }, ctx);

	const build = await tools.get("bash").execute("call-4", {
		command: `while [ ! -f ${flag("build")} ]; do sleep 0.1; done; echo BUILD-DONE`,
		run_in_background: true,
	});
	const buildId = build.details?.bash_id;
	const watch = await tools.get("monitor").execute("call-5", {
		description: "wait for the build",
		command: `while [ ! -f ${flag("watch")} ]; do sleep 2; done; echo WATCH-DONE`,
	});
	assert.match(textOf(watch), new RegExp(`while ${buildId} still running`));
	writeFileSync(flag("build"), "");
	const buildNotice = await waitForNotice(/BUILD-DONE/);
	assert.equal(buildNotice.options.triggerTurn, true);
	await handlers.get("message_start")?.({ type: "message_start", message: { role: "custom", ...buildNotice.message } }, ctx);
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 0, runningBackgrounds: 0 }, "the overtaken watch no longer holds the run");
	writeFileSync(flag("watch"), "");
	await waitForNotice(/wait for the build\): [\s\S]*watcher/);
	const watchNotices = sent.filter((entry) => /wait for the build/.test(entry.message.content));
	assert.ok(watchNotices.length > 0);
	for (const notice of watchNotices) {
		assert.equal(notice.options.triggerTurn, false, "neither the watch's line nor its end wakes the agent again");
	}

	await tools.get("monitor").execute("call-6", {
		description: "lonely watch",
		command: `while [ ! -f ${flag("lonely")} ]; do sleep 2; done; echo LONELY-DONE`,
	});
	writeFileSync(flag("lonely"), "");
	const lonely = await waitForNotice(/lonely watch/);
	assert.equal(lonely.options.triggerTurn, true, "a watch with nothing else running still wakes the agent");
});

test("an exited background completion keeps pending-work undelivered and awaited wakes populated until message_start, consumption, or abort", async (t) => {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const { TERMINAL_AWAITED_WAKES_REQUEST } = await import("./src/pending-work.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-pending-delivery-"));
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	const tools = new Map();
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: { emit() {} },
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => ["bash", "bash_output"],
		setActiveTools() {},
	};
	registerTerminal(pi, {
		createSettingsManager: () => SettingsManager.inMemory({ terminal: { notify: "wake" } }),
	});
	const ctx = {
		mode: "interactive",
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
	};
	t.after(async () => {
		await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		rmSync(scratch, { recursive: true, force: true });
	});
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	const pending = () => rpc.get("rubato.terminal.pending-work")();
	const awaited = () => rpc.get(TERMINAL_AWAITED_WAKES_REQUEST)();

	const waitForNotice = async (pattern) => {
		const deadline = Date.now() + 5_000;
		while (Date.now() < deadline) {
			const found = sent.find((entry) => pattern.test(entry.message.content));
			if (found) return found;
			await delay(25);
		}
		assert.fail(`no notice matched ${pattern}`);
	};

	// 1. Cleared by message_start.
	const first = await tools.get("bash").execute("call-1", {
		command: "sleep 0.6; printf 'FIRST-DONE\\n'",
		description: "first probe",
		run_in_background: true,
	});
	const firstNotice = await waitForNotice(/FIRST-DONE/);
	assert.equal(pending().undelivered, 1);
	assert.deepEqual(awaited().items, [{ id: first.details.bash_id, description: "first probe" }]);
	await handlers.get("message_start")?.({ type: "message_start", message: { role: "custom", ...firstNotice.message } }, ctx);
	assert.equal(pending().undelivered, 0);
	assert.deepEqual(awaited().items, []);

	// 2. Cleared by bash_output consumption.
	const second = await tools.get("bash").execute("call-2", {
		command: "sleep 0.6; printf 'SECOND-DONE\\n'",
		description: "second probe",
		run_in_background: true,
	});
	await waitForNotice(/SECOND-DONE/);
	assert.equal(pending().undelivered, 1);
	await tools.get("bash_output").execute("call-2b", { bash_id: second.details.bash_id });
	assert.equal(pending().undelivered, 0);
	assert.deepEqual(awaited().items, []);

	// 3. Cleared by session_abort.
	await tools.get("bash").execute("call-3", {
		command: "sleep 0.6; printf 'THIRD-DONE\\n'",
		description: "third probe",
		run_in_background: true,
	});
	await waitForNotice(/THIRD-DONE/);
	assert.equal(pending().undelivered, 1);
	await handlers.get("session_abort")?.({}, ctx);
	assert.equal(pending().undelivered, 0);
	assert.deepEqual(awaited().items, []);
});

test("a monitor the agent stops with kill_bash sends no watcher-killed event", async (t) => {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-kill-monitor-"));
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	const tools = new Map();
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: { emit() {} },
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => [],
		setActiveTools() {},
	};
	registerTerminal(pi, {
		createSettingsManager: () =>
			SettingsManager.inMemory({ terminal: { notify: "wake", monitorCoalesceWindowMs: 20 } }),
		getShellEnv: () => ({ PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", TERM: "xterm-256color" }),
	});
	const ctx = {
		mode: "json",
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
	};
	t.after(async () => {
		await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		rmSync(scratch, { recursive: true, force: true });
	});
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	const pending = () => rpc.get("rubato.terminal.pending-work")();
	const waitForIdle = async () => {
		const deadline = Date.now() + 2_000;
		while (pending().active > 0 && Date.now() < deadline) await delay(25);
		await delay(200);
	};

	// Control: a watch that ends by itself still reports, so silence below means suppression.
	await tools.get("monitor").execute("call-0", { description: "ends by itself", command: "exit 0" });
	const reported = Date.now() + 2_000;
	while (sent.length === 0 && Date.now() < reported) await delay(25);
	assert.equal(sent.length, 1);
	assert.match(sent[0].message.content, /Monitor event\(ends by itself\): watcher /);
	sent.length = 0;

	const single = await tools.get("monitor").execute("call-1", {
		description: "stopped by id",
		command: "exec sleep 30",
		persistent: true,
	});
	await tools.get("kill_bash").execute("call-2", { bash_id: single.details.bash_id });
	await waitForIdle();
	assert.deepEqual(sent, [], "a command monitor stopped by id does not report");

	await tools.get("monitor").execute("call-3", {
		description: "stopped by all",
		command: "exec sleep 30",
		persistent: true,
	});
	await tools.get("monitor").execute("call-4", { description: "file stopped by all", path: join(scratch, "never") });
	assert.equal(pending().active, 2);
	await tools.get("kill_bash").execute("call-5", { all: true });
	await waitForIdle();
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 0, runningBackgrounds: 0 });
	assert.deepEqual(sent, [], "command and file monitors stopped by kill_bash all:true do not report");
});

test("one-shot holds end for work that has no deadline of its own", async () => {
	const { PERSISTENT_MONITOR_HOLD_MS, UNBOUNDED_BACKGROUND_HOLD_MS, terminalPendingWork } = await import(
		"./src/pending-work.ts"
	);
	const input = {
		delivers: true,
		backgrounds: [
			{ id: "bash_1", startedAtMs: 0, bounded: false },
			{ id: "bash_2", startedAtMs: 0, bounded: true },
		],
		monitors: [
			{ id: "bash_3", startedAtMs: 0, persistent: true, reported: false },
			{ id: "bash_4", startedAtMs: 0, persistent: false, reported: false },
			{ id: "bash_5", startedAtMs: 0, persistent: false, reported: true },
		],
		queuedMonitorEvents: true,
		nowMs: 0,
	};
	assert.deepEqual(terminalPendingWork(input), { active: 4, undelivered: 1, watching: 3, runningBackgrounds: 2 });
	assert.deepEqual(terminalPendingWork({ ...input, nowMs: PERSISTENT_MONITOR_HOLD_MS }), { active: 3, undelivered: 1, watching: 3, runningBackgrounds: 2 });
	assert.deepEqual(terminalPendingWork({ ...input, nowMs: UNBOUNDED_BACKGROUND_HOLD_MS }), { active: 2, undelivered: 1, watching: 3, runningBackgrounds: 2 });
	assert.deepEqual(terminalPendingWork({ ...input, delivers: false }), { active: 0, undelivered: 0, watching: 3, runningBackgrounds: 2 });
});

test("a monitor holds a one-shot json run until it reports, not until its watch command exits", async (t) => {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-oneshot-monitor-"));
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	const tools = new Map();
	let active = [];
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: { emit() {} },
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => active,
		setActiveTools: (next) => {
			active = next;
		},
	};
	registerTerminal(pi, {
		createSettingsManager: () => SettingsManager.inMemory({ terminal: { notify: "wake" } }),
		getShellEnv: () => ({ PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", TERM: "xterm-256color" }),
	});
	const ctx = {
		mode: "json",
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
	};
	t.after(async () => {
		await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		rmSync(scratch, { recursive: true, force: true });
	});
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	const pending = () => rpc.get("rubato.terminal.pending-work")();

	// The benchmark shape: a gate on a log line whose watch command (`tail -f`) never exits.
	const gate = join(scratch, "gate");
	const started = await tools.get("monitor").execute("call-1", {
		description: "check completion",
		command: `until [ -f '${gate}' ]; do sleep 0.05; done; printf 'EXIT 0\\n'; exec sleep 600`,
		filter: "^EXIT",
		timeout_ms: 600_000,
	});
	assert.match(started.details?.bash_id ?? "", /^bash_\d+$/);
	await delay(300);
	assert.equal(sent.length, 0);
	assert.deepEqual(pending(), { active: 1, undelivered: 0, watching: 1, runningBackgrounds: 0 }, "a monitor the agent is waiting on holds the run");

	writeFileSync(gate, "");
	const deadline = Date.now() + 8_000;
	while (sent.length === 0 && Date.now() < deadline) await delay(25);
	assert.equal(sent.length, 1, "the waited-on event reaches the agent in json mode");
	assert.match(sent[0].message.content, /Monitor event\(check completion\): EXIT 0/);
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 1, runningBackgrounds: 0 }, "once it has reported, a still-running watch no longer holds the run, but still keeps a resident runtime");
});

async function startTerminal(t, terminalSettings) {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-watch-"));
	const handlers = new Map();
	const rpc = new Map();
	const sent = [];
	const wakeStates = [];
	const consumedEvents = [];
	const tools = new Map();
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (event, handler) => handlers.set(event, handler),
		rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
		events: {
			emit: (name, data) => {
				if (name === "wake_source_state") wakeStates.push(data);
				if (name === "rubato.background.consumed") consumedEvents.push(data);
			},
		},
		sendMessage: (message, options) => sent.push({ message, options }),
		getActiveTools: () => [],
		setActiveTools() {},
	};
	registerTerminal(pi, {
		createSettingsManager: () => SettingsManager.inMemory({ terminal: terminalSettings }),
		getShellEnv: () => ({ PATH: process.env.PATH, HOME: scratch, LANG: "C.UTF-8", TERM: "xterm-256color" }),
	});
	const ctx = {
		mode: "interactive",
		cwd: scratch,
		model: { provider: "fixture", id: "fake", api: "openai-completions" },
		ui: { notify() {}, setStatus() {} },
	};
	t.after(async () => {
		await handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, ctx);
		rmSync(scratch, { recursive: true, force: true });
	});
	await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);
	const waitForSent = async (count, ms = 8_000) => {
		const deadline = Date.now() + ms;
		while (sent.length < count && Date.now() < deadline) await delay(25);
		assert.equal(sent.length, count, `expected ${count} notification(s)`);
	};
	return {
		tools,
		sent,
		wakeStates,
		consumedEvents,
		waitForSent,
		pending: () => rpc.get("rubato.terminal.pending-work")(),
		awaited: () => rpc.get(TERMINAL_AWAITED_WAKES_REQUEST)(),
		personSays: (text) => handlers.get("input")({ type: "input", text, source: "rpc" }),
		toolCalled: () => handlers.get("tool_call")?.({ type: "tool_call", toolName: "bash_output" }),
	};
}

test("replacement polling monitors cannot wake a running job more than three times, even after tool calls", async (t) => {
	const { tools, sent, waitForSent, toolCalled, personSays } = await startTerminal(t, {
		notify: "wake", monitorCoalesceWindowMs: 1, monitorRateLimitMs: 1,
	});
	const started = await tools.get("bash").execute("real-job", {
		command: "read _; printf 'actual result\\n'", run_in_background: true,
	});
	for (let i = 0; i < INTERMEDIATE_WAKE_LIMIT + 2; i++) {
		toolCalled();
		await tools.get("monitor").execute(`observer-${i}`, {
			command: `while true; do sleep 2; done; echo observer-${i}`,
			description: `same job, new watcher ${i}`, timeout_ms: 50,
		});
		await waitForSent(i + 1);
	}
	assert.equal(sent.filter(entry => entry.options.triggerTurn).length, INTERMEDIATE_WAKE_LIMIT);
	personSays("Check this job again.");
	await tools.get("monitor").execute("after-person", {
		command: "while true; do sleep 2; done", description: "new user request", timeout_ms: 50,
	});
	await waitForSent(INTERMEDIATE_WAKE_LIMIT + 3);
	assert.equal(sent.at(-1).options.triggerTurn, true);
	await tools.get("bash_input").execute("finish", { bash_id: started.details.bash_id, input: "done" });
	await waitForSent(INTERMEDIATE_WAKE_LIMIT + 4);
	assert.equal(sent.at(-1).options.triggerTurn, true);
	assert.match(sent.at(-1).message.content, /actual result/);
});

test("goal liveness waits for background tests too, with a bounded hold for a server left running", async (t) => {
	const previous = process.env.PI_BASH_FOREGROUND_SECONDS;
	process.env.PI_BASH_FOREGROUND_SECONDS = "0.1";
	t.after(() => {
		if (previous === undefined) delete process.env.PI_BASH_FOREGROUND_SECONDS;
		else process.env.PI_BASH_FOREGROUND_SECONDS = previous;
	});
	const { tools, wakeStates } = await startTerminal(t, { notify: "wake" });
	await tools.get("bash").execute("server", { command: "read _", run_in_background: true });
	const latest = () => wakeStates.findLast(state => state.source === "terminal-background-sessions");
	assert.equal(latest().activeCount, 1);
	assert.equal(latest().awaitedCount, 1, "a background test also owes a completion");
	assert.ok(latest().awaitedUntilMs > Date.now());
	assert.ok(latest().awaitedUntilMs <= Date.now() + UNBOUNDED_BACKGROUND_HOLD_MS, "a server does not block the goal indefinitely");
	const bounded = await tools.get("bash").execute("test", { command: "read _", timeout: 30 });
	assert.equal(bounded.details.auto_detached, true);
	assert.equal(latest().activeCount, 2);
	assert.equal(latest().awaitedCount, 2, "both jobs owe their completions");
	assert.equal(latest().awaitedUntilMs, null, "a bounded test's completion owns the next turn");
});

test("a watch that already reported and then only hits its deadline is recorded without a wake", async (t) => {
	const { tools, sent, waitForSent } = await startTerminal(t, { notify: "wake", monitorCoalesceWindowMs: 20 });

	await tools.get("monitor").execute("call-1", {
		description: "reports then idles",
		command: "printf 'READY\\n'; exec sleep 30",
		timeout_ms: 1_500,
	});
	await waitForSent(1);
	assert.match(sent[0].message.content, /READY/);
	assert.equal(sent[0].options.triggerTurn, true, "the reported line wakes the agent");
	await waitForSent(2);
	assert.match(sent[1].message.content, /watcher timed_out/);
	assert.equal(sent[1].options.triggerTurn, false, "its deadline afterwards is only recorded");

	// Control: a watch whose awaited event never came still wakes the agent at its deadline.
	await tools.get("monitor").execute("call-2", {
		description: "never fires",
		command: "exec sleep 30",
		timeout_ms: 500,
	});
	await waitForSent(3);
	assert.match(sent[2].message.content, /never fires\): watcher timed_out/);
	assert.equal(sent[2].options.triggerTurn, true);
});

test("asking for the same watch again reuses the live one", async (t) => {
	const { tools, pending } = await startTerminal(t, { notify: "wake" });
	const input = { description: "wait", command: "until [ -f nope ]; do sleep 1; done; echo DONE", filter: "DONE" };
	const first = await tools.get("monitor").execute("call-1", input);
	const second = await tools.get("monitor").execute("call-2", { ...input, description: "wait again" });
	assert.equal(second.details.reused, true);
	assert.equal(second.details.monitor_id, first.details.monitor_id);
	assert.equal(pending().active, 1, "only one watcher runs");

	const otherFilter = await tools.get("monitor").execute("call-3", { ...input, filter: "^DONE$" });
	assert.notEqual(otherFilter.details.monitor_id, first.details.monitor_id, "a different filter is a different watch");
});

test("an idle agent's awaited wakes name only the waits that end on their own", async () => {
	const { terminalAwaitedWakes } = await import("./src/pending-work.ts");
	const input = {
		delivers: true,
		backgrounds: [
			{ id: "bash_1", startedAtMs: 0, bounded: false, description: "npm run dev" },
			{ id: "bash_2", startedAtMs: 0, bounded: true, description: "cd repo && python3 - <<'EOF'\nprint(1)\nEOF" },
		],
		monitors: [
			{ id: "bash_3", startedAtMs: 0, persistent: true, reported: false, description: "server log" },
			{ id: "bash_4", startedAtMs: 0, persistent: false, reported: false, description: "wait for unittest run" },
			{ id: "bash_5", startedAtMs: 0, persistent: false, reported: true, description: "already said" },
			{ id: "bash_6", startedAtMs: 0, persistent: false, reported: false, description: "x".repeat(200) },
		],
	};
	const awaited = terminalAwaitedWakes(input);
	assert.deepEqual(
		awaited.map((entry) => entry.id),
		["bash_4", "bash_6", "bash_2"],
		"monitors first, then sessions with a deadline",
	);
	assert.equal(awaited[0].description, "wait for unittest run");
	assert.equal(awaited[1].description.length, 80, "a long label is cut");
	assert.equal(awaited[2].description, "cd repo && python3 - <<'EOF'", "a command reads by its first line");
	assert.deepEqual(terminalAwaitedWakes({ ...input, delivers: false }), [], "nothing wakes an agent that hears nothing");
});

test("eval owns the only detach window: parallel shell calls return final results, never extra wakes", async (t) => {
	const { createExecuteTool } = await import("../codemode/src/extension/runtime-factory.ts");
	const { marshalToolResult } = await import("../codemode/src/tool/image.ts");
	const previous = process.env.PI_BASH_FOREGROUND_SECONDS;
	process.env.PI_BASH_FOREGROUND_SECONDS = "0.05";
	t.after(() => {
		if (previous === undefined) delete process.env.PI_BASH_FOREGROUND_SECONDS;
		else process.env.PI_BASH_FOREGROUND_SECONDS = previous;
	});
	const { tools, sent, awaited, waitForSent } = await startTerminal(t, { notify: "wake" });
	let id = 0;
	const execute = createExecuteTool({
		getAllTools: () => [...tools.values()],
		executeTool: (name, args, options) => tools.get(name).execute(`nested-${++id}`, args, options.signal),
	});
	const run = async (params, signal) => marshalToolResult(await execute("bash", params, { signal }));
	const stop = new AbortController();
	const interrupted = run({ command: "exec sleep 30", timeout: 3 }, stop.signal);
	const timer = setTimeout(() => stop.abort(), 200);
	t.after(() => clearTimeout(timer));
	const [passed, failed, timedOut, cancelled] = await Promise.all([
		run({ command: "sleep 0.25; echo passed" }),
		run({ command: "sleep 0.25; echo failed; exit 7", wait_for_exit: false }),
		run({ command: "exec sleep 30", timeout: 0.25 }),
		interrupted,
	]);
	assert.equal(passed.hasError, false);
	assert.match(passed.text, /passed/);
	assert.equal(failed.hasError, true);
	assert.match(failed.text, /failed[\s\S]*exited with code 7/);
	assert.equal(timedOut.hasError, true);
	assert.match(timedOut.text, /timed out/);
	assert.equal(cancelled.hasError, true);
	assert.match(cancelled.text, /aborted/);
	assert.deepEqual(awaited().items, []);
	assert.deepEqual(sent, []);
	const background = await run({ command: "sleep 0.6; exit 8", run_in_background: true });
	assert.equal(background.details.status, "running");
	await waitForSent(1);
	assert.equal(sent[0].message.details.terminalSessionId, background.details.bash_id);
	assert.match(sent[0].message.content, /exit code 8/);
});

test("a command that outgrew the foreground window is awaited; a server left in the background is not", async (t) => {
	const previous = process.env.PI_BASH_FOREGROUND_SECONDS;
	process.env.PI_BASH_FOREGROUND_SECONDS = "0.2";
	t.after(() => {
		if (previous === undefined) delete process.env.PI_BASH_FOREGROUND_SECONDS;
		else process.env.PI_BASH_FOREGROUND_SECONDS = previous;
	});
	const { tools, awaited } = await startTerminal(t, { notify: "wake" });
	assert.deepEqual(awaited(), { items: [] });

	const detached = await tools.get("bash").execute("call-1", {
		command: "exec sleep 30",
		description: "unit tests",
		timeout: 20,
	});
	assert.equal(detached.details?.auto_detached, true);
	await tools.get("bash").execute("call-2", { command: "exec sleep 30", description: "dev server", run_in_background: true });
	await tools.get("monitor").execute("call-3", { description: "wait for build", command: "exec sleep 30", timeout_ms: 20_000 });
	await tools.get("monitor").execute("call-4", {
		description: "tail server log",
		command: "exec sleep 30",
		persistent: true,
	});
	assert.deepEqual(
		awaited().items.map((entry) => entry.description),
		["wait for build", "unit tests"],
	);

	await tools.get("kill_bash").execute("call-5", { all: true });
	const deadline = Date.now() + 2_000;
	while (awaited().items.length > 0 && Date.now() < deadline) await delay(25);
	assert.deepEqual(awaited(), { items: [] });
});

test("a command the agent left running stops holding the turn once the person speaks again, and still wakes", async (t) => {
	const previous = process.env.PI_BASH_FOREGROUND_SECONDS;
	process.env.PI_BASH_FOREGROUND_SECONDS = "0.2";
	t.after(() => {
		if (previous === undefined) delete process.env.PI_BASH_FOREGROUND_SECONDS;
		else process.env.PI_BASH_FOREGROUND_SECONDS = previous;
	});
	const { tools, sent, waitForSent, awaited, pending, personSays } = await startTerminal(t, { notify: "wake" });

	const slow = await tools.get("bash").execute("call-1", {
		command: "sleep 1.5; echo searched",
		description: "search the home folder",
		timeout: 20,
	});
	assert.equal(slow.details?.auto_detached, true);
	assert.deepEqual(awaited().items.map((entry) => entry.description), ["search the home folder"]);

	await delay(5);
	personSays("why is the turn still open?");
	assert.deepEqual(awaited(), { items: [] }, "a wait set before the latest message no longer holds the turn");
	assert.equal(pending().active, 1, "the runtime still keeps it, so its completion can arrive");

	const tests = await tools.get("bash").execute("call-2", {
		command: "exec sleep 30",
		description: "unit tests",
		timeout: 20,
	});
	assert.equal(tests.details?.auto_detached, true);
	assert.deepEqual(
		awaited().items.map((entry) => entry.description),
		["unit tests"],
		"a wait set after the message still holds it",
	);

	await waitForSent(1);
	assert.match(sent[0].message.content, /searched/);
	assert.equal(sent[0].options.triggerTurn, true, "the left-behind command still wakes the agent");
	await tools.get("kill_bash").execute("call-3", { all: true });
});

test("kill_bash all counts only the sessions it stopped", async (t) => {
	const { tools } = await startTerminal(t, { notify: "wake" });
	await tools.get("bash").execute("call-1", { command: "echo one" });
	await tools.get("bash").execute("call-2", { command: "echo two" });
	await tools.get("bash").execute("call-3", { command: "exec sleep 30", run_in_background: true });
	const killed = await tools.get("kill_bash").execute("call-4", { all: true });
	assert.equal(killed.content[0].text, "Killed 1 session(s).");
});

test("commands the agent runs yield the CPU to the engine under load", { skip: process.platform === "win32" }, async (t) => {
	const { AGENT_COMMAND_NICE } = await import("./src/tools/spawn.ts");
	const { tools } = await startTerminal(t, { notify: "wake" });
	const result = await tools.get("bash").execute("call-1", { command: "ps -o nice= -p $$", description: "niceness", timeout: 20 });
	const base = (await import("node:os")).getPriority();
	assert.match(textOf(result), new RegExp(`(^|\\s)${base + AGENT_COMMAND_NICE}(\\s|$)`), "the command runs below the engine");
});

test("a run_in_background command that exits immediately reports its error inline and fires no late wake", async (t) => {
	const { tools, sent, pending } = await startTerminal(t, { notify: "wake" });
	const result = await tools.get("bash").execute("call-typo", {
		command: "printf 'unrecognized arguments: --results-file\\n' >&2; exit 2",
		run_in_background: true,
	});
	assert.equal(result.isError, true);
	assert.equal(result.details?.exited_early, true);
	assert.equal(result.details?.exit_code, 2);
	assert.match(textOf(result), /unrecognized arguments: --results-file/);
	assert.deepEqual(pending(), { active: 0, undelivered: 0, watching: 0, runningBackgrounds: 0 });
	await delay(150);
	assert.equal(sent.length, 0, "no redundant completion notification fires after inline early exit");

	const sig = await tools.get("bash").execute("call-sig", {
		command: "kill -9 $$",
		run_in_background: true,
	});
	assert.equal(sig.isError, true, "signal-terminated early exit is classified as an error");
	assert.equal(sig.details?.exited_early, true);
	await delay(100);
	assert.equal(sent.length, 0);
});

test("reading an exited background session with bash_output emits consumed retraction and tags completion notices", async (t) => {
	const { tools, sent, consumedEvents } = await startTerminal(t, { notify: "wake" });
	const started = await tools.get("bash").execute("call-1", {
		command: "sleep 0.4; printf 'BENCH-OK\\n'",
		run_in_background: true,
	});
	const id = started.details?.bash_id;
	assert.match(id ?? "", /^bash_\d+$/);
	const deadline = Date.now() + 4_000;
	while (sent.length === 0 && Date.now() < deadline) await delay(25);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].message.details?.terminalSessionId, id);
	assert.equal(sent[0].message.details?.backgroundNoticeKey, `terminal:${id}`);

	const output = await tools.get("bash_output").execute("call-2", { bash_id: id });
	assert.match(textOf(output), /status: completed exit_code: 0/);
	assert.deepEqual(consumedEvents, [{
		key: `terminal:${id}`,
		customType: "senpi-terminal:notification",
		terminalSessionId: id,
	}]);
});

test("Native Pi background queue patch coalesces consecutive background notices and retracts consumed ones", async () => {
	const { patchAgentBackgroundQueue } = await import("./patches.mjs");
	const stubSource = `class PendingMessageQueue {
    messages = [];
    mode;
    constructor(mode) {
        this.mode = mode;
    }
    enqueue(message) {
        this.messages.push(message);
    }
    hasItems() {
        return this.messages.length > 0;
    }
    peek() {
        if (this.mode === "all")
            return this.messages.slice();
        const first = this.messages[0];
        return first ? [first] : [];
    }
    drain() {
        const drained = this.peek();
        this.messages = this.messages.slice(drained.length);
        return drained;
    }
    clear() {
        this.messages = [];
    }
}
export class FakeAgent {
    steeringQueue = new PendingMessageQueue("one-at-a-time");
    followUpQueue = new PendingMessageQueue("one-at-a-time");
    /** Remove all queued steering messages. */
    clearSteeringQueue() { this.steeringQueue.clear(); }
}`;
	const patched = patchAgentBackgroundQueue(stubSource);
	const modUrl = `data:text/javascript;base64,${Buffer.from(patched, "utf8").toString("base64")}`;
	const { FakeAgent } = await import(modUrl);
	const agent = new FakeAgent();
	const n1 = { role: "custom", customType: "senpi-terminal:notification", content: "one", details: { backgroundNoticeKey: "terminal:bash_1" } };
	const n2 = { role: "custom", customType: "senpi-terminal:notification", content: "two", details: { backgroundNoticeKey: "terminal:bash_2" } };
	const user = { role: "user", content: "next prompt" };
	const n3 = { role: "custom", customType: "senpi-terminal:notification", content: "three", details: { backgroundNoticeKey: "terminal:bash_3" } };
	agent.followUpQueue.enqueue(n1);
	agent.followUpQueue.enqueue(n2);
	agent.followUpQueue.enqueue(user);
	agent.followUpQueue.enqueue(n3);

	// Consuming bash_1 retracts it before draining, leaving bash_2 alone before the user prompt.
	agent.retractBackgroundNotice("terminal:bash_1");
	assert.deepEqual(agent.followUpQueue.drain(), [n2]);
	// Human message stays strictly one-at-a-time and does not coalesce with n3.
	assert.deepEqual(agent.followUpQueue.drain(), [user]);
	assert.deepEqual(agent.followUpQueue.drain(), [n3]);

	// Two unconsumed background notices drain together in a single batch.
	agent.followUpQueue.enqueue(n1);
	agent.followUpQueue.enqueue(n2);
	assert.deepEqual(agent.followUpQueue.drain(), [n1, n2]);

	// Multi-key eval batch retracts only once every key in the batch has been consumed.
	const batch = { role: "custom", customType: "senpi-codemode:detached-eval", content: "c1+c2", details: { backgroundNoticeKeys: ["eval:c1", "eval:c2"] } };
	agent.followUpQueue.enqueue(batch);
	agent.retractBackgroundNotice("eval:c1");
	assert.equal(agent.followUpQueue.hasItems(), true, "partial consumption keeps batch queued");
	agent.retractBackgroundNotice("eval:c2");
	assert.equal(agent.followUpQueue.hasItems(), false, "consuming the last key retracts the batch");
});

test("rubato.terminal.clear-persisted clears persisted manifest so intentional unload emits no fake restart notice", async (t) => {
	const { default: registerTerminal } = await import("./src/extension.ts");
	const { SettingsManager } = await import("./src/host-sdk.ts");
	const scratch = mkdtempSync(join(tmpdir(), "rubato-terminal-clear-persisted-"));
	const sessionDir = join(scratch, "sessions");
	mkdirSync(sessionDir, { recursive: true });
	const sessionId = "clear-persisted-session";
	const makeEnv = () => {
		const handlers = new Map();
		const rpc = new Map();
		const sent = [];
		const tools = new Map();
		let active = [];
		const pi = {
			registerTool: (tool) => tools.set(tool.name, tool),
			on: (event, handler) => handlers.set(event, handler),
			rpc: { handle: (name, handler) => rpc.set(name, handler), emit() {} },
			events: { emit() {} },
			sendMessage: (message, options) => sent.push({ message, options }),
			getActiveTools: () => active,
			setActiveTools: (next) => { active = next; },
		};
		registerTerminal(pi, { createSettingsManager: () => SettingsManager.inMemory() });
		const ctx = {
			cwd: scratch,
			mode: "rpc",
			model: { provider: "test", id: "m", api: "openai-completions" },
			ui: { setStatus() {}, notify() {} },
			sessionManager: {
				getSessionDir: () => sessionDir,
				getSessionId: () => sessionId,
				getSessionFile: () => join(sessionDir, `${sessionId}.jsonl`),
			},
		};
		return { handlers, rpc, sent, tools, ctx };
	};
	const first = makeEnv();
	t.after(async () => {
		await first.handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "exit" }, first.ctx).catch(() => {});
		rmSync(scratch, { recursive: true, force: true });
	});
	await first.handlers.get("session_start")({ type: "session_start", reason: "startup" }, first.ctx);
	await first.tools.get("bash").execute("call-1", {
		command: "sleep 30",
		run_in_background: true,
		description: "dev server",
	});
	await first.rpc.get("rubato.terminal.clear-persisted")();
	await first.handlers.get("session_shutdown")({ type: "session_shutdown", reason: "exit" }, first.ctx);

	const second = makeEnv();
	t.after(async () => {
		await second.handlers.get("session_shutdown")?.({ type: "session_shutdown", reason: "exit" }, second.ctx).catch(() => {});
	});
	await second.handlers.get("session_start")({ type: "session_start", reason: "startup" }, second.ctx);
	assert.deepEqual(second.sent, [], "reopening an intentionally cleaned-up session emits no restart loss reminder");
});
