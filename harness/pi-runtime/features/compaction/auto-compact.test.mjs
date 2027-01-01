import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { feature as contextNotesFeature } from "../context-notes/patches.mjs";

import {
  AGY_CACHE_EXPIRY_MS,
  AGY_PRE_EXPIRY_SAVE_MS,
  AUTO_COMPACT_GET_RPC,
  AUTO_COMPACT_PENDING_RPC,
  AUTO_COMPACT_SET_RPC,
  CACHE_WARMING_CHANGED_EVENT,
  CACHE_WARMING_STATUS_SYMBOL,
  CONTEXT_NOTES_AUTO_CUT_EVENT,
  DEFAULT_AUTO_COMPACT_NUDGE_PERCENT,
  DEFAULT_PRE_EXPIRY_MIN_TOKENS,
  SESSION_AUTO_COMPACT_ENTRY,
  attachAutoCompact,
  computePreExpiryFireAt,
  hasUserInputSinceLastCompaction,
  hasBuiltInWindowTrigger,
  inspectPreExpiryState,
  isAgyPreExpiryModel,
  isThreadSettledOrArchived,
  normalizeAutoCompactSettings,
  sessionAutoCompactEnabled,
  shouldTriggerThresholdNudge,
} from "./auto-compact.mjs";
import { COMPANION_ENTRY, writePanel } from "../../../companion/companion.mjs";
import { clearCapability, renewCapability } from "../../../companion/home.mjs";
import { workerEnv } from "../../../pi-server/src/hosted-runtime.mjs";
import { CHECKPOINT_NOTE, SOURCE } from "../../../rubato-pi/src/context-notes/protocol.mjs";

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const stagedScratch = mkdtempSync(join(tmpdir(), "rubato-auto-compact-stage-"));
after(() => rmSync(stagedScratch, { recursive: true, force: true }));
const stagedNotes = await stagePiRuntime({
  sourceRoot,
  outputRoot: join(stagedScratch, "stage"),
  features: [contextNotesFeature],
});
const stagedNotesRuntime = resolvePiRuntime({ root: stagedNotes.root });
const { installContextNotes } = await import(
  pathToFileURL(join(stagedNotesRuntime.codingAgentDir, "dist/rubato-features/context-notes/src/extensions/context-notes.mjs")).href
);

test("normalizeAutoCompactSettings defaults to 90% and 250k and clamps bounds", () => {
  assert.deepEqual(normalizeAutoCompactSettings(), {
    enabled: true,
    nudgePercent: DEFAULT_AUTO_COMPACT_NUDGE_PERCENT,
    preExpiryMinTokens: DEFAULT_PRE_EXPIRY_MIN_TOKENS,
  });
  assert.equal(DEFAULT_AUTO_COMPACT_NUDGE_PERCENT, 90);
  assert.deepEqual(normalizeAutoCompactSettings({ autoNudgePercent: 10, preExpiryMinTokens: 5_000 }), {
    enabled: true,
    nudgePercent: 40,
    preExpiryMinTokens: 50_000,
  });
  assert.deepEqual(normalizeAutoCompactSettings({ autoNudgePercent: 99, preExpiryMinTokens: 5_000_000 }), {
    enabled: true,
    nudgePercent: 90,
    preExpiryMinTokens: 1_000_000,
  });
});

test("sessionAutoCompactEnabled defaults on and reads latest boolean override", () => {
  assert.equal(sessionAutoCompactEnabled([]), true);
  assert.equal(sessionAutoCompactEnabled([], false), false);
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

test("shouldTriggerThresholdNudge triggers at 75% (e.g. 750k/1M, 384k/512k) only when enabled", () => {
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
    getContextUsage: () => ({ tokens: 910_000, contextWindow: 1_000_000 }),
    compact: (opts) => {
      compacted.push(opts);
      entries.push({ type: "compaction", id: "c1" });
      opts.onComplete?.();
    },
  };

  attachAutoCompact(pi, { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) } });
  handlers.get("session_start")({}, ctx);

  // First settle crosses 90% -> sends wrap-up nudge turn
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
    getContextUsage: () => ({ tokens: 910_000, contextWindow: 1_000_000 }),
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
    getContextUsage: () => ({ tokens: 910_000, contextWindow: 1_000_000 }),
    compact: (opts) => compacted.push(opts),
  };
  handlers.get("session_start")({}, ctx);
  await handlers.get("agent_settled")({}, ctx);
  assert.deepEqual(autoCuts, ["threshold"]);
  assert.equal(sent.length, 0, "notes mode uses context-notes checkpoint rollover, not summary wrap-up");
  assert.equal(compacted.length, 0, "ctx.compact is not called in notes mode");
  handlers.get("session_shutdown")();
});

const MIN = 60_000;
const CLAUDE_MODEL = { provider: "anthropic", api: "anthropic-messages", id: "claude-opus-5-5", contextWindow: 1_000_000 };
const CODEX_MODEL = { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-6-astra", contextWindow: 512_000 };
const VERTEX_MODEL = { provider: "google-vertex", api: "google-vertex", id: "gemini-4-argon", contextWindow: 1_000_000 };
const AGY_MODEL = { provider: "agy", api: "rubato-ordinary-acp", id: "gemini-4-neon", contextWindow: 512_000 };
const AGY_COMPANION_MODEL = {
  provider: "rubato-companion-acp-segno",
  api: "rubato-companion-acp",
  id: "gemini-4-neon",
  contextWindow: 512_000,
};

function createEventBus() {
  const listeners = new Map();
  return {
    on(name, fn) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
      return () => {
        const current = listeners.get(name);
        if (!current) return;
        const idx = current.indexOf(fn);
        if (idx >= 0) current.splice(idx, 1);
      };
    },
    emit(name, payload) {
      for (const fn of [...(listeners.get(name) ?? [])]) fn(payload);
    },
  };
}

async function flushMicrotasks(rounds = 32) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

test("real model TTL drives pre-expiry lead even when little time remains", (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  // Claude 1h TTL with only 4 minutes left: real TTL lead is 5m (not 25% of 4m = 1m), so fire in 1s.
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", timestamp: new Date(base - 56 * MIN).toISOString(), message: { role: "user", timestamp: base - 56 * MIN, content: "hi" } },
    {
      type: "message",
      timestamp: new Date(base - 56 * MIN).toISOString(),
      message: { role: "assistant", timestamp: base - 56 * MIN, usage: { input: 10, cacheRead: 300_000, cacheWrite: 0, output: 10 }, content: [] },
    },
  ];
  const handlers = new Map();
  const rpc = new Map();
  attachAutoCompact(
    { on: (name, fn) => handlers.set(name, fn), rpc: { handle: (name, fn) => rpc.set(name, fn) }, sendMessage() {} },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) }, now: () => Date.now() },
  );
  handlers.get("session_start")({}, {
    model: CLAUDE_MODEL,
    sessionManager: { getBranch: () => entries },
    getContextUsage: () => ({ tokens: 300_020, contextWindow: 1_000_000 }),
  });
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 1_000, "4m remaining < 5m real Claude lead -> fire in 1s");
  handlers.get("session_shutdown")();

  // Vertex 15m TTL with 10m left: real TTL lead is 25% of 15m = 3.75m (225s), not 25% of 10m = 2.5m.
  const vertexFireAt = computePreExpiryFireAt({
    enabled: true,
    usageTokens: 300_000,
    settings: { preExpiryMinTokens: 250_000 },
    hasNewInput: true,
    cache: { state: "warm", expiresAt: base + 10 * MIN },
    ttlMs: 15 * MIN,
    now: base,
  });
  assert.equal(vertexFireAt, base + 10 * MIN - Math.floor(15 * MIN * 0.25));
});

