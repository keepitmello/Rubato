import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AssistantMessageEventStream } from "../../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js";
import * as sdk from "../../node_modules/@earendil-works/pi-coding-agent/dist/index.js";
import { createCompanionAgyProvider } from "../../../pi-server/src/companion-agy.mjs";
import { createFollower } from "../../../pi-server/src/companion-follow.mjs";
import { createGoalExtension, GOAL_START_REQUEST } from "../user-commands-agent/goal/extension.mjs";
import { createStockChildRolePromptExtension } from "../child-runtime/role-prompt-extension.mjs";
import {
  HANDOFF_RETURN_BOUNCE_ENTRY_TYPE,
  HANDOFF_RETURN_HOLD_QUERY_EVENT,
  HANDOFF_RETURN_MAX_CHARS,
  HANDOFF_RETURN_MAX_LINES,
  HANDOFF_RETURN_MESSAGE_TYPE,
  WAKE_SOURCE_STATE_EVENT,
  createHandoffReturnExtension,
  evaluateHandoffReturn,
  extractFinalReplyText,
  hasExplicitUserDecisionTag,
  hasOpenAssignedBoardTask,
  isCompanionAssignedTurn,
  isHandoffChildEnv,
  sentSessionMessageToCompanionInTurn,
  sentTeamMessageInTurn,
} from "./handoff-return.mjs";

const LONG_CHARS = "Changed file A and updated multiple handlers across the codebase. ".repeat(20).trim(); // > 1200 chars
const LONG_LINES = Array.from({ length: 18 }, (_, i) => `- Change ${i + 1}: updated module ${i + 1}`).join("\n");
const COMPACT_CARD = [
  "Retries no longer create duplicate orders.",
  "We now match the original order id after a timeout.",
  "Check: ten simulated retries produced one order (all 12 unit tests pass).",
  "Open risk: offline retries remain untested.",
  "Details: checks/retries.md",
].join("\n\n");

const COMPANION_CREATE = {
  role: "custom",
  customType: "rubato-session-message",
  content: "<session_message>Ship the fix</session_message>",
  details: { kind: "create", from: { sessionId: "segno-1", title: "Segno", companion: true, companionId: "segno" }, text: "Ship the fix" },
};
const COMPANION_MESSAGE = {
  role: "custom",
  customType: "rubato-session-message",
  content: "<session_message>Check the regression</session_message>",
  details: { kind: "message", from: { sessionId: "segno-1", title: "Segno", companion: true, companionId: "segno" }, text: "Check the regression" },
};
const USER_MESSAGE = { role: "user", content: "Write a complete changelog of every single file." };

function assistantMsg(content, extra = {}) {
  return {
    role: "assistant",
    content: typeof content === "string" ? [{ type: "text", text: content }] : content,
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
    ...extra,
  };
}

function streamReply(message) {
  const stream = new AssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: "start", partial: message });
    stream.push({ type: "done", reason: message.stopReason, message });
    stream.end();
  });
  return stream;
}

