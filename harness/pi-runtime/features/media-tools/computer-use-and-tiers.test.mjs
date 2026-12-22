import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	VALID_BROWSER_TIERS,
	readBrowserAgentSettings,
	resolveEgoCandidates,
	resolveWorkerNode,
	writeBrowserAgentSettings,
} from "./src/research/browser-agent-config.mjs";
import {
	VALID_COMPUTER_USE_TIERS,
	DEFAULT_COMPUTER_USE_TIER,
	computerUseSupportedOnPlatform,
	readComputerUseSettings,
	resolveComputerUseCandidates,
} from "./src/research/computer-use-config.mjs";
import {
	buildCuaWorkerSystemPrompt,
	buildCuaWorkerUserPrompt,
	buildWorkerEnv,
	resolveCuaCanonicalSkill,
} from "./src/research/cua-worker-run.mjs";
import {
	BROWSER_AGENT,
	COMPUTER_USE,
	CUA_WORKER_RUNNER,
	EGO_BROWSER_RUNNER,
	prepareResearch,
	researchJobs,
} from "./src/research/jobs.mjs";
import { registerResearchTools } from "./src/research/index.mjs";
import { createComputerUseService, handleComputerUseRequest } from "../../../t3-integration/src/computer-use/service.mjs";

function withTempDir(fn) {
	const dir = mkdtempSync(join(tmpdir(), "rubato-tiers-cua-"));
	return Promise.resolve()
		.then(() => fn(dir))
		.finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("browser-agent-config stores only backend selection and ignores legacy 4-tier fields", () =>
	withTempDir((dir) => {
		const configPath = join(dir, "browser-agent.json");
		writeFileSync(configPath, JSON.stringify({ backend: "ego", egoModel: "xai/grok-4.7", egoThinking: "low" }));
		const readBack = readBrowserAgentSettings({ configPath, platform: "darwin" });
		assert.equal(readBack.effectiveBackend, "ego");
		assert.equal("egoModels" in readBack, false);
		assert.equal("egoThinkingByTier" in readBack, false);
		assert.deepEqual([...VALID_BROWSER_TIERS], ["main", "light"]);
		assert.deepEqual([...VALID_COMPUTER_USE_TIERS], ["main", "light"]);
	}));

test("worker candidate resolution follows split defaults across subscription and API-only combinations", () =>
	withTempDir((dir) => {
		const authPath = join(dir, "auth.json");
		const env = { HOME: dir, PI_CODING_AGENT_DIR: dir, PATH: "" };
		const byModel = (list) => [...list].sort((a, b) => a.model.localeCompare(b.model));

		// Claude + Codex
		writeFileSync(authPath, JSON.stringify({
			anthropic: { type: "oauth", access: "a1" },
			"openai-codex": { access: "t1" },
		}));
		assert.deepEqual(byModel(resolveEgoCandidates({ tier: "main", env })), byModel([
			{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
			{ model: "openai-codex/gpt-6.2-sol", effort: "medium" },
		]));
		assert.deepEqual(byModel(resolveComputerUseCandidates({ tier: "light", env })), byModel([
			{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
			{ model: "openai-codex/gpt-6.1-terra", effort: "high" },
		]));

		// Codex only
		writeFileSync(authPath, JSON.stringify({ "openai-codex": { access: "t1" } }));
		assert.deepEqual(byModel(resolveEgoCandidates({ tier: "main", env })), byModel([
			{ model: "openai-codex/gpt-6.2-sol", effort: "medium" },
			{ model: "openai-codex/gpt-6.3-astra", effort: "medium" },
		]));
		assert.deepEqual(byModel(resolveComputerUseCandidates({ tier: "light", env })), byModel([
			{ model: "openai-codex/gpt-6.1-terra", effort: "high" },
			{ model: "openai-codex/gpt-6.3-astra", effort: "medium" },
		]));

		// Claude only
		writeFileSync(authPath, JSON.stringify({ anthropic: { key: "k1" } }));
		assert.deepEqual(byModel(resolveEgoCandidates({ tier: "main", env })), byModel([
			{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
			{ model: "anthropic/claude-opus-5-5", effort: "high" },
		]));
		assert.deepEqual(byModel(resolveEgoCandidates({ tier: "light", env })), byModel([
			{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
			{ model: "anthropic/claude-haiku-5-5", effort: "high" },
		]));

		// API-only: DeepSeek + Google + xAI
		writeFileSync(authPath, JSON.stringify({ "b-ai": { key: "d1" }, google: { key: "g1" }, xai: { key: "x1" } }));
		assert.deepEqual(byModel(resolveEgoCandidates({ tier: "main", env })), byModel([
			{ model: "b-ai/deepseek-v4.1-flash", effort: null },
			{ model: "google/gemini-4-hydrogen", effort: "high" },
			{ model: "xai/grok-4.7", effort: "low" },
		]));
		assert.deepEqual(byModel(resolveComputerUseCandidates({ tier: "light", env })), byModel([
			{ model: "b-ai/deepseek-v4.1-flash", effort: null },
			{ model: "google/gemini-4-hydrogen", effort: "medium" },
			{ model: "xai/grok-4.7", effort: "low" },
		]));

		// xAI only
		writeFileSync(authPath, JSON.stringify({ xai: { key: "x1" } }));
		assert.deepEqual(resolveEgoCandidates({ tier: "main", env }), [{ model: "xai/grok-4.7", effort: "low" }]);
		assert.deepEqual(resolveComputerUseCandidates({ tier: "light", env }), [{ model: "xai/grok-4.7", effort: "low" }]);
	}));

test("prepareResearch routes browser_agent main/light tiers from agent-allocation for ego and aside", () =>
	withTempDir(async (dir) => {
		const configPath = join(dir, "browser-agent.json");
		const allocPath = join(dir, "agent-allocation.json");
		const prevCfg = process.env.RUBATO_BROWSER_AGENT_CONFIG;
		const prevAlloc = process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
		process.env.RUBATO_BROWSER_AGENT_CONFIG = configPath;
		process.env.RUBATO_AGENT_ALLOCATION_CONFIG = allocPath;
		try {
			writeBrowserAgentSettings({ backend: "ego" }, { configPath, platform: "darwin" });
			writeFileSync(allocPath, JSON.stringify({
				version: 1,
				considerQuota: true,
				seats: {
					workerMain: {
						usual: [{ model: "anthropic/claude-sonnet-5-5", effort: "high" }],
						reserve: [{ model: "openai-codex/gpt-6.2-sol", effort: "high" }],
					},
					workerLight: {
						usual: [{ model: "xai/grok-4.7", effort: "low" }],
						reserve: [],
					},
				},
				rules: [],
			}));

			const runMain = join(dir, "run-main");
			const runLight = join(dir, "run-light");
			const { mkdirSync } = await import("node:fs");
			mkdirSync(runMain, { recursive: true });
			mkdirSync(runLight, { recursive: true });

			const mainReq = await prepareResearch(BROWSER_AGENT, { prompt: "Inspect checkout flow", tier: "main" }, dir, runMain);
			assert.equal(mainReq.command, process.execPath);
			assert.equal(mainReq.args[0], EGO_BROWSER_RUNNER);
			assert.ok(mainReq.args.includes("--tier"));
			assert.ok(mainReq.args.includes("main"));
			assert.ok(mainReq.args.includes("--model=anthropic/claude-sonnet-5-5"));
			assert.ok(mainReq.args.includes("--effort=high"));
			assert.ok(mainReq.args.includes("--fallback-models=openai-codex/gpt-6.2-sol@high"));

			const lightReq = await prepareResearch(BROWSER_AGENT, { prompt: "Quick title check", tier: "light" }, dir, runLight);
			assert.ok(lightReq.args.includes("light"));
			assert.ok(lightReq.args.includes("--model=xai/grok-4.7"));
			assert.ok(lightReq.args.includes("--effort=low"));

			// Switch to aside: does not force ego model or effort unless explicitly requested
			writeBrowserAgentSettings({ backend: "aside" }, { configPath, platform: "darwin" });
			const asideReq = await prepareResearch(BROWSER_AGENT, { prompt: "Check pricing", tier: "main" }, dir, runMain);
			assert.equal(asideReq.command, "aside");
			assert.ok(!asideReq.args.some((a) => a.startsWith("--model=")));
			assert.ok(!asideReq.args.some((a) => a.startsWith("--effort=")));
		} finally {
			if (prevCfg === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
			else process.env.RUBATO_BROWSER_AGENT_CONFIG = prevCfg;
			if (prevAlloc === undefined) delete process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
			else process.env.RUBATO_AGENT_ALLOCATION_CONFIG = prevAlloc;
		}
	}));

test("computer-use status service and parallel job session isolation work end-to-end", () =>
	withTempDir(async (dir) => {
		const configPath = join(dir, "computer-use.json");
		const svc = createComputerUseService({
			configPath,
			platform: "darwin",
			detectInstalled: () => ({ cuaDriver: true }),
		});

		const initial = await svc.handle("status");
		assert.equal(initial.supported, true);
		assert.deepEqual(initial.installed, { cuaDriver: true });
		assert.equal("models" in initial, false);
		assert.equal("validTiers" in initial, false);

		const statusRes = await handleComputerUseRequest(
			svc,
			new Request("http://localhost/rubato/computer-use/status", { method: "GET" }),
		);
		assert.equal(statusRes.status, 200);
		const body = await statusRes.json();
		assert.equal(body.supported, true);
		assert.equal(body.installed.cuaDriver, true);

		const readBack = readComputerUseSettings({ configPath, platform: "darwin" });
		assert.equal(readBack.supported, true);

		if (process.platform === "darwin") {
			const allocPath = join(dir, "agent-allocation.json");
			writeFileSync(allocPath, JSON.stringify({
				version: 1,
				seats: {
					workerMain: { usual: [{ model: "anthropic/claude-sonnet-5-5", effort: "high" }], reserve: [] },
					workerLight: { usual: [{ model: "anthropic/claude-haiku-5-5", effort: "high" }], reserve: [] },
				},
				rules: [],
			}));
			const prevAlloc = process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
			process.env.RUBATO_AGENT_ALLOCATION_CONFIG = allocPath;
			try {
				const launched = [];
				const jobs = researchJobs({
					inlineRoot: () => join(dir, "inline"),
					isAlive: () => false,
					start(command, args, _cwd, stdoutPath, _stderrPath, done) {
						launched.push({ command, args });
						assert.ok(!args.includes("--session"));
						const tierIdx = args.indexOf("--tier");
						const session = `rubato-${String(launched.length).padStart(32, "0")}`;
						const tier = tierIdx >= 0 ? args[tierIdx + 1] : "main";
						writeFileSync(stdoutPath, `${JSON.stringify({
							ok: true,
							backend: "cua",
							tier,
							session,
							answer: `Verified ${session}`,
							model: "anthropic/claude-sonnet-5-5",
							effortSetting: "high",
							turns: 2,
						})}\n`);
						done({ code: 0, signal: null });
						return 1000 + launched.length;
					},
				});

				// Run two computer_use tasks in parallel -> distinct session labels
				const [r1, r2] = await Promise.all([
					jobs.run(COMPUTER_USE, { prompt: "Check Notes", tier: "main" }, dir),
					jobs.run(COMPUTER_USE, { prompt: "Check Calendar", tier: "light" }, dir),
				]);
				assert.equal(launched.length, 2);
				assert.equal(launched[0].args[0], CUA_WORKER_RUNNER);
				assert.equal(r1.result.ok, true);
				assert.equal(r2.result.ok, true);
				assert.notEqual(r1.result.session, r2.result.session);
				assert.equal(r1.result.tier, DEFAULT_COMPUTER_USE_TIER);
				assert.equal(r2.result.tier, DEFAULT_COMPUTER_USE_TIER);
				for (const { args } of launched) assert.ok(args.includes("--model=anthropic/claude-haiku-5-5"));
			} finally {
				if (prevAlloc === undefined) delete process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
				else process.env.RUBATO_AGENT_ALLOCATION_CONFIG = prevAlloc;
			}
		}
	}));

test("registerResearchTools exposes browser_agent tier and computer_use tool", () => {
	const registered = new Map();
	const pi = {
		on() {},
		registerTool(def) { registered.set(def.name, def); },
	};
	registerResearchTools(pi);
	assert.ok(registered.has(BROWSER_AGENT));
	assert.ok(registered.has(COMPUTER_USE));
	const browserSchema = registered.get(BROWSER_AGENT).parameters;
	const cuaSchema = registered.get(COMPUTER_USE).parameters;
	assert.ok(browserSchema.properties.tier);
	assert.ok(cuaSchema.properties.tier);
	assert.deepEqual(
		browserSchema.properties.tier.anyOf.map((x) => x.const),
		[...VALID_BROWSER_TIERS],
	);
	assert.deepEqual(
		cuaSchema.properties.tier.anyOf.map((x) => x.const),
		[...VALID_COMPUTER_USE_TIERS],
	);
});

test("explicit effort override takes precedence over unified seat effort for both ego and computer_use", () =>
	withTempDir((dir) => {
		const allocPath = join(dir, "agent-allocation.json");
		writeFileSync(allocPath, JSON.stringify({
			version: 1,
			seats: {
				workerMain: { usual: [{ model: "anthropic/claude-sonnet-5-5", effort: "high" }], reserve: [] },
				workerLight: { usual: [{ model: "anthropic/claude-haiku-5-5", effort: "high" }], reserve: [] },
			},
			rules: [],
		}));
		const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: allocPath };
		assert.deepEqual(resolveEgoCandidates({ tier: "main", env }), [{ model: "anthropic/claude-sonnet-5-5", effort: "high" }]);
		assert.deepEqual(
			resolveEgoCandidates({ tier: "main", env, explicitEffort: "minimal" }),
			[{ model: "anthropic/claude-sonnet-5-5", effort: "minimal" }],
		);
		assert.deepEqual(
			resolveComputerUseCandidates({ tier: "light", env, explicitEffort: "low" }),
			[{ model: "anthropic/claude-haiku-5-5", effort: "low" }],
		);
	}));

test("prepareResearch passes quota pools into browser_agent (ego) and computer_use for spreadQuota, priority order, and reserve fallback", () =>
	withTempDir(async (dir) => {
		const { mkdirSync } = await import("node:fs");
		const configPath = join(dir, "browser-agent.json");
		const allocPath = join(dir, "agent-allocation.json");
		const prevCfg = process.env.RUBATO_BROWSER_AGENT_CONFIG;
		const prevAlloc = process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
		process.env.RUBATO_BROWSER_AGENT_CONFIG = configPath;
		process.env.RUBATO_AGENT_ALLOCATION_CONFIG = allocPath;
		try {
			writeBrowserAgentSettings({ backend: "ego" }, { configPath, platform: "darwin" });
			writeFileSync(allocPath, JSON.stringify({
				version: 1,
				considerQuota: true,
				seats: {
					workerMain: {
						usual: [
							{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
							{ model: "agy/main/gemini-4-neon", effort: "medium" },
						],
						reserve: [{ model: "openai-codex/gpt-6.2-sol", effort: "high" }],
						spreadQuota: true,
					},
					workerLight: {
						models: [
							{ model: "anthropic/claude-haiku-5-5", effort: "high" },
							{ model: "agy/main/gemini-helium", effort: "medium" },
						],
					},
				},
				rules: [],
			}));

			const runSpread = join(dir, "run-spread");
			const runExhausted = join(dir, "run-exhausted");
			const runPriority = join(dir, "run-priority");
			mkdirSync(runSpread, { recursive: true });
			mkdirSync(runExhausted, { recursive: true });
			mkdirSync(runPriority, { recursive: true });

			// (a) spreadQuota: true with Neon outranking Claude -> Neon first
			const spreadPools = () => [
				{ label: "Claude", tier: 0, score: 12, out: false },
				{ label: "Neon", tier: 0, score: 92, out: false },
			];
			const egoSpread = await prepareResearch(BROWSER_AGENT, { prompt: "Spread check", tier: "main" }, dir, runSpread, { readPools: spreadPools });
			assert.ok(egoSpread.args.includes("--model=agy/main/gemini-4-neon"));
			assert.ok(egoSpread.args.includes("--effort=medium"));
			assert.ok(egoSpread.args.includes("--fallback-models=anthropic/claude-sonnet-5-5@high,openai-codex/gpt-6.2-sol@high"));

			if (computerUseSupportedOnPlatform()) {
				const cuaSpread = await prepareResearch(COMPUTER_USE, { prompt: "CUA spread", tier: "main" }, dir, runSpread, { readPools: spreadPools });
				assert.ok(cuaSpread.args.includes("--model=agy/main/gemini-helium"));
				assert.ok(cuaSpread.args.includes("--effort=medium"));
			}

			// (b) spreadQuota: true with Claude & Neon out -> reserve GPT-6.2 Sol
			const exhaustedPools = () => [
				{ label: "Claude", tier: 3, score: -Infinity, out: true },
				{ label: "Neon", tier: 3, score: -Infinity, out: true },
			];
			const egoReserve = await prepareResearch(BROWSER_AGENT, { prompt: "Reserve check", tier: "main" }, dir, runExhausted, { readPools: exhaustedPools });
			assert.ok(egoReserve.args.includes("--model=openai-codex/gpt-6.2-sol"));
			assert.ok(egoReserve.args.includes("--effort=high"));

			// (c) considerQuota: false -> ignores quota pools and rotates across the configured pool
			writeFileSync(allocPath, JSON.stringify({
				version: 1,
				considerQuota: false,
				seats: {
					workerMain: {
						usual: [
							{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
							{ model: "agy/main/gemini-4-neon", effort: "medium" },
						],
						reserve: [{ model: "openai-codex/gpt-6.2-sol", effort: "high" }],
						spreadQuota: false,
					},
				},
				rules: [],
			}));
			const egoPriority = await prepareResearch(BROWSER_AGENT, { prompt: "Priority check", tier: "main" }, dir, runPriority, { readPools: spreadPools });
			const pickedModel = egoPriority.args.find((a) => a.startsWith("--model="));
			assert.ok(
				pickedModel === "--model=anthropic/claude-sonnet-5-5"
				|| pickedModel === "--model=agy/main/gemini-4-neon"
				|| pickedModel === "--model=openai-codex/gpt-6.2-sol",
				`unexpected model: ${pickedModel}`,
			);
		} finally {
			if (prevCfg === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
			else process.env.RUBATO_BROWSER_AGENT_CONFIG = prevCfg;
			if (prevAlloc === undefined) delete process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
			else process.env.RUBATO_AGENT_ALLOCATION_CONFIG = prevAlloc;
		}
	}));

test("resolveWorkerNode prefers standalone Node under Electron and falls back cleanly", () => {
	const electronBin = "/Applications/Rubato.app/Contents/MacOS/Rubato";
	// Non-Electron runtime keeps process.execPath untouched.
	assert.deepEqual(
		resolveWorkerNode({ isElectron: false, execPath: "/usr/local/bin/node", platform: "darwin" }),
		{ command: "/usr/local/bin/node", stripElectronNode: false },
	);
	// Packaged Electron picks Homebrew/standalone Node and strips ELECTRON_RUN_AS_NODE.
	assert.deepEqual(
		resolveWorkerNode({
			isElectron: true,
			execPath: electronBin,
			platform: "darwin",
			env: { PATH: "/usr/bin:/bin" },
			isExecutable: (candidate) => candidate === "/opt/homebrew/bin/node",
		}),
		{ command: "/opt/homebrew/bin/node", stripElectronNode: true },
	);
	// Packaged Electron without any standalone Node falls back to Electron execPath.
	assert.deepEqual(
		resolveWorkerNode({
			isElectron: true,
			execPath: electronBin,
			platform: "darwin",
			env: { PATH: "/usr/bin:/bin" },
			isExecutable: () => false,
		}),
		{ command: electronBin, stripElectronNode: false },
	);
});

test("computerUseSupportedOnPlatform enables macOS and Windows and buildWorkerEnv adds Windows cua-driver PATH", () => {
	assert.equal(computerUseSupportedOnPlatform("darwin"), true);
	assert.equal(computerUseSupportedOnPlatform("win32"), true);
	assert.equal(computerUseSupportedOnPlatform("linux"), false);

	const winEnv = buildWorkerEnv(
		{ USERPROFILE: "C:\\Users\\example", LOCALAPPDATA: "C:\\Users\\example\\AppData\\Local", Path: "C:\\Windows\\System32" },
		"win32",
	);
	assert.ok(winEnv.Path.includes(join("C:\\Users\\example\\AppData\\Local", "Programs", "Cua", "cua-driver", "bin")));
	assert.ok(winEnv.Path.includes(join("C:\\Users\\example", ".cua-driver", "packages", "current")));
	assert.ok(winEnv.Path.includes(join("C:\\Users\\example\\AppData\\Local", "cua-driver")));
	assert.ok(winEnv.Path.includes("C:\\Windows\\System32"));
	assert.equal(winEnv.PATH, undefined);
});

test("buildCuaWorkerSystemPrompt embeds canonical Cua SKILL.md as SSOT and keeps Rubato behavioral contract", () =>
	withTempDir((dir) => {
		const skillFile = join(dir, "SKILL.md");
		writeFileSync(
			skillFile,
			"---\nname: cua-driver\ndescription: test\n---\n\n# Canonical Cua Skill\nUse run_steps with observe:{}.\n",
			"utf8",
		);
		const resolved = resolveCuaCanonicalSkill({ env: { CUA_DRIVER_SKILL_PATH: skillFile }, platform: "darwin" });
		assert.ok(resolved);
		assert.equal(resolved.path, skillFile);
		assert.doesNotMatch(resolved.content, /^---/);
		assert.match(resolved.content, /# Canonical Cua Skill/);

		const macPrompt = buildCuaWorkerSystemPrompt("cua-test-1", new Date(), {
			platform: "darwin",
			env: { CUA_DRIVER_SKILL_PATH: skillFile },
		});
		assert.doesNotMatch(macPrompt, /cua-driver call <tool> --json/);
		assert.equal(macPrompt, buildCuaWorkerSystemPrompt("cua-other", new Date(0), {
			platform: "darwin", env: { CUA_DRIVER_SKILL_PATH: skillFile },
		}));
		assert.doesNotMatch(macPrompt, /cua-test-1|Local date\/time:/);
		assert.ok(macPrompt.includes(readFileSync(skillFile, "utf8")));
		const contract = macPrompt.split("## Cua Driver Canonical Guide")[0];
		for (const rule of ['run_steps', 'observe:{}', 'query', 'max_elements', 'since:"latest"', 'post_action_wait:"none"', 'set_value', 'keychain']) {
			assert.ok(contract.includes(rule), rule);
		}
		assert.match(macPrompt, /# Canonical Cua Skill/);
		assert.match(macPrompt, /Use run_steps with observe/);
		assert.match(macPrompt, /SecurityAgent/);
		assert.match(macPrompt, /window_id/);
		assert.match(macPrompt, /CuaDriver\.app/);
		assert.match(macPrompt, /compact fact card/i);

		// Windows prompt uses Windows daemon instructions and cleanly falls back when SKILL.md is absent
		const winPrompt = buildCuaWorkerSystemPrompt("cua-win-1", new Date(), {
			platform: "win32",
			cuaSkill: null,
		});
		assert.match(winPrompt, /Windows computer-use worker/);
		assert.match(winPrompt, /Start-Process.*unavailable/);
		assert.match(winPrompt, /cua-driver\.exe/);
		assert.match(winPrompt, /get_guide/);
		assert.doesNotMatch(winPrompt, /CuaDriver\.app|post_action_wait/);
	}));

test("desktop user prompt carries only this job's session, local clock and task", () => {
	const date = new Date(2026, 5, 12, 14, 37);
	const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	const prompt = buildCuaWorkerUserPrompt("cua-alpha", "Read the title", date);
	assert.match(prompt, /^## Desktop runtime\nSession label: cua-alpha\nLocal date\/time: .*2026.*14:37/);
	assert.ok(prompt.endsWith(`(${tz})\n\nRead the title`));
});
