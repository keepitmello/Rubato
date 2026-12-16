import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	agyModelSlug,
	isZeroTurnFailoverError,
	readBlockedProviders,
	runAgyWorker,
	runWorkerWithFailover,
} from "./src/research/worker-models.mjs";
import { withDesktop } from "./src/research/desktop-runtime.mjs";
import { terminateTree } from "./src/research/desktop-process.mjs";
import { resolveComputerUseCandidates } from "./src/research/computer-use-config.mjs";
import { prepareResearch, COMPUTER_USE } from "./src/research/jobs.mjs";
import { parseAsideStderrToProgress, workerFiles } from "./src/research/worker-control.mjs";
import { parsePiJsonOutput } from "./src/research/ego-browser-run.mjs";

function makeFakeAgyBinary(dir) {
	const bin = join(dir, "agy");
	const script = `#!/usr/bin/env node
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
let activeModel = "gemini-4-hydrogen";
let loadedSession = null;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "agy-sess-1",
        configOptions: [
          { id: "model", currentValue: activeModel, options: ["gemini-4-neon", "gemini-4-hydrogen"] },
          { id: "thinking", category: "thought_level", currentValue: "low", options: ["low", "medium", "high"] },
        ],
      },
    });
  } else if (msg.method === "session/load") {
    if (msg.params.sessionId === "missing-history") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "history unavailable" } });
      return;
    }
    loadedSession = msg.params.sessionId;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: loadedSession,
        configOptions: [{ id: "model", currentValue: activeModel }],
      },
    });
  } else if (msg.method === "session/set_config_option") {
    if (msg.params.configId === "model") activeModel = msg.params.value;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { configOptions: [{ id: "model", currentValue: activeModel }] },
    });
  } else if (msg.method === "session/prompt") {
    if (msg.params.prompt[0].text === "hold") {
      process.on("SIGTERM", () => {});
      const tool = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});process.send('ready');setInterval(()=>{},1000)"], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
      tool.on("message", () => send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", title: "read", rawInput: { pid: tool.pid } } } }));
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "bash", rawInput: { command: "cua-driver call click --json" } } },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", title: "bash", status: "completed", rawOutput: "ok" } },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "AGY_OK:" + activeModel + ":" + (loadedSession || "fresh") } } },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`;
	writeFileSync(bin, script, "utf8");
	chmodSync(bin, 0o755);
	return bin;
}

