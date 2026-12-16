import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTO_COMPACT_GET_RPC,
  AUTO_COMPACT_SET_RPC,
  CONTEXT_NOTES_AUTO_CUT_EVENT,
  DEFAULT_AUTO_COMPACT_NUDGE_PERCENT,
  DEFAULT_PRE_EXPIRY_MIN_TOKENS,
  SESSION_AUTO_COMPACT_ENTRY,
  attachAutoCompact,
  computePreExpiryFireAt,
  hasUserInputSinceLastCompaction,
  normalizeAutoCompactSettings,
  sessionAutoCompactEnabled,
  shouldTriggerThresholdNudge,
} from "./auto-compact.mjs";

test("normalizeAutoCompactSettings defaults to 75% and 250k and clamps bounds", () => {
  assert.deepEqual(normalizeAutoCompactSettings(), {
    nudgePercent: DEFAULT_AUTO_COMPACT_NUDGE_PERCENT,
    preExpiryMinTokens: DEFAULT_PRE_EXPIRY_MIN_TOKENS,
  });
  assert.deepEqual(normalizeAutoCompactSettings({ autoNudgePercent: 10, preExpiryMinTokens: 5_000 }), {
    nudgePercent: 40,
    preExpiryMinTokens: 50_000,
  });
  assert.deepEqual(normalizeAutoCompactSettings({ autoNudgePercent: 99, preExpiryMinTokens: 5_000_000 }), {
    nudgePercent: 90,
    preExpiryMinTokens: 1_000_000,
  });
});

test("sessionAutoCompactEnabled reads latest entry and defaults to false", () => {
  assert.equal(sessionAutoCompactEnabled([]), false);
  assert.equal(
    sessionAutoCompactEnabled([{ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } }]),
    true,
  );
  assert.equal(
    sessionAutoCompactEnabled([
      { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
      { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: false } },
    ]),
    false,
  );
});

test("hasUserInputSinceLastCompaction prevents re-compacting until new user input arrives", () => {
  assert.equal(hasUserInputSinceLastCompaction([]), false);
  assert.equal(
    hasUserInputSinceLastCompaction([{ type: "message", message: { role: "user" } }]),
    true,
  );
  assert.equal(
    hasUserInputSinceLastCompaction([
      { type: "message", message: { role: "user" } },
      { type: "compaction", id: "c1" },
      { type: "message", message: { role: "assistant", content: [] } },
    ]),
    false,
  );
  assert.equal(
    hasUserInputSinceLastCompaction([
      { type: "message", message: { role: "user" } },
      { type: "compaction", id: "c1" },
      { type: "message", message: { role: "user" } },
    ]),
    true,
  );
});

test("shouldTriggerThresholdNudge triggers at 75% (e.g. 750k/1M, 384k/512k) only when opted in", () => {
  const settings = { autoNudgePercent: 75 };
  assert.equal(
    shouldTriggerThresholdNudge({
      enabled: true,
      usageTokens: 750_000,
      contextWindow: 1_000_000,
      settings,
      hasNewInput: true,
    }),
    true,
  );
  assert.equal(
    shouldTriggerThresholdNudge({
      enabled: true,
      usageTokens: 749_999,
      contextWindow: 1_000_000,
      settings,
      hasNewInput: true,
    }),
    false,
  );
  assert.equal(
    shouldTriggerThresholdNudge({
      enabled: false,
      usageTokens: 900_000,
      contextWindow: 1_000_000,
      settings,
      hasNewInput: true,
    }),
    false,
  );
  assert.equal(
    shouldTriggerThresholdNudge({
      enabled: true,
      usageTokens: 900_000,
      contextWindow: 1_000_000,
      settings,
      hasNewInput: false,
    }),
    false,
  );
});

