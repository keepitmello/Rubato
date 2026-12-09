import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	VALID_BROWSER_TIERS,
	readBrowserAgentSettings,
	resolveDefaultEgoModel,
	resolveEgoModelForTier,
	resolveEgoThinkingForTier,
	resolveWorkerNode,
	writeBrowserAgentSettings,
} from "./src/research/browser-agent-config.mjs";
import {
	VALID_COMPUTER_USE_TIERS,
	computerUseSupportedOnPlatform,
	readComputerUseSettings,
	resolveComputerUseModelForTier,
	resolveComputerUseThinkingForTier,
	resolveDefaultComputerUseModel,
	writeComputerUseSettings,
} from "./src/research/computer-use-config.mjs";
import {
	buildCuaWorkerSystemPrompt,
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

test("browser-agent-config supports per-tier egoModels and stays backward-compatible with legacy egoModel", () =>
	withTempDir((dir) => {
		const configPath = join(dir, "browser-agent.json");
		// Legacy config with only egoModel
		writeFileSync(configPath, JSON.stringify({ backend: "ego", egoModel: "xai/grok-4.7", egoThinking: "low" }));
		const migrated = readBrowserAgentSettings({ configPath, platform: "darwin" });
		assert.equal(migrated.egoModel, "xai/grok-4.7");
		assert.equal(migrated.egoModels.standard, "xai/grok-4.7");
		assert.equal(migrated.egoModels.deep, null);

		// Update individual tiers
		const updated = writeBrowserAgentSettings(
			{ egoModels: { fast: "anthropic/claude-haiku-5-5", deep: "openai-codex/gpt-6.2-sol", visual: "anthropic/claude-sonnet-5-5" } },
			{ configPath, platform: "darwin" },
		);
		assert.deepEqual(updated.egoModels, {
			fast: "anthropic/claude-haiku-5-5",
			standard: "xai/grok-4.7",
			deep: "openai-codex/gpt-6.2-sol",
			visual: "anthropic/claude-sonnet-5-5",
		});
		assert.equal(resolveEgoModelForTier(updated, "fast"), "anthropic/claude-haiku-5-5");
		assert.equal(resolveEgoModelForTier(updated, "deep"), "openai-codex/gpt-6.2-sol");
		assert.equal(resolveEgoModelForTier(updated, "visual"), "anthropic/claude-sonnet-5-5");
		assert.equal(resolveEgoThinkingForTier(updated, "fast"), "low");
		assert.equal(resolveEgoThinkingForTier(updated, "deep"), "high");
		assert.equal(resolveEgoThinkingForTier(updated, "visual"), "medium");
		assert.equal(resolveEgoThinkingForTier(updated, "deep", "minimal"), "minimal");

		// Reject unknown tier
		assert.throws(
			() => writeBrowserAgentSettings({ egoModels: { turbo: "xai/grok-4.7" } }, { configPath, platform: "darwin" }),
			/Unknown browser tier/,
		);
	}));

test("auto model defaults follow benchmark-backed matrix across subscription combinations", () =>
	withTempDir((dir) => {
		const authPath = join(dir, "auth.json");
		const env = { PI_CODING_AGENT_DIR: dir };

		// Claude + Codex + Gemini + xAI
		writeFileSync(authPath, JSON.stringify({
			anthropic: { key: "k1" },
			"openai-codex": { access: "t1" },
			google: { key: "g1" },
			xai: { key: "x1" },
		}));
		assert.equal(resolveDefaultEgoModel(env, "fast"), "anthropic/claude-haiku-5-5");
		assert.equal(resolveDefaultEgoModel(env, "standard"), "anthropic/claude-sonnet-5-5");
		assert.equal(resolveDefaultEgoModel(env, "deep"), "openai-codex/gpt-6.2-sol");
		assert.equal(resolveDefaultEgoModel(env, "visual"), "anthropic/claude-sonnet-5-5");
		assert.equal(resolveDefaultComputerUseModel(env, "fast"), "anthropic/claude-haiku-5-5");
		assert.equal(resolveDefaultComputerUseModel(env, "standard"), "anthropic/claude-sonnet-5-5");
		assert.equal(resolveDefaultComputerUseModel(env, "deep"), "anthropic/claude-opus-5-5");
		assert.equal(resolveDefaultComputerUseModel(env, "visual"), "anthropic/claude-sonnet-5-5");

		// Codex only
		writeFileSync(authPath, JSON.stringify({ "openai-codex": { access: "t1" } }));
		assert.equal(resolveDefaultEgoModel(env, "fast"), "openai-codex/gpt-6-luna");
		assert.equal(resolveDefaultEgoModel(env, "standard"), "openai-codex/gpt-6.2-sol");
		assert.equal(resolveDefaultEgoModel(env, "deep"), "openai-codex/gpt-6.2-sol");
		assert.equal(resolveDefaultComputerUseModel(env, "fast"), "openai-codex/gpt-6.2-sol");
		assert.equal(resolveDefaultComputerUseModel(env, "deep"), "openai-codex/gpt-6.2-sol");

		// Claude only
		writeFileSync(authPath, JSON.stringify({ anthropic: { key: "k1" } }));
		assert.equal(resolveDefaultEgoModel(env, "fast"), "anthropic/claude-haiku-5-5");
		assert.equal(resolveDefaultEgoModel(env, "standard"), "anthropic/claude-sonnet-5-5");
		assert.equal(resolveDefaultEgoModel(env, "deep"), "anthropic/claude-opus-5-5");
		assert.equal(resolveDefaultEgoModel(env, "visual"), "anthropic/claude-sonnet-5-5");

		// Gemini only (Hydrogen preferred over Argon)
		writeFileSync(authPath, JSON.stringify({ google: { key: "g1" }, "google-vertex": { access: "v1" } }));
		assert.equal(resolveDefaultEgoModel(env, "fast"), "google/gemini-4-hydrogen");
		assert.equal(resolveDefaultEgoModel(env, "standard"), "google/gemini-4-hydrogen");
		assert.equal(resolveDefaultComputerUseModel(env, "standard"), "google/gemini-4-hydrogen");

		// xAI only
		writeFileSync(authPath, JSON.stringify({ xai: { key: "x1" } }));
		assert.equal(resolveDefaultEgoModel(env, "standard"), "xai/grok-4.7");
		assert.equal(resolveDefaultComputerUseModel(env, "visual"), "xai/grok-4.7");
	}));

test("prepareResearch routes browser_agent tiers cleanly for ego and aside", () =>
	withTempDir(async (dir) => {
		const configPath = join(dir, "browser-agent.json");
		const prevCfg = process.env.RUBATO_BROWSER_AGENT_CONFIG;
		process.env.RUBATO_BROWSER_AGENT_CONFIG = configPath;
		try {
			writeBrowserAgentSettings(
				{
					backend: "ego",
					egoModels: {
						fast: "xai/grok-4.7",
						deep: "openai-codex/gpt-6.2-sol",
						visual: "anthropic/claude-sonnet-5-5",
					},
					egoThinking: "low",
				},
				{ configPath, platform: "darwin" },
			);

			const runVisual = join(dir, "run-visual");
			const runDeep = join(dir, "run-deep");
			const { mkdirSync } = await import("node:fs");
			mkdirSync(runVisual, { recursive: true });
			mkdirSync(runDeep, { recursive: true });

			const visualReq = await prepareResearch(BROWSER_AGENT, { prompt: "Inspect captcha", tier: "visual" }, dir, runVisual);
			assert.equal(visualReq.command, process.execPath);
			assert.equal(visualReq.args[0], EGO_BROWSER_RUNNER);
			assert.ok(visualReq.args.includes("--tier"));
			assert.ok(visualReq.args.includes("visual"));
			assert.ok(visualReq.args.includes("--model=anthropic/claude-sonnet-5-5"));
			assert.ok(visualReq.args.includes("--effort=medium"));

			const deepReq = await prepareResearch(BROWSER_AGENT, { prompt: "Cross-check 5 docs", tier: "deep" }, dir, runDeep);
			assert.ok(deepReq.args.includes("--model=openai-codex/gpt-6.2-sol"));
			assert.ok(deepReq.args.includes("--effort=high"));

			// Switch to aside: does not force ego model, boosts deep effort to high when effort omitted
			writeBrowserAgentSettings({ backend: "aside" }, { configPath, platform: "darwin" });
			const asideReq = await prepareResearch(BROWSER_AGENT, { prompt: "Deep check", tier: "deep" }, dir, runDeep);
			assert.equal(asideReq.command, "aside");
			assert.ok(asideReq.args.includes("--effort=high"));
			assert.ok(!asideReq.args.some((a) => a.startsWith("--model=")));
		} finally {
			if (prevCfg === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
			else process.env.RUBATO_BROWSER_AGENT_CONFIG = prevCfg;
		}
	}));

test("computer-use config, service, and parallel job session isolation work end-to-end", () =>
	withTempDir(async (dir) => {
		const configPath = join(dir, "computer-use.json");
		const svc = createComputerUseService({
			configPath,
			platform: "darwin",
			detectInstalled: () => ({ cuaDriver: true }),
		});

		const initial = await svc.handle("status");
		assert.equal(initial.supported, true);
		assert.deepEqual(initial.validTiers, [...VALID_COMPUTER_USE_TIERS]);
		assert.equal(initial.models.visual, null);

		const req = new Request("http://localhost/rubato/computer-use/update", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				models: { fast: "xai/grok-4.7", visual: "anthropic/claude-sonnet-5-5" },
				thinking: "medium",
			}),
		});
		const res = await handleComputerUseRequest(svc, req);
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.models.fast, "xai/grok-4.7");
		assert.equal(body.models.visual, "anthropic/claude-sonnet-5-5");
		assert.equal(body.thinking, "medium");

		const readBack = readComputerUseSettings({ configPath, platform: "darwin" });
		assert.equal(resolveComputerUseModelForTier(readBack, "visual"), "anthropic/claude-sonnet-5-5");
		assert.equal(resolveComputerUseThinkingForTier(readBack, "deep"), "high");

		// Prompt embeds unique session label
		const sysPrompt = buildCuaWorkerSystemPrompt("cua-alpha");
		assert.match(sysPrompt, /"session":"cua-alpha"/);

		if (process.platform === "darwin") {
			const prevCfg = process.env.RUBATO_COMPUTER_USE_CONFIG;
			process.env.RUBATO_COMPUTER_USE_CONFIG = configPath;
			try {
				const launched = [];
				const jobs = researchJobs({
					inlineRoot: () => join(dir, "inline"),
					isAlive: () => false,
					start(command, args, _cwd, stdoutPath, _stderrPath, done) {
						launched.push({ command, args });
						const sessionIdx = args.indexOf("--session");
						const tierIdx = args.indexOf("--tier");
						const session = sessionIdx >= 0 ? args[sessionIdx + 1] : "cua-x";
						const tier = tierIdx >= 0 ? args[tierIdx + 1] : "standard";
						writeFileSync(stdoutPath, `${JSON.stringify({
							ok: true,
							backend: "cua",
							tier,
							session,
							answer: `Verified ${session}`,
							model: "anthropic/claude-sonnet-5-5",
							effortSetting: "medium",
							turns: 2,
						})}\n`);
						done({ code: 0, signal: null });
						return 1000 + launched.length;
					},
				});

				// Run two computer_use tasks in parallel -> distinct session labels
				const [r1, r2] = await Promise.all([
					jobs.run(COMPUTER_USE, { prompt: "Check Notes", tier: "visual" }, dir),
					jobs.run(COMPUTER_USE, { prompt: "Check Calendar", tier: "fast" }, dir),
				]);
				assert.equal(launched.length, 2);
				assert.equal(launched[0].args[0], CUA_WORKER_RUNNER);
				assert.equal(r1.result.ok, true);
				assert.equal(r2.result.ok, true);
				assert.notEqual(r1.result.session, r2.result.session);
				assert.equal(r1.result.tier, "visual");
				assert.equal(r2.result.tier, "fast");
			} finally {
				if (prevCfg === undefined) delete process.env.RUBATO_COMPUTER_USE_CONFIG;
				else process.env.RUBATO_COMPUTER_USE_CONFIG = prevCfg;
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

test("manual per-tier reasoning effort is preserved and never overridden by Auto defaults", () =>
	withTempDir((dir) => {
		const baPath = join(dir, "browser-agent.json");
		const ba = writeBrowserAgentSettings(
			{ egoThinkingByTier: { deep: "minimal", visual: "low", fast: "high" } },
			{ configPath: baPath, platform: "darwin" },
		);
		assert.equal(resolveEgoThinkingForTier(ba, "deep"), "minimal");
		assert.equal(resolveEgoThinkingForTier(ba, "visual"), "low");
		assert.equal(resolveEgoThinkingForTier(ba, "fast"), "high");
		assert.equal(resolveEgoThinkingForTier(ba, "standard"), "low");

		// Resetting deep back to null restores Auto (high)
		const baReset = writeBrowserAgentSettings(
			{ egoThinkingByTier: { deep: null } },
			{ configPath: baPath, platform: "darwin" },
		);
		assert.equal(resolveEgoThinkingForTier(baReset, "deep"), "high");

		const cuaPath = join(dir, "computer-use.json");
		const cua = writeComputerUseSettings(
			{ thinkingByTier: { deep: "low", visual: "minimal" } },
			{ configPath: cuaPath, platform: "darwin" },
		);
		assert.equal(resolveComputerUseThinkingForTier(cua, "deep"), "low");
		assert.equal(resolveComputerUseThinkingForTier(cua, "visual"), "minimal");
		// Untouched fast still uses Auto (low)
		assert.equal(resolveComputerUseThinkingForTier(cua, "fast"), "low");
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
		{ USERPROFILE: "C:\\Users\\wy", LOCALAPPDATA: "C:\\Users\\wy\\AppData\\Local", Path: "C:\\Windows\\System32" },
		"win32",
	);
	assert.ok(winEnv.Path.includes(join("C:\\Users\\wy\\AppData\\Local", "Programs", "Cua", "cua-driver", "bin")));
	assert.ok(winEnv.Path.includes(join("C:\\Users\\wy", ".cua-driver", "packages", "current")));
	assert.ok(winEnv.Path.includes(join("C:\\Users\\wy\\AppData\\Local", "cua-driver")));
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
		assert.match(macPrompt, /"session":"cua-test-1"/);
		assert.match(macPrompt, /# Canonical Cua Skill/);
		assert.match(macPrompt, /Use run_steps with observe/);
		assert.match(macPrompt, /SecurityAgent/);
		assert.match(macPrompt, /window_id/);
		assert.match(macPrompt, /CuaDriver\.app/);

		// Windows prompt uses Windows daemon instructions and cleanly falls back when SKILL.md is absent
		const winPrompt = buildCuaWorkerSystemPrompt("cua-win-1", new Date(), {
			platform: "win32",
			cuaSkill: null,
		});
		assert.match(winPrompt, /Windows computer-use worker/);
		assert.match(winPrompt, /cua-driver\.exe/);
		assert.match(winPrompt, /get_guide/);
		assert.doesNotMatch(winPrompt, /CuaDriver\.app/);
	}));