function fixture(env = { RUBATO_PI_ROLE: "lead" }, options = {}) {
  const handlers = new Map();
  const events = new EventEmitter();
  const sent = [];
  const entries = [];
  createHandoffReturnExtension({ env, ...options })({
    on: (name, handler) => { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
    events,
    appendEntry: (customType, data) => { entries.push({ customType, data }); },
    sendMessage: (...args) => { sent.push(args); },
  });
  const emit = (name, event = {}, ctx = {}) => {
    for (const fn of handlers.get(name) ?? []) fn(event, ctx);
  };
  return { emit, events, sent, entries };
}

test("threshold calibration: compact fact cards pass cleanly; over-char and >=18-line dumps trigger", () => {
  assert.equal(HANDOFF_RETURN_MAX_CHARS, 1200);
  assert.equal(HANDOFF_RETURN_MAX_LINES, 18);

  assert.equal(evaluateHandoffReturn("").exceeded, false);
  assert.equal(evaluateHandoffReturn("   \n\n  ").exceeded, false);
  assert.equal(evaluateHandoffReturn(COMPACT_CARD).exceeded, false);
  assert.equal(evaluateHandoffReturn("x".repeat(1200)).exceeded, false);
  assert.equal(evaluateHandoffReturn("x".repeat(1201)).exceeded, true);

  const seventeenLinesWithBlanks = Array.from({ length: 17 }, (_, i) => `Line ${i + 1}`).join("\n\n");
  assert.equal(evaluateHandoffReturn(seventeenLinesWithBlanks).exceeded, false);
  assert.equal(evaluateHandoffReturn(LONG_LINES).exceeded, true);
  assert.equal(evaluateHandoffReturn(LONG_CHARS).exceeded, true);
});

test("extractFinalReplyText reads only text after the last toolCall in ACP merged messages", () => {
  const tool = { type: "toolCall", name: "read", arguments: { path: "a.mjs" } };
  assert.equal(extractFinalReplyText([{ type: "text", text: LONG_CHARS }, tool, { type: "text", text: "Done." }]), "Done.");
  assert.equal(extractFinalReplyText([{ type: "text", text: LONG_CHARS }, tool]), "");
  assert.equal(extractFinalReplyText([{ type: "text", text: "Plain" }]), "Plain");
});

test("role classification: children and teammates qualify; companions and ordinary leads do not", () => {
  for (const env of [
    { RUBATO_PI_ROLE: "agent" },
    { RUBATO_PI_ROLE: "teammate" },
    { RUBATO_PI_ROLE: "owner" },
    { RUBATO_PI_ROLE: "verifier" },
    { RUBATO_TASK_MEMBER: "team-1::worker" },
    { PI_CODING_AGENT_SESSION_DIR: "/tmp/child" },
  ]) {
    assert.equal(isHandoffChildEnv(env), true, JSON.stringify(env));
  }
  for (const env of [{}, { RUBATO_PI_ROLE: "lead" }, { RUBATO_PI_ROLE: "companion" }]) {
    assert.equal(isHandoffChildEnv(env), false, JSON.stringify(env));
  }
});

test("ordinary user-facing Lead and Companion are NEVER gated even on very long replies", () => {
  for (const role of ["lead", "companion"]) {
    const { emit, sent, entries } = fixture({ RUBATO_PI_ROLE: role });
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, assistantMsg(LONG_CHARS)] });
    emit("agent_settled");
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, assistantMsg(LONG_LINES)] });
    emit("agent_settled");
    assert.equal(sent.length, 0, `${role} must never be gated`);
    assert.equal(entries.length, 0, `${role} must never append bounce entry`);
  }
});

test("human user taking over a companion-created Lead disables gating for the human's turn", () => {
  const branch = [
    { type: "custom_message", customType: "rubato-session-message", details: COMPANION_CREATE.details, content: COMPANION_CREATE.content },
    { type: "message", message: assistantMsg("Done.") },
  ];
  assert.equal(isCompanionAssignedTurn([USER_MESSAGE, assistantMsg(LONG_CHARS)], branch), false);
  const { emit, sent } = fixture({ RUBATO_PI_ROLE: "lead" });
  const ctx = { sessionManager: { getBranch: () => branch } };
  emit("agent_start", {}, ctx);
  emit("agent_end", { messages: [USER_MESSAGE, assistantMsg(LONG_CHARS)] }, ctx);
  emit("agent_settled", {}, ctx);
  assert.equal(sent.length, 0, "human user turn in companion-created lead must not be gated");

  // A subsequent companion message re-enables gating for that companion handoff turn.
  emit("agent_start", {}, ctx);
  emit("agent_end", { messages: [COMPANION_MESSAGE, assistantMsg(LONG_CHARS)] }, ctx);
  assert.equal(sent.length, 1);
});