test("native pre-expiry waits for active cache warmer, reschedules on warm/settings changes, and fires lead before effective expiry", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const events = createEventBus();
  const handlers = new Map();
  const rpc = new Map();
  const sent = [];
  const compacted = [];
  let warmingStatus = {
    state: "scheduled",
    nextWarmAt: base + 40 * MIN,
    until: base + 50 * MIN,
    intervalMs: 40 * MIN,
  };
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", timestamp: new Date(base).toISOString(), message: { role: "user", timestamp: base, content: "work" } },
    {
      type: "message",
      timestamp: new Date(base).toISOString(),
      message: { role: "assistant", timestamp: base, usage: { input: 10, cacheRead: 300_000, cacheWrite: 0, output: 10 }, content: [] },
    },
  ];
  const sessionManager = {
    getBranch: () => entries,
    [CACHE_WARMING_STATUS_SYMBOL]: () => warmingStatus,
  };
  const ctx = {
    model: CLAUDE_MODEL,
    compact: (options) => { compacted.push(options); options.onComplete(); },
    sessionManager,
    isIdle: () => true,
    getContextUsage: () => ({ tokens: 300_020, contextWindow: 1_000_000 }),
  };
  attachAutoCompact(
    {
      on: (name, fn) => handlers.set(name, fn),
      rpc: { handle: (name, fn) => rpc.set(name, fn) },
      events,
      sendMessage: (msg, opts) => sent.push({ msg, opts, at: Date.now() }),
    },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) }, now: () => Date.now() },
  );

  handlers.get("session_start")({}, ctx);
  // With default 1 refresh at +40m, effective expiry is +100m, so fire at +95m (NOT +55m!).
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 95 * MIN);

  // Advance past single-turn TTL (+55m): must NOT fire while warmer keeps cache alive.
  t.mock.timers.tick(40 * MIN);
  assert.equal(sent.length, 0);

  // Simulate warmer running at +40m and user extending warmer to +180m (refreshes at +80m, +120m, +160m -> effective expiry +220m).
  entries.push({
    type: "usage",
    kind: "cache_warm",
    timestamp: new Date(base + 40 * MIN).toISOString(),
    usage: { input: 0, cacheRead: 300_000, cacheWrite: 0, output: 0 },
    note: "stopped after prefill",
  });
  warmingStatus = {
    state: "scheduled",
    nextWarmAt: base + 80 * MIN,
    until: base + 180 * MIN,
    intervalMs: 40 * MIN,
  };
  events.emit(CACHE_WARMING_CHANGED_EVENT, { reason: "scheduled", status: warmingStatus });
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 215 * MIN);

  // User turns warmer OFF at +50m -> effective expiry drops back to +40m + 60m = +100m -> fire at +95m.
  t.mock.timers.tick(10 * MIN);
  warmingStatus = { state: "inactive", reason: "cache warming disabled" };
  events.emit(CACHE_WARMING_CHANGED_EVENT, { reason: "stopped", status: warmingStatus });
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 95 * MIN);
  assert.equal(sent.length, 0);

  // Advance to +95m -> pre-expiry fires 5m before +100m expiry!
  t.mock.timers.tick(45 * MIN);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].at, base + 95 * MIN);
  await handlers.get("agent_settled")({}, ctx);
  assert.equal(compacted.length, 1);
  assert.match(compacted[0].customInstructions, /Preserve the wrap-up/);
  handlers.get("session_shutdown")();
});

test("native pre-expiry reschedules instead of firing early if live cache expiry moved out when timer fires", (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const handlers = new Map();
  const rpc = new Map();
  const sent = [];
  let warmingStatus = { state: "inactive", reason: "off" };
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", timestamp: new Date(base).toISOString(), message: { role: "user", timestamp: base, content: "work" } },
    {
      type: "message",
      timestamp: new Date(base).toISOString(),
      message: { role: "assistant", timestamp: base, usage: { input: 10, cacheRead: 300_000, cacheWrite: 0, output: 10 }, content: [] },
    },
  ];
  const ctx = {
    model: CODEX_MODEL,
    sessionManager: { getBranch: () => entries, [CACHE_WARMING_STATUS_SYMBOL]: () => warmingStatus },
    isIdle: () => true,
    getContextUsage: () => ({ tokens: 300_020, contextWindow: 512_000 }),
  };
  attachAutoCompact(
    {
      on: (name, fn) => handlers.set(name, fn),
      rpc: { handle: (name, fn) => rpc.set(name, fn) },
      sendMessage: (msg) => sent.push({ msg, at: Date.now() }),
    },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) }, now: () => Date.now() },
  );
  handlers.get("session_start")({}, ctx);
  // Codex 30m TTL, no warmer -> scheduled for +25m.
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 25 * MIN);

  // Silently append a cache_warm at +20m without emitting an event: when the +25m timer fires,
  // live expiry is now +50m (+45m fire time), so it must reschedule instead of firing at +25m.
  entries.push({
    type: "usage",
    kind: "cache_warm",
    timestamp: new Date(base + 20 * MIN).toISOString(),
    usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    note: "stopped after prefill",
  });
  t.mock.timers.tick(25 * MIN);
  assert.equal(sent.length, 0, "did not fire early when live cache expiry moved out");
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 45 * MIN);

  t.mock.timers.tick(20 * MIN);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].at, base + 45 * MIN);
  handlers.get("session_shutdown")();
});

test("Vertex Gemini pre-expiry respects active warmer and 15m TTL lead", (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const events = createEventBus();
  const handlers = new Map();
  const rpc = new Map();
  const sent = [];
  let warmingStatus = {
    state: "scheduled",
    nextWarmAt: base + 10 * MIN,
    until: base + 35 * MIN,
    intervalMs: 10 * MIN,
  };
  const entries = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "message", timestamp: new Date(base).toISOString(), message: { role: "user", timestamp: base, content: "work" } },
    {
      type: "message",
      timestamp: new Date(base).toISOString(),
      message: { role: "assistant", timestamp: base, usage: { input: 10, cacheRead: 300_000, cacheWrite: 0, output: 10 }, content: [] },
    },
  ];
  const ctx = {
    model: VERTEX_MODEL,
    sessionManager: { getBranch: () => entries, [CACHE_WARMING_STATUS_SYMBOL]: () => warmingStatus },
    isIdle: () => true,
    getContextUsage: () => ({ tokens: 300_020, contextWindow: 1_000_000 }),
  };
  attachAutoCompact(
    {
      on: (name, fn) => handlers.set(name, fn),
      rpc: { handle: (name, fn) => rpc.set(name, fn) },
      events,
      sendMessage: (msg) => sent.push({ msg, at: Date.now() }),
    },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) }, now: () => Date.now() },
  );
  handlers.get("session_start")({}, ctx);
  // Refreshes at +10m, +20m, +30m -> effective expiry +45m; 15m TTL lead = 225s (3m45s).
  const expectedLead = Math.floor(15 * MIN * 0.25);
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 45 * MIN - expectedLead);
  t.mock.timers.tick(15 * MIN);
  assert.equal(sent.length, 0, "does not fire at initial 15m TTL while warmer is active");
  handlers.get("session_shutdown")();
});

