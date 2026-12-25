import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadPiFeatures } from "../../feature-catalog.mjs";
import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { feature as contextNotesFeature } from "../context-notes/patches.mjs";
import { feature as contextWindowFeature } from "../context-window/patches.mjs";
import { compactionFeature } from "./feature.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(featureDir, "../..");
const scratch = mkdtempSync(join(tmpdir(), "rubato-summary-mode-"));
const previousMode = process.env.RUBATO_CONTEXT_MODE;
const previousOrigin = process.env.RUBATO_CONTEXT_MODE_ORIGIN;
delete process.env.RUBATO_CONTEXT_MODE;
delete process.env.RUBATO_CONTEXT_MODE_ORIGIN;

const dependencies = await loadPiFeatures([
  "input-lifecycle",
  "reload",
  "session-catalog",
]);
const staged = await stagePiRuntime({
  sourceRoot,
  outputRoot: join(scratch, "engine"),
  features: [...dependencies, contextNotesFeature, contextWindowFeature, compactionFeature],
});
const runtime = resolvePiRuntime({ root: staged.root });
const sdk = await import(pathToFileURL(runtime.sdkEntry));
const { AssistantMessageEventStream } = await import(pathToFileURL(join(
  runtime.packages["@earendil-works/pi-ai"].dir,
  "dist/utils/event-stream.js",
)).href);
const { createContextNotesExtension } = await import(pathToFileURL(join(
  runtime.codingAgentDir,
  "dist/rubato-features/context-notes/extension.mjs",
)).href);
const contextConfig = await import(pathToFileURL(join(
  runtime.codingAgentDir,
  "dist/rubato-features/context-notes/src/context-notes/config.mjs",
)).href);
const modePolicy = await import(pathToFileURL(join(
  runtime.codingAgentDir,
  "dist/rubato-features/context-notes/src/context-notes/mode-policy.mjs",
)).href);
const compaction = await import(pathToFileURL(join(
  staged.root,
  "rubato-features/compaction/index.mjs",
)).href);
const stockCompaction = await import(pathToFileURL(join(
  runtime.codingAgentDir,
  "dist/core/compaction/compaction.js",
)).href);

after(() => {
  if (previousMode === undefined) delete process.env.RUBATO_CONTEXT_MODE;
  else process.env.RUBATO_CONTEXT_MODE = previousMode;
  if (previousOrigin === undefined) delete process.env.RUBATO_CONTEXT_MODE_ORIGIN;
  else process.env.RUBATO_CONTEXT_MODE_ORIGIN = previousOrigin;
  contextConfig.resetContextModeResolution();
  rmSync(scratch, { recursive: true, force: true });
});

const ASTRA = { provider: "openai-codex", id: "gpt-6-astra" };
const FABLE = { provider: "anthropic", id: "claude-fable-5-1" };

function withoutNodeOptions(env, extra = {}) {
  const copy = { ...env, ...extra };
  delete copy.NODE_OPTIONS;
  delete copy.NODE_COMPILE_CACHE;
  return copy;
}

