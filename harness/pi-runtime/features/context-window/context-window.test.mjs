import { PI_VERSION } from "../../pi-version.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadPiFeatures } from "../../feature-catalog.mjs";
import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { feature as contextNotesFeature } from "../context-notes/patches.mjs";
import { feature as companionHomeFeature } from "../companion-home/feature.mjs";
import { feature, files, patches } from "./patches.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(featureDir, "../..");
const scratch = mkdtempSync(join(tmpdir(), "rubato-pi-context-window-"));
const outputRoot = join(scratch, "engine");
const previousContextMode = process.env.RUBATO_CONTEXT_MODE;
const previousContextModeOrigin = process.env.RUBATO_CONTEXT_MODE_ORIGIN;
process.env.RUBATO_CONTEXT_MODE = "history-notes";
delete process.env.RUBATO_CONTEXT_MODE_ORIGIN;

after(() => {
  if (previousContextMode === undefined) delete process.env.RUBATO_CONTEXT_MODE;
  else process.env.RUBATO_CONTEXT_MODE = previousContextMode;
  if (previousContextModeOrigin === undefined) delete process.env.RUBATO_CONTEXT_MODE_ORIGIN;
  else process.env.RUBATO_CONTEXT_MODE_ORIGIN = previousContextModeOrigin;
  rmSync(scratch, { recursive: true, force: true });
});

function withoutNodeOptions(env, extra = {}) {
  const copy = { ...env, ...extra };
  delete copy.NODE_OPTIONS;
  delete copy.NODE_COMPILE_CACHE;
  return copy;
}

function usage(input = 1, output = 1) {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function assistant(content, stopReason = "stop", provider = "context-window-test") {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider,
    model: "fake-model",
    usage: usage(),
    stopReason,
    timestamp: Date.now(),
  };
}

function textOf(message) {
  if (typeof message?.content === "string") return message.content;
  return (message?.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function completeStream(Stream, message) {
  const stream = new Stream();
  stream.push({ type: "start", partial: { ...message, content: [], stopReason: "pending" } });
  stream.push({ type: "done", reason: message.stopReason, message });
  return stream;
}

function writeModels(agentDir, provider = "context-window-test") {
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      [provider]: {
        baseUrl: "http://127.0.0.1:9/v1",
        api: "openai-completions",
        apiKey: "unused-test-key",
        models: [{
          id: "fake-model",
          input: ["text", "image"],
          contextWindow: 100_000,
          maxTokens: 4096,
        }],
      },
    },
  }));
}

function jsonLineChannel(child) {
  const frames = [];
  const waiters = new Set();
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  createInterface({ input: child.stdout }).on("line", (line) => {
    try { frames.push(JSON.parse(line)); }
    catch (error) { frames.push({ type: "invalid-json", line, error: error.message }); }
    for (const wake of waiters) wake();
  });
  const waitFor = (predicate, timeoutMs = 15_000, afterIndex = 0) => new Promise((resolveFrame, reject) => {
    const check = () => {
      const frame = frames.slice(afterIndex).find(predicate);
      if (!frame) return;
      clearTimeout(timer);
      waiters.delete(check);
      resolveFrame(frame);
    };
    const timer = setTimeout(() => {
      waiters.delete(check);
      reject(new Error(`RPC fixture timeout; stderr=${stderr}; frames=${JSON.stringify(frames.slice(-12))}`));
    }, timeoutMs);
    waiters.add(check);
    check();
  });
  const request = async (id, type, data = {}) => {
    const start = frames.length;
    child.stdin.write(`${JSON.stringify({ id, type, ...data })}\n`);
    return waitFor((frame) => frame.type === "response" && frame.id === id, 15_000, start);
  };
  return { frames, request, waitFor, stderr: () => stderr };
}

const dependencies = await loadPiFeatures([
  "codemode",
  "reload",
  "service-tier",
  "input-lifecycle",
  "abort-provenance",
  "extension-rpc",
  "request-run",
  "session-catalog",
  "providers",
]);
const staged = await stagePiRuntime({
  sourceRoot,
  outputRoot,
  features: [...dependencies, contextNotesFeature, feature, companionHomeFeature],
});
const runtime = resolvePiRuntime({ root: staged.root });
const sdk = await import(pathToFileURL(runtime.sdkEntry));
const { installRecentUserWords } = await import(pathToFileURL(join(staged.root, "rubato-features/companion-home/recent-user-words.mjs")));
const { AssistantMessageEventStream } = await import(pathToFileURL(join(runtime.packages["@earendil-works/pi-ai"].dir, "dist/utils/event-stream.js",
)));
// 0.86 hands providers a normalized transcript: the prompt and the tool loadout are
// message deltas, not top-level `context.systemPrompt` / `context.tools` fields.
const { getCurrentSystemPrompt, getCurrentTools } = await import(pathToFileURL(join(runtime.packages["@earendil-works/pi-ai"].dir, "dist/utils/transcript.js",
)));
const { createContextNotesExtension } = await import(pathToFileURL(join(
  runtime.codingAgentDir,
  "dist/rubato-features/context-notes/extension.mjs",
)));
const contextProtocol = await import(pathToFileURL(join(
  runtime.codingAgentDir,
  "dist/rubato-features/context-notes/src/context-notes/protocol.mjs",
)));
const { default: codemodeExtension } = await import(pathToFileURL(join(
  staged.root, "rubato-features/codemode/src/index.ts",
)));