/** Integrated harness wiring real installContextNotes + attachAutoCompact together. */
async function createIntegratedNotesHarness(t, { model = AGY_MODEL, usageTokens = 300_000, now = () => Date.now(), env = {}, compaction = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "rubato-auto-compact-notes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = createEventBus();
  const handlers = new Map();
  const rpc = new Map();
  const sent = [];
  const entries = [];
  let rev = 1;
  let seq = 0;
  let idle = true;
  let liveTokens = usageTokens;
  let activeTools = [];
  const registeredTools = [];

  const appendEntryObject = (entry) => {
    const id = entry.id ?? `e${++seq}`;
    const parentId = entries.at(-1)?.id ?? null;
    const full = {
      id,
      parentId,
      timestamp: entry.timestamp ?? new Date(now()).toISOString(),
      ...entry,
    };
    entries.push(full);
    if (full.type === "message" || full.type === "compaction") rev += 1;
    return full;
  };

  const pi = {
    on(name, fn) {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
    },
    rpc: { handle: (name, fn) => rpc.set(name, fn) },
    events,
    registerTool: (tool) => registeredTools.push(tool),
    registerCommand() {},
    getAllTools: () => registeredTools,
    getActiveTools: () => activeTools,
    setActiveTools: (names) => { activeTools = [...names]; },
    appendEntry: (customType, data) => appendEntryObject({ type: "custom", customType, data }),
    sendMessage: (msg, opts) => {
      sent.push({ msg, opts, at: now() });
      appendEntryObject({ type: "custom_message", ...msg });
    },
  };

  const emitPi = async (name, event = {}) => {
    for (const fn of handlers.get(name) ?? []) {
      await fn(event, ctx);
    }
  };

  const sessionManager = {
    getSessionId: () => "sess-integrated",
    getSessionFile: () => join(dir, "session.jsonl"),
    getLeafId: () => entries.at(-1)?.id ?? null,
    getBranch: () => entries,
    getEntries: () => entries,
    buildSessionContext: () => ({
      messages: entries.filter((e) => e.type === "message").map((e) => e.message),
    }),
  };

  const compactions = [];
  const notices = [];
  const ctx = {
    model,
    agentDir: dir,
    sessionManager,
    isIdle: () => idle,
    getContextUsage: () => ({ tokens: liveTokens, contextWindow: model.contextWindow }),
    getSystemPrompt: () => "system",
    getMessageRevision: () => rev,
    ui: { notify(message) { notices.push(message); }, setStatus() {} },
    abort() {},
    async applyCompaction(result, { expectedRevision } = {}) {
      if (expectedRevision !== undefined && expectedRevision !== rev) {
        return { applied: false, reason: "stale" };
      }
      const entry = appendEntryObject({
        type: "compaction",
        summary: result.summary,
        firstKeptEntryId: result.firstKeptEntryId,
        tokensBefore: result.tokensBefore,
        details: result.details,
      });
      compactions.push(entry);
      return { applied: true };
    },
  };

  const notesApi = await installContextNotes(pi, {
    enabled: true,
    env,
    agentDir: dir,
    requireEngine: false,
    flushJournal: () => {},
    checkStorage: () => {},
    handoffOptions: { loadModels: async () => [], runAgyTurn: async () => ({ code: 1, stdout: "" }) },
    Type: new Proxy({}, { get: () => (...args) => args[0] }),
  });
  attachAutoCompact(pi, { settingsManager: { getGlobalSettings: () => ({ compaction }) }, now, env });

  return {
    pi,
    ctx,
    events,
    rpc,
    sent,
    entries,
    compactions,
    notices,
    notesApi,
    emitPi,
    appendEntryObject,
    setIdle: (value) => { idle = value; },
    setTokens: (value) => { liveTokens = value; },
    addUser(text, ts = now()) {
      return appendEntryObject({
        type: "message",
        timestamp: new Date(ts).toISOString(),
        message: { role: "user", timestamp: ts, content: [{ type: "text", text }] },
      });
    },
    addAssistant(content, { ts = now(), stopReason = "stop", usage } = {}) {
      return appendEntryObject({
        type: "message",
        timestamp: new Date(ts).toISOString(),
        message: {
          role: "assistant",
          timestamp: ts,
          stopReason,
          content: typeof content === "string" ? [{ type: "text", text: content }] : content,
          ...(usage ? { usage } : {}),
        },
      });
    },
    addToolResult(toolCallId, toolName, text = "ok", ts = now()) {
      return appendEntryObject({
        type: "message",
        timestamp: new Date(ts).toISOString(),
        message: { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], timestamp: ts },
      });
    },
  };
}

test("history-notes auto-cut passes trigger reason into checkpoint prompt and blocks duplicate triggers while checkpoint turn is in flight", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  // Use a hard-safety model (no built-in notes-rollover or server-compaction trigger) so auto-compact owns threshold nudging.
  const h = await createIntegratedNotesHarness(t, {
    model: { provider: "deepseek", api: "openai-completions", id: "deepseek-chat", contextWindow: 512_000 },
    usageTokens: 470_000, // > 90% of 512k
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("implement feature", base);
  h.addAssistant("done working", {
    ts: base,
    usage: { input: 10, cacheRead: 469_980, cacheWrite: 0, output: 10 },
  });
  await h.emitPi("session_start");

  // First agent_settled crosses 90% threshold -> requests checkpoint turn with threshold reason.
  await h.emitPi("agent_settled");
  await flushMicrotasks();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].msg.customType, "rubato-context-checkpoint-request");
  assert.equal(h.sent[0].msg.details.reason, "threshold");
  assert.match(h.sent[0].msg.content, /자동 정리 기준/);
  assert.equal(h.rpc.get(AUTO_COMPACT_PENDING_RPC)().active, 1, "checkpoint turn in flight counts as pending");

  // Even after manual() returned synchronously ({ requested: true }), a cache-warming event or
  // second auto-cut attempt while the checkpoint turn is still in flight must NOT double-trigger.
  h.events.emit(CACHE_WARMING_CHANGED_EVENT, { reason: "stopped", status: { state: "inactive" } });
  await flushMicrotasks();
  assert.equal(h.sent.length, 1, "no duplicate checkpoint request while turn is in flight");

  // Complete the checkpoint turn: model writes now.md -> turn_end rolls window -> agent_settled settles cleanly.
  await h.emitPi("agent_start");
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "state saved" }, h.ctx);
  await h.emitPi("turn_end", { message: { role: "assistant", stopReason: "stop", content: [] } });
  await h.emitPi("agent_settled");
  assert.equal(h.compactions.length, 1);
  assert.equal(h.sent.length, 1, "still only one checkpoint request");
  await h.emitPi("session_shutdown");
});

test("auto-compact skips duplicate threshold nudge for notes-rollover and server-compaction models in history-notes mode", async (t) => {
  assert.equal(hasBuiltInWindowTrigger(AGY_MODEL, { RUBATO_CONTEXT_MODE: "history-notes" }), true);
  assert.equal(hasBuiltInWindowTrigger(CODEX_MODEL, { RUBATO_CONTEXT_MODE: "history-notes" }), true);
  assert.equal(hasBuiltInWindowTrigger(CLAUDE_MODEL, { RUBATO_CONTEXT_MODE: "history-notes" }), true);
  assert.equal(hasBuiltInWindowTrigger(CODEX_MODEL, { RUBATO_CONTEXT_MODE: "summary" }), false);
  assert.equal(hasBuiltInWindowTrigger({ provider: "deepseek", id: "deepseek-chat" }, { RUBATO_CONTEXT_MODE: "history-notes" }), false);

  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const h = await createIntegratedNotesHarness(t, {
    model: CODEX_MODEL,
    usageTokens: 490_000, // > 90% of 512k
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("work", base);
  h.addAssistant("reply", {
    ts: base,
    usage: { input: 10, cacheRead: 489_980, cacheWrite: 0, output: 10 },
  });
  await h.emitPi("session_start");
  await h.emitPi("agent_settled");
  await flushMicrotasks();
  assert.equal(h.sent.length, 0, "notes-rollover model must not receive a duplicate auto-compact threshold nudge");
  await h.emitPi("session_shutdown");
});

test("native history-notes pre-save waits for warming and rolls only after the refreshed cache expires", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const h = await createIntegratedNotesHarness(t, {
    model: CODEX_MODEL,
    usageTokens: 300_000, // >= 250k preExpiryMinTokens, < 75% of 512k
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("work on cache", base);
  h.addAssistant("reply", {
    ts: base,
    usage: { input: 10, cacheRead: 299_980, cacheWrite: 0, output: 10 },
  });
  let warming = { state: "scheduled", nextWarmAt: base + 20 * MIN, until: base + 35 * MIN, intervalMs: 20 * MIN };
  h.ctx.sessionManager[CACHE_WARMING_STATUS_SYMBOL] = () => warming;
  await h.emitPi("session_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + 45 * MIN);
  t.mock.timers.tick(20 * MIN);
  h.appendEntryObject({ type: "usage", kind: "cache_warm", note: "stopped after prefill", usage: {} });
  t.mock.timers.tick(15 * MIN);
  assert.equal(h.sent.length, 0);
  warming = { state: "inactive" };
  h.events.emit(CACHE_WARMING_CHANGED_EVENT, { status: warming });
  t.mock.timers.tick(10 * MIN);
  await flushMicrotasks();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].msg.details.reason, "pre-expiry-save");
  assert.equal(h.sent[0].msg.details.saveOnly, true);
  await h.emitPi("agent_start");
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "saved" }, h.ctx);
  h.addAssistant("saved", { usage: { input: 1, cacheRead: 300_000 } });
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");
  h.events.emit(CACHE_WARMING_CHANGED_EVENT, { status: warming });
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  t.mock.timers.tick(30 * MIN);
  assert.equal(h.compactions.length, 0);
  h.setIdle(false);
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.equal(h.compactions.length, 1);
  assert.equal(h.sent.length, 1);
  assert.match(h.notices.at(-1), /캐시.*새 문맥 창/);
  await h.emitPi("session_shutdown");
});