function usage() {
  return {
    input: 8, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function assistant(text = "done") {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "summary-mode-test",
    model: "fake-model",
    usage: usage(),
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

test("ACP final usage includes its own tool results, but not subsequent input or unrelated results", () => {
  const reply = assistant();
  reply.content = [{ type: "toolCall", name: "read", id: "video", arguments: {} }];
  const clip = { role: "toolResult", toolCallId: "video", content: Array(100).fill({ type: "image" }) };
  const next = { role: "user", content: "continue" };
  for (const api of ["rubato-ordinary-acp", "rubato-companion-acp", "rubato-scheduled-acp-test"]) {
    const answer = { ...reply, api };
    const estimate = stockCompaction.estimateContextTokens([answer, clip, next]);
    assert.equal(estimate.tokens, reply.usage.totalTokens + stockCompaction.estimateTokens(next));
    assert.ok(stockCompaction.estimateContextTokens([answer, { ...clip, toolCallId: "other" }]).trailingTokens > 0);
  }
  assert.ok(stockCompaction.estimateContextTokens([reply, clip]).trailingTokens > 0);
});

function complete(message) {
  const stream = new AssistantMessageEventStream();
  stream.push({ type: "start", partial: { ...message, content: [], stopReason: "pending" } });
  stream.push({ type: "done", reason: message.stopReason, message });
  return stream;
}

function modelFor(ref) {
  return {
    ...ref,
    name: ref.id,
    api: ref.api ?? (ref.provider === "anthropic" ? "anthropic-messages" : "openai-completions"),
    baseUrl: ref.provider === "anthropic" ? "https://api.anthropic.com" : "http://127.0.0.1:9/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: ref.contextWindow ?? 100_000,
    maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function writeModels(agentDir) {
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "summary-mode-test": {
        baseUrl: "http://127.0.0.1:9/v1",
        api: "openai-completions",
        apiKey: "unused-test-key",
        models: [{ id: "fake-model", input: ["text"], contextWindow: 100_000, maxTokens: 4096 }],
      },
    },
  }));
}

function withFreshMode(t, { mode, origin } = {}) {
  contextConfig.resetContextModeResolution();
  if (mode === undefined) delete process.env.RUBATO_CONTEXT_MODE;
  else process.env.RUBATO_CONTEXT_MODE = mode;
  if (origin === undefined) delete process.env.RUBATO_CONTEXT_MODE_ORIGIN;
  else process.env.RUBATO_CONTEXT_MODE_ORIGIN = origin;
  t.after(() => {
    delete process.env.RUBATO_CONTEXT_MODE;
    delete process.env.RUBATO_CONTEXT_MODE_ORIGIN;
    contextConfig.resetContextModeResolution();
  });
}

async function openSession(t, { name, model, includeOverlay = true, includeNotes = true, sessionManager, persist = false, companion = false }) {
  const cwd = join(scratch, `${name}-cwd`);
  const agentDir = join(scratch, `${name}-agent`);
  const sessionDir = join(scratch, `${name}-sessions`);
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  writeModels(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 10, thresholdRatio: 0.9 },
  }));
  const settingsManager = persist
    ? sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: true })
    : sdk.SettingsManager.inMemory();
  const factories = [];
  const env = companion ? { ...process.env, RUBATO_PI_ROLE: "companion", RUBATO_COMPANION_HOME: cwd } : process.env;
  if (includeNotes) factories.push({ name: "context-notes", factory: createContextNotesExtension({ agentDir, env }) });
  if (includeOverlay) {
    factories.push(...compaction.createCompactionExtensionFactories({ settingsManager, env }));
  }
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: factories,
  });
  await resourceLoader.reload();
  const errors = [];
  const notices = [];
  const created = await sdk.createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader,
    sessionManager: sessionManager ?? (persist ? sdk.SessionManager.create(cwd, sessionDir) : sdk.SessionManager.inMemory(cwd)),
    model: modelFor(model),
    tools: includeNotes ? ["notes_read_file", "notes_write_file", "new_context"] : ["read"],
  });
  t.after(() => created.session.dispose());
  await created.session.bindExtensions({
    mode: "rpc",
    uiContext: { notify(message, level) { notices.push({ message, level }); }, setStatus() {}, confirm: async () => false },
    onError(error) { errors.push(error); },
  });
  created.session.agent.streamFunction = () => complete(assistant());
  return { ...created, settingsManager, errors, notices, cwd, agentDir, sessionDir };
}

test("stock-locked patches compose and keep the product guidance string", () => {
  assert.equal(compactionFeature.patches.length, 3);
  const patched = readFileSync(join(runtime.codingAgentDir, "dist/core/compaction/compaction.js"), "utf8");
  assert.match(patched, /COMPACTION_BRIEFING_GUIDANCE/);
  assert.match(patched, /resolveClientCompactionThresholdRatio/);
  assert.equal(stockCompaction.shouldCompact(90_000, 100_000, { enabled: true }), true);
  assert.equal(stockCompaction.shouldCompact(80_000, 100_000, { enabled: true }), false);
  assert.equal(stockCompaction.shouldCompact(88_000, 100_000, { enabled: true, thresholdRatio: 0.88 }), true);
  assert.match(compaction.COMPACTION_BRIEFING_GUIDANCE, /next worker will start from/);
  for (const entry of compactionFeature.files.filter((file) => file.path.endsWith(".mjs"))) {
    const syntax = spawnSync(process.execPath, ["--check", entry.sourcePath], {
      encoding: "utf8",
      env: withoutNodeOptions(process.env),
    });
    assert.equal(syntax.status, 0, `${entry.path}: ${syntax.stderr}`);
  }
});