test("Agent subagent and Team member bounce once on over-limit return and always pass on 2nd attempt", () => {
  for (const env of [
    { RUBATO_PI_ROLE: "agent" },
    { RUBATO_PI_ROLE: "teammate" },
    { RUBATO_PI_ROLE: "owner", RUBATO_TASK_MEMBER: "team-1::owner" },
    { RUBATO_PI_ROLE: "verifier", RUBATO_TASK_MEMBER: "team-1::verifier" },
  ]) {
    const { emit, sent, entries } = fixture(env);
    // Attempt 1: over-limit -> bounced once
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, assistantMsg(LONG_CHARS)] });
    assert.equal(sent.length, 1, `1st attempt should bounce for ${JSON.stringify(env)}`);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].customType, HANDOFF_RETURN_BOUNCE_ENTRY_TYPE);
    const [[bounceMsg, bounceOpts]] = sent;
    assert.equal(bounceMsg.customType, HANDOFF_RETURN_MESSAGE_TYPE);
    assert.equal(bounceMsg.display, false);
    assert.deepEqual(bounceOpts, { triggerTurn: true, deliverAs: "followUp" });
    assert.match(bounceMsg.content, /fact card/i);
    assert.match(bounceMsg.content, /resend your answer once/i);

    // Attempt 2 (same run, before agent_settled): even if still over-limit, ALWAYS passes through!
    emit("agent_start");
    emit("agent_end", { messages: [{ role: "custom", ...bounceMsg }, assistantMsg(LONG_CHARS)] });
    assert.equal(sent.length, 1, "2nd attempt must pass through without looping");
    emit("agent_settled");

    // Compact replies and empty parking replies never bounce
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, assistantMsg(COMPACT_CARD)] });
    emit("agent_settled");
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, assistantMsg("")] });
    emit("agent_settled");
    assert.equal(sent.length, 1);
  }
});

test("aborts, errors, retries, toolUse, and active awaited wakes/goals do not bounce", () => {
  const { emit, events, sent } = fixture({ RUBATO_PI_ROLE: "lead" });
  // Active goal holds bounce-back
  let goalActive = true;
  events.on(HANDOFF_RETURN_HOLD_QUERY_EVENT, (q) => { if (goalActive) q.hold = true; });
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_CREATE, assistantMsg(LONG_CHARS)] });
  emit("agent_settled");
  assert.equal(sent.length, 0, "active goal intermediate turn must not bounce");

  // Active awaited wake holds bounce-back
  goalActive = false;
  events.emit(WAKE_SOURCE_STATE_EVENT, { source: "terminal", activeCount: 1, awaitedCount: 1, awaitedUntilMs: null });
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_CREATE, assistantMsg(LONG_CHARS)] });
  emit("agent_settled");
  assert.equal(sent.length, 0, "turn waiting on awaited background work must not bounce");

  // Clear awaited wake -> non-terminal / aborted / error / willRetry still skipped
  events.emit(WAKE_SOURCE_STATE_EVENT, { source: "terminal", activeCount: 0, awaitedCount: 0, awaitedUntilMs: null });
  for (const stopReason of ["aborted", "error", "length", "toolUse"]) {
    emit("agent_start");
    emit("agent_end", { messages: [COMPANION_CREATE, assistantMsg(LONG_CHARS, { stopReason })] });
    emit("agent_settled");
  }
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_CREATE, assistantMsg(LONG_CHARS)], willRetry: true });
  emit("agent_settled");
  emit("agent_start");
  emit("session_abort");
  emit("agent_end", { messages: [COMPANION_CREATE, assistantMsg(LONG_CHARS)] });
  emit("agent_settled");
  assert.equal(sent.length, 0);

  // Once clean and final, companion-assigned turn bounces once
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_CREATE, assistantMsg(LONG_CHARS)] });
  assert.equal(sent.length, 1);
});