test("abandoned AGY thread saves once at 25m, never cuts, even after 130m", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const h = await createIntegratedNotesHarness(t, {
    model: AGY_MODEL,
    usageTokens: 300_000,
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("build AGY 2-step flow", base);
  h.addAssistant("implemented initial pass", { ts: base });

  await h.emitPi("session_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().supported, true);
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + AGY_PRE_EXPIRY_SAVE_MS);

  // Step 1 at 25m idle: requests checkpoint-only save WITHOUT cutting the window.
  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS);
  await flushMicrotasks();
  assert.equal(h.sent.length, 1, "Step 1 sent checkpoint-only turn");
  assert.equal(h.sent[0].msg.customType, "rubato-context-checkpoint-request");
  assert.equal(h.sent[0].msg.details.saveOnly, true);
  assert.equal(h.sent[0].msg.details.reason, "pre-expiry-save");
  assert.match(h.sent[0].msg.content, /new_context는 호출하지 마세요/);
  assert.equal(h.compactions.length, 0, "window not cut at Step 1 request");

  // Simulate AGY Step 1 checkpoint turn: writes now.md via MCP, then appends toolResult + assistant reply.
  await h.emitPi("agent_start");
  t.mock.timers.tick(5_000);
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "current goal and state" }, h.ctx);
  h.addToolResult("tc-note-1", "notes_write_file", "saved");
  h.addAssistant([
    { type: "toolCall", id: "tc-note-1", name: "notes_write_file", arguments: { path: CHECKPOINT_NOTE, text: "current goal and state" } },
    { type: "text", text: "Saved now.md." },
  ]);
  // Also simulate a closing text-only assistant turn (multi-step runtime) to verify freshness holds!
  h.addAssistant("Checkpoint updated.");
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");
  await flushMicrotasks();

  assert.equal(h.compactions.length, 0, "Step 1 settling keeps the exact conversation window intact");
  assert.equal(h.sent.length, 1, "Step 1 settling does NOT re-trigger Step 1 in a loop");
  assert.equal(h.notesApi.getController(h.ctx).window.number, 0);
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  assert.equal(h.rpc.get(AUTO_COMPACT_PENDING_RPC)().active, 0);
  t.mock.timers.tick(115 * MIN - AGY_PRE_EXPIRY_SAVE_MS - 5_000);
  assert.equal(h.compactions.length, 0);
  t.mock.timers.tick(15 * MIN);
  await h.emitPi("before_agent_start", { messageType: "custom" });
  assert.equal(h.compactions.length, 0);
  assert.equal(h.sent.length, 1);
  await h.emitPi("session_shutdown");
});

test("AGY return at 60m stays in the same window and schedules the next save from the next reply", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const h = await createIntegratedNotesHarness(t, {
    model: AGY_MODEL,
    usageTokens: 300_000,
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("start work", base);
  h.addAssistant("first reply", { ts: base });
  await h.emitPi("session_start");

  // Step 1 fires at 25m and completes.
  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS);
  await flushMicrotasks();
  await h.emitPi("agent_start");
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "saved at 25m" }, h.ctx);
  h.addAssistant([{ type: "toolCall", id: "tc1", name: "notes_write_file", arguments: { path: CHECKPOINT_NOTE } }]);
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);

  // User returns at 60m.
  t.mock.timers.tick(35 * MIN);
  const returnAt = Date.now();
  await h.emitPi("before_agent_start", { messageType: "user" });
  await h.emitPi("agent_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  h.addUser("continue in same window", returnAt);
  t.mock.timers.tick(10_000);
  const replyAt = Date.now();
  h.addAssistant("continuing seamlessly", { ts: replyAt });
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");

  // Exact same window; fresh Step 1 scheduled for 25m after the new reply.
  assert.equal(h.compactions.length, 0);
  assert.equal(h.notesApi.getController(h.ctx).window.number, 0);
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, replyAt + AGY_PRE_EXPIRY_SAVE_MS);
  await h.emitPi("session_shutdown");
});

test("both ordinary and companion AGY providers use the measured expiry", () => {
  assert.equal(isAgyPreExpiryModel(AGY_MODEL), true);
  assert.equal(isAgyPreExpiryModel({ provider: "rubato-agy-cli", id: "gemini-4-neon" }), true);
  assert.equal(isAgyPreExpiryModel({ provider: "rubato-agy-profile", id: "gemini-4-neon" }), true);
  assert.equal(isAgyPreExpiryModel(AGY_COMPANION_MODEL), true);
  assert.equal(isAgyPreExpiryModel({ provider: "rubato-companion-acp-roo" }), true);
});