const noteCode = "await tool.notes_write_file({path:'now.md',text:'Goal, progress, latest result, next step'});";
for (const [scenario, steps] of [
  ["paired-eval", [noteCode + "await tool.new_context({});"]],
  ["separate-eval", [noteCode, "await tool.new_context({});"]],
  ["budget-checkpoint", ["@budget", noteCode]],
  ["queued-checkpoint", ["@budget", "@busy", noteCode]],
  ["proactive-checkpoint", ["@budget", noteCode + "await tool.new_context({});"]],
  ["repair-missing-note", ["@budget", "@missed", noteCode]],
  ["repair-exhausted", ["@budget", "@missed", "@missed"]],
  ["repair-mixed-work", [
    noteCode + "await tool.new_context({}); await tool.bash({command:'printf late-work'});",
    noteCode + "await tool.new_context({});",
  ]],
]) {
  test(`actual SDK and eval checkpoint lifecycle: ${scenario}`, async (t) => {
    const cwd = join(scratch, scenario);
    const agentDir = join(cwd, "agent");
    const sessionDir = join(cwd, "sessions");
    mkdirSync(join(cwd, ".senpi"), { recursive: true });
    mkdirSync(agentDir);
    mkdirSync(sessionDir);
    writeModels(agentDir);
    writeFileSync(join(cwd, ".senpi/codemode.json"), JSON.stringify({
      languages: { py: false, js: true, rb: false, jl: false },
      cellTimeoutSeconds: 10, foregroundWindowSeconds: 10, hardLimitSeconds: 15,
    }));
    const settingsManager = sdk.SettingsManager.inMemory();
    const loader = new sdk.DefaultResourceLoader({
      cwd, agentDir, settingsManager,
      noExtensions: true, noSkills: true, noPromptTemplates: true,
      noThemes: true, noContextFiles: true,
      extensionFactories: [
        { name: "context-notes", factory: createContextNotesExtension({ agentDir, enabled: true }) },
        { name: "codemode", factory: (pi) => codemodeExtension(pi, {
          complete: async () => { throw new Error("No live model calls in this fixture"); },
        }) },
      ],
    });
    await loader.reload();
    const { session } = await sdk.createAgentSession({
      cwd, agentDir, settingsManager, resourceLoader: loader,
      sessionManager: sdk.SessionManager.create(cwd, sessionDir),
      model: {
        provider: "context-window-test", id: "fake-model", name: "Checkpoint eval fixture",
        api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1",
        reasoning: false, input: ["text"], contextWindow: 100_000, maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      tools: ["eval", "notes_write_file", "new_context", "bash"],
    });
    t.after(async () => {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "exit" });
      session.dispose();
    });
    const errors = [];
    await session.bindExtensions({
      mode: "rpc",
      uiContext: { notify(message, level) { if (level === "error") errors.push(message); }, setStatus() {} },
      onError: (error) => errors.push(error),
    });
    const contexts = [];
    session.agent.streamFunction = (_model, context) => {
      const index = contexts.length;
      contexts.push(structuredClone(context.messages));
      assert.ok(index <= steps.length, "checkpoint repair must not loop");
      const step = steps[index];
      if (step === "@budget" && ["queued-checkpoint", "proactive-checkpoint"].includes(scenario)) {
        // An unrelated notification is ahead of the checkpoint in the default
        // one-at-a-time steering queue. The next turn has not seen the request.
        session.agent.steer({ role: "custom", customType: "unrelated-notice",
          content: "Keep this notification", display: true, timestamp: Date.now() });
        if (scenario === "proactive-checkpoint") {
          session.agent.steer({ role: "user", content: "Preserve queued user input", timestamp: Date.now() });
        }
      }
      const message = step === undefined || step.startsWith("@")
        ? assistant([{ type: "text", text: step ?? "continued after checkpoint" }])
        : assistant([{ type: "toolCall", name: "eval", id: `eval-${index}`,
          arguments: { language: "js", code: step, summary: scenario } }], "toolUse");
      if (step === "@budget") message.usage = usage(90_100, 1);
      return completeStream(AssistantMessageEventStream, message);
    };
    await session.prompt("Original request must remain in history");
    if (scenario === "repair-exhausted") {
      assert.equal(contexts.length, steps.length, "only one repair attempt is allowed");
      assert.equal(errors.length, 1);
      assert.match(errors[0], /최신 now\.md가 완성되지 않았/);
      assert.equal(session.sessionManager.getEntries().filter((e) => e.type === "compaction").length, 0);
      assert.match(JSON.stringify(session.messages), /Original request must remain/);
      return;
    }
    assert.deepEqual(errors, []);
    assert.equal(contexts.length, steps.length + 1, JSON.stringify(session.messages));
    const entries = session.sessionManager.getEntries();
    assert.equal(entries.filter((e) => e.type === "compaction").length, 1);
    assert.equal(entries.some((e) => ["aborted", "error"].includes(e.message?.stopReason)), false);
    const receipts = entries.filter((e) => e.message?.toolName === "eval").map((e) => e.message);
    assert.ok(receipts.length > 0);
    assert.ok(receipts.every((m) => !m.isError && m.details.toolCallCount > 0 &&
      m.details.cells[0].status === "complete"), JSON.stringify(receipts));
    assert.match(JSON.stringify(contexts.at(-1)), /rubato_context_window_v1/);
    assert.doesNotMatch(JSON.stringify(contexts.at(-1)), /Original request must remain/);
    if (["queued-checkpoint", "proactive-checkpoint"].includes(scenario)) {
      const boundary = entries.findIndex((e) => e.type === "compaction");
      assert.equal(entries.slice(boundary + 1).some((e) => e.customType === "rubato-context-checkpoint-request"), false,
        "a previous window's checkpoint must never be delivered or persisted after its commit");
      assert.doesNotMatch(JSON.stringify(contexts.at(-1)), /체크포인트 전용 턴/);
      assert.ok(entries.some((e) => e.customType === "unrelated-notice"), "unrelated notifications survive");
      assert.equal(entries.filter((e) => e.customType === "rubato-context-checkpoint-request").length,
        scenario === "queued-checkpoint" ? 1 : 0);
      if (scenario === "proactive-checkpoint") {
        assert.match(JSON.stringify(contexts.at(-1)), /Preserve queued user input/);
      }
    }
    if (scenario.startsWith("repair-")) {
      assert.ok(entries.some((e) => e.customType === "rubato-context-checkpoint-request" &&
        JSON.stringify(e.content).includes("다시 저장")));
      assert.match(JSON.stringify(contexts.at(-2)), /Original request must remain/,
        "the repair request must keep the old context");
    }
  });
}

