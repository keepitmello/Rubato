import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { convertToLlm } from "@earendil-works/pi-coding-agent";
import { stream } from "@earendil-works/pi-ai/api/anthropic-messages";

import {
  DEFAULT_IDLE_RESET_MS,
  DEFAULT_LONG_RUN_THRESHOLD_MS,
  ELAPSED_CLOCK_ENTRY_TYPE,
  RUN_STARTED_AT_ENV,
  clearActiveRunStart,
  createElapsedTimeExtension,
  formatElapsedTime,
  formatLocalTimestamp,
  isCompanionEnv,
  isCoordinatedChildEnv,
  projectElapsedTime,
  resolveTeamRunStartedAt,
} from "./elapsed-time.mjs";
import { createStockChildRolePromptExtension } from "../child-runtime/role-prompt-extension.mjs";
import { REPORT_BROKEN_ENV_TOOL } from "./broken-env.mjs";

// 2026-12-09T01:00:00Z = 2026-12-09 10:00 KST (+09:00 / utcOffsetMinutes = 540)
const T0 = Date.parse("2026-12-09T01:00:00Z");
const KST = 540;
const PROMPT = { role: "system", content: "You are Lea.", timestamp: 1 };
const user = (text, timestamp) => ({ role: "user", content: [{ type: "text", text }], timestamp });
const companionChannelUser = (text, timestamp) => ({
  role: "custom",
  customType: "rubato-session-message",
  display: false,
  details: { kind: "channel", from: { channel: "telegram", chatId: "1", isUser: true }, text },
  content: text,
  timestamp,
});
const answer = (text, timestamp, toolCalls = []) => ({
  role: "assistant",
  content: [
    ...(text ? [{ type: "text", text }] : []),
    ...toolCalls.map((tc) => ({ type: "toolCall", id: tc.id, name: tc.name, arguments: tc.args ?? {} })),
  ],
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-opus-5-5",
  stopReason: toolCalls.length ? "toolUse" : "stop",
  timestamp,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
const toolResult = (toolCallId, toolName, text, timestamp) => ({
  role: "toolResult",
  toolCallId,
  toolName,
  content: [{ type: "text", text }],
  isError: false,
  timestamp,
});

const OPUS = {
  id: "claude-opus-5-5",
  name: "Claude Opus 5.5",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "http://127.0.0.1:9",
  reasoning: true,
  input: ["text"],
  contextWindow: 1_000_000,
  maxTokens: 128_000,
  cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  compat: {
    supportsMidConvoEffort: true,
    supportsMidConvoSystemMessages: true,
    supportsMidConvoToolChanges: true,
    forceAdaptiveThinking: true,
    supportsTemperature: false,
    supportsStrictTools: true,
  },
};

async function anthropicPayloadFor(model, messages) {
  const controller = new AbortController();
  let payload;
  const events = stream(model, { messages: convertToLlm(messages) }, {
    apiKey: "sk-ant-api-test",
    signal: controller.signal,
    onPayload: (params) => {
      payload = structuredClone(params);
      controller.abort();
      return params;
    },
  });
  await events.result();
  return payload;
}

function makeStubPi(branch, { sessionId = "sess-1", cwd = "/tmp/ws" } = {}) {
  const handlers = new Map();
  const tools = new Map();
  const pi = {
    on(event, fn) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
    appendEntry(customType, data) {
      branch.push({ type: "custom", id: `e${branch.length}`, customType, data });
    },
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
  };
  const ctx = (model = OPUS) => ({
    cwd,
    model,
    sessionManager: {
      getSessionId: () => sessionId,
      getBranch: () => branch,
    },
  });
  const emit = async (eventName, event, model = OPUS) => {
    let result;
    for (const fn of handlers.get(eventName) ?? []) {
      const out = await fn(event, ctx(model));
      if (out !== undefined) result = out;
    }
    return result;
  };
  return { pi, tools, emit };
}

test("formatLocalTimestamp and formatElapsedTime produce concise, gap-free strings", () => {
  assert.equal(formatLocalTimestamp(T0, { utcOffsetMinutes: KST }), "Current local time: 2026-12-09 10:00");
  assert.equal(formatLocalTimestamp(T0 + 2 * 3600_000 + 31 * 60_000, { utcOffsetMinutes: KST }), "Current local time: 2026-12-09 12:31");
  assert.equal(formatElapsedTime(0), "Elapsed time: 0s since run start.");
  assert.equal(formatElapsedTime(42), "Elapsed time: 42s since run start.");
  assert.equal(formatElapsedTime(180), "Elapsed time: 180s (3m) since run start.");
  assert.equal(formatElapsedTime(185), "Elapsed time: 185s (3m 5s) since run start.");
  assert.equal(formatElapsedTime(3725), "Elapsed time: 3725s (1h 2m 5s) since run start.");
});

test("short ordinary regular sessions get per-turn local time only (no work stopwatch, no gap prose)", () => {
  const single = [PROMPT, user("what is 2+2?", T0)];
  const projNative = projectElapsedTime(single, { native: true, utcOffsetMinutes: KST });
  assert.equal(projNative[0], PROMPT, "leading system prompt must never be mutated");
  assert.equal(projNative.length, 3);
  assert.equal(projNative[2].role, "system");
  assert.equal(projNative[2].rubatoEvent, true);
  assert.equal(projNative[2].content[0].text, "Current local time: 2026-12-09 10:00");
  assert.doesNotMatch(projNative[2].content[0].text, /Elapsed time|hours|since last/i);

  const projNonNative = projectElapsedTime(single, { native: false, utcOffsetMinutes: KST });
  assert.equal(projNonNative.length, 2);
  assert.match(projNonNative[1].content.at(-1).text, /<rubato_time>Current local time: 2026-12-09 10:00<\/rubato_time>/);
  assert.doesNotMatch(projNonNative[1].content.at(-1).text, /Elapsed time/);

  // Quick multi-turn stays free of work stopwatch while each user turn carries its immutable timestamp
  const quickMulti = [
    PROMPT,
    user("hi", T0),
    answer("hello", T0 + 3_000),
    user("thanks", T0 + 45_000),
    answer("you're welcome", T0 + 48_000),
    user("one more quick thing", T0 + 120_000),
  ];
  const projMulti = projectElapsedTime(quickMulti, { native: true, utcOffsetMinutes: KST });
  const clockTexts = projMulti.filter((m) => m.rubatoElapsedClock).map((m) => m.content[0].text);
  assert.deepEqual(clockTexts, [
    "Current local time: 2026-12-09 10:00",
    "Current local time: 2026-12-09 10:00",
    "Current local time: 2026-12-09 10:02",
  ]);
  assert.ok(clockTexts.every((line) => !line.includes("Elapsed time")));
});

test("companion sessions get per-turn local time (app + channel) and NEVER enable the work stopwatch", async () => {
  const compEnv = { RUBATO_PI_ROLE: "companion" };
  assert.equal(isCompanionEnv(compEnv), true);
  assert.equal(isCoordinatedChildEnv(compEnv), false);

  const branch = [];
  const comp = makeStubPi(branch, { sessionId: "segno-1", cwd: "/tmp/companion" });
  createElapsedTimeExtension({ env: compEnv, now: () => T0 + 60_000, utcOffsetMinutes: KST })(comp.pi);

  // Even if companion calls a spawn tool, no stopwatch anchor is recorded
  await comp.emit("tool_call", { toolName: "Agent" });
  assert.equal(branch.filter((e) => e.customType === ELAPSED_CLOCK_ENTRY_TYPE).length, 0);

  // Even across a 10-minute active run with tool calls and a 3-hour gap, companion gets ONLY local time on user turns
  const convo = [
    PROMPT,
    user("good morning", T0),
    answer("checking", T0 + 5_000, [{ id: "c1", name: "bash" }]),
    toolResult("c1", "bash", "ok", T0 + 240_000), // > 180s threshold
    answer("done", T0 + 250_000),
    companionChannelUser("ping from telegram", T0 + 3 * 3600_000 + 15 * 60_000),
  ];
  const proj = (await comp.emit("context_with_system", { messages: convo })).messages;
  assert.equal(proj[0], PROMPT);
  const clocks = proj.filter((m) => m.rubatoElapsedClock).map((m) => m.content[0].text);
  assert.deepEqual(clocks, [
    "Current local time: 2026-12-09 10:00",
    "Current local time: 2026-12-09 13:15",
  ]);
  // Zero work stopwatch or relative gap prose anywhere
  for (const line of clocks) {
    assert.doesNotMatch(line, /Elapsed time|hours|elapsed|since/i);
  }
});

test("does not double-inject local time when host metadata (e.g. AGY ACP) already supplies it", () => {
  const agyStyleUser = user(
    "hello\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-09T12:31:10+09:00.\n</ADDITIONAL_METADATA>",
    T0,
  );
  const msgs = [PROMPT, agyStyleUser];
  assert.equal(projectElapsedTime(msgs, { native: true, companion: true, utcOffsetMinutes: KST }), msgs);
  assert.equal(projectElapsedTime(msgs, { native: false, companion: true, utcOffsetMinutes: KST }), msgs);
});

test("idle gap resets regular work episode so resumed short turn gets local time only (no stopwatch)", () => {
  const resumed = [
    PROMPT,
    user("morning check", T0),
    answer("all good", T0 + 5_000),
    // 2 hours later (> DEFAULT_IDLE_RESET_MS = 15 min)
    user("quick afternoon question", T0 + 2 * 3600_000),
  ];
  const proj = projectElapsedTime(resumed, { native: true, utcOffsetMinutes: KST });
  const clocks = proj.filter((m) => m.rubatoElapsedClock).map((m) => m.content[0].text);
  assert.deepEqual(clocks, [
    "Current local time: 2026-12-09 10:00",
    "Current local time: 2026-12-09 12:00",
  ]);
  assert.equal(DEFAULT_IDLE_RESET_MS, 900_000);
});

test("long-running regular work session activates stopwatch past threshold while preserving exact cached prefix", () => {
  const then = [
    PROMPT,
    user("start refactor", T0),
    answer("checking files", T0 + 5_000, [{ id: "c1", name: "bash" }]),
    toolResult("c1", "bash", "ok", T0 + 60_000),
    answer("still working", T0 + 70_000, [{ id: "c2", name: "bash" }]),
    toolResult("c2", "bash", "ok", T0 + 190_000), // crosses 180s threshold
  ];
  const projectedThen = projectElapsedTime(then, { native: true, thresholdMs: DEFAULT_LONG_RUN_THRESHOLD_MS, utcOffsetMinutes: KST });
  assert.equal(projectedThen[0], PROMPT, "leading system prompt must never be mutated");
  // User turn 1 gets local time only; toolResult 1 (< 180s) gets nothing; toolResult 2 (>= 180s) gets stopwatch
  const clocksThen = projectedThen.filter((m) => m.rubatoElapsedClock).map((m) => m.content[0].text);
  assert.deepEqual(clocksThen, [
    "Current local time: 2026-12-09 10:00",
    "Elapsed time: 190s (3m 10s) since run start.",
  ]);

  // Next step arrives: prefix up to projectedThen MUST stay byte-for-byte identical
  const later = [
    ...then,
    answer("running tests", T0 + 200_000, [{ id: "c3", name: "bash" }]),
    toolResult("c3", "bash", "pass", T0 + 250_000),
  ];
  const projectedLater = projectElapsedTime(later, { native: true, thresholdMs: DEFAULT_LONG_RUN_THRESHOLD_MS, utcOffsetMinutes: KST });
  assert.deepEqual(projectedLater.slice(0, projectedThen.length), projectedThen);
  assert.equal(JSON.stringify(projectedLater.slice(0, projectedThen.length)), JSON.stringify(projectedThen));
  assert.equal(projectedLater.at(-1).content[0].text, "Elapsed time: 250s (4m 10s) since run start.");
});

test("team/subagent runs activate stopwatch immediately and share the exact same run start time between lead and children", async () => {
  const leadBranch = [];
  const leadEnv = { RUBATO_PI_ROLE: "lead" };
  let clockMs = T0;
  const lead = makeStubPi(leadBranch, { sessionId: "lead-1", cwd: "/tmp/shared-ws" });
  createElapsedTimeExtension({ env: leadEnv, now: () => clockMs, utcOffsetMinutes: KST })(lead.pi);

  // Turn 1 (short ordinary lead turn before spawning team): local time only, NO stopwatch
  const leadTurn1 = [PROMPT, user("plan this task", T0)];
  const leadProj1 = (await lead.emit("context_with_system", { messages: leadTurn1 })).messages;
  assert.equal(leadProj1.at(-1).content[0].text, "Current local time: 2026-12-09 10:00");

  // Lead spawns a team at T0 + 20s
  clockMs = T0 + 20_000;
  await lead.emit("tool_call", { toolName: "team_create" });
  assert.equal(leadEnv[RUN_STARTED_AT_ENV], String(T0 + 20_000));
  assert.equal(leadBranch.filter((e) => e.customType === ELAPSED_CLOCK_ENTRY_TYPE).length, 1);

  // Lead's next step at T0 + 45s: Turn 1 prefix stays byte-for-byte identical, toolResult gets 25s elapsed
  const leadTurn2 = [
    ...leadTurn1,
    answer("", T0 + 19_000, [{ id: "tc1", name: "team_create" }]),
    toolResult("tc1", "team_create", "team created", T0 + 45_000),
  ];
  const leadProj2 = (await lead.emit("context_with_system", { messages: leadTurn2 })).messages;
  assert.deepEqual(leadProj2.slice(0, leadProj1.length), leadProj1, "earlier lead turn before spawn must stay byte-for-byte identical");
  assert.equal(leadProj2.at(-1).content[0].text, "Elapsed time: 25s since run start.");

  // Child teammate inherits RUBATO_RUN_STARTED_AT from lead and sees the SAME start time at T0 + 45s
  const childBranch = [];
  const childEnv = {
    RUBATO_TASK_MEMBER: "team-99::signals-owner",
    RUBATO_PI_ROLE: "owner",
    [RUN_STARTED_AT_ENV]: leadEnv[RUN_STARTED_AT_ENV],
  };
  assert.equal(isCoordinatedChildEnv(childEnv), true);
  const child = makeStubPi(childBranch, { sessionId: "child-1", cwd: "/tmp/shared-ws" });
  createElapsedTimeExtension({ env: childEnv, now: () => T0 + 45_000, utcOffsetMinutes: KST })(child.pi);

  const childTurn1 = [PROMPT, user("build feature", T0 + 45_000)];
  const childProj1 = (await child.emit("context_with_system", { messages: childTurn1 })).messages;
  assert.equal(childProj1.at(-1).content[0].text, "Current local time: 2026-12-09 10:00\nElapsed time: 25s since run start.");

  // Child turn 2 at T0 + 105s: prefix stays byte-for-byte identical, new boundary shows 85s
  const childTurn2 = [...childTurn1, answer("working", T0 + 60_000), user("check status", T0 + 105_000)];
  const childProj2 = (await child.emit("context_with_system", { messages: childTurn2 })).messages;
  assert.deepEqual(childProj2.slice(0, childProj1.length), childProj1);
  assert.equal(childProj2.at(-1).content[0].text, "Current local time: 2026-12-09 10:01\nElapsed time: 85s (1m 25s) since run start.");

  clearActiveRunStart(["session:lead-1", "cwd:/tmp/shared-ws"]);
});

test("team member falls back to team state.json createdAt when RUBATO_RUN_STARTED_AT is absent", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rubato-elapsed-team-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const teamRunId = "run-abc-123";
  const runtimeDir = path.join(dir, "teams", "runtime", teamRunId);
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(path.join(runtimeDir, "state.json"), JSON.stringify({ teamRunId, createdAt: T0 + 10_000 }));

  const env = {
    RUBATO_TASK_MEMBER: `${teamRunId}::verifier`,
    RUBATO_TASK_TEAM_CONFIG: JSON.stringify({ stateDir: dir, members: ["owner", "verifier"] }),
  };
  assert.equal(resolveTeamRunStartedAt(env), T0 + 10_000);
});

test("Anthropic wire payload preserves system prompt and exact cached prefix across turns (native mid-convo system)", async () => {
  const then = [
    PROMPT,
    user("start team task", T0),
    answer("", T0 + 5_000, [{ id: "tc1", name: "bash" }]),
    toolResult("tc1", "bash", "done", T0 + 30_000),
  ];
  const later = [
    ...then,
    answer("running next step", T0 + 35_000, [{ id: "tc2", name: "bash" }]),
    toolResult("tc2", "bash", "pass", T0 + 95_000),
  ];
  const projThen = projectElapsedTime(then, { native: true, coordinated: true, runStartedAt: T0, utcOffsetMinutes: KST });
  const projLater = projectElapsedTime(later, { native: true, coordinated: true, runStartedAt: T0, utcOffsetMinutes: KST });

  const wireThen = await anthropicPayloadFor(OPUS, projThen);
  const wireLater = await anthropicPayloadFor(OPUS, projLater);

  // Leading system prompt is untouched
  assert.deepEqual(wireThen.system.map((b) => b.text), ["You are Lea."]);
  assert.deepEqual(wireLater.system.map((b) => b.text), ["You are Lea."]);

  const stripTrailingEffort = (msgs) => {
    const out = structuredClone(msgs);
    if (out.at(-1)?.role === "system" && Array.isArray(out.at(-1).content) && out.at(-1).content.length === 0) {
      out.pop();
    }
    return out;
  };
  const cleanThen = stripTrailingEffort(wireThen.messages);
  const cleanLater = stripTrailingEffort(wireLater.messages);
  const stripCacheControl = (msgs) => msgs.map((m) => ({
    ...m,
    content: Array.isArray(m.content) ? m.content.map(({ cache_control: _cc, ...rest }) => rest) : m.content,
  }));
  assert.deepEqual(
    stripCacheControl(cleanLater.slice(0, cleanThen.length)),
    stripCacheControl(cleanThen),
    "wire messages prefix must remain byte-for-byte identical so Anthropic prompt cache and thinking binding hold",
  );
  const sysTexts = cleanLater
    .filter((m) => m.role === "system")
    .flatMap((m) => m.content.map((b) => b.text));
  assert.deepEqual(sysTexts, [
    "Current local time: 2026-12-09 10:00\nElapsed time: 0s since run start.",
    "Elapsed time: 30s since run start.",
    "Elapsed time: 95s (1m 35s) since run start.",
  ]);
});

test("non-mid-convo-system models append time tag on user turns without touching system prompt or toolResult", async () => {
  const sonnet4 = { ...OPUS, id: "claude-sonnet-4-5", compat: { ...OPUS.compat, supportsMidConvoSystemMessages: false, supportsMidConvoEffort: false } };
  const msgs = [
    PROMPT,
    user("start subagent work", T0 + 15_000),
    answer("", T0 + 20_000, [{ id: "tc1", name: "bash" }]),
    toolResult("tc1", "bash", "raw tool output", T0 + 50_000),
    answer("all done", T0 + 55_000),
    user("follow up", T0 + 75_000),
  ];
  const proj = projectElapsedTime(msgs, { native: false, coordinated: true, runStartedAt: T0, utcOffsetMinutes: KST });
  const wire = await anthropicPayloadFor(sonnet4, proj);
  assert.deepEqual(wire.system.map((b) => b.text), ["You are Lea."]);
  assert.equal(wire.messages.some((m) => m.role === "system"), false);
  const toolMsg = wire.messages.find((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result"));
  assert.ok(toolMsg);
  assert.equal(JSON.stringify(toolMsg).includes("Elapsed time"), false);
  assert.equal(JSON.stringify(toolMsg).includes("Current local time"), false);
  const userTexts = wire.messages
    .filter((m) => m.role === "user" && !m.content.some((b) => b.type === "tool_result"))
    .map((m) => m.content.map((b) => b.text).join(""));
  assert.match(userTexts[0], /<rubato_time>Current local time: 2026-12-09 10:00\nElapsed time: 15s since run start\.<\/rubato_time>/);
  assert.match(userTexts[1], /<rubato_time>Current local time: 2026-12-09 10:01\nElapsed time: 75s \(1m 15s\) since run start\.<\/rubato_time>/);
});

test("child role-prompt extension wires both elapsed-time and direct report_broken_environment tool", async () => {
  const branch = [];
  const stub = makeStubPi(branch, { sessionId: "subagent-1", cwd: "/tmp/sub" });
  const ext = createStockChildRolePromptExtension({
    env: { RUBATO_RUN_STARTED_AT: String(T0) },
  });
  await ext(stub.pi);

  assert.ok(stub.tools.has(REPORT_BROKEN_ENV_TOOL), "child must register report_broken_environment");
  assert.equal(stub.tools.get(REPORT_BROKEN_ENV_TOOL).exposure, "direct", "unattended child exposes broken-env tool directly");

  const proj = await stub.emit("context_with_system", { messages: [PROMPT, user("do work", T0 + 12_000)] });
  assert.ok(proj?.messages);
  assert.match(proj.messages.at(-1).content[0].text, /Current local time: \d{4}-\d{2}-\d{2} \d{2}:\d{2}\nElapsed time: 12s since run start\./);
});
