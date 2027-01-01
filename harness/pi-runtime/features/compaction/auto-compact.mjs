// At the context threshold, wrap up and compact. Before idle cache expiry, notes-mode
// sessions save once and keep their window until the next user prompt actually arrives cold.
// Ordinary summary-mode threads still wrap up and compact while the native cache is warm.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { capabilityActive, companionHomeFor } from "./companion-home.mjs";
import { cacheSnapshot, resolveCachePolicy } from "./statusline.mjs";
import { contextStrategy, NOTES_ROLLOVER_STRATEGY, SERVER_COMPACTION_STRATEGY } from "./context-budget.mjs";
import { historyNotesEnabled } from "./notes-flag.mjs";

export const SESSION_AUTO_COMPACT_ENTRY = "rubato.auto-compact";
export const AUTO_COMPACT_NUDGE_CUSTOM_TYPE = "rubato.auto-compact.nudge";
export const AUTO_COMPACT_GET_RPC = "rubato.auto-compact.get";
export const AUTO_COMPACT_SET_RPC = "rubato.auto-compact.set";
export const AUTO_COMPACT_PENDING_RPC = "rubato.auto-compact.pending";
export const CONTEXT_NOTES_AUTO_CUT_EVENT = "rubato.context-notes.auto-cut";
export const CACHE_WARMING_CHANGED_EVENT = "rubato.cache-warming.changed";
export const CACHE_WARMING_STATUS_SYMBOL = Symbol.for("rubato.cache-warming.status");

export const DEFAULT_AUTO_COMPACT_NUDGE_PERCENT = 90;
export const MIN_AUTO_COMPACT_NUDGE_PERCENT = 40;
export const MAX_AUTO_COMPACT_NUDGE_PERCENT = 90;

export const DEFAULT_PRE_EXPIRY_MIN_TOKENS = 250_000;
export const MIN_PRE_EXPIRY_MIN_TOKENS = 50_000;
export const MAX_PRE_EXPIRY_MIN_TOKENS = 1_000_000;

export const PRE_EXPIRY_LEAD_MS = 5 * 60_000;
export const AGY_PRE_EXPIRY_SAVE_MS = 25 * 60_000;
export const AGY_CACHE_EXPIRY_MS = 90 * 60_000;
const MIN_PRE_EXPIRY_LEAD_MS = 30_000;
const COMPANION_BUSY_RETRY_MS = 30_000;
const COMPANION_SESSION_ENTRY = "rubato.companion";
const CONTEXT_NOTES_CHECKPOINT_REQUEST_TYPE = "rubato-context-checkpoint-request";
const ROLL_ON_RETURN_CUSTOM_TYPES = new Set([
  "rubato-session-message",
  "rubato-runtime:wake",
  "rubato.task.completion",
  "senpi-terminal:notification",
  "codemode:detached-eval",
]);

function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function normalizeAutoCompactSettings(rawCompaction = {}) {
  const raw = rawCompaction && typeof rawCompaction === "object" ? rawCompaction : {};
  return {
    enabled: raw.autoCompactEnabled !== false,
    nudgePercent: clampInt(
      raw.autoNudgePercent ?? raw.nudgePercent,
      DEFAULT_AUTO_COMPACT_NUDGE_PERCENT,
      MIN_AUTO_COMPACT_NUDGE_PERCENT,
      MAX_AUTO_COMPACT_NUDGE_PERCENT,
    ),
    preExpiryMinTokens: clampInt(
      raw.preExpiryMinTokens,
      DEFAULT_PRE_EXPIRY_MIN_TOKENS,
      MIN_PRE_EXPIRY_MIN_TOKENS,
      MAX_PRE_EXPIRY_MIN_TOKENS,
    ),
  };
}

export function isCompanionBranch(entries) {
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => entry?.type === "custom" && entry.customType === COMPANION_SESSION_ENTRY);
}

function isCompanionModel(model) {
  if (!model || typeof model !== "object") return false;
  const provider = String(model.provider ?? "").toLowerCase();
  const api = String(model.api ?? "").toLowerCase();
  return provider.startsWith("rubato-companion-acp") || api === "rubato-companion-acp";
}

export function isCompanionSession(entries, model) {
  return isCompanionBranch(entries) || isCompanionModel(model);
}