for (const [id, model] of [["segno", CODEX_MODEL], ["roo", { ...AGY_COMPANION_MODEL, provider: "rubato-companion-acp-roo" }]]) {
  test(`${id}: scoped lead and call guards defer a single save and cold user return`, async (t) => {
    const base = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
    const home = mkdtempSync(join(tmpdir(), "rubato-companion-compact-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const registry = { HOME: home, RUBATO_COMPANIONS_FILE: join(home, "companions.json") };
    writeFileSync(registry.RUBATO_COMPANIONS_FILE, JSON.stringify({
      companions: [{ id: "roo", title: "Roo", home: join(home, "private-home"), memoryAgent: "roo" }],
    }));
    const scoped = (companionId) => workerEnv({ companion: true, companionId }, undefined, registry);
    const env = scoped(id);
    const busy = { leads: [{ sessionId: "working" }], finished: [] };
    const free = { leads: [], finished: [{ sessionId: "done" }] };
    writePanel(busy, scoped(id === "roo" ? "segno" : "roo"));
    writePanel(free, env);
    const compaction = {};
    const h = await createIntegratedNotesHarness(t, { env, model, compaction });
    h.pi.appendEntry(COMPANION_ENTRY, { id });
    h.addUser("이어서 작업해 줘");
    const usage = { input: 10, cacheRead: 299_980, output: 10 };
    h.addAssistant("작업 끝", { usage });
    await h.emitPi("session_start");
    const get = h.rpc.get(AUTO_COMPACT_GET_RPC);
    const set = h.rpc.get(AUTO_COMPACT_SET_RPC);
    assert.equal(h.notesApi.getController(h.ctx).periodicNudge, false);
    assert.equal(get().supported, true);
    assert.equal(get().enabled, true);
    assert.equal(get().settings.preExpiryMinTokens, DEFAULT_PRE_EXPIRY_MIN_TOKENS);
    assert.ok(get().scheduledAt > base);
    if (model === CODEX_MODEL) {
      h.events.emit(CACHE_WARMING_CHANGED_EVENT, { status: { state: "scheduled", until: Infinity } });
      assert.equal(get().scheduledAt, null, "a companion still warming indefinitely has no pre-expiry deadline");
      h.events.emit(CACHE_WARMING_CHANGED_EVENT, { status: { state: "inactive" } });
      assert.ok(get().scheduledAt > base);
    }
    compaction.autoCompactEnabled = false;
    assert.equal(get().enabled, false);
    assert.equal(get().scheduledAt, null);
    assert.equal(set({ enabled: true }).supported, true);
    assert.equal(get().enabled, true);
    compaction.preExpiryMinTokens = 310_000;
    assert.equal(get().scheduledAt, null);
    compaction.preExpiryMinTokens = 290_000;
    assert.ok(get().scheduledAt > base);
    set({ enabled: false });
    compaction.autoCompactEnabled = true;
    assert.equal(get().enabled, false);
    assert.equal(get().scheduledAt, null);
    set({ enabled: true });
    const fire = () => {
      const due = get().scheduledAt;
      assert.ok(due > Date.now());
      t.mock.timers.tick(due - Date.now());
    };
    // A lead or call can start after the timer was armed. Re-read the live home at both steps.
    writePanel(busy, env);
    fire();
    assert.equal(h.sent.length, 0);
    writePanel(free, env);
    renewCapability("call", "voice", { env });
    fire();
    assert.equal(h.sent.length, 0);
    clearCapability("call", "voice", env);
    fire();
    await flushMicrotasks();
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].msg.details.reason, "pre-expiry-save");
    assert.equal(h.sent[0].msg.details.saveOnly, true);
    await h.emitPi("agent_start");
    h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "작업 상태" }, h.ctx);
    h.addAssistant("저장했어", { usage });
    await h.emitPi("turn_end", { message: h.entries.at(-1).message });
    await h.emitPi("agent_settled");
    assert.equal(h.compactions.length, 0);
    assert.equal(get().scheduledAt, null);
    t.mock.timers.tick(AGY_CACHE_EXPIRY_MS);
    h.setIdle(false); // Pi reserved the run but has not yet journalled the prompt.
    const returning = () => h.emitPi("before_agent_start", { messageType: "user" });
    const wakeReturning = () => h.emitPi("before_agent_start", {
      messageType: "custom",
      message: { customType: "rubato-session-message", details: { kind: "wake", what: "heartbeat" } },
    });
    await h.emitPi("before_agent_start", { messageType: "custom" });
    writePanel(busy, env);
    await returning();
    await wakeReturning();
    writePanel(free, env);
    renewCapability("call", "voice", { env });
    await returning();
    await wakeReturning();
    assert.equal(h.compactions.length, 0);
    clearCapability("call", "voice", env);
    await wakeReturning();
    assert.equal(h.compactions.length, 1);
    assert.equal(h.compactions[0].details.source, SOURCE);
    assert.equal(h.compactions[0].details.reason, "cache-expired");
    assert.equal(h.sent.length, 1, "no wake turn before the actual user message");
    assert.equal(h.notices.length, 0, "background wake rollover does not emit user-message toast");
    await h.emitPi("session_shutdown");
  });
}

test("companions never nudge at threshold, including summary mode and models without a built-in trigger", async () => {
  for (const mode of ["history-notes", "summary"]) {
    for (const model of [{ provider: "deepseek", contextWindow: 512_000 }, AGY_COMPANION_MODEL]) {
      const entries = [{ type: "message", message: { role: "user" } }];
      if (model !== AGY_COMPANION_MODEL) entries.unshift({ type: "custom", customType: COMPANION_ENTRY });
      const ctx = { model, sessionManager: { getBranch: () => entries }, getContextUsage: () => ({ tokens: 490_000 }) };
      const handlers = new Map();
      attachAutoCompact({
        on: (name, fn) => handlers.set(name, fn),
        events: { emit: () => assert.fail("unexpected notes cut") },
        sendMessage: () => assert.fail("unexpected wrap-up"),
      }, { env: { RUBATO_CONTEXT_MODE: mode } });
      handlers.get("session_start")({}, ctx);
      await handlers.get("agent_settled")({}, ctx);
      handlers.get("session_shutdown")();
    }
  }
});

test("AGY restart reconstructs the original work timestamp and does not repeat a save", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base + 60 * MIN });
  const h = await createIntegratedNotesHarness(t, {
    model: AGY_MODEL,
    usageTokens: 300_000,
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("work", base);
  h.addAssistant("reply", { ts: base });
  h.appendEntryObject({
    type: "custom_message",
    customType: "rubato-context-checkpoint-request",
    details: { saveOnly: true, reason: "pre-expiry-save", requestId: "req-1" },
    timestamp: new Date(base + 25 * MIN).toISOString(),
  });
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "saved before restart" }, h.ctx);
  const saveAt = base + 25 * MIN + 5_000;
  h.addAssistant("Saved.", { ts: saveAt });

  assert.deepEqual(inspectPreExpiryState(h.entries), {
    lastWorkAssistantAt: base,
    saveRequested: true,
    lastCacheActivityAt: saveAt,
  });
  await h.emitPi("session_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  assert.equal(h.sent.length, 0);

  // 89m after checkpoint completion is still warm; 90m after checkpoint completion rolls.
  t.mock.timers.tick(saveAt + AGY_CACHE_EXPIRY_MS - MIN - Date.now());
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.equal(h.compactions.length, 0);
  t.mock.timers.tick(MIN);
  assert.equal(h.compactions.length, 0);
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.equal(h.compactions.length, 1);
  assert.equal(h.sent.length, 0);
  await h.emitPi("session_shutdown");
});

test("AGY skips rollover and cold model calls on a stale checkpoint", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base + 60 * MIN });
  const h = await createIntegratedNotesHarness(t, {
    model: AGY_MODEL,
    usageTokens: 300_000,
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("work", base);
  h.addAssistant("reply", { ts: base });
  h.appendEntryObject({
    type: "custom_message",
    customType: "rubato-context-checkpoint-request",
    details: { saveOnly: true, reason: "pre-expiry-save", requestId: "req-1" },
    timestamp: new Date(base + 25 * MIN).toISOString(),
  });
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "saved" }, h.ctx);
  // Non-management tool work after now.md makes the checkpoint stale.
  h.addToolResult("tc-bash", "bash", "ran command", base + 25 * MIN + 3_000);
  h.addAssistant([{ type: "toolCall", id: "tc-bash", name: "bash", arguments: { command: "ls" } }], {
    ts: base + 25 * MIN + 4_000,
  });

  await h.emitPi("session_start");
  t.mock.timers.tick(AGY_CACHE_EXPIRY_MS);
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.equal(h.compactions.length, 0);
  assert.equal(h.sent.length, 0, "return never triggers a cold model call");
  await h.emitPi("session_shutdown");
});

test("AGY skips the save when now.md is already fresh and rolls zero-cost on cold return", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const h = await createIntegratedNotesHarness(t, {
    model: AGY_MODEL,
    usageTokens: 300_000,
    now: () => Date.now(),
  });
  h.appendEntryObject({ type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } });
  h.addUser("wrap up task", base);
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "already fresh at turn end" }, h.ctx);
  h.addToolResult("tc-note", "notes_write_file", "saved", base);
  h.addAssistant([{ type: "toolCall", id: "tc-note", name: "notes_write_file", arguments: { path: CHECKPOINT_NOTE } }], { ts: base });

  await h.emitPi("session_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + AGY_PRE_EXPIRY_SAVE_MS);

  // Step 1 sees now.md is already fresh.
  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS);
  await flushMicrotasks();
  assert.equal(h.sent.length, 0, "already-fresh note needs no Step 1 model call");
  assert.equal(h.compactions.length, 0, "still does not cut early at 25m");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);

  // Because no save-only model call ran at 25m, expiry counts from the original work reply at base.
  t.mock.timers.tick(AGY_CACHE_EXPIRY_MS - AGY_PRE_EXPIRY_SAVE_MS);
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.equal(h.compactions.length, 1);
  assert.equal(h.sent.length, 0);
  await h.emitPi("session_shutdown");
});

