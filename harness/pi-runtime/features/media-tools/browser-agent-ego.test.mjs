import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	BrowserAgentSettingsError,
	inactiveBrowserCommand,
	readBrowserAgentSettings,
	writeBrowserAgentSettings,
} from "./src/research/browser-agent-config.mjs";
import {
	EGO_WORKER_SYSTEM_PROMPT,
	normalizeThinkingLevel,
	parsePiJsonOutput,
	resolvePiCliPath,
} from "./src/research/ego-browser-run.mjs";
import { registerResearchTools } from "./src/research/index.mjs";
import { BROWSER_AGENT, EGO_BROWSER_RUNNER, researchJobs } from "./src/research/jobs.mjs";

function makeTmpDir(t) {
	const dir = mkdtempSync(join(tmpdir(), "rubato-ego-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("browser-agent config defaults to ego with no setting on macOS and Windows", (t) => {
	const dir = makeTmpDir(t);
	const configPath = join(dir, "browser-agent.json");
	for (const platform of ["darwin", "win32"]) {
		const options = { configPath, platform };
		const fresh = readBrowserAgentSettings(options);
		assert.equal(fresh.effectiveBackend, "ego");
		assert.equal(fresh.savedBackend, null);
		assert.equal(fresh.asideSupported, true);
		assert.equal(writeBrowserAgentSettings({ backend: "aside" }, options).effectiveBackend, "aside");
		assert.equal(writeBrowserAgentSettings({}, options).savedBackend, "aside");
		const reset = writeBrowserAgentSettings({ backend: null }, options);
		assert.equal(reset.savedBackend, null);
		assert.equal(reset.effectiveBackend, "ego");
	}
});

test("inactiveBrowserCommand allows ego-browser inside an active ego worker even when aside is selected", (t) => {
	const dir = makeTmpDir(t);
	const configPath = join(dir, "browser-agent.json");
	writeBrowserAgentSettings({ backend: "aside" }, { configPath, platform: "darwin" });
	const envAside = { HOME: dir, RUBATO_BROWSER_AGENT_CONFIG: configPath };
	assert.equal(inactiveBrowserCommand("ego-browser", envAside), true);
	assert.equal(inactiveBrowserCommand("ego-browser", { ...envAside, RUBATO_BROWSER_WORKER: "ego" }), false);
	assert.equal(inactiveBrowserCommand("aside", { ...envAside, RUBATO_BROWSER_WORKER: "ego" }), false);
});

test("browser-agent config allows selecting aside or ego on Windows", (t) => {
	const dir = makeTmpDir(t);
	const configPath = join(dir, "browser-agent.json");

	const winAside = writeBrowserAgentSettings(
		{ backend: "aside" },
		{ configPath, platform: "win32" },
	);
	assert.equal(winAside.effectiveBackend, "aside");
	assert.equal(winAside.asideSupported, true);

	const winRead = readBrowserAgentSettings({ configPath, platform: "win32" });
	assert.equal(winRead.effectiveBackend, "aside");

	const winEgo = writeBrowserAgentSettings({ backend: "ego" }, { configPath, platform: "win32" });
	assert.equal(winEgo.effectiveBackend, "ego");
	assert.throws(
		() => writeBrowserAgentSettings({ backend: "chrome" }, { configPath, platform: "win32" }),
		BrowserAgentSettingsError,
	);
});

test("ego-browser-run helpers normalize effort and parse pi JSON stream", () => {
	assert.equal(normalizeThinkingLevel("ultrabrowse"), "high");
	assert.equal(normalizeThinkingLevel("fast"), "low");
	assert.equal(normalizeThinkingLevel("standard"), "medium");
	assert.equal(normalizeThinkingLevel("unknown", "low"), "low");
	assert.ok(resolvePiCliPath(), "resolvePiCliPath should locate pi-coding-agent CLI");

	const sample = [
		JSON.stringify({ type: "turn_end", message: { usage: { input: 1000, output: 200, cacheRead: 500 } } }),
		JSON.stringify({ type: "turn_end", message: { usage: { input: 500, output: 150, cacheRead: 1200 } } }),
		JSON.stringify({
			type: "agent_end",
			messages: [
				{ role: "user", content: [{ type: "text", text: "hi" }] },
				{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Final extracted answer" }] },
			],
		}),
	].join("\n");

	const parsed = parsePiJsonOutput(sample);
	assert.equal(parsed.answer, "Final extracted answer");
	assert.equal(parsed.turns, 2);
	assert.deepEqual(parsed.usage, { input: 1500, output: 350, cacheRead: 1700 });
	assert.match(EGO_WORKER_SYSTEM_PROMPT, /compact fact card/i);
	assert.match(EGO_WORKER_SYSTEM_PROMPT, /write them to a local file/i);
});

test("browser_agent delegates to ego-browser-run using unified agent-allocation workerMain/workerLight", async (t) => {
	const dir = makeTmpDir(t);
	const configPath = join(dir, "browser-agent.json");
	const allocPath = join(dir, "agent-allocation.json");
	writeBrowserAgentSettings({ backend: "ego" }, { configPath, platform: "darwin" });
	writeFileSync(allocPath, JSON.stringify({
		version: 1,
		seats: {
			workerMain: {
				usual: [{ model: "xai/grok-4.7", effort: "low" }],
				reserve: [{ model: "openai-codex/gpt-6.2-sol", effort: "high" }],
			},
		},
		rules: [],
	}));
	const prevEnv = process.env.RUBATO_BROWSER_AGENT_CONFIG;
	const prevAllocEnv = process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
	process.env.RUBATO_BROWSER_AGENT_CONFIG = configPath;
	process.env.RUBATO_AGENT_ALLOCATION_CONFIG = allocPath;
	t.after(() => {
		if (prevEnv === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
		else process.env.RUBATO_BROWSER_AGENT_CONFIG = prevEnv;
		if (prevAllocEnv === undefined) delete process.env.RUBATO_AGENT_ALLOCATION_CONFIG;
		else process.env.RUBATO_AGENT_ALLOCATION_CONFIG = prevAllocEnv;
	});

	const calls = [];
	const tools = new Map();
	const jobs = researchJobs({
		workerOptions: { platform: "darwin", installed: { ego: true, aside: true } },
		inlineRoot: () => join(dir, "inline"),
		notifyMirror: async () => {},
		start(command, args, cwd, stdout, stderr, done) {
			calls.push({ command, args, cwd, stdout, stderr, done });
			return 4242;
		},
		isAlive: () => false,
		interval: 10,
	});
	t.after(() => jobs.close());
	registerResearchTools({ on() {}, registerTool: (v) => tools.set(v.name, v), sendMessage() {} }, jobs);

	const pending = tools.get(BROWSER_AGENT).execute(
		"call-ego-1",
		{ prompt: "Check example.com title" },
		undefined,
		undefined,
		{ cwd: dir, sessionManager: { getSessionFile: () => undefined } },
	);
	while (calls.length === 0) await new Promise((r) => setTimeout(r, 10));

	assert.equal(calls[0].command, process.execPath);
	assert.equal(calls[0].args[0], EGO_BROWSER_RUNNER);
	assert.ok(calls[0].args.includes("main"));
	assert.ok(calls[0].args.includes("--model=xai/grok-4.7"));
	assert.ok(calls[0].args.includes("--effort=low"));
	assert.ok(calls[0].args.includes("--fallback-models=openai-codex/gpt-6.2-sol@high"));
	const promptIdx = calls[0].args.indexOf("--prompt-file");
	assert.equal(readFileSync(calls[0].args[promptIdx + 1], "utf8"), "Check example.com title");

	writeFileSync(calls[0].stdout, JSON.stringify({
		ok: true,
		backend: "ego",
		answer: "Example Domain (https://example.com)",
		model: "xai/grok-4.7",
		effortSetting: "low",
		turns: 2,
		usage: { input: 800, output: 120, cacheRead: 400 },
	}));
	calls[0].done({ code: 0, signal: null });

	const res = await pending;
	assert.equal(res.isError, undefined);
	assert.match(res.content[0].text, /ego \(lite\)/);
	assert.match(res.content[0].text, /Example Domain/);
	assert.equal(res.details.backend, "ego");
});