export function isAgyPreExpiryModel(model) {
  if (!model || typeof model !== "object") return false;
  const provider = String(model.provider ?? "").toLowerCase();
  const api = String(model.api ?? "").toLowerCase();
  return (
    isCompanionModel(model)
    || provider === "agy"
    || provider === "rubato-agy-cli"
    || provider === "rubato-agy-profile"
    || api === "rubato-ordinary-acp"
  );
}

// The host scopes env to the registered home (not necessarily named after the
// companion). The control tower atomically replaces this panel beside state.json.
function companionBusy(env, now) {
  if (capabilityActive("call", { env, now })) return true;
  try {
    const panel = JSON.parse(readFileSync(join(companionHomeFor(env), "panel.json"), "utf8"));
    return !Array.isArray(panel?.leads) || panel.leads.length > 0;
  } catch (error) {
    // A new companion may not have its first panel yet. Defer on other read failures.
    return error.code !== "ENOENT";
  }
}

function resolveT3StateDbPath(env) {
  if (!env || typeof env !== "object") return null;
  if (env.RUBATO_T3_STATE_DB !== undefined) {
    const explicit = String(env.RUBATO_T3_STATE_DB).trim();
    if (!explicit) return null;
    const resolved = resolve(explicit);
    return existsSync(resolved) ? resolved : null;
  }
  const stateDir = typeof env.RUBATO_T3_STATE_DIR === "string" ? env.RUBATO_T3_STATE_DIR.trim() : "";
  const rootEnv =
    (typeof env.RUBATO_T3_HOME === "string" && env.RUBATO_T3_HOME.trim())
    || (typeof env.T3CODE_HOME === "string" && env.T3CODE_HOME.trim())
    || (typeof env.RUBATO_GUI_T3_HOME === "string" && env.RUBATO_GUI_T3_HOME.trim())
    || "";
  const dirs = [];
  if (stateDir) {
    dirs.push(stateDir);
  } else if (rootEnv) {
    dirs.push(join(rootEnv, "userdata"), join(rootEnv, "dev"), rootEnv);
  } else {
    const home =
      (typeof env.HOME === "string" && env.HOME.trim())
      || (typeof env.USERPROFILE === "string" && env.USERPROFILE.trim())
      || (env === process.env ? homedir() : "");
    if (!home) return null;
    const root = join(home, ".rubato", "t3-home");
    dirs.push(join(root, "userdata"), join(root, "dev"), root);
  }
  for (const dir of dirs) {
    for (const name of ["statev2.sqlite", "state.sqlite"]) {
      const file = join(dir, name);
      if (existsSync(file)) return file;
    }
  }
  return null;
}

/**
 * Returns true when the T3 app thread bound to `sessionId` is settled, archived, or deleted.
 * Pre-expiry checkpoints must skip these threads so an idle 25m save never runs on an archived
 * thread or wakes a settled thread back out of the Settled section.
 */
export function isThreadSettledOrArchived(sessionId, { env = process.env } = {}) {
  if (typeof sessionId !== "string" || !sessionId.trim()) return false;
  const dbPath = resolveT3StateDbPath(env);
  if (!dbPath) return false;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA query_only = ON");
    let row =
      db.prepare(`
        SELECT t.archived_at, t.deleted_at,
          json_extract(t.payload_json, '$.settledOverride') AS settled_override,
          json_extract(t.payload_json, '$.settledAt') AS settled_at
        FROM orchestration_v2_projection_provider_threads pt
        JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
        WHERE pt.driver = 'rubato-pi'
          AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') = ?
        ORDER BY CASE WHEN t.deleted_at IS NULL THEN 0 ELSE 1 END, pt.updated_at DESC
        LIMIT 1
      `).get(sessionId)
      ?? db.prepare(`
        SELECT archived_at, deleted_at,
          json_extract(payload_json, '$.settledOverride') AS settled_override,
          json_extract(payload_json, '$.settledAt') AS settled_at
        FROM orchestration_v2_projection_threads
        WHERE thread_id LIKE ?
        ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END, updated_at DESC
        LIMIT 1
      `).get(`import:%:${sessionId}`);
    if (!row) {
      try {
        row = db.prepare(`
          SELECT t.archived_at, t.deleted_at,
            json_extract(t.payload_json, '$.settledOverride') AS settled_override,
            json_extract(t.payload_json, '$.settledAt') AS settled_at
          FROM provider_session_runtime b
          JOIN orchestration_v2_projection_threads t ON t.thread_id = b.thread_id
          WHERE b.provider_name = 'rubato-pi'
            AND json_extract(b.resume_cursor_json, '$.sessionId') = ?
          ORDER BY CASE WHEN t.deleted_at IS NULL THEN 0 ELSE 1 END, t.updated_at DESC
          LIMIT 1
        `).get(sessionId);
      } catch { /* legacy table may not exist */ }
    }
    if (!row) return false;
    return row.archived_at != null || row.deleted_at != null || row.settled_override === "settled" || row.settled_at != null;
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch {}
  }
}

