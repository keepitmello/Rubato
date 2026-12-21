import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Type } from "typebox";

import { stagePiRuntime } from "../../stage-runtime.mjs";
import { toolExecutionFeature } from "../tool-execution/index.mjs";
import { feature, files } from "./patches.mjs";
import { defaultCodemodeSettings } from "./src/config/settings.ts";
import { createExecuteTool } from "./src/extension/runtime-factory.ts";
import { createCodemodeSessionManager } from "./src/extension/session-manager.ts";
import { EvalDetachedCellManager } from "./src/tool/detached-cell-manager.ts";
import { createEvalTool } from "./src/tool/eval-tool.ts";
import { clampEvalSummary } from "./src/tool/eval-request.ts";
import { installModelGuideRuntime } from "../session-link/model-guide-runtime.mjs";
import { installDispatchReminder } from "../companion-home/dispatch-reminder.mjs";

test("eval fills omitted run labels without exposing source, and only infers a clear language", async () => {
	const calls = [];
	const tool = createEvalTool({
		enabledLanguages: { py: true, js: true, jl: false, rb: false },
		proxyExecutor: (params) => { calls.push(params); return params; },
	});
	const args = Object.freeze({ code: `const secret = 'hidden'` });
	assert.deepEqual(await tool.execute("js", args), { ...args, language: "js", summary: "eval (js)" });
	assert.equal((await tool.execute("py", { code: "from pathlib import Path", summary: "   " })).language, "py");
	assert.equal((await tool.execute("given", { code: "print(1)", language: "py" })).summary, "eval (py)");
	for (const code of ["print(1)", "read('src')", "x = 2", "await tool.read({path})"]) {
		await assert.rejects(tool.execute("ambiguous", { code }), /language.*py or js.*No code ran/);
	}
	await assert.rejects(tool.execute("invalid", { ...args, language: "other" }), /language/);
	await assert.rejects(tool.execute("empty", {}), /requires code/);
	for (const action of ["peek", "stop"]) {
		await assert.rejects(tool.execute("control", { action }), /requires cell_id/);
	}
	assert.equal(calls.length, 3);
	const single = createEvalTool({ enabledLanguages: { js: true }, proxyExecutor: (params) => params });
	assert.equal((await single.execute("one", { code: "x + 1" })).language, "js");
});

test("preparing eval never edits the assistant arguments already written to the journal", () => {
	const tool = createEvalTool({ enabledLanguages: defaultCodemodeSettings.languages });
	for (const summary of ["원문".repeat(50), "  first\n  second  ", "   ", "unchanged"]) {
		const args = Object.freeze({ language: "js", code: "return 1", summary });
		const prepared = tool.prepareArguments(args);
		assert.equal(args.summary, summary);
		assert.equal(prepared.summary, clampEvalSummary(summary));
		assert.equal(Object.hasOwn(prepared, "summary"), Boolean(summary.trim()));
		assert.equal(prepared.code, args.code);
	}
});

const expectedAssets = [
	"LICENSE",
	"src/kernels/js/worker-entry.js",
	"src/kernels/js/inline-worker-entry.js",
	"src/kernels/js/worker-core.js",
	"src/kernels/js/worker-runtime.js",
	"src/kernels/js/worker-indirect-eval.js",
	"src/kernels/js/worker-shell-capture.js",
	"src/kernels/py/prelude.py",
	"src/kernels/rb/runner.rb",
	"src/kernels/rb/prelude.rb",
	"src/kernels/jl/runner.jl",
	"src/kernels/jl/prelude.jl",
	"src/skill/bun-1-4/SKILL.md",
];
const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function textOf(result) {
	return result.content
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

function runEval(definition, id, params, context, onUpdate) {
	return definition.execute(id, params, new AbortController().signal, onUpdate, context);
}

function sourceFiles(directory) {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? sourceFiles(path) : /\.[cm]?[jt]s$/.test(entry.name) ? [path] : [];
	});
}