test("computePreExpiryFireAt schedules 5 minutes before expiry when >= 250k and skips smaller or cold sessions", () => {
  const now = 1_700_000_000_000;
  const expiresAt = now + 40 * 60_000;
  const fireAt = computePreExpiryFireAt({
    enabled: true,
    usageTokens: 260_000,
    settings: { preExpiryMinTokens: 250_000 },
    hasNewInput: true,
    cache: { state: "warm", expiresAt, ttlMs: 60 * 60_000 },
    now,
  });
  assert.equal(fireAt, expiresAt - 5 * 60_000);

  // Below 250k threshold -> null
  assert.equal(
    computePreExpiryFireAt({
      enabled: true,
      usageTokens: 200_000,
      settings: { preExpiryMinTokens: 250_000 },
      hasNewInput: true,
      cache: { state: "warm", expiresAt, ttlMs: 60 * 60_000 },
      now,
    }),
    null,
  );

  // Shorter 5-minute TTL -> 25% lead (75s) instead of 5m
  const shortExpiry = now + 5 * 60_000;
  assert.equal(
    computePreExpiryFireAt({
      enabled: true,
      usageTokens: 300_000,
      settings: { preExpiryMinTokens: 250_000 },
      hasNewInput: true,
      cache: { state: "warm", expiresAt: shortExpiry, ttlMs: 5 * 60_000 },
      now,
    }),
    shortExpiry - 75_000,
  );
});

test("attachAutoCompact runs wrap-up nudge at threshold then compacts after wrap-up settles", async () => {
  const handlers = new Map();
  const rpcHandlers = new Map();
  const sent = [];
  const compacted = [];
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", message: { role: "user", content: "hello" } },
  ];

  const pi = {
    on: (name, fn) => handlers.set(name, fn),
    rpc: { handle: (name, fn) => rpcHandlers.set(name, fn) },
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    sendMessage: (msg, opts) => sent.push({ msg, opts }),
  };
  const ctx = {
    model: { contextWindow: 1_000_000 },
    sessionManager: { getBranch: () => entries },
    getContextUsage: () => ({ tokens: 760_000, contextWindow: 1_000_000 }),
    compact: (opts) => {
      compacted.push(opts);
      entries.push({ type: "compaction", id: "c1" });
      opts.onComplete?.();
    },
  };

  attachAutoCompact(pi, { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) } });
  handlers.get("session_start")({}, ctx);

  // First settle crosses 75% -> sends wrap-up nudge turn
  await handlers.get("agent_settled")({}, ctx);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].opts.triggerTurn, true);
  assert.equal(compacted.length, 0);

  // Wrap-up turn settles -> runs ctx.compact preserving the summary
  await handlers.get("agent_settled")({}, ctx);
  assert.equal(compacted.length, 1);
  assert.match(compacted[0].customInstructions, /Preserve the wrap-up summary/);

  // Another settle with no new user input -> does not re-compact
  await handlers.get("agent_settled")({}, ctx);
  assert.equal(sent.length, 1);
  assert.equal(compacted.length, 1);
});

test("a restart between the wrap-up nudge and its compaction compacts on the wrap-up, without a second nudge", async () => {
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", message: { role: "user", content: "hello" } },
  ];
  const sent = [];
  const compacted = [];
  const ctx = {
    model: { contextWindow: 1_000_000 },
    sessionManager: { getBranch: () => entries },
    getContextUsage: () => ({ tokens: 760_000, contextWindow: 1_000_000 }),
    compact: (opts) => { compacted.push(opts); entries.push({ type: "compaction", id: "c1" }); opts.onComplete?.(); },
  };
  const attach = () => {
    const handlers = new Map();
    attachAutoCompact({
      on: (name, fn) => handlers.set(name, fn), rpc: { handle() {} },
      appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
      sendMessage: (msg) => { sent.push(msg); entries.push({ type: "custom_message", ...msg }); },
    }, { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) } });
    return handlers;
  };
  const before = attach();
  before.get("session_start")({}, ctx);
  await before.get("agent_settled")({}, ctx);
  assert.equal(sent.length, 1, "the threshold sent the wrap-up nudge");
  before.get("session_shutdown")();

  const after = attach();
  after.get("session_start")({}, ctx);
  entries.push({ type: "message", message: { role: "assistant", content: "Wrap-up." } });
  await after.get("agent_settled")({}, ctx);
  assert.equal(sent.length, 1, "no second nudge");
  assert.equal(compacted.length, 1);
  assert.match(compacted[0].customInstructions, /Preserve the wrap-up summary/);
});