async function createLiveSession({ cwd, agentDir, extensionFactories, tools = [] }) {
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "handoff-test": {
        baseUrl: "http://127.0.0.1:9/v1",
        api: "openai-completions",
        apiKey: "offline-fixture-key",
        models: [{
          id: "fake-model",
          name: "Offline handoff fixture",
          input: ["text"],
          contextWindow: 100_000,
          maxTokens: 4096,
        }],
      },
    },
  }));
  const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: true });
  const services = await sdk.createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager,
    modelRuntimeSignal: AbortSignal.timeout(5_000),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      extensionFactories,
    },
  });
  const model = {
    id: "fake-model",
    name: "Offline handoff fixture",
    api: "openai-completions",
    provider: "handoff-test",
    baseUrl: "http://127.0.0.1:9/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 4096,
  };
  const sessionManager = sdk.SessionManager.inMemory(cwd);
  const { session, extensionsResult } = await sdk.createAgentSessionFromServices({
    services,
    sessionManager,
    model,
    tools,
  });
  const errors = [];
  await session.bindExtensions({
    mode: "rpc",
    uiContext: { notify() {}, setStatus() {}, setWidget() {} },
    onError(error) { errors.push(error); },
  });
  assert.deepEqual(extensionsResult.errors, []);
  return { session, sessionManager, errors };
}

for (const agy of [false, true]) {
  test(`live ${agy ? "AGY ACP" : "native"} companion-assigned goal lead: holds intermediate goal turns, bounces once on final return while companion-follow holds, and passes 2nd attempt`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), `rubato-handoff-goal-${agy ? "acp" : "native"}-`));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const rpcHandlers = new Map();
    const goalFactory = (pi) => {
      const host = new Proxy(pi, {
        get(target, key, receiver) {
          if (key === "rpc") return { handle: (name, fn) => rpcHandlers.set(name, fn), emit() {} };
          const v = Reflect.get(target, key, receiver);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
      return createGoalExtension({ agentDir: root })(host);
    };
    const { session, sessionManager } = await createLiveSession({
      cwd: root,
      agentDir: root,
      tools: ["update_goal"],
      extensionFactories: [
        goalFactory,
        createHandoffReturnExtension({ env: { RUBATO_PI_ROLE: "lead" } }),
      ],
    });
    t.after(() => session.dispose());

    // Start a companion-assigned goal before Turn 1 (mirrors session-link create({ goal: true }))
    await rpcHandlers.get(GOAL_START_REQUEST)({ objective: "Fix retries" });

    // Track live status like host.mjs + poll companion-follow across the entire run!
    let status = "idle";
    let settledCount = 0;
    const settledAtRequests = [];
    const notices = [];
    let requests = 0;
    const follower = createFollower({
      pollMs: 3_600_000,
      inspect: async () => {
        const finals = sessionManager.getBranch().filter((e) => e.type === "message" && e.message?.role === "assistant" && e.message.stopReason !== "toolUse");
        const last = finals.at(-1);
        const text = last ? extractFinalReplyText(last.message.content) : "";
        return { status, ui: [], ...(last ? { final: { entryId: last.id, text } } : {}) };
      },
      notify: async (_companionId, _targetId, text) => { notices.push(text); },
    });
    t.after(() => follower.close());
    follower.follow("lead-1", "segno");

    let pollDuringBounce;
    session.subscribe((event) => {
      if (event.type === "agent_start") status = "running";
      if (event.type === "agent_settled") {
        settledCount += 1;
        settledAtRequests.push(requests);
        status = "idle";
      }
    });

    // Turn 1 (goal active): long intermediate reply -> NOT bounced, goal continuation fires!
    // Turn 2 (goal completes via update_goal tool call):
    //   - Attempt 1 returns LONG_CHARS -> BOUNCED ONCE inside same run (agent_settled NOT fired!)
    //   - Attempt 2 returns COMPACT_CARD -> passes through -> agent_settled fires -> follower notifies ONCE!
    const makeTurnResponse = async (ctxMessages) => {
      requests += 1;
      if (requests === 1) {
        // Intermediate turn while goal is still active -> should NOT bounce
        return assistantMsg(LONG_CHARS);
      }
      if (requests === 2) {
        // Call update_goal(complete) then finish with an over-limit draft on the next model call
        if (agy) {
          // Simulate ACP tool execution marking goal complete before final over-limit reply
          const updateGoalTool = session.agent.state.tools.find((tool) => tool.name === "update_goal");
          assert.ok(updateGoalTool, "update_goal tool must be registered on the session");
          await updateGoalTool.execute("tc-1", { status: "complete" }, undefined, undefined);
          return assistantMsg(LONG_CHARS);
        }
        return assistantMsg([{ type: "toolCall", id: "tc-1", name: "update_goal", arguments: { status: "complete" } }], { stopReason: "toolUse" });
      }
      if (!agy && requests === 3) {
        // Native Pi after update_goal toolResult -> 1st over-limit final draft (should bounce!)
        return assistantMsg(LONG_CHARS);
      }
      // Bounce-back attempt! Verify companion-follow STILL sees status === "running" and has NOT delivered draft 1!
      pollDuringBounce = follower.poll();
      await pollDuringBounce;
      assert.equal(status, "running", "status must stay running during bounce-back turn");
      assert.equal(notices.length, 0, "companion-follow must NOT deliver rejected 1st draft prematurely");
      return assistantMsg(COMPACT_CARD);
    };

    if (agy) {
      const route = createCompanionAgyProvider({
        companionId: "segno",
        ordinary: true,
        account: { model: "gemini-4-neon" },
        sessionManager,
        getCurrentSystemPrompt: () => "Lead",
        speedStateDir: root,
        createAssistantMessageEventStream: () => new AssistantMessageEventStream(),
        open: async () => ({
          sessionId: "acp-goal-lead",
          close() {},
          async prompt({ onUpdate }) {
            const msg = await makeTurnResponse([]);
            onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: extractFinalReplyText(msg.content) } });
          },
        }),
      });
      t.after(() => route.close());
      session.agent.streamFunction = (_, context, options) => route.config.streamSimple(route.config.models[0], context, {
        ...options,
        providerExecCwd: root,
        providerExecuteTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
        providerOpenSessionMcp: async () => ({ url: "http://localhost/test", headers: [{ value: "test" }], close() {} }),
      });
    } else {
      session.agent.streamFunction = (_, context) => {
        const stream = new AssistantMessageEventStream();
        void makeTurnResponse(context.messages).then((msg) => {
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: msg.stopReason, message: msg });
          stream.end();
        });
        return stream;
      };
    }

    // Deliver companion create message (as session-link does) and wait until all turns & goal continuation settle
    await session.sendCustomMessage(
      { customType: "rubato-session-message", display: true, content: COMPANION_CREATE.content, details: COMPANION_CREATE.details },
      { triggerTurn: true },
    );
    // Wait for goal continuation turn + bounce-back to finish completely
    for (let i = 0; i < 200 && (!session.isIdle || requests < (agy ? 3 : 4)); i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await session.waitForIdle();

    const bounceMessages = session.messages.filter((m) => m.customType === HANDOFF_RETURN_MESSAGE_TYPE);
    assert.equal(bounceMessages.length, 1, "exactly one hidden bounce-back on final return");
    assert.equal(bounceMessages[0].display, false);
    assert.equal(settledCount, 2, "only Turn 1 (goal active) and Turn 2 (after bounce) emit agent_settled");
    assert.equal(settledAtRequests.at(-1), agy ? 3 : 4, "agent_settled waited until after bounce-back attempt 2");

    // Now follower polls on idle -> delivers ONLY the compact 2nd answer!
    await follower.poll();
    assert.equal(notices.length, 1);
    assert.ok(notices[0].includes("Retries no longer create duplicate orders."));
    assert.ok(!notices[0].includes("Changed file A"), "rejected 1st draft must never reach companion");
  });
}