test("descriptor is stock-locked, drift-failing, and composes with shared core features", () => {
  assert.equal(feature.id, "context-window");
  assert.equal(files.length, 2);
  assert.ok(files.some((entry) => entry.path === "dist/rubato-features/context-window/remap-hidden-custom-turns.mjs"));
  assert.equal(patches.length, 17);
  assert.equal(new Set(patches.map((entry) => entry.path)).size, patches.length);
  assert.ok(patches.every((entry) => ["@earendil-works/pi-coding-agent", "@earendil-works/pi-agent-core"].includes(entry.packageName)));
  assert.ok(patches.every((entry) => entry.version === PI_VERSION));
  assert.ok(patches.every((entry) => /^[a-f0-9]{64}$/.test(entry.preimageSha256)));
  assert.equal(staged.receipt.files.filter((entry) => entry.patches.some((id) => id.startsWith("context-window/"))).length, 17);
  assert.equal(staged.receipt.addedFiles.filter((entry) => entry.feature === "context-window").length, 2);

  for (const entry of staged.receipt.files.filter((item) => item.patches.some((id) => id.startsWith("context-window/")))) {
    const syntax = entry.path.endsWith(".js")
      ? spawnSync(process.execPath, ["--check", join(staged.root, entry.path)], {
        encoding: "utf8",
        env: withoutNodeOptions(process.env),
      })
      : { status: 0, stderr: "" };
    assert.equal(syntax.status, 0, `${entry.path}: ${syntax.stderr}`);
  }

  const stockMessages = readFileSync(join(
    sourceRoot,
    "node_modules/@earendil-works/pi-coding-agent/dist/core/messages.js",
  ), "utf8");
  const patchedMessages = patches.find((entry) => entry.path === "dist/core/messages.js").apply(stockMessages);
  assert.match(patchedMessages, /remapHiddenCustomTurns\(messages/);
  assert.doesNotMatch(patchedMessages, /\.filter\(\(m\) => m !== undefined\)/);

  const stockAgentSession = readFileSync(join(
    sourceRoot,
    "node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js",
  ), "utf8");
  assert.throws(
    () => patches.find((entry) => entry.path === "dist/core/agent-session.js").apply(
      stockAgentSession.replace("_resolveIdleWait;", "_resolveIdleWait /* drift */;"),
    ),
    /expected anchor is missing/,
  );
});

test("actual terminal renders notes transitions, not the model's raw window carrier, live and on resume", async () => {
  const dist = join(runtime.codingAgentDir, "dist");
  const { initTheme } = await import(pathToFileURL(join(dist, "modes/interactive/theme/theme.js")));
  const { InteractiveMode } = await import(pathToFileURL(join(dist, "modes/interactive/interactive-mode.js")));
  const { CompactionSummaryMessageComponent } = await import(pathToFileURL(join(dist,
    "modes/interactive/components/compaction-summary-message.js")));
  const statuses = [];
  const programStatus = { handleEvent: (event) => statuses.push(event.type) };
  initTheme("dark");
  const summary = contextProtocol.encodeBootstrap(
    contextProtocol.nextWindow(contextProtocol.initialWindow()), "PRIVATE NOTE PATH");
  for (const [text, expected] of [[summary, "Context Optimized"], ["Real summary", "Compacted from"]]) {
    const entry = { type: "compaction", summary: text, tokensBefore: 12345, timestamp: new Date().toISOString() };
    const restored = [];
    InteractiveMode.prototype.renderSessionEntries.call({ renderSessionItems: (items) => restored.push(...items) }, [entry]);
    const live = [];
    await InteractiveMode.prototype.handleEvent.call({
      isInitialized: true, programStatus,
      settingsManager: { getShowTerminalProgress: () => false },
      clearStatusIndicator() {},
      sessionManager: { buildContextEntries: () => [entry] },
      chatContainer: { clear() {} }, renderSessionEntries() {},
      addMessageToChat: (message) => live.push(message),
      footer: { invalidate() {} }, flushCompactionQueue() {}, ui: { requestRender() {} },
    }, { type: "compaction_end", reason: "extension", result: entry });
    assert.equal(live.length, 1);
    assert.equal(restored.length, 1);
    for (const message of [...live, ...restored]) {
      assert.equal(message.role, "compactionSummary");
      const component = new CompactionSummaryMessageComponent(message);
      for (const expanded of [false, true]) {
        component.setExpanded(expanded);
        const rendered = component.render(100).join("\n");
        assert.match(rendered, new RegExp(expected));
        assert.doesNotMatch(rendered, /rubato_context_window_v1|PRIVATE NOTE PATH/);
        if (text === summary) assert.doesNotMatch(rendered, /Compacted|\\[compaction\\]/);
      }
    }
  }
  let status;
  await InteractiveMode.prototype.handleEvent.call({
    isInitialized: true, programStatus, defaultEditor: {},
    editor: { embedWorkingStatus: true, setWorkingStatusIndicator() {}, borderColor: (text) => `<border>${text}</border>` },
    settingsManager: { getShowTerminalProgress: () => false },
    footer: { invalidate() {} }, ui: { requestRender() {} },
    showStatusIndicator(indicator) { status = indicator; },
  }, { type: "compaction_start", reason: "extension", contextMode: "history-notes" });
  try {
    assert.deepEqual(statuses, ["compaction_end", "compaction_end", "compaction_start"]);
    assert.match(status.renderInBorder(100), /<border>Optimizing context\.\.\.<\/border>/);
    assert.doesNotMatch(status.render(100).join("\n"), /compacting/i);
  } finally { status.dispose(); }
});

test("staged convertToLlm keeps hidden notices chronological and identifies harness speech", async () => {
  const { convertToLlm } = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/core/messages.js")).href);
  const converted = convertToLlm([
    { role: "user", content: [{ type: "text", text: "ㅇㅇ 해봐." }], timestamp: 1 },
    {
      role: "custom",
      customType: "rubato-memory:notice",
      content: "<memory_notice>after compaction</memory_notice>",
      display: false,
      timestamp: 2,
    },
  ]);
  assert.equal(converted.length, 2);
  assert.equal(converted[0].role, "user");
  assert.equal(converted[0].content[0].text, "ㅇㅇ 해봐.");
  assert.equal(converted[1].role, "user");
  assert.match(converted[1].content[0].text, /not a new user request/);
  assert.match(converted[1].content[1].text, /after compaction/);
});

async function checkImmediateWindow(t, companion) {
  const suffix = companion ? "-companion" : "";
  const cwd = join(scratch, `sdk-project${suffix}`);
  const agentDir = join(scratch, `sdk-agent${suffix}`);
  const sessionDir = join(scratch, `sdk-sessions${suffix}`);
  mkdirSync(cwd);
  mkdirSync(agentDir);
  mkdirSync(sessionDir);
  writeModels(agentDir);

  const contexts = [];
  const errors = [];
  const notices = [];
  const compactionEvents = [];
  let probeContext;
  let probeApi;
  const probeExtension = (pi) => {
    probeApi = pi;
    pi.on("session_start", (_event, ctx) => { probeContext = ctx; });
  };
  const settingsManager = sdk.SettingsManager.inMemory();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      { name: "context-notes", factory: createContextNotesExtension({ agentDir, enabled: true,
        env: { RUBATO_PI_ROLE: companion ? "companion" : "lead" } }) },
      ...(companion ? [{ name: "recent-user-words", factory: installRecentUserWords }] : []),
      { name: "context-window-probe", factory: probeExtension },
    ],
  });
  await resourceLoader.reload();
  const result = await sdk.createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    resourceLoader,
    sessionManager: sdk.SessionManager.create(cwd, sessionDir, { id: `context-window-sdk${suffix}` }),
    model: {
      provider: "context-window-test",
      id: "fake-model",
      name: "Offline context-window fixture",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:9/v1",
      reasoning: false,
      input: ["text", "image"],
      contextWindow: 100_000,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    tools: ["notes_write_file", "new_context"],
  });
  t.after(() => result.session.dispose());
  await result.session.bindExtensions({
    mode: "rpc",
    uiContext: {
      notify(message, level) { notices.push({ message, level }); },
      setStatus() {},
    },
    onError: (error) => errors.push(error),
  });
  // Live state at the commit: compaction_start is published right after the atomic append, so
  // the session's own messages (what the UI and estimatedTokensAfter read) must already be the
  // new window there, not only the next provider projection.
  const liveAtCommit = [];
  result.session.subscribe((event) => {
    if (event.type === "compaction_start" || event.type === "compaction_end") {
      compactionEvents.push(event);
    }
    if (event.type === "compaction_start" && event.reason === "extension") {
      liveAtCommit.push(result.session.messages.filter((message) => message.role !== "system"));
    }
  });
  assert.equal(settingsManager.getCompactionSettings().enabled, false, "notes mode owns every stock automatic compaction entry");
  assert.equal(typeof probeContext?.getMessageRevision, "function");
  assert.equal(typeof probeContext?.applyCompaction, "function");

  let call = 0;
  result.session.agent.streamFunction = (_model, context) => {
    contexts.push({
      systemPrompt: getCurrentSystemPrompt(context.messages),
      messages: structuredClone(context.messages),
      toolNames: getCurrentTools(context.messages).map((tool) => tool.name),
    });
    const message = call === 0
      ? assistant([{ type: "toolCall", id: "write-1", name: "notes_write_file", arguments: {
        path: "now.md",
        text: "goal=atomic context window; next=continue after cut",
      } }], "toolUse")
      : call === 1
        ? assistant([{ type: "toolCall", id: "window-1", name: "new_context", arguments: {} }], "toolUse")
        : assistant([{ type: "text", text: "continued in the new window" }]);
    call += 1;
    return completeStream(AssistantMessageEventStream, message);
  };

  const original = "소스에서 섞이지 않으면 그대로 둬.\n지금은 화면부터 봐 줘.";
  await result.session.prompt(companion ? `${original}\n\n<t3_context version="1">\nsynthetic attachment path\n</t3_context>` : original,
    companion ? { source: "rpc", rubatoAppText: original } : { source: "rpc", rubatoOrigin: "person" });
  assert.equal(contexts.length, 3, JSON.stringify({ errors, notices, messages: result.session.messages }));

  const preCut = contexts[1].messages;
  const writeAssistant = preCut.find((message) => message.role === "assistant" &&
    message.content.some((part) => part.type === "toolCall" && part.id === "write-1"));
  const writeResult = preCut.find((message) => message.role === "toolResult" && message.toolCallId === "write-1");
  assert.ok(writeAssistant && writeResult, "stock provider context preserves the complete tool-call/result pair without pruning");

  // The very next provider call runs before any control tower wake could go out.
  const nextWindow = contexts[2].messages.filter((message) => message.role !== "system");
  assert.equal(nextWindow.length, 1, JSON.stringify(nextWindow));
  assert.equal(nextWindow[0].role, "user");
  assert.match(textOf(nextWindow[0]), /^<rubato_context_window_v1>/);
  const restored = textOf(nextWindow[0]);
  // Lean Turn-1 notice points to now.md and user.md instead of inlining prior raw turns or note bodies.
  assert.match(restored, /now\.md/);
  assert.match(restored, /user\.md/);
  assert.doesNotMatch(restored, /소스에서 섞이지 않으면|atomic context window/);
  assert.doesNotMatch(JSON.stringify(nextWindow), /The conversation history before this point was compacted/);

  const entries = result.session.sessionManager.getEntries();
  assert.ok(!entries.some((entry) => entry.customType === "rubato-companion.recent-user-words"));
  assert.doesNotMatch(JSON.stringify(nextWindow), /t3_context|synthetic attachment path/);
  const compactions = entries.filter((entry) => entry.type === "compaction" &&
    entry.details?.source === "rubato-history-notes-v1");
  assert.equal(compactions.length, 1);
  assert.equal(compactions[0].fromHook, true);
  // The leading system message is the prompt, not conversation; the carrier and the reply are.
  const conversation = result.session.messages.filter((message) => message.role !== "system");
  assert.equal(conversation.length, 2, "new-window assistant is appended after the bootstrap carrier");
  assert.match(textOf(conversation[0]), /^<rubato_context_window_v1>/);
  assert.deepEqual(compactionEvents.map((event) => [event.type, event.reason, event.aborted]), [
    ["compaction_start", "extension", undefined],
    ["compaction_end", "extension", false],
  ]);
  assert.equal(liveAtCommit.length, 1);
  assert.equal(liveAtCommit[0].length, 1, "live state holds only the window carrier at the commit");
  assert.match(textOf(liveAtCommit[0][0]), /^<rubato_context_window_v1>/);
  const committed = compactionEvents.find((event) => event.type === "compaction_end")?.result;
  assert.ok(Number.isFinite(committed.estimatedTokensAfter) && committed.estimatedTokensAfter > 0,
    "estimatedTokensAfter is measured on the committed window");
  if (companion) return;

  // Use the same public extension seam twice at one valid revision. JavaScript
  // enters the first call through commit before it can yield; the second call
  // must observe the new revision and append nothing.
  await result.session.prompt("prepare the next-window race");
  result.session.setActiveToolsByName(["notes_write_file", "new_context"]);
  const writeTool = result.session.agent.state.tools.find((tool) => tool.name === "notes_write_file");
  assert.ok(writeTool);
  await writeTool.execute(
    "write-race-note",
    { path: "now.md", text: "checkpoint before concurrent apply" },
    new AbortController().signal,
  );
  const branch = result.session.sessionManager.getBranch();
  const oldWindow = contextProtocol.branchWindow(branch);
  const raceWindow = contextProtocol.nextWindow(oldWindow);
  probeApi.appendEntry(contextProtocol.PREPARE_ENTRY, { window: raceWindow, source: contextProtocol.SOURCE });
  const preparedBranch = result.session.sessionManager.getBranch();
  const marker = preparedBranch.at(-1);
  const note = preparedBranch.findLast((entry) => entry.customType === contextProtocol.NOTE_ENTRY);
  const raceResult = {
    summary: contextProtocol.encodeBootstrap(raceWindow, "now.md"),
    firstKeptEntryId: marker.id,
    tokensBefore: 10,
    details: {
      source: contextProtocol.SOURCE,
      window: raceWindow,
      checkpointEntryId: note.id,
      preparedLeafId: marker.id,
      reason: "manual",
    },
  };
  const sameRevision = probeContext.getMessageRevision();
  const concurrent = await Promise.all([
    probeContext.applyCompaction(raceResult, { reason: "extension", expectedRevision: sameRevision }),
    probeContext.applyCompaction(raceResult, { reason: "extension", expectedRevision: sameRevision }),
  ]);
  assert.equal(concurrent.filter((outcome) => outcome.applied).length, 1, JSON.stringify(concurrent));
  assert.equal(concurrent.filter((outcome) => !outcome.applied && outcome.reason === "stale").length, 1);
  assert.equal(result.session.sessionManager.getEntries().filter((entry) => entry.type === "compaction").length, 2);

  const revisionBeforeRace = probeContext.getMessageRevision();
  probeApi.appendEntry("rubato.context-window.test-race", { marker: true });
  const stillNeeded = { role: "custom", customType: "rubato-context-checkpoint-request",
    content: "Still pending", details: { windowId: raceWindow.windowId }, display: true, timestamp: Date.now() };
  result.session.agent.steer(stillNeeded);
  const compactionsBeforeRace = result.session.sessionManager.getEntries().filter((entry) => entry.type === "compaction").length;
  assert.deepEqual(await probeContext.applyCompaction({}, {
    reason: "extension",
    expectedRevision: revisionBeforeRace,
  }), { applied: false, reason: "stale" });
  assert.equal(result.session.agent.hasQueuedMessages(), true, "a rejected cut must not retire its request");
  assert.deepEqual(await probeContext.applyCompaction({}, {
    reason: "extension",
    expectedRevision: probeContext.getMessageRevision(),
    signal: AbortSignal.abort(),
  }), { applied: false, reason: "stale" });
  assert.equal(result.session.agent.hasQueuedMessages(), true, "a cancelled cut must not retire its request");
  result.session.agent.removeQueuedMessages((message) => message === stillNeeded);
  assert.equal(result.session.agent.hasQueuedMessages(), false);
  assert.equal(result.session.sessionManager.getEntries().filter((entry) => entry.type === "compaction").length, compactionsBeforeRace);
  assert.deepEqual(errors, []);
  assert.deepEqual(notices.filter((notice) => notice.level === "error"), []);
  assert.equal(existsSync(result.session.sessionFile), true);
  assert.match(readFileSync(result.session.sessionFile, "utf8"), /rubato-history-notes-v1/);
}