test("an idle session that restarts with a warm, large cache gets its pre-expiry timer back", () => {
  const now = Date.now();
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", timestamp: new Date(now - 60_000).toISOString(), message: { role: "user", timestamp: now - 60_000, content: "hi" } },
    { type: "message", timestamp: new Date(now - 50_000).toISOString(), message: { role: "assistant", timestamp: now - 50_000,
      usage: { input: 10, cacheRead: 300_000, cacheWrite: 0, output: 10 }, content: [] } },
  ];
  const handlers = new Map();
  const rpc = new Map();
  attachAutoCompact({ on: (name, fn) => handlers.set(name, fn), rpc: { handle: (name, fn) => rpc.set(name, fn) }, sendMessage() {} },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) }, now: () => now });
  handlers.get("session_start")({}, {
    model: { provider: "anthropic", api: "anthropic-messages", id: "claude-opus-5-5", contextWindow: 1_000_000 },
    sessionManager: { getBranch: () => entries },
    getContextUsage: () => ({ tokens: 300_020, contextWindow: 1_000_000 }),
  });
  const { scheduledAt } = rpc.get("rubato.auto-compact.get")();
  assert.ok(scheduledAt > now, `scheduled: ${scheduledAt}`);
  handlers.get("session_shutdown")();
});

test("history-notes mode hands auto-compact rollover to context-notes instead of ctx.compact", async () => {
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", message: { role: "user", content: "keep going" } },
  ];
  const sent = [];
  const compacted = [];
  const autoCuts = [];
  const handlers = new Map();
  const listeners = new Map();
  attachAutoCompact(
    {
      on: (name, fn) => handlers.set(name, fn),
      rpc: { handle() {} },
      events: {
        emit: (name, payload) => {
          for (const fn of listeners.get(name) ?? []) fn(payload);
        },
      },
      sendMessage: (msg) => sent.push(msg),
    },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) } },
  );
  listeners.set(CONTEXT_NOTES_AUTO_CUT_EVENT, [
    (payload) => {
      payload.handled = true;
      autoCuts.push(payload.reason);
      payload.promise = Promise.resolve();
    },
  ]);
  const ctx = {
    model: { contextWindow: 1_000_000 },
    sessionManager: { getBranch: () => entries },
    getContextUsage: () => ({ tokens: 800_000, contextWindow: 1_000_000 }),
    compact: (opts) => compacted.push(opts),
  };
  handlers.get("session_start")({}, ctx);
  await handlers.get("agent_settled")({}, ctx);
  assert.deepEqual(autoCuts, ["threshold"]);
  assert.equal(sent.length, 0, "notes mode uses context-notes checkpoint rollover, not summary wrap-up");
  assert.equal(compacted.length, 0, "ctx.compact is not called in notes mode");
  handlers.get("session_shutdown")();
});

test("companion sessions report auto-compact as unsupported and refuse enabling it", () => {
  const entries = [
    { type: "custom", customType: "rubato.companion", data: { id: "segno" } },
  ];
  const appended = [];
  const handlers = new Map();
  const rpc = new Map();
  attachAutoCompact(
    {
      on: (name, fn) => handlers.set(name, fn),
      rpc: { handle: (name, fn) => rpc.set(name, fn) },
      appendEntry: (customType, data) => appended.push({ customType, data }),
      sendMessage() {},
    },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) } },
  );
  handlers.get("session_start")({}, {
    model: { contextWindow: 1_000_000 },
    sessionManager: { getBranch: () => entries },
    getContextUsage: () => ({ tokens: 100_000, contextWindow: 1_000_000 }),
  });
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().supported, false);
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().enabled, false);
  const setRes = rpc.get(AUTO_COMPACT_SET_RPC)({ enabled: true });
  assert.equal(setRes.supported, false);
  assert.equal(setRes.enabled, false);
  assert.equal(appended.length, 0);
  handlers.get("session_shutdown")();
});