test("live child session (Agent subagent & Team member via role-prompt-extension) bounces once and passes 2nd even when still over-limit", async (t) => {
  for (const env of [{ RUBATO_PI_ROLE: "agent" }, { RUBATO_PI_ROLE: "teammate" }]) {
    const root = mkdtempSync(join(tmpdir(), `rubato-handoff-child-${env.RUBATO_PI_ROLE}-`));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const { session } = await createLiveSession({
      cwd: root,
      agentDir: root,
      extensionFactories: [createStockChildRolePromptExtension({ env })],
    });
    t.after(() => session.dispose());

    let calls = 0;
    session.agent.streamFunction = () => {
      calls += 1;
      // Even if 2nd attempt is ALSO over-limit, it MUST pass through automatically (zero loops!)
      return streamReply(assistantMsg(calls === 1 ? LONG_CHARS : `${LONG_CHARS} (resend)`));
    };

    await session.prompt("Investigate the failure.");
    assert.equal(calls, 2, `${env.RUBATO_PI_ROLE} must run exactly 2 attempts (1 bounce + 1 pass-through)`);
    assert.equal(session.messages.filter((m) => m.customType === HANDOFF_RETURN_MESSAGE_TYPE).length, 1);
    assert.match(session.getLastAssistantText(), /\(resend\)$/);
  }
});

