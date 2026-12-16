// Per-session opt-in auto-compaction:
// 1. Near threshold (default 75% of context window): after a turn settles, nudge the model to
//    wrap up key decisions, changed files, current state and next steps, then compact.
// 2. Before prompt cache expires (default >= 250k tokens): schedule the same wrap-up + compact
//    shortly before the cache expires (5m before, or 25% of shorter TTLs) while idle.
// Never re-compacts when no new user input arrived since the last compaction.
import { cacheSnapshot } from "./statusline.mjs";

export const SESSION_AUTO_COMPACT_ENTRY = "rubato.auto-compact";
export const AUTO_COMPACT_NUDGE_CUSTOM_TYPE = "rubato.auto-compact.nudge";
export const AUTO_COMPACT_GET_RPC = "rubato.auto-compact.get";
export const AUTO_COMPACT_SET_RPC = "rubato.auto-compact.set";
export const AUTO_COMPACT_PENDING_RPC = "rubato.auto-compact.pending";
export const CONTEXT_NOTES_AUTO_CUT_EVENT = "rubato.context-notes.auto-cut";

export const DEFAULT_AUTO_COMPACT_NUDGE_PERCENT = 75;
export const MIN_AUTO_COMPACT_NUDGE_PERCENT = 40;
export const MAX_AUTO_COMPACT_NUDGE_PERCENT = 90;

export const DEFAULT_PRE_EXPIRY_MIN_TOKENS = 250_000;
export const MIN_PRE_EXPIRY_MIN_TOKENS = 50_000;
export const MAX_PRE_EXPIRY_MIN_TOKENS = 1_000_000;

export const PRE_EXPIRY_LEAD_MS = 5 * 60_000;
const MIN_PRE_EXPIRY_LEAD_MS = 30_000;
const COMPANION_SESSION_ENTRY = "rubato.companion";