test("AGY restart recovery respects disabled rubato.auto-compact state", () => {
  const base = 1_700_000_000_000;
  const branch = [
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: true } },
    { type: "custom", customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: false } },
    { type: "message", timestamp: new Date(base).toISOString(), message: { role: "user", timestamp: base, content: "work" } },
    { type: "message", timestamp: new Date(base).toISOString(), message: { role: "assistant", timestamp: base, stopReason: "stop", content: [] } },
  ];
  const handlers = new Map();
  const rpc = new Map();
  attachAutoCompact(
    { on: (name, fn) => handlers.set(name, fn), rpc: { handle: (name, fn) => rpc.set(name, fn) }, sendMessage() {} },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) }, now: () => base + 10 * MIN },
  );
  handlers.get("session_start")({}, {
    model: AGY_MODEL,
    sessionManager: { getBranch: () => branch },
    getContextUsage: () => ({ tokens: 300_000, contextWindow: 512_000 }),
  });
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().enabled, false);
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  handlers.get("session_shutdown")();
});

for (const model of [AGY_MODEL, CODEX_MODEL]) {
  test(`${model.provider}: live global default governs scheduling and get until the latest thread override`, async (t) => {
    const base = 1_700_000_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
    const entries = [
      { type: "message", message: { role: "user", content: "work" } },
      { type: "message", message: { role: "assistant", timestamp: base, usage: { cacheRead: 300_000 } } },
    ];
    const handlers = new Map();
    const rpc = new Map();
    const requests = [];
    const compaction = { enabled: false }; // The engine's stock compaction switch is unrelated.
    const ctx = {
      model, sessionManager: { getBranch: () => entries }, isIdle: () => true,
      getContextUsage: () => ({ tokens: 300_000, contextWindow: model.contextWindow }),
    };
    const events = createEventBus();
    events.on(CONTEXT_NOTES_AUTO_CUT_EVENT, (request) => {
      requests.push(request.mode);
      request.handled = true;
    });
    attachAutoCompact({
      events,
      on: (name, fn) => handlers.set(name, fn), rpc: { handle: (name, fn) => rpc.set(name, fn) },
      appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    }, { settingsManager: { getGlobalSettings: () => ({ compaction }) }, now: () => Date.now() });
    handlers.get("session_start")({}, ctx);
    const get = rpc.get(AUTO_COMPACT_GET_RPC);
    const set = rpc.get(AUTO_COMPACT_SET_RPC);
    const check = (enabled) => {
      const status = get();
      assert.equal(status.enabled, enabled);
      assert.equal(status.settings.enabled, compaction.autoCompactEnabled ?? true);
      assert.equal(status.scheduledAt, enabled ? base + 25 * MIN : null);
    };
    check(true);
    compaction.autoCompactEnabled = false;
    check(false);
    await handlers.get("agent_settled")({}, ctx);
    check(false);
    compaction.autoCompactEnabled = true;
    check(true);
    set({ enabled: false });
    check(false);
    compaction.autoCompactEnabled = false;
    set({ enabled: true });
    check(true);
    t.mock.timers.tick(25 * MIN);
    assert.deepEqual(requests, ["checkpoint-only"]);
    handlers.get("session_shutdown")();
  });
}

test("AGY cold restart with no checkpoint never schedules a model call or a cut", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base + AGY_CACHE_EXPIRY_MS });
  const h = await createIntegratedNotesHarness(t);
  h.addUser("work", base);
  h.addAssistant("reply", { ts: base });
  await h.emitPi("session_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.compactions, []);
  assert.deepEqual(h.notices, []);
  await h.emitPi("session_shutdown");
});

test("AGY re-saves 25m after a background wake turn following an earlier save-only turn, and rolls using the new anchor", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const h = await createIntegratedNotesHarness(t, {
    model: AGY_MODEL,
    usageTokens: 300_000,
    now: () => Date.now(),
  });
  h.addUser("start task", base);
  h.addAssistant("waiting on background work", { ts: base });
  await h.emitPi("session_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + AGY_PRE_EXPIRY_SAVE_MS);

  // First save at T=25m.
  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS);
  await flushMicrotasks();
  assert.equal(h.sent.length, 1);
  await h.emitPi("agent_start");
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "v1" }, h.ctx);
  h.addAssistant("saved v1", { ts: base + AGY_PRE_EXPIRY_SAVE_MS + 1_000 });
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);

  // Background wake arrives at T=40m and produces a new assistant reply.
  t.mock.timers.tick(15 * MIN);
  const wakeAt = Date.now();
  await h.emitPi("agent_start");
  h.appendEntryObject({
    type: "custom_message",
    customType: "rubato.background.done",
    content: "team finished",
    timestamp: new Date(wakeAt).toISOString(),
  });
  h.addAssistant("integrated team result", { ts: wakeAt });
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");

  assert.deepEqual(inspectPreExpiryState(h.entries), {
    lastWorkAssistantAt: wakeAt,
    saveRequested: false,
    lastCacheActivityAt: wakeAt,
  });
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, wakeAt + AGY_PRE_EXPIRY_SAVE_MS);

  // Second save runs at wakeAt + 25m (T=65m) and does NOT loop.
  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS);
  await flushMicrotasks();
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].msg.details.saveOnly, true);
  await h.emitPi("agent_start");
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "v2 after wake" }, h.ctx);
  const save2At = Date.now();
  h.addAssistant("saved v2", { ts: save2At });
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  assert.deepEqual(inspectPreExpiryState(h.entries), {
    lastWorkAssistantAt: wakeAt,
    saveRequested: true,
    lastCacheActivityAt: save2At,
  });

  // Returning 89m after save2At (< save2At + 90m) stays in the same window!
  t.mock.timers.tick(AGY_CACHE_EXPIRY_MS - MIN);
  h.setIdle(false);
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.equal(h.compactions.length, 0, "save2 refreshed AGY cache so save2+89m is still warm");

  // Returning at save2At + 90m rolls zero-cost using the fresh v2 note!
  t.mock.timers.tick(MIN);
  await h.emitPi("before_agent_start", { messageType: "user" });
  assert.equal(h.compactions.length, 1);
  assert.equal(h.sent.length, 2);
  assert.match(h.notices.at(-1), /캐시.*새 문맥 창/);
  await h.emitPi("session_shutdown");
});

test("AGY deferred checkpoint measures the 90m cold clock from actual checkpoint completion", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const home = mkdtempSync(join(tmpdir(), "rubato-deferred-save-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = workerEnv({ companion: true, companionId: "segno" }, undefined, { HOME: home });
  const busy = { leads: [{ sessionId: "working" }], finished: [] };
  const free = { leads: [], finished: [] };
  writePanel(busy, env);
  const h = await createIntegratedNotesHarness(t, { env, model: AGY_COMPANION_MODEL, usageTokens: 300_000, now: () => Date.now() });
  h.pi.appendEntry(COMPANION_ENTRY, { id: "segno" });
  h.addUser("start", base);
  h.addAssistant("waiting", { ts: base });
  await h.emitPi("session_start");

  // Busy through 25m..40m so the checkpoint is deferred until 40m.
  t.mock.timers.tick(40 * MIN);
  writePanel(free, env);
  t.mock.timers.tick(30_000);
  await flushMicrotasks();
  assert.equal(h.sent.length, 1);
  await h.emitPi("agent_start");
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "saved late" }, h.ctx);
  const savedAt = Date.now();
  h.addAssistant("saved", { ts: savedAt });
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");

  // At base + 125m (= savedAt + 84.5m < 90m), the cache refreshed at savedAt is still warm.
  t.mock.timers.tick(AGY_CACHE_EXPIRY_MS - MIN);
  h.setIdle(false);
  await h.emitPi("before_agent_start", {
    messageType: "custom",
    message: { customType: "rubato-session-message", details: { kind: "wake" } },
  });
  assert.equal(h.compactions.length, 0);

  // At savedAt + 90m, the companion wake rolls zero-cost before calling the model.
  t.mock.timers.tick(MIN);
  await h.emitPi("before_agent_start", {
    messageType: "custom",
    message: { customType: "rubato-session-message", details: { kind: "wake" } },
  });
  assert.equal(h.compactions.length, 1);
  assert.equal(h.compactions[0].details.reason, "cache-expired");
  await h.emitPi("session_shutdown");
});