function isRollOnReturnTrigger(event) {
  if (event?.messageType === "user") return true;
  if (event?.messageType !== "custom") return false;
  const customType = event.message?.customType;
  return typeof customType === "string" && ROLL_ON_RETURN_CUSTOM_TYPES.has(customType);
}

/** A branch override survives changes to the global default. */
export function sessionAutoCompactEnabled(entries, globalEnabled = true) {
  const override = entries?.findLast((entry) => entry?.type === "custom"
    && entry.customType === SESSION_AUTO_COMPACT_ENTRY && typeof entry.data?.enabled === "boolean");
  return override?.data.enabled ?? globalEnabled;
}

function isCompactionEntry(entry) {
  if (entry?.type === "compaction") return true;
  if (entry?.type === "message" && entry.message?.role === "assistant" && Array.isArray(entry.message.content)) {
    return entry.message.content.some(
      (block) => block?.type === "providerNative" && block.subtype === "compaction",
    );
  }
  return false;
}

/**
 * A wrap-up nudge the branch shows unanswered by compaction or by the user: the session went
 * down between the nudge and its compaction, so the wrap-up turn is still the one to compact on.
 */
export function wrapUpPendingOnBranch(entries) {
  if (!Array.isArray(entries)) return false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (isCompactionEntry(entry)) return false;
    if (entry?.type === "message" && entry.message?.role === "user") return false;
    if (entry?.type === "custom_message" && entry.customType === AUTO_COMPACT_NUDGE_CUSTOM_TYPE) return true;
  }
  return false;
}

export function hasUserInputSinceLastCompaction(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (isCompactionEntry(entry)) return false;
    if (entry?.type === "message" && entry.message?.role === "user") return true;
  }
  return false;
}

function isInternalCompactionCustomMessage(entry) {
  return entry?.type === "custom_message" && (
    entry.customType === CONTEXT_NOTES_CHECKPOINT_REQUEST_TYPE
    || entry.customType === AUTO_COMPACT_NUDGE_CUSTOM_TYPE
  );
}

function hasActivitySinceLastCompaction(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (isCompactionEntry(entry)) return false;
    if (entry?.type === "message" && entry.message?.role === "user") return true;
    if (entry?.type === "custom_message" && !isInternalCompactionCustomMessage(entry)) return true;
  }
  return false;
}

export function shouldTriggerThresholdNudge({
  enabled,
  companion = false,
  usageTokens,
  contextWindow,
  settings,
  hasNewInput,
}) {
  if (!enabled || companion || !hasNewInput) return false;
  if (!Number.isFinite(usageTokens) || usageTokens <= 0) return false;
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return false;
  const normalized = normalizeAutoCompactSettings(settings);
  return usageTokens >= contextWindow * (normalized.nudgePercent / 100);
}

// notes-rollover (AGY, Codex, Grok) and server-compaction (Claude) already own their
// window-size trigger; auto-compact skips threshold nudging there to avoid duplicate cuts.
export function hasBuiltInWindowTrigger(model, env = process.env) {
  if (!historyNotesEnabled(env)) return false;
  const strategy = contextStrategy(model);
  return strategy === NOTES_ROLLOVER_STRATEGY || strategy === SERVER_COMPACTION_STRATEGY;
}

function userMessageCount(entries) {
  if (!Array.isArray(entries)) return 0;
  let count = 0;
  for (const entry of entries) {
    if (entry?.type === "message" && entry.message?.role === "user") count += 1;
  }
  return count;
}

function parseEpochMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function assistantTimestamp(entry) {
  const entryTs = parseEpochMs(entry?.timestamp);
  const msgTs = parseEpochMs(entry?.message?.timestamp);
  const sentTs = parseEpochMs(entry?.message?.timing?.sentAt);
  const candidates = [entryTs, msgTs, sentTs].filter((value) => value !== null);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

function resolveSlidingCacheTtlMs(model) {
  const policy = model ? resolveCachePolicy(model) : undefined;
  if (policy?.kind !== "sliding" || !Number.isFinite(policy.ttlSeconds) || policy.ttlSeconds <= 0) {
    return undefined;
  }
  return policy.ttlSeconds * 1000;
}

function activeWarmingUntil(warming) {
  if (warming?.state !== "scheduled" && warming?.state !== "refreshing") return undefined;
  return warming.until;
}

export function computePreExpiryLeadMs(ttlMs, fallbackMs) {
  const basis = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : fallbackMs;
  return Math.min(PRE_EXPIRY_LEAD_MS, Math.max(MIN_PRE_EXPIRY_LEAD_MS, Math.floor(basis * 0.25)));
}

/**
 * Computes the epoch ms at which a pre-expiry wrap-up should fire, or null if none is due.
 * Respects an active cache warmer by waiting until the effective expiry after the warmer stops.
 */
export function computePreExpiryFireAt({
  enabled,
  usageTokens,
  settings,
  hasNewInput,
  cache,
  ttlMs,
  warmingUntil,
  now = Date.now(),
}) {
  if (!enabled || !hasNewInput) return null;
  if (warmingUntil === Number.POSITIVE_INFINITY) return null;
  const normalized = normalizeAutoCompactSettings(settings);
  if (!Number.isFinite(usageTokens) || usageTokens < normalized.preExpiryMinTokens) return null;
  if (cache?.state !== "warm") return null;

  const cacheExpiry = Number.isFinite(cache.expiresAt) ? cache.expiresAt : null;
  const warmerExpiry = Number.isFinite(warmingUntil) && warmingUntil > now ? warmingUntil : null;
  const effectiveExpiry = Math.max(cacheExpiry ?? 0, warmerExpiry ?? 0);
  if (effectiveExpiry <= now) return null;

  const remaining = effectiveExpiry - now;
  const resolvedTtlMs =
    Number.isFinite(ttlMs) && ttlMs > 0
      ? ttlMs
      : Number.isFinite(cache?.ttlMs) && cache.ttlMs > 0
        ? cache.ttlMs
        : undefined;
  const lead = computePreExpiryLeadMs(resolvedTtlMs, remaining);
  return Math.max(now + 1_000, warmerExpiry ?? 0, effectiveExpiry - lead);
}

// A save-only turn reads the full prefix and refreshes AGY's server-side cache clock,
// so cold-return checks measure from `lastCacheActivityAt` (the completed save reply
// when one ran, otherwise `lastWorkAssistantAt`). Scheduling the next save still anchors
// on `lastWorkAssistantAt` so a save-only turn never re-schedules itself. If a non-save
// wake turn runs after a save, anchor both on that newer work reply and allow saving again.
export function inspectPreExpiryState(branch) {
  let lastAssistantAt = null;
  let lastWorkAssistantAt = null;
  let saveRequested = false;
  let sawPostSaveWork = false;
  let sawWorkTrigger = false;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (isCompactionEntry(entry)) break;
    if (entry.type === "message" && entry.message.role === "user") {
      return {
        lastWorkAssistantAt,
        saveRequested,
        lastCacheActivityAt: lastWorkAssistantAt === null ? null : (lastAssistantAt ?? lastWorkAssistantAt),
      };
    }
    if (entry.type === "custom_message") {
      if (entry.customType === CONTEXT_NOTES_CHECKPOINT_REQUEST_TYPE && entry.details?.saveOnly === true) {
        if (!saveRequested && sawPostSaveWork && lastWorkAssistantAt !== null) {
          return {
            lastWorkAssistantAt,
            saveRequested: false,
            lastCacheActivityAt: lastAssistantAt ?? lastWorkAssistantAt,
          };
        }
        if (saveRequested) {
          return {
            lastWorkAssistantAt,
            saveRequested: true,
            lastCacheActivityAt: lastWorkAssistantAt === null ? null : (lastAssistantAt ?? lastWorkAssistantAt),
          };
        }
        saveRequested = true;
        lastWorkAssistantAt = null;
      } else if (!isInternalCompactionCustomMessage(entry)) {
        sawPostSaveWork = true;
        sawWorkTrigger = true;
      }
    } else if (entry.type === "message" && entry.message.role === "assistant"
        && !["error", "aborted"].includes(entry.message.stopReason)) {
      const ts = assistantTimestamp(entry);
      lastAssistantAt ??= ts;
      lastWorkAssistantAt ??= ts;
    }
  }
  if (sawWorkTrigger && lastWorkAssistantAt !== null) {
    return {
      lastWorkAssistantAt,
      saveRequested,
      lastCacheActivityAt: lastAssistantAt ?? lastWorkAssistantAt,
    };
  }
  return { lastWorkAssistantAt: null, saveRequested: false, lastCacheActivityAt: null };
}