test("actual SDK commits new_context once and the immediate provider turn uses only the live window", (t) => checkImmediateWindow(t, false));
test("a companion's first provider request after new_context already has the app user's words", (t) => checkImmediateWindow(t, true));

test("provider admission and Anthropic server compaction both fail closed in notes mode", async (t) => {
  const cwd = join(scratch, "admission-project");
  const agentDir = join(scratch, "admission-agent");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  writeModels(agentDir, "admission-test");
  const settingsManager = sdk.SettingsManager.inMemory();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    resourceLoader,
    sessionManager: sdk.SessionManager.inMemory(cwd),
    model: {
      provider: "admission-test",
      id: "fake-model",
      name: "Admission fixture",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:9/v1",
      reasoning: false,
      input: ["text"],
      contextWindow: 100_000,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    noTools: "all",
  });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "rpc" });
  let providerCalls = 0;
  session.agent.streamFunction = () => {
    providerCalls += 1;
    return completeStream(AssistantMessageEventStream, assistant([{ type: "text", text: "must not run" }], "stop", "admission-test"));
  };
  await session.prompt("a session without its context owner must not reach a provider");
  assert.equal(providerCalls, 0);
  const blocked = session.messages.find((message) => message.role === "assistant" &&
    (message.stopReason === "error" || message.stopReason === "aborted"));
  assert.match(blocked?.errorMessage ?? "", /새 문맥 관리 확장이 준비되지 않았어요/);

  const serverCompactionDir = join(
    runtime.packages["@earendil-works/pi-ai"].dir,
    "dist/rubato-features/providers/src",
  );
  const serverCompaction = await import(pathToFileURL(join(serverCompactionDir, "anthropic-server-compaction.mjs")));
  const serverCompactionWire = await import(pathToFileURL(join(serverCompactionDir, "anthropic-server-compaction-wire.mjs")));
  const body = JSON.stringify({ model: "claude-opus-5", messages: [{ role: "user", content: "hello" }] });
  const bypass = serverCompactionWire.applyAnthropicServerCompaction(body, {}, {
    provider: "anthropic",
    contextWindow: 1_000_000,
    armed: true,
  });
  assert.deepEqual(bypass, { bodyText: body, headers: {}, rewritten: false });
  assert.equal(serverCompaction.supportsAnthropicServerCompaction({ provider: "anthropic", id: "claude-opus-5" }), false);
});