function createTestT3StateDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "rubato-auto-compact-t3db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "statev2.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      deleted_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_provider_threads (
      provider_thread_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      driver TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE provider_session_runtime (
      thread_id TEXT PRIMARY KEY,
      provider_name TEXT NOT NULL,
      resume_cursor_json TEXT
    );
  `);
  const putThread = (threadId, { archivedAt = null, deletedAt = null, settledOverride = null, settledAt = null, updatedAt = "2026-12-25T20:00:00.000Z" } = {}) => {
    db.prepare(`
      INSERT INTO orchestration_v2_projection_threads (thread_id, updated_at, archived_at, deleted_at, payload_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        updated_at = excluded.updated_at,
        archived_at = excluded.archived_at,
        deleted_at = excluded.deleted_at,
        payload_json = excluded.payload_json
    `).run(threadId, updatedAt, archivedAt, deletedAt, JSON.stringify({ settledOverride, settledAt }));
  };
  const bindProviderThread = (threadId, sessionId, { driver = "rubato-pi", updatedAt = "2026-12-25T20:00:00.000Z" } = {}) => {
    db.prepare(`
      INSERT INTO orchestration_v2_projection_provider_threads (provider_thread_id, thread_id, driver, updated_at, payload_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(provider_thread_id) DO UPDATE SET
        thread_id = excluded.thread_id,
        driver = excluded.driver,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json
    `).run(`pt:${threadId}:${sessionId}`, threadId, driver, updatedAt, JSON.stringify({ nativeThreadRef: { nativeId: sessionId } }));
  };
  const bindLegacy = (threadId, sessionId) => {
    db.prepare(`
      INSERT OR REPLACE INTO provider_session_runtime (thread_id, provider_name, resume_cursor_json)
      VALUES (?, 'rubato-pi', ?)
    `).run(threadId, JSON.stringify({ kind: "rubato-pi", sessionId }));
  };
  t.after(() => { try { db.close(); } catch {} });
  return { db, dbPath, putThread, bindProviderThread, bindLegacy };
}

test("isThreadSettledOrArchived reads live WAL state across provider-thread, imported, and legacy bindings", (t) => {
  const { dbPath, putThread, bindProviderThread, bindLegacy } = createTestT3StateDb(t);
  const env = { RUBATO_T3_STATE_DB: dbPath };

  putThread("t-active", {});
  bindProviderThread("t-active", "sess-active");
  assert.equal(isThreadSettledOrArchived("sess-active", { env }), false);

  // Settled via settledOverride -> inactive; unsettled back to active -> active again.
  putThread("t-active", { settledOverride: "settled", settledAt: "2026-12-25T20:10:00.000Z" });
  assert.equal(isThreadSettledOrArchived("sess-active", { env }), true);
  putThread("t-active", { settledOverride: "active", settledAt: null });
  assert.equal(isThreadSettledOrArchived("sess-active", { env }), false);

  // Settled via settledAt alone, archived, and deleted.
  putThread("t-settled-at", { settledAt: "2026-12-25T20:10:00.000Z" });
  bindProviderThread("t-settled-at", "sess-settled-at");
  assert.equal(isThreadSettledOrArchived("sess-settled-at", { env }), true);

  putThread("t-archived", { archivedAt: "2026-12-25T20:12:00.000Z" });
  bindProviderThread("t-archived", "sess-archived");
  assert.equal(isThreadSettledOrArchived("sess-archived", { env }), true);

  putThread("t-deleted", { deletedAt: "2026-12-25T20:12:00.000Z" });
  bindProviderThread("t-deleted", "sess-deleted");
  assert.equal(isThreadSettledOrArchived("sess-deleted", { env }), true);

  // Imported thread without provider_threads row.
  putThread("import:rubato:srv1:sess-imported", { settledOverride: "settled" });
  assert.equal(isThreadSettledOrArchived("sess-imported", { env }), true);

  // Legacy V1 binding.
  putThread("t-legacy", { archivedAt: "2026-12-25T20:12:00.000Z" });
  bindLegacy("t-legacy", "sess-legacy");
  assert.equal(isThreadSettledOrArchived("sess-legacy", { env }), true);

  // CLI-only session or disabled lookup stays active (false).
  assert.equal(isThreadSettledOrArchived("sess-cli-only", { env }), false);
  assert.equal(isThreadSettledOrArchived("sess-archived", { env: { RUBATO_T3_STATE_DB: "" } }), false);
  assert.equal(isThreadSettledOrArchived("sess-archived", { env: {} }), false);
});

test("AGY 25m pre-expiry checkpoint does not run after thread is settled or archived, and resumes cleanly if unsettled", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const { dbPath, putThread, bindProviderThread } = createTestT3StateDb(t);
  const env = { RUBATO_T3_STATE_DB: dbPath };
  putThread("t-1", {});
  bindProviderThread("t-1", "sess-integrated");

  const h = await createIntegratedNotesHarness(t, { env, model: AGY_MODEL, usageTokens: 300_000, now: () => Date.now() });
  h.addUser("finish task", base);
  h.addAssistant("all done", { ts: base });
  await h.emitPi("agent_settled");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + AGY_PRE_EXPIRY_SAVE_MS);
  assert.deepEqual(h.rpc.get(AUTO_COMPACT_PENDING_RPC)(), { active: 0, scheduled: 1 });

  // User settles the thread 2 minutes later. Even if no RPC arrives before 25m, timer firing skips the save.
  t.mock.timers.tick(2 * MIN);
  putThread("t-1", { settledOverride: "settled", settledAt: new Date(Date.now()).toISOString() });

  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS - 2 * MIN);
  await flushMicrotasks();
  assert.equal(h.sent.length, 0, "settled thread must not fire 25m checkpoint");
  assert.deepEqual(h.rpc.get(AUTO_COMPACT_PENDING_RPC)(), { active: 0, scheduled: 0 });
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().enabled, true, "per-thread auto-compact preference stays intact");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);

  // If the user later un-settles and sends a new message, normal 25m scheduling resumes.
  putThread("t-1", { settledOverride: "active", settledAt: null });
  const nextTurn = Date.now() + MIN;
  t.mock.timers.tick(MIN);
  await h.emitPi("agent_start");
  h.addUser("one more thing", nextTurn);
  h.addAssistant("done again", { ts: nextTurn });
  await h.emitPi("agent_settled");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, nextTurn + AGY_PRE_EXPIRY_SAVE_MS);

  // Now user archives the thread while idle: pending-work check immediately clears the timer so idle unload can proceed.
  putThread("t-1", { archivedAt: new Date(Date.now()).toISOString() });
  assert.deepEqual(h.rpc.get(AUTO_COMPACT_PENDING_RPC)(), { active: 0, scheduled: 0 });
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS);
  await flushMicrotasks();
  assert.equal(h.sent.length, 0, "archived thread must not fire 25m checkpoint");

  await h.emitPi("session_shutdown");
});

test("archived/settled mid-turn or at restart never schedules pre-expiry, and companions are never suppressed", async (t) => {
  const base = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const { dbPath, putThread, bindProviderThread } = createTestT3StateDb(t);
  const env = { RUBATO_T3_STATE_DB: dbPath };

  // 1) Archived mid-turn -> agent_settled & session_start never arm pre-expiry (native sliding-TTL model too).
  putThread("t-mid", { archivedAt: new Date(base).toISOString() });
  bindProviderThread("t-mid", "sess-mid");
  const entries = [
    { type: "message", timestamp: new Date(base).toISOString(), message: { role: "user", timestamp: base, content: "hi" } },
    {
      type: "message",
      timestamp: new Date(base).toISOString(),
      message: {
        role: "assistant",
        timestamp: base,
        stopReason: "stop",
        content: "done",
        usage: { input: 10, cacheRead: 299_980, cacheWrite: 0, output: 10 },
      },
    },
  ];
  const handlers = new Map();
  const rpc = new Map();
  const sent = [];
  attachAutoCompact(
    {
      on: (name, fn) => handlers.set(name, fn),
      rpc: { handle: (name, fn) => rpc.set(name, fn) },
      sendMessage: (msg) => sent.push(msg),
      events: { on() {}, emit() {} },
    },
    { settingsManager: { getGlobalSettings: () => ({ compaction: {} }) }, env, now: () => Date.now() },
  );
  const ctx = {
    model: CODEX_MODEL,
    isIdle: () => true,
    sessionManager: { getSessionId: () => "sess-mid", getBranch: () => entries },
    getContextUsage: () => ({ tokens: 300_000, contextWindow: 400_000 }),
  };
  await handlers.get("agent_settled")({}, ctx);
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  assert.deepEqual(rpc.get(AUTO_COMPACT_PENDING_RPC)(), { active: 0, scheduled: 0 });

  handlers.get("session_start")({}, ctx);
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null);
  t.mock.timers.tick(30 * MIN);
  assert.equal(sent.length, 0);

  // Un-archiving while loaded re-arms cleanly on status reconcile if still warm.
  putThread("t-mid", { archivedAt: null });
  const codexBase = Date.now();
  entries[1].timestamp = new Date(codexBase).toISOString();
  entries[1].message.timestamp = codexBase;
  assert.equal(rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, codexBase + 25 * MIN);
  handlers.get("session_shutdown")();

  // 2) Companion sessions are never suppressed even if a DB row is marked settled/archived.
  const home = mkdtempSync(join(tmpdir(), "rubato-companion-not-suppressed-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const compEnv = workerEnv({ companion: true, companionId: "segno" }, undefined, { HOME: home, RUBATO_T3_STATE_DB: dbPath });
  putThread("t-comp", { settledOverride: "settled", archivedAt: new Date(codexBase).toISOString() });
  bindProviderThread("t-comp", "sess-integrated");
  const h = await createIntegratedNotesHarness(t, { env: compEnv, model: AGY_COMPANION_MODEL, usageTokens: 300_000, now: () => Date.now() });
  h.pi.appendEntry(COMPANION_ENTRY, { id: "segno" });
  h.addUser("check", codexBase);
  h.addAssistant("ok", { ts: codexBase });
  await h.emitPi("session_start");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, codexBase + AGY_PRE_EXPIRY_SAVE_MS);
  await h.emitPi("session_shutdown");
});

test("wake-only companion window with zero user messages still saves at 25m idle and rolls on cold return once >= 250k", async (t) => {
  const base = Date.UTC(2026, 11, 30, 0, 0, 0);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: base });
  const home = mkdtempSync(join(tmpdir(), "rubato-companion-wake-only-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = workerEnv({ companion: true, companionId: "segno" }, undefined, { HOME: home });
  const h = await createIntegratedNotesHarness(t, {
    env,
    model: AGY_COMPANION_MODEL,
    usageTokens: 260_000,
    now: () => Date.now(),
  });
  h.pi.appendEntry(COMPANION_ENTRY, { id: "segno" });
  h.appendEntryObject({
    type: "custom_message",
    customType: "rubato-session-message",
    content: "heartbeat wake",
    details: { kind: "wake", what: "heartbeat" },
    timestamp: new Date(base).toISOString(),
  });
  h.addAssistant("quiet check", { ts: base });

  await h.emitPi("agent_settled");
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, base + AGY_PRE_EXPIRY_SAVE_MS);

  // Step 1 at 25m idle: fires saveOnly checkpoint without rolling over.
  t.mock.timers.tick(AGY_PRE_EXPIRY_SAVE_MS);
  await flushMicrotasks();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].msg.customType, "rubato-context-checkpoint-request");
  assert.equal(h.sent[0].msg.details?.saveOnly, true);

  // Model writes now.md and finishes the saveOnly turn.
  await h.emitPi("agent_start");
  t.mock.timers.tick(5_000);
  const saveTs = Date.now();
  h.notesApi.getController(h.ctx).writeNote({ path: CHECKPOINT_NOTE, text: "wake-only checkpoint state" }, h.ctx);
  h.addToolResult("tc-wake-note-1", "notes_write_file", "saved", saveTs);
  h.addAssistant([
    { type: "toolCall", id: "tc-wake-note-1", name: "notes_write_file", arguments: { path: CHECKPOINT_NOTE, text: "wake-only checkpoint state" } },
    { type: "text", text: "Saved now.md." },
  ], { ts: saveTs });
  await h.emitPi("turn_end", { message: h.entries.at(-1).message });
  await h.emitPi("agent_settled");
  await flushMicrotasks();
  assert.equal(h.rpc.get(AUTO_COMPACT_GET_RPC)().scheduledAt, null, "save-only turn must not reschedule itself");
  assert.deepEqual(inspectPreExpiryState(h.entries), {
    lastWorkAssistantAt: base,
    saveRequested: true,
    lastCacheActivityAt: saveTs,
  });

  // Step 2 after 90m cold: next wake rolls over in before_agent_start without a model call.
  t.mock.timers.tick(AGY_CACHE_EXPIRY_MS);
  const beforeCompactions = h.compactions.length;
  await h.emitPi("before_agent_start", {
    messageType: "custom",
    message: { customType: "rubato-session-message", details: { kind: "wake", what: "heartbeat" } },
  });
  assert.equal(h.compactions.length, beforeCompactions + 1, "cold wake should roll into a fresh window");
  await h.emitPi("session_shutdown");
});

test("summary mode compacts after a pre-expiry wrap-up triggered by background work", async (t) => {
  const now = Date.UTC(2026, 11, 30);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  const handlers = new Map(), nudges = [], compactions = [];
  const entries = [
    { type: "compaction", id: "previous-window" },
    { type: "custom_message", customType: "senpi-terminal:notification", content: "Background build finished" },
    { type: "message", message: { role: "assistant", content: [], timestamp: now,
      usage: { input: 10, cacheRead: 300_000, cacheWrite: 0, output: 10 } }, timestamp: new Date(now).toISOString() },
  ];
  const ctx = {
    model: CLAUDE_MODEL,
    sessionManager: { getBranch: () => entries },
    getContextUsage: () => ({ tokens: 300_020 }),
    compact: (opts) => { compactions.push(opts); entries.push({ type: "compaction" }); opts.onComplete(); },
  };
  attachAutoCompact({
    on: (name, fn) => handlers.set(name, fn),
    sendMessage: (msg) => { nudges.push(msg); entries.push({ type: "custom_message", ...msg }); },
  }, { env: { RUBATO_CONTEXT_MODE: "summary" } });
  handlers.get("session_start")({}, ctx);
  t.after(() => handlers.get("session_shutdown")());
  t.mock.timers.tick(55 * MIN);
  assert.equal(nudges.length, 1, "idle background work requested a pre-expiry summary");
  await handlers.get("agent_start")({}, ctx);
  entries.push({ type: "message", message: { role: "assistant", content: "Work summary", timestamp: Date.now() } });
  await handlers.get("agent_settled")({}, ctx);
  assert.equal(compactions.length, 1, "use the requested summary even with no new user message");
  assert.match(compactions[0].customInstructions, /Preserve the wrap-up summary/);
});