test("runAgyWorker executes agy/gemini-* via ACP JSON-RPC and supports session resume", async () => {
	const dir = mkdtempSync(join(tmpdir(), "rubato-agy-worker-"));
	try {
		const fakeAgy = makeFakeAgyBinary(dir);
		const progressEvents = [];
		const env = {
			HOME: dir,
			PATH: process.env.PATH,
			RUBATO_AGY_BINARY: fakeAgy,
			RUBATO_T3_STATE_DIR: join(dir, "t3-state"),
		};

		const first = await runAgyWorker({
			prompt: "Click send in KakaoTalk",
			systemPrompt: "You are a worker.",
			model: "agy/gemini-4-neon",
			effort: "medium",
			cwd: dir,
			env,
			timeoutMs: 15_000,
			onProgress: (chunk) => progressEvents.push(chunk),
		});
		assert.equal(first.ok, true);
		assert.equal(first.sessionId, "agy-sess-1");
		assert.equal(first.answer, "AGY_OK:gemini-4-neon:fresh");
		assert.ok(progressEvents.some((line) => line.includes("tool_execution_start")));

		const resumed = await runAgyWorker({
			prompt: "Send a follow-up line",
			model: "agy/gemini-4-neon",
			cwd: dir,
			env,
			timeoutMs: 15_000,
			resumeSessionId: first.sessionId,
		});
		assert.equal(resumed.ok, true);
		assert.equal(resumed.answer, "AGY_OK:gemini-4-neon:agy-sess-1");
		const missing = await runAgyWorker({ prompt: "do not start over", model: "agy/gemini-4-neon", cwd: dir, env, resumeSessionId: "missing-history" });
		assert.equal(missing.ok, false);
		assert.match(missing.error, /history unavailable/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("runWorkerWithFailover fails over on 0-turn provider errors but never duplicates after turns > 0", async () => {
	assert.equal(agyModelSlug("agy/main/gemini-4-neon"), "gemini-4-neon");
	assert.equal(agyModelSlug("agy/gemini-4-neon"), "gemini-4-neon");
	assert.equal(isZeroTurnFailoverError("Anthropic OAuth account_on_hold", 0), true);
	assert.equal(isZeroTurnFailoverError('Model "agy/gemini-4-neon" not found', 0), true);
	assert.equal(isZeroTurnFailoverError("Anthropic OAuth account_on_hold", 1), false);

	const seen = [];
	const recovered = await runWorkerWithFailover({
		candidates: [
			{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
			{ model: "agy/main/gemini-4-neon", effort: "medium" },
		],
		runCandidate: async (model, _idx, entry) => {
			seen.push({ model, effort: entry.effort });
			if (model.startsWith("anthropic/")) {
				return { ok: false, turns: 0, error: "403 account_on_hold" };
			}
			return { ok: true, turns: 2, answer: "Done via fallback", effortSetting: entry.effort };
		},
	});
	assert.equal(recovered.ok, true);
	assert.equal(recovered.model, "agy/main/gemini-4-neon");
	assert.equal(recovered.effortSetting, "medium");
	assert.deepEqual(seen, [
		{ model: "anthropic/claude-sonnet-5-5", effort: "high" },
		{ model: "agy/main/gemini-4-neon", effort: "medium" },
	]);
	assert.equal(recovered.failedOverFrom?.length, 1);

	const noDupSeen = [];
	const dir = mkdtempSync(join(tmpdir(), "rubato-partial-"));
	try {
		writeFileSync(
			workerFiles(dir).progress,
			`${JSON.stringify({ time: "2026-12-03T00:00:00Z", event: "tool_execution_start", tool: "bash", args: { command: "cua-driver call click --json" } })}\n`,
		);
		const stoppedMidRun = await runWorkerWithFailover({
			candidates: ["anthropic/claude-sonnet-5-5", "openai-codex/gpt-6.2-sol"],
			dir,
			runCandidate: async (model) => {
				noDupSeen.push(model);
				return { ok: false, turns: 1, error: "429 rate_limit" };
			},
		});
		assert.equal(stoppedMidRun.ok, false);
		assert.deepEqual(noDupSeen, ["anthropic/claude-sonnet-5-5"]);
		assert.equal(stoppedMidRun.partialSteps?.[0]?.summary, "cua-driver click");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("credential-pool-state deprioritizes blocked providers without mutating configured tier order", () => {
	const dir = mkdtempSync(join(tmpdir(), "rubato-pool-"));
	try {
		const agentDir = join(dir, ".rubato-pi", "agent");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "auth.json"), JSON.stringify({
			anthropic: { access: "tok" },
			"openai-codex": { access: "tok" },
		}));
		writeFileSync(join(agentDir, "credential-pool-state.json"), JSON.stringify({
			schemaVersion: 1,
			installationKey: "k",
			providers: {
				anthropic: {
					lanes: { stored: { slots: { default: { blockReason: "auth_error" } } } },
				},
			},
		}));
		const blocked = readBlockedProviders(agentDir);
		assert.equal(blocked.has("anthropic"), true);

		const env = { HOME: dir, PI_CODING_AGENT_DIR: agentDir, PATH: "" };
		const candidates = resolveComputerUseCandidates({ tier: "main", env });
		assert.deepEqual(candidates[0], { model: "openai-codex/gpt-6.1-terra", effort: "high" });
		assert.deepEqual(candidates[1], { model: "anthropic/claude-sonnet-5-5", effort: "high" });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("prepareResearch carries continue_id worker session context and parseAsideStderrToProgress extracts steps", async () => {
	const root = mkdtempSync(join(tmpdir(), "rubato-continue-"));
	try {
		const prevId = "worker-prev-1234";
		const prevDir = join(root, prevId);
		const nextDir = join(root, "worker-next-5678");
		mkdirSync(prevDir, { recursive: true });
		mkdirSync(nextDir, { recursive: true });
		writeFileSync(workerFiles(prevDir).session, "{}\n");
		writeFileSync(workerFiles(prevDir).result, JSON.stringify({
			ok: true,
			backend: "cua",
			session: "cua-prev",
			model: "agy/gemini-4-neon",
			agySessionId: "agy-sess-99",
			sessionFile: workerFiles(prevDir).session,
		}));

		if (process.platform === "darwin") {
			const prepared = await prepareResearch(COMPUTER_USE, {
				prompt: "Send one more message",
				continue_id: prevId,
			}, root, nextDir);
			assert.ok(!prepared.args.includes("cua-prev"));
			assert.ok(!prepared.args.some(arg => /^--(?:session-file|fallback-models)/.test(arg)));
			assert.ok(prepared.args.includes(`--agy-session-id=agy-sess-99`));
			assert.ok(prepared.args.includes(`--model=agy/gemini-4-neon`));
		}

		const steps = parseAsideStderrToProgress("Aside session: abc12345\n▸ navigate https://example.com\n• click Submit\n");
		assert.equal(steps.length, 2);
		assert.equal(steps[0].summary, "navigate: https://example.com");
		assert.equal(steps[1].summary, "click: Submit");

		// Regression: first-turn 429 has toolCalls === 0 (safe to fail over), while tool_execution_start has toolCalls === 1 (never fail over).
		const rateLimited = parsePiJsonOutput(
			`${JSON.stringify({ type: "turn_end", message: { stopReason: "error", errorMessage: "429 rate_limit" } })}\n`,
		);
		assert.equal(rateLimited.toolCalls, 0);
		assert.equal(isZeroTurnFailoverError(rateLimited.error, rateLimited.toolCalls), true);

		const crashedMidTool = parsePiJsonOutput(
			`${JSON.stringify({ type: "tool_execution_start", toolName: "bash", toolCallId: "t1" })}\n`,
		);
		assert.equal(crashedMidTool.toolCalls, 1);
		assert.equal(isZeroTurnFailoverError("503 overloaded", crashedMidTool.toolCalls), false);

		// Regression: cross-backend continue_id (ego job passed to computer_use) is rejected.
		const egoPrevId = "ego-prev-9999";
		const egoPrevDir = join(root, egoPrevId);
		mkdirSync(egoPrevDir, { recursive: true });
		writeFileSync(workerFiles(egoPrevDir).result, JSON.stringify({ ok: true, backend: "ego", model: "agy/gemini-4-neon" }));
		if (process.platform === "darwin") {
			await assert.rejects(
				() => prepareResearch(COMPUTER_USE, { prompt: "Click", continue_id: egoPrevId }, root, nextDir),
				/finished computer_use worker session not found/i,
			);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("detectConnectedProviders recognizes Claude setup-token file and zero-turn failover covers invalid_grant and missing API key", async () => {
	const { detectConnectedProviders, resolveRubatoProviderOverlayPath } = await import("./src/research/worker-models.mjs");
	const root = mkdtempSync(join(tmpdir(), "rubato-worker-setup-token-"));
	try {
		const tokenDir = join(root, ".claude", "auth");
		mkdirSync(tokenDir, { recursive: true });
		writeFileSync(join(tokenDir, "setup-token-sub"), "sk-ant-oat01-test-token\n", "utf8");
		const { connected } = detectConnectedProviders({
			HOME: root,
			PI_CODING_AGENT_DIR: join(root, ".rubato-pi", "agent"),
		}, "win32");
		assert.equal(connected.has("anthropic"), true);
		assert.ok(resolveRubatoProviderOverlayPath()?.endsWith("provider-overlay.mjs"));
		assert.equal(isZeroTurnFailoverError("OAuth token refresh failed: invalid_grant", 0), true);
		assert.equal(isZeroTurnFailoverError("No API key found for anthropic", 0), true);
		assert.equal(isZeroTurnFailoverError("invalid_grant", 1), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("automatic computer use separates subscriptions from API keys and honors disabled providers", () => {
	const dir = mkdtempSync(join(tmpdir(), "rubato-worker-auth-kind-"));
	try {
		const agentDir = join(dir, ".rubato-pi", "agent");
		mkdirSync(agentDir, { recursive: true });
		const authPath = join(agentDir, "auth.json");
		const env = { HOME: dir, PATH: "", XAI_API_KEY: "fake" };
		writeFileSync(authPath, JSON.stringify({ "openai-codex": { type: "oauth", access: "fake" } }));
		const withSubscription = resolveComputerUseCandidates({ env });
		assert.deepEqual(new Set(withSubscription.map(({ model }) => model)), new Set([
			"openai-codex/gpt-6.1-terra", "openai-codex/gpt-6.3-astra",
		]));
		assert.equal(withSubscription.length, 2);

		writeFileSync(authPath, "{}");
		assert.deepEqual(resolveComputerUseCandidates({ env }), [{ model: "xai/grok-4.7", effort: "low" }]);

		mkdirSync(join(dir, ".rubato"));
		writeFileSync(join(dir, ".rubato", "rubato.jsonc"), JSON.stringify({ providers: { disabled: ["xai"] } }));
		assert.deepEqual(resolveComputerUseCandidates({ env }), []);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("AGY cancellation waits for a SIGTERM-resistant provider and detached tool before returning", { skip: process.platform === "win32" }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "agy-stop-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = { HOME: dir, PATH: process.env.PATH, RUBATO_AGY_BINARY: makeFakeAgyBinary(dir), RUBATO_T3_STATE_DIR: join(dir, "t3-state") };
	let stop, provider, tool;
	t.after(() => { for (const pid of [provider, tool]) if (pid) try { process.kill(pid, "SIGKILL"); } catch {} });
	const result = await runAgyWorker({ prompt: "hold", model: "agy/gemini-4-neon", cwd: dir, env, timeoutMs: 15000,
		onChild(pid) { provider = pid; }, watchStop(fn) { stop = fn; return () => {}; },
		onProgress(line) { tool = JSON.parse(line).args.pid; stop(); },
	});
	assert.equal(result.stopped, true);
	for (const pid of [provider, tool]) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("verified AGY delivery survives a termination exception with the ownership fence intact", { skip: process.platform === "win32" }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "agy-cleanup-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = { HOME: dir, PATH: process.env.PATH, RUBATO_AGY_BINARY: makeFakeAgyBinary(dir), RUBATO_T3_STATE_DIR: join(dir, "t3-state") };
	const outcome = await withDesktop({ root: dir, dir, timeoutMs: 15000, call: async () => ({}) }, (_, onChild) =>
		runAgyWorker({ prompt: "verify", model: "agy/gemini-4-neon", cwd: dir, env, onChild,
			async terminateProvider(...args) {
				await terminateTree(...args);
				throw new Error("exit verification failed access_token=synthetic");
			},
		}));
	const saved = JSON.parse(readFileSync(workerFiles(dir).result, "utf8"));
	for (const result of [outcome, saved]) {
		assert.equal(result.ok, true);
		assert.equal(result.answer, "AGY_OK:gemini-4-neon:fresh");
		assert.equal(result.shutdownConfirmed, false);
		assert.match(result.cleanupError, /exit verification failed/);
		assert.doesNotMatch(result.cleanupError, /synthetic/);
	}
	assert.ok(existsSync(join(dir, "desktop-owner.json")));
	assert.ok(!existsSync(join(dir, "desktop-pending")));
});