export function buildAutoCompactWrapUpPrompt(reason, { usageTokens, contextWindow, nudgePercent } = {}) {
  const tokensLabel = Number.isFinite(usageTokens) ? `${Math.round(usageTokens / 1000)}k` : "large";
  const header =
    reason === "threshold"
      ? `Context usage (${tokensLabel}${Number.isFinite(contextWindow) && contextWindow > 0 ? ` / ${Math.round(contextWindow / 1000)}k` : ""}) reached the auto-compact threshold (${nudgePercent ?? DEFAULT_AUTO_COMPACT_NUDGE_PERCENT}%).`
      : `This session (${tokensLabel} tokens) is idle and its prompt cache is about to expire.`;
  return [
    header,
    "Before compacting this conversation, write a concise internal handoff summary so nothing important is lost when work resumes:",
    "- Key decisions and constraints settled so far",
    "- Files changed and current workspace state",
    "- Verification results and any open items or next steps",
    "Keep it brief and factual; compaction will run immediately after this summary.",
  ].join("\n");
}

const PRESERVE_WRAPUP_INSTRUCTIONS =
  "Preserve the wrap-up summary from the latest assistant turn verbatim: key decisions, changed files, current state, and next steps.";

export function attachAutoCompact(pi, {
  settingsManager,
  env = process.env,
  now = Date.now,
  isSessionInactive = isThreadSettledOrArchived,
} = {}) {
  let latestCtx = null;
  let preExpiryTimer = null;
  let scheduledAt = null;
  let wrapUpPending = null;
  let compactInFlight = false;
  let agentActive = false;
  let lastWarmingStatus = null;
  let notesCheckpointPending = null;
  let notesCheckpointUserIndex = -1;
  let suppressedByInactive = false;

  const clearPreExpiryTimer = () => {
    if (preExpiryTimer !== null) {
      clearTimeout(preExpiryTimer);
      preExpiryTimer = null;
    }
    scheduledAt = null;
  };

  const readSettings = () => normalizeAutoCompactSettings(settingsManager?.getGlobalSettings?.()?.compaction);
  let observedSettings = readSettings();

  const readBranch = (ctx) => ctx?.sessionManager?.getBranch?.() ?? [];

  const isCompanion = (ctx, branch) =>
    env.RUBATO_PI_ROLE === "companion" || isCompanionSession(branch, ctx?.model);
  const isEnabled = (branch) => sessionAutoCompactEnabled(branch, readSettings().enabled);
  const isInactive = (ctx, branch) => {
    if (isCompanion(ctx, branch)) return false;
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    if (typeof sessionId !== "string" || !sessionId) return false;
    return Boolean(isSessionInactive(sessionId, { env }));
  };
  const reconcileInactive = (ctx, branch = readBranch(ctx)) => {
    if (!ctx || ctx.isIdle?.() === false) return;
    if (preExpiryTimer !== null) {
      if (isInactive(ctx, branch)) {
        clearPreExpiryTimer();
        suppressedByInactive = true;
      }
    } else if (suppressedByInactive && !agentActive && wrapUpPending === null && !compactInFlight && notesCheckpointPending === null) {
      if (!isInactive(ctx, branch)) {
        suppressedByInactive = false;
        schedulePreExpiryIfDue(ctx);
      }
    }
  };

  const readWarmingStatus = (ctx) => {
    if (typeof ctx?.getCacheWarmingStatus === "function") return ctx.getCacheWarmingStatus() ?? null;
    if (typeof ctx?.sessionManager?.[CACHE_WARMING_STATUS_SYMBOL] === "function") {
      return ctx.sessionManager[CACHE_WARMING_STATUS_SYMBOL]() ?? null;
    }
    return lastWarmingStatus;
  };

  const triggerWrapUp = (ctx, reason) => {
    if (wrapUpPending !== null || compactInFlight || notesCheckpointPending !== null) return false;
    const branch = readBranch(ctx);
    if (!isEnabled(branch)) return false;
    const saveOnly = reason === "pre-expiry";
    if (!(saveOnly ? hasActivitySinceLastCompaction(branch) : hasUserInputSinceLastCompaction(branch))) return false;
    if (saveOnly && isInactive(ctx, branch)) {
      clearPreExpiryTimer();
      suppressedByInactive = true;
      return false;
    }
    const cut = {
      ctx, reason: saveOnly ? "pre-expiry-save" : reason,
      mode: saveOnly ? "checkpoint-only" : "cut", handled: false, checkpointTurnStarted: false,
    };
    pi.events?.emit?.(CONTEXT_NOTES_AUTO_CUT_EVENT, cut);
    if (cut.handled) {
      clearPreExpiryTimer();
      compactInFlight = true;
      if (cut.checkpointTurnStarted) {
        notesCheckpointPending = cut.mode;
        notesCheckpointUserIndex = userMessageCount(branch);
      }
      Promise.resolve(cut.promise).then(() => {
        if (cut.checkpointTurnStarted && notesCheckpointPending === null) {
          notesCheckpointPending = cut.mode;
          notesCheckpointUserIndex = userMessageCount(branch);
        }
      }).finally(() => { compactInFlight = false; });
      return true;
    }
    // Without notes, only ordinary native threads can use the eager summary fallback.
    if (isCompanion(ctx, branch) || (saveOnly && isAgyPreExpiryModel(ctx.model))) return false;
    const usage = ctx.getContextUsage?.();
    const settings = readSettings();
    wrapUpPending = reason;
    clearPreExpiryTimer();
    pi.sendMessage(
      {
        customType: AUTO_COMPACT_NUDGE_CUSTOM_TYPE,
        content: buildAutoCompactWrapUpPrompt(reason, {
          usageTokens: usage?.tokens,
          contextWindow: usage?.contextWindow ?? ctx.model?.contextWindow,
          nudgePercent: settings.nudgePercent,
        }),
        display: false,
      },
      { triggerTurn: true },
    );
    return true;
  };

  const preExpiryFireAt = (ctx, currentNow) => {
    const branch = readBranch(ctx);
    if (!isEnabled(branch)) return null;
    if (isCompanion(ctx, branch) && !historyNotesEnabled(env)) return null;
    if (isInactive(ctx, branch)) {
      suppressedByInactive = true;
      return null;
    }
    suppressedByInactive = false;
    const { lastWorkAssistantAt, saveRequested } = inspectPreExpiryState(branch);
    if (lastWorkAssistantAt === null || saveRequested) return null;
    const usageTokens = ctx.getContextUsage?.()?.tokens;
    const settings = readSettings();
    if (isAgyPreExpiryModel(ctx.model)) {
      if (!Number.isFinite(usageTokens) || usageTokens < settings.preExpiryMinTokens) return null;
      if (currentNow >= lastWorkAssistantAt + AGY_CACHE_EXPIRY_MS) return null;
      return Math.max(currentNow + 1_000, lastWorkAssistantAt + AGY_PRE_EXPIRY_SAVE_MS);
    }
    const ttlMs = resolveSlidingCacheTtlMs(ctx.model);
    if (!ttlMs) return null;
    const warming = readWarmingStatus(ctx);
    return computePreExpiryFireAt({
      enabled: true, hasNewInput: true, usageTokens, settings, ttlMs,
      cache: cacheSnapshot(branch, ctx.model, currentNow, warming),
      warmingUntil: activeWarmingUntil(warming), now: currentNow,
    });
  };

  const schedulePreExpiryIfDue = (ctx, notBefore = 0) => {
    clearPreExpiryTimer();
    if (!ctx || agentActive || wrapUpPending !== null || compactInFlight || notesCheckpointPending !== null) return;
    const currentNow = now();
    scheduledAt = preExpiryFireAt(ctx, currentNow);
    if (scheduledAt === null) return;
    scheduledAt = Math.max(scheduledAt, notBefore);
    preExpiryTimer = setTimeout(() => {
      preExpiryTimer = null;
      scheduledAt = null;
      if (!latestCtx || agentActive || latestCtx.isIdle?.() === false) return;
      // A warming refresh, a settings change or a sleeping laptop may have moved the deadline.
      const liveNow = now();
      const due = preExpiryFireAt(latestCtx, liveNow);
      if (due === null) return;
      if (due > liveNow + 1_000) return schedulePreExpiryIfDue(latestCtx);
      if (isCompanion(latestCtx, readBranch(latestCtx)) && companionBusy(env, liveNow)) {
        return schedulePreExpiryIfDue(latestCtx, liveNow + COMPANION_BUSY_RETRY_MS);
      }
      triggerWrapUp(latestCtx, "pre-expiry");
    }, scheduledAt - currentNow);
    preExpiryTimer.unref?.();
  };

  pi.on("before_agent_start", async (event, ctx) => {
    if (!isRollOnReturnTrigger(event)) return;
    clearPreExpiryTimer();
    const branch = readBranch(ctx);
    if (!isEnabled(branch) || compactInFlight || notesCheckpointPending !== null || wrapUpPending !== null) return;
    const { lastWorkAssistantAt, lastCacheActivityAt } = inspectPreExpiryState(branch);
    if (lastWorkAssistantAt === null) return;
    const currentNow = now();
    if (isAgyPreExpiryModel(ctx.model)) {
      if (currentNow - (lastCacheActivityAt ?? lastWorkAssistantAt) < AGY_CACHE_EXPIRY_MS) return;
    } else {
      if (!resolveSlidingCacheTtlMs(ctx.model)) return;
      const warming = readWarmingStatus(ctx);
      if (activeWarmingUntil(warming) > currentNow) return;
      const cache = cacheSnapshot(branch, ctx.model, currentNow, warming);
      if (cache.state !== "cold" && !(cache.expiresAt <= currentNow)) return;
    }
    if (isCompanion(ctx, branch) && (agentActive || companionBusy(env, currentNow))) return;
    // Pi has reserved the run, but the prompt is not yet in the journal. Await the
    // controller's atomic replacement before Pi builds and appends the user message.
    const cut = { ctx, mode: "roll-on-return", handled: false };
    pi.events?.emit?.(CONTEXT_NOTES_AUTO_CUT_EVENT, cut);
    if (!cut.handled) return;
    compactInFlight = true;
    try {
      const result = await cut.promise;
      if (result?.applied && event.messageType === "user") {
        ctx.ui?.notify?.("자리를 비운 사이 작업 내용을 미리 정리해 뒀어요. 이전 대화 캐시가 만료돼 이번 메시지부터 새 문맥 창에서 이어가요.", "info");
      }
    } finally { compactInFlight = false; }
  });

  pi.events?.on?.(CACHE_WARMING_CHANGED_EVENT, (payload) => {
    if (payload && "status" in payload) {
      lastWarmingStatus = payload.status ?? null;
    }
    if (!latestCtx || agentActive || wrapUpPending !== null || compactInFlight || notesCheckpointPending !== null) {
      return;
    }
    if (latestCtx.isIdle?.() === false) return;
    schedulePreExpiryIfDue(latestCtx);
  });

  // Config reload updates the shared SettingsManager. Reconcile only on a change:
  // polling status must not push an imminent timer back on every read.
  const refreshSettings = () => {
    const settings = readSettings();
    if (settings.enabled !== observedSettings.enabled || settings.preExpiryMinTokens !== observedSettings.preExpiryMinTokens) {
      observedSettings = settings;
      if (latestCtx && latestCtx.isIdle?.() !== false) schedulePreExpiryIfDue(latestCtx);
    }
    return settings;
  };

  pi.rpc?.handle?.(AUTO_COMPACT_GET_RPC, () => {
    const settings = refreshSettings();
    const branch = latestCtx ? readBranch(latestCtx) : [];
    if (latestCtx) reconcileInactive(latestCtx, branch);
    return {
      enabled: isEnabled(branch),
      supported: true,
      scheduledAt,
      settings,
    };
  });

  pi.rpc?.handle?.(AUTO_COMPACT_SET_RPC, (data) => {
    const enabled = Boolean(data?.enabled);
    pi.appendEntry?.(SESSION_AUTO_COMPACT_ENTRY, { enabled });
    if (!enabled) {
      clearPreExpiryTimer();
      suppressedByInactive = false;
    } else if (latestCtx) {
      schedulePreExpiryIfDue(latestCtx);
    }
    return {
      enabled,
      supported: true,
      scheduledAt,
      settings: readSettings(),
    };
  });

  pi.rpc?.handle?.(AUTO_COMPACT_PENDING_RPC, () => {
    refreshSettings();
    if (latestCtx) reconcileInactive(latestCtx);
    return {
      active: wrapUpPending !== null || compactInFlight || notesCheckpointPending !== null ? 1 : 0,
      scheduled: preExpiryTimer !== null ? 1 : 0,
    };
  });

  pi.on("session_start", (_event, ctx) => {
    latestCtx = ctx;
    agentActive = false;
    notesCheckpointPending = null;
    notesCheckpointUserIndex = -1;
    lastWarmingStatus = readWarmingStatus(ctx);
    suppressedByInactive = false;
    // What lived only in memory before a restart comes back from the branch: a wrap-up still
    // waiting for its compaction, or else the pre-expiry timer of an idle session.
    wrapUpPending = wrapUpPendingOnBranch(readBranch(ctx)) ? "resumed" : null;
    if (wrapUpPending === null) schedulePreExpiryIfDue(ctx);
  });

  pi.on("session_shutdown", () => {
    clearPreExpiryTimer();
    wrapUpPending = null;
    compactInFlight = false;
    agentActive = false;
    notesCheckpointPending = null;
    notesCheckpointUserIndex = -1;
    lastWarmingStatus = null;
    suppressedByInactive = false;
    latestCtx = null;
  });

  pi.on("session_abort", () => {
    agentActive = false;
    notesCheckpointPending = null;
    notesCheckpointUserIndex = -1;
  });

  pi.on("agent_start", () => {
    // User or another turn started: cancel any pending pre-expiry timer.
    agentActive = true;
    clearPreExpiryTimer();
    suppressedByInactive = false;
  });

  pi.on("agent_settled", async (_event, ctx) => {
    latestCtx = ctx;
    agentActive = false;
    if (compactInFlight) return;

    if (notesCheckpointPending !== null) {
      const prevUserCount = notesCheckpointUserIndex;
      notesCheckpointPending = null;
      notesCheckpointUserIndex = -1;
      const branchAfter = readBranch(ctx);
      const userIntervened = userMessageCount(branchAfter) > prevUserCount;
      if (!userIntervened) return;
    }

    // The summary-mode wrap-up just finished; compact preserving the summary.
    if (wrapUpPending !== null) {
      wrapUpPending = null;
      const branch = readBranch(ctx);
      if (isCompanion(ctx, branch) || !isEnabled(branch) || !hasActivitySinceLastCompaction(branch)) return;
      compactInFlight = true;
      try {
        ctx.compact({
          customInstructions: PRESERVE_WRAPUP_INSTRUCTIONS,
          onComplete: () => {
            compactInFlight = false;
          },
          onError: () => {
            compactInFlight = false;
          },
        });
      } catch {
        compactInFlight = false;
      }
      return;
    }

    const branch = readBranch(ctx);
    const enabled = isEnabled(branch);
    if (!enabled) return;
    const hasNewInput = hasUserInputSinceLastCompaction(branch);
    if (!hasNewInput && !hasActivitySinceLastCompaction(branch)) return;

    const usage = ctx.getContextUsage?.();
    const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow;
    const settings = readSettings();
    if (
      hasNewInput &&
      !isCompanion(ctx, branch) &&
      !hasBuiltInWindowTrigger(ctx.model, env) &&
      shouldTriggerThresholdNudge({
        enabled,
        usageTokens: usage?.tokens,
        contextWindow,
        settings,
        hasNewInput,
      })
    ) {
      triggerWrapUp(ctx, "threshold");
      return;
    }

    schedulePreExpiryIfDue(ctx);
  });
}
