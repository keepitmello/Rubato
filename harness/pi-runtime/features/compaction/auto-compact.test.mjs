import assert from "node:assert/strict";
import test from "node:test";

import {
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