test("skips bounce when companion-assigned lead already sent session_send to the companion in this turn", () => {
  const { emit, sent } = fixture({ RUBATO_PI_ROLE: "lead" });

  // Native toolResult with details.to.companion === true skips bounce
  const sendCall = assistantMsg([{ type: "toolCall", id: "ss-1", name: "session_send", arguments: { sessionId: "segno-1", text: "Done." } }], { stopReason: "toolUse" });
  const sendResult = { role: "toolResult", toolCallId: "ss-1", toolName: "session_send", isError: false, details: { to: { companion: true, sessionId: "segno-1" } } };
  assert.equal(sentSessionMessageToCompanionInTurn([COMPANION_CREATE, sendCall, sendResult, assistantMsg(LONG_CHARS)], COMPANION_CREATE.details.from), true);
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_CREATE, sendCall, sendResult, assistantMsg(LONG_CHARS)] });
  emit("agent_settled");
  assert.equal(sent.length, 0);

  // ACP/MCP-prefixed session_send targeting "companion" without toolResult details also skips bounce
  const mcpCall = assistantMsg([{ type: "toolCall", id: "ss-2", name: "mcp_rubato-tools_session_send", arguments: { sessionId: "companion", text: "Question?" } }], { stopReason: "toolUse" });
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_MESSAGE, mcpCall, assistantMsg(LONG_CHARS)] });
  emit("agent_settled");
  assert.equal(sent.length, 0);

  // Errored session_send or session_send to a non-companion session still bounces
  const failedResult = { role: "toolResult", toolCallId: "ss-1", toolName: "session_send", isError: true, details: {} };
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_MESSAGE, sendCall, failedResult, assistantMsg(LONG_CHARS)] });
  emit("agent_settled");
  assert.equal(sent.length, 1);

  const peerCall = assistantMsg([{ type: "toolCall", id: "ss-3", name: "session_send", arguments: { sessionId: "other-lead-99", text: "FYI" } }], { stopReason: "toolUse" });
  const peerResult = { role: "toolResult", toolCallId: "ss-3", toolName: "session_send", isError: false, details: { to: { companion: false, sessionId: "other-lead-99" } } };
  emit("agent_start");
  emit("agent_end", { messages: [COMPANION_MESSAGE, peerCall, peerResult, assistantMsg(LONG_CHARS)] });
  emit("agent_settled");
  assert.equal(sent.length, 2);
});

test("skips bounce when reply contains an explicit [user decides] proposal", () => {
  assert.equal(hasExplicitUserDecisionTag("Option A vs B [user decides]"), true);
  assert.equal(hasExplicitUserDecisionTag("Option A vs B [USER DECIDES]"), true);
  assert.equal(hasExplicitUserDecisionTag(LONG_CHARS), false);

  for (const [env, originMsg] of [
    [{ RUBATO_PI_ROLE: "lead" }, COMPANION_CREATE],
    [{ RUBATO_PI_ROLE: "agent" }, USER_MESSAGE],
    [{ RUBATO_PI_ROLE: "teammate" }, USER_MESSAGE],
  ]) {
    const { emit, sent } = fixture(env);
    emit("agent_start");
    emit("agent_end", { messages: [originMsg, assistantMsg(`[user decides]\n${LONG_CHARS}`)] });
    emit("agent_settled");
    assert.equal(sent.length, 0, `${JSON.stringify(env)} must not bounce [user decides] proposals`);
  }
});