test("product mode table: every model notes, externally managed context summary, env wins", () => {
  const EXTERNAL = { provider: "claude-sdk-oauth", id: "claude-fable-5-1" };
  assert.equal(modePolicy.defaultContextModeForModel(ASTRA), contextConfig.HISTORY_NOTES_MODE);
  assert.equal(modePolicy.defaultContextModeForModel(FABLE), contextConfig.HISTORY_NOTES_MODE);
  assert.equal(modePolicy.defaultContextModeForModel(EXTERNAL), contextConfig.SUMMARY_MODE);
  assert.equal(modePolicy.adoptContextMode({ env: {}, model: FABLE }), contextConfig.HISTORY_NOTES_MODE);
  assert.equal(modePolicy.adoptContextMode({ env: { RUBATO_CONTEXT_MODE: "summary" }, model: ASTRA }), contextConfig.SUMMARY_MODE);
  assert.equal(modePolicy.adoptContextMode({
    env: { RUBATO_CONTEXT_MODE: "history-notes", RUBATO_CONTEXT_MODE_ORIGIN: "session" },
    branch: [],
    model: EXTERNAL,
  }), contextConfig.SUMMARY_MODE);
});

test("session_start: Claude and Astra start in notes with client auto-compaction off; env summary still wins", async (t) => {
  withFreshMode(t);
  const claude = await openSession(t, { name: "default-claude-notes", model: FABLE });
  assert.equal(process.env.RUBATO_CONTEXT_MODE, "history-notes");
  // Rubato's client/generic auto-compaction never runs for Claude; its window belongs to
  // Anthropic server compaction.
  assert.equal(claude.settingsManager.getCompactionSettings().enabled, false);
  assert.equal(compaction.summaryCompactionAllowed(process.env, { enabled: true }), false);
  assert.equal(compaction.supportsAnthropicServerCompaction(FABLE), true);

  withFreshMode(t);
  const notes = await openSession(t, { name: "default-notes", model: ASTRA });
  assert.equal(process.env.RUBATO_CONTEXT_MODE, "history-notes");
  assert.equal(notes.settingsManager.getCompactionSettings().enabled, false);
  assert.equal(compaction.summaryCompactionAllowed(process.env, { enabled: true }), false);

  withFreshMode(t, { mode: "summary" });
  const override = await openSession(t, { name: "env-wins", model: ASTRA });
  assert.equal(process.env.RUBATO_CONTEXT_MODE, "summary");
  assert.equal(override.settingsManager.getCompactionSettings().enabled, true);
});