test("owned codemode tree contains every runtime asset and no Senpi runtime import", async () => {
	for (const relativePath of expectedAssets) {
		assert.doesNotThrow(() => readFileSync(new URL(relativePath, import.meta.url)));
	}

	for (const sourceFile of sourceFiles(fileURLToPath(new URL("./src", import.meta.url)))) {
		assert.doesNotMatch(
			readFileSync(sourceFile, "utf8"),
			/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)["']@code-yeongyu\/senpi/,
			`Senpi runtime import in ${sourceFile}`,
		);
	}

	const entry = await import("./src/index.ts");
	assert.equal(typeof entry.default, "function");
	assert.equal(typeof entry.enabledLanguagesFrom, "function");
	const assets = await import("./src/kernels/shared/runtime-asset.ts");
	assert.equal(
		assets.resolveCodemodeRuntimeAsset("/owned/missing", "kernels/js/worker-entry.js", {
			bunVersion: "1.4.0",
			executablePath: "/external/senpi",
		}),
		"/owned/missing",
	);
});

test("stager installs the complete codemode feature in the runtime-owned dependency boundary", async (t) => {
	const scratch = mkdtempSync(join(tmpdir(), "rubato-codemode-stage-"));
	let session;
	t.after(async () => {
		if (session !== undefined) {
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" });
			session.dispose();
		}
		rmSync(scratch, { recursive: true, force: true });
	});
	const outputRoot = join(scratch, "engine");
	const staged = await stagePiRuntime({
		sourceRoot: runtimeRoot,
		outputRoot,
		features: [toolExecutionFeature, feature],
	});
	const codemodeFiles = staged.receipt.addedFiles.filter((entry) => entry.feature === "codemode");
	assert.equal(codemodeFiles.length, files.length);
	assert.equal(codemodeFiles.every((entry) => entry.target === "runtime"), true);
	assert.equal(codemodeFiles.every((entry) => entry.path.startsWith("rubato-features/codemode/")), true);

	const stagedEntry = join(outputRoot, "rubato-features/codemode/src/index.ts");
	const module = await import(pathToFileURL(stagedEntry).href);
	assert.equal(typeof module.default, "function");
	for (const [packageName, version] of [
		["@babel/parser", "8.0.4"],
		["typebox", "1.3.18"],
	]) {
		const manifest = findPackageJSON(packageName, pathToFileURL(stagedEntry));
		assert.equal(JSON.parse(readFileSync(manifest, "utf8")).version, version);
	}

	const sdk = await import(pathToFileURL(staged.runtime.sdkEntry).href);
	const cwd = join(scratch, "project");
	const agentDir = join(scratch, "agent");
	mkdirSync(join(cwd, ".senpi"), { recursive: true });
	mkdirSync(agentDir);
	writeFileSync(
		join(cwd, ".senpi", "codemode.json"),
		JSON.stringify({
			languages: { py: false, js: true, rb: false, jl: false },
			cellTimeoutSeconds: 10,
			foregroundWindowSeconds: 10,
			hardLimitSeconds: 15,
		}),
	);
	let extensionApi;
	let lazyActivations = 0;
	const settingsManager = sdk.SettingsManager.inMemory();
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		extensionFactories: [
			{
				name: "rubato-codemode",
				factory: (pi) => {
					extensionApi = pi;
					module.default(pi, {
						complete: async () => {
							throw new Error("provider completion is outside this local integration test");
						},
					});
				},
			},
			{
				name: "codemode-echo",
				factory: (pi) => {
					pi.registerTool({
						name: "echo",
						label: "Echo",
						description: "Return one number",
						parameters: Type.Object({ value: Type.Number() }),
						execute: async (_id, params, _signal, onUpdate) => {
							onUpdate?.({ content: [{ type: "text", text: "echo update" }], details: {} });
							return { content: [{ type: "text", text: `echo:${params.value}` }], details: {} };
						},
					});
					pi.registerLazyToolActivator((name) => {
						if (name !== "echo") return false;
						lazyActivations += 1;
						pi.setActiveTools([...pi.getActiveTools(), name]);
						return true;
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
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	({ session } = await sdk.createAgentSession({
		cwd,
		agentDir,
		settingsManager,
		resourceLoader,
		sessionManager: sdk.SessionManager.inMemory(cwd),
	}));
	await session.bindExtensions({ mode: "print" });
	assert.equal(typeof session.getToolDefinition("eval")?.execute, "function");
	session.setActiveToolsByName(["eval"]);
	const stockFirst = await extensionApi.executeTool("eval", {
		language: "js",
		code: "globalThis.stockBound = 6; stockBound * 7",
		summary: "stock factory first cell",
	});
	assert.match(textOf(stockFirst), /42/);
	const stockSecond = await extensionApi.executeTool("eval", {
		language: "js",
		code: "stockBound + 1",
		summary: "stock factory second cell",
	});
	assert.match(textOf(stockSecond), /7/);
	const stockUpdates = [];
	const stockTool = await extensionApi.executeTool(
		"eval",
		{
			language: "js",
			code: "await tool.echo({ value: stockBound })",
			summary: "stock generic tool bridge",
		},
		{ onUpdate: (update) => stockUpdates.push(update) },
	);
	assert.match(textOf(stockTool), /echo/);
	assert.equal(lazyActivations, 1);
	assert.equal(stockUpdates.length > 0, true);

	const [hinted] = await session.extensionRunner.emitContext([
		{
			role: "toolResult",
			toolCallId: "missing-exec",
			toolName: "exec",
			content: [{ type: "text", text: "Tool exec not found" }],
			isError: true,
			timestamp: Date.now(),
		},
	]);
	assert.match(hinted.content[0].text, /use eval/);
});

test("eval does not change stock bash arguments or confuse running handles with foreground success", async () => {
	const execute = createExecuteTool({
		getAllTools: () => [{ name: "bash", parameters: Type.Object({ command: Type.String() }) }],
		async executeTool(name, params) {
			assert.equal(Object.hasOwn(params, "wait_for_exit"), false);
			return { content: [], details: { status: "running", bash_id: "bash_1" } };
		},
	});
	assert.equal((await execute("bash", { command: "build" })).isError, true);
	assert.equal((await execute("bash", { command: "server", run_in_background: true })).isError, undefined);
});

test("persistent JS eval composes generic tools, detach control, notifications, and shutdown", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "rubato-codemode-js-"));
	const calls = [];
	const notifications = [];
	const host = {
		getActiveTools: () => ["echo", "bash"],
		getAllTools: () => listTools(),
		async executeTool(name, params, options = {}) {
			calls.push({ name, params, options });
			if (name === "bash") {
				if (!params.wait_for_exit) return { content: [], details: { auto_detached: true } };
				await new Promise(resolve => setTimeout(resolve, 180));
				return { content: [{ type: "text", text: params.command }], details: {}, isError: params.command === "fail" };
			}
			options.onUpdate?.({ content: [{ type: "text", text: "host update" }], details: { status: "running" } });
			// The host executor flags a failed call on the result itself, as tool-execution does
			// for a non-zero bash exit.
			if (params.value === -1) return { content: [{ type: "text", text: "Command exited with code 1" }], details: {}, isError: true };
			return {
				content: [{ type: "text", text: `${name}:${JSON.stringify(params)}` }],
				details: { name, params },
			};
		},
	};
	const executeTool = createExecuteTool(host);
	const directController = new AbortController();
	const directUpdates = [];
	await executeTool("echo", { direct: true }, { signal: directController.signal, onUpdate: (update) => directUpdates.push(update) });
	assert.equal(calls[0].options.activateInactiveTool, true);
	assert.equal(calls[0].options.signal, directController.signal);
	assert.equal(directUpdates.length, 1);
	calls.length = 0;

	const settings = {
		...defaultCodemodeSettings,
		languages: { py: false, js: true, rb: false, jl: false },
		cellTimeoutSeconds: 10,
		foregroundWindowSeconds: 10,
		hardLimitSeconds: 15,
		parallelPoolWidth: 2,
	};
	const availability = {
		py: { enabled: false, detected: { ok: false } },
		js: {
			enabled: true,
			detected: { ok: true, path: "node", version: process.versions.node, resolvedPath: process.execPath },
		},
		rb: { enabled: false, detected: { ok: false } },
		jl: { enabled: false, detected: { ok: false } },
	};
	const listTools = () => [
		{ name: "bash", parameters: Type.Object({ command: Type.String(), wait_for_exit: Type.Optional(Type.Boolean()) }) },
		{
			name: "echo",
			description: "returns its input",
			parameters: { type: "object", properties: { value: { type: "number" } }, required: ["value"] },
		},
	];
	const manager = await createCodemodeSessionManager({
		sessionId: "codemode-test",
		cwd,
		settings,
		availability,
		executeTool,
		listTools,
		complete: async () => {
			throw new Error("completion is outside this local test");
		},
	});
	const cells = new EvalDetachedCellManager({
		artifactsDir: cwd,
		hardLimitSeconds: 3,
		notifier: { notify: (entries) => notifications.push(...entries) },
	});
	const definition = createEvalTool({
		enabledLanguages: settings.languages,
		kernelManager: manager,
		cellTimeoutSeconds: settings.cellTimeoutSeconds,
		foregroundWindowSeconds: settings.foregroundWindowSeconds,
		executeTool,
		listTools,
		settings,
		artifactsDir: cwd,
		cellManager: cells,
	});
	const detachDefinition = createEvalTool({
		enabledLanguages: settings.languages,
		kernelManager: manager,
		cellTimeoutSeconds: settings.cellTimeoutSeconds,
		foregroundWindowSeconds: 0.05,
		executeTool,
		listTools,
		settings,
		artifactsDir: cwd,
		cellManager: cells,
	});
	const context = { cwd, mode: "tui" };

	try {
		const first = await runEval(
			definition,
			"cell-1",
			{ language: "js", code: "globalThis.saved = 41; saved", summary: "값 저장" },
			context,
		);
		assert.match(textOf(first), /41/);

		const second = await runEval(
			definition,
			"cell-2",
			{ language: "js", code: "saved + 1", summary: "저장 값 읽기" },
			context,
		);
		assert.match(textOf(second), /42/);

		// The prelude read() does not call tool.read. A single real cell can
		// open both skills, including in an in-memory ACP session.
		const skills = resolve(import.meta.dirname, "../../../skills");
		const skillCell = await runEval(definition, "skills", {
			code: `for (const name of ["dispatching", "model-guide"]) print(await read(${JSON.stringify(skills)} + "/" + name + "/SKILL.md"))`,
		}, context);
		assert.equal(skillCell.details.summary, "eval (js)");
		for (const companion of [false, true]) {
			const env = { HOME: cwd };
			const hooks = {};
			const pi = { on(name, handler) { (hooks[name] ??= []).push(handler); } };
			installModelGuideRuntime(pi, { companion, env, connected: new Set(["agy"]) });
			if (companion) installDispatchReminder(pi, { env });
			const branch = [];
			const ctx = { sessionManager: { getBranch: () => branch } };
			const run = async (name, event) => {
				for (const handler of hooks[name]) {
					const update = await handler(event, ctx);
					if (update?.block) return update;
					if (update) event = { ...event, ...update };
				}
				return event;
			};
			const spawn = () => run("tool_call", { toolName: companion ? "session_create" : "Agent", input: { fresh: true } });
			const event = { ...skillCell, role: "toolResult", toolName: "eval", toolCallId: "skills" };
			await run("agent_start", {});
			await run("tool_result", { ...event, isError: true });
			await run("tool_result", { ...event, details: {} });
			assert.equal((await spawn()).block, true);
			const result = await run("tool_result", event);
			assert.match(textOf(result), /Model allocation from Settings/);
			assert.equal((await spawn()).block, undefined);
			branch.push({ type: "message", message: result });
			await run("session_tree", {});
			assert.equal((await spawn()).block, undefined);
			branch.push({ type: "compaction", id: "cut" });
			assert.equal((await spawn()).block, true);
			await run("agent_end", {});
		}

		const evalUpdates = [];
		const nested = await runEval(
			definition,
			"cell-tool",
			{ language: "js", code: "await tool.echo({ value: saved })", summary: "도구 호출" },
			context,
			(update) => evalUpdates.push(update),
		);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].name, "echo");
		assert.deepEqual(calls[0].params, { value: 41 });
		assert.equal(calls[0].options.activateInactiveTool, true);
		assert.equal(calls[0].options.signal instanceof AbortSignal, true);
		assert.equal(evalUpdates.length > 0, true);
		assert.match(textOf(nested), /echo/);
		assert.equal(nested.details.toolCalls[0].ok, true);

		const failed = await runEval(
			definition,
			"cell-tool-failed",
			{ language: "js", code: "const r = await tool.echo({ value: -1 }); ({ flag: r.hasError, text: r.text })", summary: "실패한 도구 호출" },
			context,
		);
		assert.match(textOf(failed), /"flag": ?true/);
		assert.match(textOf(failed), /exited with code 1/);
		assert.equal(failed.details.toolCalls[0].ok, false);

		const batch = await runEval(detachDefinition, "batch", {
			language: "js", summary: "병렬 테스트 결과 집계",
			code: `const runs = await parallel(["pass", "fail"].map(command => async () => {
				const r = await tool.bash({ command });
				return !r.hasError;
			})); return runs;`,
		}, context);
		assert.match(textOf(batch), /detached and is still running/);
		const settled = await cells.waitForTerminal("batch");
		assert.match(textOf(settled.result), /\[true,\s*false\]/);
		await cells.flushNotifications();
		assert.deepEqual(notifications.splice(0).map(entry => entry.cellId), ["batch"]);

		const { port, token } = manager.bridgeEndpoint();
		const response = await fetch(`http://127.0.0.1:${port}/call`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ callId: "subprocess-shell", toolName: "bash", args: { command: "fail" } }),
		});
		const { value } = await response.json();
		assert.equal(value.hasError, true);
		assert.equal(value.isError, true);
		assert.equal(value.content[0].text, "fail");

		const detached = await runEval(
			detachDefinition,
			"cell-detached",
			{ language: "js", code: "await new Promise(() => {})", summary: "분리 실행", timeout: 1 },
			context,
		);
		assert.match(textOf(detached), /detached and is still running/);
		assert.deepEqual(cells.pendingWork(), { active: 1, undelivered: 0 });

		const peeked = await runEval(
			detachDefinition,
			"peek-call",
			{ action: "peek", cell_id: "cell-detached" },
			context,
		);
		assert.match(textOf(peeked), /is detached/);

		const stopped = await runEval(
			detachDefinition,
			"stop-call",
			{ action: "stop", cell_id: "cell-detached" },
			context,
		);
		assert.match(textOf(stopped), /is cancelled/);
		assert.match(textOf(stopped), /restarted; variables from earlier cells are lost/);
		await cells.flushNotifications();
		assert.deepEqual(cells.pendingWork(), { active: 0, undelivered: 0 });
		assert.deepEqual(notifications, [], "a stopped cell already answered the caller");

		const kernel = await manager.getKernel("js", () => {});
		await cells.dispose();
		await manager.dispose();
		await assert.rejects(kernel.run({ cellId: "after-shutdown", code: "1" }), /closed/);
		assert.throws(() => manager.bridgeEndpoint(), /not running/);
	} finally {
		await cells.dispose();
		await manager.dispose();
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("eval prompt description avoids all-caps pressure boosters while keeping Bun skill and contract semantics", async () => {
	const { buildEvalPrompt } = await import("./src/prompt/eval-prompt.ts");
	const bunPrompt = buildEvalPrompt(
		{ py: true, js: true, rb: false, jl: false },
		{
			spawns: false,
			jsRuntime: { name: "bun", version: "1.4.0" },
			bunSkillPath: "/tmp/bun-1-4/SKILL.md",
		},
	);
	assert.doesNotMatch(bunPrompt.description, /\b(MUST READ|MUST|NEVER|ALWAYS|CRITICAL|IMPORTANT)\b/);
	assert.doesNotMatch(bunPrompt.description, /\bONE trailing object literal\b/);
	assert.doesNotMatch(bunPrompt.description, /retryPolicy|apply_patch/);
	assert.match(bunPrompt.description, /Read the bun-1-4 skill at \/tmp\/bun-1-4\/SKILL\.md before your first js cell\./);
	assert.match(bunPrompt.description, /one trailing object literal/);
});

test("codemode registers rubato.codemode.pending-work RPC handler", async () => {
	const { default: senpiCodemode, CODEMODE_PENDING_WORK_REQUEST } = await import("./src/index.ts");
	const handlers = new Map();
	const tools = [];
	senpiCodemode({
		registerTool(tool) { tools.push(tool); },
		on() {},
		executeTool: async () => ({ content: [], details: {} }),
		getActiveTools: () => [],
		getAllTools: () => [],
		sendMessage() {},
		rpc: {
			emit() {},
			handle(name, fn) { handlers.set(name, fn); },
		},
	});
	assert.equal(handlers.has(CODEMODE_PENDING_WORK_REQUEST), true);
	assert.deepEqual(await handlers.get(CODEMODE_PENDING_WORK_REQUEST)(), { active: 0, undelivered: 0 });
});