function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function normalizeAutoCompactSettings(rawCompaction = {}) {
  const raw = rawCompaction && typeof rawCompaction === "object" ? rawCompaction : {};
  return {
    nudgePercent: clampInt(
      raw.autoNudgePercent,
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

/** Latest per-session opt-in flag stored on the branch (defaults to false). */
export function sessionAutoCompactEnabled(entries) {
  if (!Array.isArray(entries)) return false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type === "custom" && entry.customType === SESSION_AUTO_COMPACT_ENTRY) {
      return entry.data?.enabled === true;
    }
  }
  return false;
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
 * True when at least one user-authored message occurred after the latest compaction
 * (or at all if the branch has never been compacted). Prevents re-compacting an idle
 * session that already compacted with no new activity.
 */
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

/**
 * Computes the epoch ms at which a pre-expiry wrap-up should fire, or null if none is due.
 * Respects an active cache warmer by waiting until the effective expiry after the warmer stops.
 */
export function computePreExpiryFireAt({
  enabled,
  companion = false,
  usageTokens,
  settings,
  hasNewInput,
  cache,
  warmingUntil,
  now = Date.now(),
}) {
  if (!enabled || companion || !hasNewInput) return null;
  if (warmingUntil === Number.POSITIVE_INFINITY) return null;
  const normalized = normalizeAutoCompactSettings(settings);
  if (!Number.isFinite(usageTokens) || usageTokens < normalized.preExpiryMinTokens) return null;

  const cacheExpiry = cache?.state === "warm" && Number.isFinite(cache.expiresAt) ? cache.expiresAt : null;
  const warmerExpiry = Number.isFinite(warmingUntil) && warmingUntil > now ? warmingUntil : null;
  const effectiveExpiry = Math.max(cacheExpiry ?? 0, warmerExpiry ?? 0);
  if (effectiveExpiry <= now) return null;

  const remaining = effectiveExpiry - now;
  const ttlBasis = Number.isFinite(cache?.ttlMs) && cache.ttlMs > 0 ? cache.ttlMs : remaining;
  const lead = Math.min(PRE_EXPIRY_LEAD_MS, Math.max(MIN_PRE_EXPIRY_LEAD_MS, Math.floor(ttlBasis * 0.25)));
  return Math.max(now + 1_000, effectiveExpiry - lead);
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

/**
 * Attaches per-session opt-in auto-compaction (threshold nudge + pre-expiry wrap-up & compact)
 * to the compaction extension.
 */
export function attachAutoCompact(pi, { settingsManager, now = Date.now } = {}) {
  let latestCtx = null;
  let preExpiryTimer = null;
  let scheduledAt = null;
  let wrapUpPending = null;
  let compactInFlight = false;

  const clearPreExpiryTimer = () => {
    if (preExpiryTimer !== null) {
      clearTimeout(preExpiryTimer);
      preExpiryTimer = null;
    }
    scheduledAt = null;
  };

  const readSettings = () => {
    const raw =
      settingsManager?.getGlobalSettings?.()?.compaction ??
      settingsManager?.getProjectSettings?.()?.compaction ??
      {};
    return normalizeAutoCompactSettings(raw);
  };

  const readBranch = (ctx) => ctx?.sessionManager?.getBranch?.() ?? [];

  const isEnabled = (ctx) => sessionAutoCompactEnabled(readBranch(ctx));

  const triggerWrapUp = (ctx, reason) => {
    if (wrapUpPending !== null || compactInFlight) return false;
    const branch = readBranch(ctx);
    if (!sessionAutoCompactEnabled(branch) || isCompanionBranch(branch)) return false;
    if (!hasUserInputSinceLastCompaction(branch)) return false;
    const cut = { ctx, reason, handled: false, promise: undefined };
    pi.events?.emit?.(CONTEXT_NOTES_AUTO_CUT_EVENT, cut);
    if (cut.handled) {
      clearPreExpiryTimer();
      compactInFlight = true;
      Promise.resolve(cut.promise).finally(() => {
        compactInFlight = false;
      });
      return true;
    }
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

  const schedulePreExpiryIfDue = (ctx) => {
    clearPreExpiryTimer();
    if (!ctx || wrapUpPending !== null || compactInFlight) return;
    const branch = readBranch(ctx);
    const enabled = sessionAutoCompactEnabled(branch);
    const companion = isCompanionBranch(branch);
    const hasNewInput = hasUserInputSinceLastCompaction(branch);
    const usage = ctx.getContextUsage?.();
    const usageTokens = usage?.tokens ?? null;
    const currentNow = now();
    const cache = ctx.model ? cacheSnapshot(branch, ctx.model, currentNow) : undefined;
    const fireAt = computePreExpiryFireAt({
      enabled,
      companion,
      usageTokens,
      settings: readSettings(),
      hasNewInput,
      cache,
      warmingUntil: undefined,
      now: currentNow,
    });
    if (fireAt === null) return;
    scheduledAt = fireAt;
    const delay = Math.max(1_000, fireAt - currentNow);
    preExpiryTimer = setTimeout(() => {
      preExpiryTimer = null;
      scheduledAt = null;
      if (!latestCtx) return;
      const liveBranch = readBranch(latestCtx);
      const liveCache = latestCtx.model ? cacheSnapshot(liveBranch, latestCtx.model, now()) : undefined;
      // Do not run if the cache already went cold before the timer fired.
      if (liveCache?.state !== "warm" || (Number.isFinite(liveCache.expiresAt) && liveCache.expiresAt <= now())) {
        return;
      }
      triggerWrapUp(latestCtx, "pre-expiry");
    }, delay);
    preExpiryTimer.unref?.();
  };

  pi.rpc?.handle?.(AUTO_COMPACT_GET_RPC, () => {
    const branch = latestCtx ? readBranch(latestCtx) : [];
    const companion = isCompanionBranch(branch);
    return {
      enabled: companion ? false : (latestCtx ? isEnabled(latestCtx) : false),
      supported: !companion,
      scheduledAt,
      settings: readSettings(),
    };
  });

  pi.rpc?.handle?.(AUTO_COMPACT_SET_RPC, (data) => {
    const branch = latestCtx ? readBranch(latestCtx) : [];
    if (isCompanionBranch(branch)) {
      clearPreExpiryTimer();
      return {
        enabled: false,
        supported: false,
        scheduledAt: null,
        settings: readSettings(),
      };
    }
    const enabled = Boolean(data?.enabled);
    pi.appendEntry?.(SESSION_AUTO_COMPACT_ENTRY, { enabled });
    if (!enabled) {
      clearPreExpiryTimer();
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

  pi.rpc?.handle?.(AUTO_COMPACT_PENDING_RPC, () => ({
    active: preExpiryTimer !== null || wrapUpPending !== null || compactInFlight ? 1 : 0,
  }));

  pi.on("session_start", (_event, ctx) => {
    latestCtx = ctx;
    // What lived only in memory before a restart comes back from the branch: a wrap-up still
    // waiting for its compaction, or else the pre-expiry timer of an idle session.
    wrapUpPending = wrapUpPendingOnBranch(readBranch(ctx)) ? "resumed" : null;
    if (wrapUpPending === null) schedulePreExpiryIfDue(ctx);
  });

  pi.on("session_shutdown", () => {
    clearPreExpiryTimer();
    wrapUpPending = null;
    compactInFlight = false;
    latestCtx = null;
  });

  pi.on("agent_start", () => {
    // User or another turn started: cancel any pending pre-expiry timer.
    clearPreExpiryTimer();
  });

  pi.on("agent_settled", async (_event, ctx) => {
    latestCtx = ctx;
    if (compactInFlight) return;

    // Step 2: the wrap-up turn just finished; run compaction preserving the summary.
    if (wrapUpPending !== null) {
      wrapUpPending = null;
      const branch = readBranch(ctx);
      if (!hasUserInputSinceLastCompaction(branch)) return;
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
    const enabled = sessionAutoCompactEnabled(branch);
    if (!enabled || isCompanionBranch(branch)) return;
    const hasNewInput = hasUserInputSinceLastCompaction(branch);
    if (!hasNewInput) return;

    const usage = ctx.getContextUsage?.();
    const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow;
    const settings = readSettings();
    if (
      shouldTriggerThresholdNudge({
        enabled,
        companion: false,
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