for (const { api, returnMinutes, roll, companion = false, wake = false } of [
  { api: "rubato-ordinary-acp", returnMinutes: 110, roll: false },
  { api: "rubato-ordinary-acp", returnMinutes: 116, roll: true },
  { api: "openai-codex-responses", returnMinutes: 45, roll: false },
  { api: "openai-codex-responses", returnMinutes: 56, roll: true },
  { api: "rubato-companion-acp", returnMinutes: 116, roll: true, companion: true },
  { api: "rubato-companion-acp", returnMinutes: 116, roll: true, companion: true, wake: true },
  { api: "openai-codex-responses", returnMinutes: 56, roll: true, companion: true },
]) {
  const route = `${companion ? "companion" : "ordinary"}-${api}`;
  test(`staged Pi: ${route} ${wake ? "wake" : "return"} at ${returnMinutes}m sends the ${roll ? "fresh" : "same"} window to the provider`, async (t) => {
    withFreshMode(t, { mode: "history-notes" });
    const base = Date.now();
    const minute = 60_000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
    const { session, errors, notices } = await openSession(t, {
      name: `return-${route}-${returnMinutes}-${wake ? "wake" : "user"}`, persist: true, companion,
      model: { provider: "summary-mode-test", id: "fake-model", api, contextWindow: 1_000_000 },
    });
    const calls = [];
    const order = [];
    session.subscribe((event) => {
      if (event.type === "compaction_end") order.push("compaction_end");
    });
    session.agent.streamFunction = (_model, context) => {
      order.push("provider");
      calls.push(structuredClone(context.messages.filter((message) => message.role !== "system")));
      const reply = assistant(calls.length === 1 ? "old assistant reply" : "saved");
      reply.api = api;
      reply.usage.cacheRead = 300_000;
      reply.usage.totalTokens += reply.usage.cacheRead;
      if (calls.length === 2) {
        reply.content = [{ type: "toolCall", id: "save-note", name: "notes_write_file",
          arguments: { path: "now.md", text: "State before the cache expires" } }];
        reply.stopReason = "toolUse";
      }
      return complete(reply);
    };
    const fromPerson = { source: "rpc", rubatoOrigin: "person" };
    await session.prompt("old user request", fromPerson);
    t.mock.timers.tick(25 * minute);
    await session.waitForIdle();
    const branch = () => session.sessionManager.getBranch();
    assert.equal(calls.length, 3, JSON.stringify({ errors, notices, context: session.getContextUsage() }));
    assert.ok(branch().some((entry) => entry.type === "custom_message" && entry.details?.saveOnly));
    assert.ok(branch().some((entry) => entry.data?.path === "now.md"));
    t.mock.timers.tick((returnMinutes - 25) * minute);
    assert.ok(!branch().some((entry) => entry.type === "compaction"));
    assert.equal(calls.length, 3);
    order.length = 0;
    if (wake) {
      await session.sendCustomMessage(
        { customType: "rubato-session-message", content: "returning wake message", display: false, details: { kind: "wake", what: "heartbeat" } },
        { triggerTurn: true },
      );
    } else {
      await session.prompt("returning user message", fromPerson);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(order, roll ? ["compaction_end", "provider"] : ["provider"], JSON.stringify(notices));
    const request = calls.at(-1);
    const wire = JSON.stringify(request);
    const incomingText = wake ? "returning wake message" : "returning user message";
    assert.equal(wire.match(new RegExp(incomingText, "g"))?.length, 1);
    assert.equal(wire.includes("<rubato_restoration_v1>"), false);
    if (!roll) {
      assert.equal(wire.match(/old user request/g)?.length, 1);
      assert.equal(wire.match(/old assistant reply/g)?.length, 1);
    }
    assert.equal(notices.some(({ message }) => /캐시.*새 문맥 창/.test(message)), roll && !wake);
    if (roll) {
      const boundary = branch().findLast((entry) => entry.type === "compaction");
      assert.equal(boundary.details.source, "rubato-history-notes-v1");
      assert.equal(boundary.details.reason, "cache-expired");
      assert.equal(request.length, 2);
      const packet = request[0].content[0].text;
      assert.equal(packet, boundary.summary);
      const hint = JSON.parse(packet.slice("<rubato_context_window_v1>\n".length, -"\n</rubato_context_window_v1>".length)).hint;
      assert.match(hint, /"now\.md"/);
      assert.match(hint, /"user\.md"/);
      assert.match(hint, /notes_read_file/);
      assert.match(hint, /session_search/);
      assert.match(hint, /session_read/);
      assert.doesNotMatch(packet, new RegExp(`${incomingText}|save-note`));
      assert.doesNotMatch(packet, /old user request|State before the cache expires/);
      assert.equal(request[1].role, "user");
      assert.match(JSON.stringify(request[1].content), new RegExp(incomingText));
      if (!wake) {
        assert.ok(branch().findIndex((e) => e.id === boundary.id) < branch().findLastIndex((e) => e.message?.role === "user"));
      } else {
        assert.ok(branch().findIndex((e) => e.id === boundary.id) < branch().findLastIndex((e) => e.type === "custom_message" && e.customType === "rubato-session-message"));
      }
      session.setActiveToolsByName(["notes_read_file"]);
      const readTool = session.agent.state.tools.find((entry) => entry.name === "notes_read_file");
      assert.ok(readTool, "notes_read_file is active on the rolled-over session");
      const userMd = JSON.parse((await readTool.execute("u1", { path: "user.md" }, new AbortController().signal)).content[0].text);
      assert.match(userMd.text, /old user request/);
      if (!wake) {
        assert.match(userMd.text, /Preceding context for the incoming turn/);
        assert.match(userMd.text, /old assistant reply/);
      }
      assert.doesNotMatch(userMd.text, new RegExp(`${incomingText}|save-note`));
      const nowMd = JSON.parse((await readTool.execute("n1", { path: "now.md" }, new AbortController().signal)).content[0].text);
      assert.match(nowMd.text, /State before the cache expires/);
    }
  });
}