test("skips bounce for resident teammates parking after team_send or with open assigned board tasks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-handoff-board-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const teamRunId = "55555555-5555-4555-8555-555555555555";
  const tasksDir = join(root, "runtime", teamRunId, "tasks");
  mkdirSync(tasksDir, { recursive: true });

  const teamEnv = {
    RUBATO_PI_ROLE: "owner",
    RUBATO_TASK_MEMBER: `${teamRunId}::alice`,
    RUBATO_TASK_TEAM_CONFIG: JSON.stringify({ base_dir: root }),
  };

  // 1. Open assigned board task (in_progress) skips bounce
  writeFileSync(join(tasksDir, "1.json"), JSON.stringify({ id: "1", owner: "alice", status: "in_progress" }));
  assert.equal(hasOpenAssignedBoardTask(teamEnv), true);
  {
    const { emit, sent } = fixture(teamEnv);
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, assistantMsg(LONG_CHARS)] });
    emit("agent_settled");
    assert.equal(sent.length, 0, "resident teammate with open assigned board task must not bounce");
  }

  // 2. Completed own task + another member's open task -> does NOT count as own open task -> bounces
  writeFileSync(join(tasksDir, "1.json"), JSON.stringify({ id: "1", owner: "alice", status: "completed" }));
  writeFileSync(join(tasksDir, "2.json"), JSON.stringify({ id: "2", owner: "bob", status: "in_progress" }));
  assert.equal(hasOpenAssignedBoardTask(teamEnv), false);
  {
    const { emit, sent } = fixture(teamEnv);
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, assistantMsg(LONG_CHARS)] });
    emit("agent_settled");
    assert.equal(sent.length, 1, "teammate with no open own board tasks and no team_send should bounce");
  }

  // 3. Sent team_send in this turn skips bounce (parking between peer exchanges)
  const teamCall = assistantMsg([{ type: "toolCall", id: "ts-1", name: "team_send", arguments: { to: "bob", message: "Ready", delivery: "queue" } }], { stopReason: "toolUse" });
  const teamResult = { role: "toolResult", toolCallId: "ts-1", toolName: "team_send", isError: false, details: { kind: "team_message", to: "bob" } };
  assert.equal(sentTeamMessageInTurn([USER_MESSAGE, teamCall, teamResult, assistantMsg(LONG_CHARS)]), true);
  {
    const { emit, sent } = fixture(teamEnv);
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, teamCall, teamResult, assistantMsg(LONG_CHARS)] });
    emit("agent_settled");
    assert.equal(sent.length, 0, "teammate parking after team_send must not bounce");
  }

  // 4. Cold-context refusal or errored team_send did not deliver -> still bounces
  const coldResult = { role: "toolResult", toolCallId: "ts-1", toolName: "team_send", isError: false, details: { kind: "cold_context", to: "bob" } };
  assert.equal(sentTeamMessageInTurn([USER_MESSAGE, teamCall, coldResult, assistantMsg(LONG_CHARS)]), false);
  {
    const { emit, sent } = fixture(teamEnv);
    emit("agent_start");
    emit("agent_end", { messages: [USER_MESSAGE, teamCall, coldResult, assistantMsg(LONG_CHARS)] });
    emit("agent_settled");
    assert.equal(sent.length, 1, "cold_context warning must not skip bounce");
  }
});

test("live ordinary user-facing Lead is NEVER gated even when replying with >1200 chars and >=18 lines", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-handoff-ordinary-lead-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { session } = await createLiveSession({
    cwd: root,
    agentDir: root,
    extensionFactories: [createHandoffReturnExtension({ env: { RUBATO_PI_ROLE: "lead" } })],
  });
  t.after(() => session.dispose());

  let calls = 0;
  session.agent.streamFunction = () => {
    calls += 1;
    return streamReply(assistantMsg(`${LONG_CHARS}\n${LONG_LINES}`));
  };

  await session.prompt("Give me the full changelog.");
  assert.equal(calls, 1, "ordinary user-facing lead must complete in 1 call with zero bounce-backs");
  assert.equal(session.messages.filter((m) => m.customType === HANDOFF_RETURN_MESSAGE_TYPE).length, 0);
});