test("actual unbundled RPC runs new_context and exposes stale/abort results without another boundary", async (t) => {
  const cwd = join(scratch, "rpc-project");
  const agentDir = join(scratch, "rpc-agent");
  const sessionDir = join(scratch, "rpc-sessions");
  const capturePath = join(scratch, "rpc-window-contexts.jsonl");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  mkdirSync(sessionDir);

  const streamUrl = pathToFileURL(join(runtime.packages["@earendil-works/pi-ai"].dir, "dist/utils/event-stream.js",
  )).href;
  const providerPath = join(scratch, "context-window-provider.mjs");
  writeFileSync(providerPath, `
import { appendFileSync } from "node:fs";
import { AssistantMessageEventStream } from ${JSON.stringify(streamUrl)};
const capturePath = ${JSON.stringify(capturePath)};
const usage = ${JSON.stringify(usage())};
let call = 0;
function message(content, stopReason = "stop") {
  return { role: "assistant", content, api: "openai-completions", provider: "context-window-rpc",
    model: "fake-model", usage, stopReason, timestamp: Date.now() };
}
export default function contextWindowProvider(pi) {
  pi.registerProvider("context-window-rpc", {
    baseUrl: "http://127.0.0.1:9/v1",
    api: "openai-completions",
    apiKey: "unused-test-key",
    models: [{ id: "fake-model", input: ["text", "image"], contextWindow: 100000, maxTokens: 4096 }],
    streamSimple(_model, context) {
      appendFileSync(capturePath, JSON.stringify(context) + "\\n");
      const value = call === 0
        ? message([{ type: "toolCall", id: "rpc-write", name: "notes_write_file",
          arguments: { path: "now.md", text: "rpc-checkpoint-body" } }], "toolUse")
        : call === 1
          ? message([{ type: "toolCall", id: "rpc-window", name: "new_context", arguments: {} }], "toolUse")
          : message([{ type: "text", text: "rpc continued in new window" }]);
      call += 1;
      const stream = new AssistantMessageEventStream();
      stream.push({ type: "start", partial: { ...value, content: [], stopReason: "pending" } });
      stream.push({ type: "done", reason: value.stopReason, message: value });
      return stream;
    },
  });
}
`);
  const probePath = join(scratch, "context-window-rpc-probe.mjs");
  writeFileSync(probePath, `
let context;
export default function contextWindowProbe(pi) {
  pi.on("session_start", (_event, ctx) => { context = ctx; });
  pi.rpc.handle("context_window_revision", () => ({ revision: context.getMessageRevision() }));
  pi.rpc.handle("context_window_stale", async () => {
    const expectedRevision = context.getMessageRevision();
    pi.appendEntry("rubato.context-window.rpc-race", { marker: true });
    return context.applyCompaction({}, { reason: "extension", expectedRevision });
  });
  pi.rpc.handle("context_window_abort", () => context.applyCompaction({}, {
    reason: "extension", expectedRevision: context.getMessageRevision(), signal: AbortSignal.abort(),
  }));
}
`);

  const child = spawn(process.execPath, [
    runtime.patchableRpcEntry,
    "--offline",
    "--approve",
    "--provider", "context-window-rpc",
    "--model", "fake-model",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--tools", "notes_write_file,new_context",
    "--session-dir", sessionDir,
    "--extension", join(runtime.codingAgentDir, "dist/rubato-features/context-notes/extension.mjs"),
    "--extension", providerPath,
    "--extension", probePath,
  ], {
    cwd,
    env: withoutNodeOptions(process.env, {
      HOME: agentDir,
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
      NO_COLOR: "1",
      RUBATO_CONTEXT_MODE: "history-notes",
    }),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const channel = jsonLineChannel(child);
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGTERM");
      await exit;
    }
  });

  const initialState = await channel.request("state-0", "get_state");
  assert.equal(initialState.success, true, channel.stderr());
  const start = channel.frames.length;
  assert.equal((await channel.request("prompt-1", "prompt", {
    message: "rpc original message must be cut atomically",
    rubatoAppText: "Original app input before provider formatting.",
    rubatoAppMessageId: "app-message-7f3c",
    rubatoOrigin: "restart",
  })).success, true);
  await channel.waitFor((frame) => frame.type === "agent_settled", 20_000, start);

  const contexts = readFileSync(capturePath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(contexts.length, 3, JSON.stringify({ frames: channel.frames.slice(-12), stderr: channel.stderr() }));
  const windowMessages = contexts[2].messages.filter((message) => message.role !== "system");
  assert.equal(windowMessages.length, 1, JSON.stringify(contexts[2]));
  assert.match(textOf(windowMessages[0]), /^<rubato_context_window_v1>/);
  assert.match(textOf(windowMessages[0]), /now\.md/);
  assert.match(textOf(windowMessages[0]), /user\.md/);
  assert.doesNotMatch(JSON.stringify(contexts[2]), /rpc original message|Original app input|rpc-checkpoint-body/);
  assert.doesNotMatch(JSON.stringify(contexts[2].messages.filter(m => m.role === "system")), /rpc-checkpoint-body/);
  assert.ok(channel.frames.some((frame) => frame.type === "compaction_end" && frame.reason === "extension" && frame.aborted === false));

  const entriesBefore = await channel.request("entries-before", "get_entries");
  assert.equal(entriesBefore.success, true);
  assert.equal(entriesBefore.data.entries.filter((entry) => entry.type === "compaction").length, 1);
  assert.equal(entriesBefore.data.entries.find((entry) => entry.message?.role === "user").message.rubatoAppText,
    "Original app input before provider formatting.");
  // The app's id stays with the entry, for the companion room's rewind (t3-integration companionEntry).
  assert.equal(entriesBefore.data.entries.find((entry) => entry.message?.role === "user").message.rubatoAppMessageId,
    "app-message-7f3c");
  // Who made the input rides along the same way (t3-integration rpc-connection.mjs restart continuation).
  assert.equal(entriesBefore.data.entries.find((entry) => entry.message?.role === "user").message.rubatoOrigin, "restart");
  const revision = await channel.request("revision", "extension_request", { name: "context_window_revision" });
  assert.equal(revision.success, true, channel.stderr());
  assert.equal(Number.isSafeInteger(revision.data.revision), true);
  const stale = await channel.request("stale", "extension_request", { name: "context_window_stale" });
  assert.deepEqual(stale.data, { applied: false, reason: "stale" });
  const aborted = await channel.request("aborted", "extension_request", { name: "context_window_abort" });
  assert.deepEqual(aborted.data, { applied: false, reason: "stale" });
  const entriesAfter = await channel.request("entries-after", "get_entries");
  assert.equal(entriesAfter.data.entries.filter((entry) => entry.type === "compaction").length, 1);
});
