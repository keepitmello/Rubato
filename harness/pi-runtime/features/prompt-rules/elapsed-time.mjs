// Cache-safe runtime time signals for Rubato native Pi sessions:
// 1. Per-turn local timestamp (time only, e.g. `YYYY-MM-DD HH:MM`, no "N hours elapsed" gap prose)
//    on every real user turn across all companions and all regular sessions.
// 2. Work elapsed-time stopwatch for coordinated team/subagent runs and long-running regular work
//    sessions past threshold, explicitly disabled on companion sessions.
//
// Design invariants (Anthropic harness-audit.md & cost-optimization.md §2.6):
// - Never mutates the pinned leading system prompt or edits earlier turns mid-session.
// - Projection is purely causal and deterministic from immutable message timestamps + append-only
//   clock anchors, so every earlier turn projects byte-for-byte identically on all subsequent
//   requests (preserving Anthropic prompt caches and Claude 5.2/5.5 thinking block binding).
// - Avoids duplicating local time if a user turn already carries host local-time metadata
//   (such as official AGY CLI's `<ADDITIONAL_METADATA>The current local time is: ...`).
import { readFileSync } from "node:fs";
import path from "node:path";

export const ELAPSED_TIME_FACTORY_NAME = "rubato-elapsed-time";
export const ELAPSED_CLOCK_ENTRY_TYPE = "rubato.elapsed-clock";
export const RUN_STARTED_AT_ENV = "RUBATO_RUN_STARTED_AT";
export const ELAPSED_THRESHOLD_ENV = "RUBATO_ELAPSED_TIME_THRESHOLD_SECONDS";
export const DEFAULT_LONG_RUN_THRESHOLD_MS = 180_000;
export const DEFAULT_IDLE_RESET_MS = 900_000;
export const LOCAL_TIME_PREFIX = "Current local time:";
export const COORDINATED_SPAWN_TOOLS = Object.freeze([
  "Agent",
  "team_create",
  "team_add_member",
  "team_replace_member",
]);

const COORDINATED_SPAWN_SET = new Set(COORDINATED_SPAWN_TOOLS);
const ACTIVE_RUNS_KEY = Symbol.for("rubato.elapsedTime.activeRuns");
const SYSTEM_ANCHOR = "<system>";
const SESSION_MESSAGE_TYPE = "rubato-session-message";
const CONTEXT_NOTES_REMINDER_TAG = /^<(context_notes_nudge|context_window_reminder|context_request_bytes_reminder)>[\s\S]*<\/\1>$/;
const CONTEXT_WINDOW_BOOTSTRAP_PREFIX = "<rubato_context_window_v1>\n";
const EXISTING_LOCAL_TIME_RE = /(?:<ADDITIONAL_METADATA>[\s\S]*?current local time is:|<rubato_time>|\bCurrent local time:\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/i;

function activeRunsMap() {
  let map = globalThis[ACTIVE_RUNS_KEY];
  if (!(map instanceof Map)) {
    map = new Map();
    globalThis[ACTIVE_RUNS_KEY] = map;
  }
  return map;
}

export function recordActiveRunStart(keys, startedAt) {
  if (!Number.isFinite(startedAt) || startedAt <= 0) return;
  const map = activeRunsMap();
  const list = Array.isArray(keys) ? keys : [keys];
  for (const key of list) {
    if (typeof key === "string" && key.length > 0) map.set(key, Math.floor(startedAt));
  }
}

export function readActiveRunStart(keys) {
  const map = activeRunsMap();
  const list = Array.isArray(keys) ? keys : [keys];
  for (const key of list) {
    if (typeof key === "string" && key.length > 0 && map.has(key)) {
      return map.get(key);
    }
  }
  return undefined;
}

export function clearActiveRunStart(keys) {
  const map = activeRunsMap();
  const list = Array.isArray(keys) ? keys : [keys];
  for (const key of list) {
    if (typeof key === "string" && key.length > 0) map.delete(key);
  }
}

export function parseEpochMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value === "string" && /^\d{10,16}$/.test(value.trim())) {
    const num = Number(value.trim());
    if (Number.isFinite(num) && num > 0) return Math.floor(num);
  }
  return undefined;
}

export function resolveThresholdMs(env = process.env, explicitThresholdMs) {
  if (typeof explicitThresholdMs === "number" && Number.isFinite(explicitThresholdMs) && explicitThresholdMs >= 0) {
    return explicitThresholdMs;
  }
  const raw = env?.[ELAPSED_THRESHOLD_ENV];
  if (typeof raw === "string" && raw.trim() !== "") {
    const secs = Number(raw.trim());
    if (Number.isFinite(secs) && secs >= 0) return Math.floor(secs * 1000);
  }
  return DEFAULT_LONG_RUN_THRESHOLD_MS;
}

export function isCompanionEnv(env = process.env) {
  if (!env || typeof env !== "object") return false;
  return String(env.RUBATO_PI_ROLE ?? "").trim().toLowerCase() === "companion";
}

export function isCoordinatedChildEnv(env = process.env) {
  if (!env || typeof env !== "object") return false;
  if (isCompanionEnv(env)) return false;
  if (env.RUBATO_TASK_MEMBER || env.SENPI_TASK_MEMBER) return true;
  if (env.PI_CODING_AGENT_SESSION_DIR || env.SENPI_CODING_AGENT_SESSION_DIR) return true;
  const role = String(env.RUBATO_PI_ROLE ?? "").trim().toLowerCase();
  return role === "agent" || role === "owner" || role === "verifier";
}

/**
 * Fallback shared run start time for a team member when RUBATO_RUN_STARTED_AT was not passed in env
 * (for example, an AGY ACP lead spawning a native Pi teammate or a respawned resident member).
 */
export function resolveTeamRunStartedAt(env = process.env) {
  try {
    const memberId = env?.RUBATO_TASK_MEMBER || env?.SENPI_TASK_MEMBER;
    const rawConfig = env?.RUBATO_TASK_TEAM_CONFIG || env?.SENPI_TASK_TEAM_CONFIG;
    if (typeof memberId !== "string" || !memberId.includes("::") || typeof rawConfig !== "string" || !rawConfig.trim()) {
      return undefined;
    }
    const teamRunId = memberId.split("::")[0]?.trim();
    if (!teamRunId || teamRunId.includes("/") || teamRunId.includes("\\") || teamRunId.includes("..")) return undefined;
    const cfg = JSON.parse(rawConfig);
    const baseDir = typeof cfg?.base_dir === "string" && cfg.base_dir.trim()
      ? cfg.base_dir.trim()
      : (typeof cfg?.stateDir === "string" && cfg.stateDir.trim() ? path.join(cfg.stateDir.trim(), "teams") : null);
    if (!baseDir) return undefined;
    const stateFile = path.join(baseDir, "runtime", teamRunId, "state.json");
    const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
    return parseEpochMs(parsed?.createdAt ?? parsed?.created_at);
  } catch {
    return undefined;
  }
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Format an immutable message timestamp as a concise local wall-clock timestamp (`YYYY-MM-DD HH:MM`),
 * with no relative gap prose. Accepts an optional `utcOffsetMinutes` (east of UTC, e.g. 540 for KST)
 * for deterministic timezone-independent testing; defaults to the host's local timezone.
 */
export function formatLocalTimestamp(timestampMs, { utcOffsetMinutes } = {}) {
  const ts = parseEpochMs(timestampMs);
  if (ts === undefined) return undefined;
  if (typeof utcOffsetMinutes === "number" && Number.isFinite(utcOffsetMinutes)) {
    const shifted = new Date(ts + utcOffsetMinutes * 60_000);
    return `${LOCAL_TIME_PREFIX} ${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())} ${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`;
  }
  const d = new Date(ts);
  return `${LOCAL_TIME_PREFIX} ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatElapsedTime(elapsedSeconds) {
  const secs = Math.max(0, Math.floor(Number(elapsedSeconds) || 0));
  if (secs < 60) return `Elapsed time: ${secs}s since run start.`;
  const hours = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const rem = secs % 60;
  const parts = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (rem > 0) parts.push(`${rem}s`);
  return `Elapsed time: ${secs}s (${parts.join(" ")}) since run start.`;
}

export function messageTextOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n");
  }
  return "";
}

function singleTextContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content) && content.length === 1 && content[0]?.type === "text" && typeof content[0].text === "string") {
    return content[0].text;
  }
  return null;
}

function isSyntheticUserMessage(message) {
  if (message?.role !== "user") return false;
  const text = singleTextContent(message.content);
  if (text === null) return false;
  const trimmed = text.trim();
  if (trimmed === SYSTEM_ANCHOR) return true;
  if (message.timestamp === 0 && CONTEXT_NOTES_REMINDER_TAG.test(trimmed)) return true;
  if (text.startsWith(CONTEXT_WINDOW_BOOTSTRAP_PREFIX)) return true;
  return false;
}

function isCompanionChannelUserMessage(message) {
  return message?.role === "custom" &&
    message.customType === SESSION_MESSAGE_TYPE &&
    message.details?.kind === "channel" &&
    message.details?.from?.isUser === true;
}

export function isRealUserMessage(message) {
  return (message?.role === "user" && !isSyntheticUserMessage(message)) || isCompanionChannelUserMessage(message);
}

function validTimestamp(message) {
  const ts = message?.timestamp;
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0 ? ts : undefined;
}

function hasExistingLocalTime(message) {
  return EXISTING_LOCAL_TIME_RE.test(messageTextOf(message?.content));
}

function appendSignalToUserMessage(message, lines, { tag }) {
  const payload = lines.join("\n");
  const wrapped = `<${tag}>${payload}</${tag}>`;
  if (typeof message.content === "string") {
    if (message.content.includes(wrapped)) return message;
    return { ...message, content: `${message.content}\n\n${wrapped}` };
  }
  if (Array.isArray(message.content)) {
    if (message.content.some((part) => part?.type === "text" && typeof part.text === "string" && part.text.includes(`<${tag}>`))) {
      return message;
    }
    return { ...message, content: [...message.content, { type: "text", text: `\n\n${wrapped}` }] };
  }
  return message;
}

function normalizeAnchors(anchors) {
  if (!Array.isArray(anchors) || anchors.length === 0) return [];
  return anchors
    .filter((entry) => entry && Number.isFinite(entry.runStartedAt) && entry.runStartedAt > 0 && Number.isFinite(entry.activatedAt))
    .map((entry) => ({
      runStartedAt: Math.floor(entry.runStartedAt),
      activatedAt: Math.floor(entry.activatedAt),
      mode: entry.mode === "coordinated" ? "coordinated" : "long",
    }))
    .sort((a, b) => a.activatedAt - b.activatedAt);
}

/**
 * Pure, causal, cache-safe time projection over a full `context_with_system` transcript.
 *
 * - Leading system message (`messages[0]`) is never touched.
 * - Per-turn local timestamp (`includeLocalTime`, default true): emits `Current local time: YYYY-MM-DD HH:MM`
 *   on every real user turn (and companion messenger user turn) unless already present in the message.
 * - Work elapsed-time stopwatch (`enableStopwatch`, default true; explicitly false on companions):
 *   emits `Elapsed time: ... since run start.` immediately for coordinated runs and past `thresholdMs`
 *   for long-running work sessions.
 * - For models with `native === true` (`supportsMidConvoSystemMessages`), emits one mid-conversation
 *   `role: "system"` event message (`rubatoEvent: true`) right after each qualifying boundary.
 * - For models without mid-conversation system messages (`native === false`), appends a tagged
 *   text block to qualifying user messages only (never mutating tool results or creating consecutive
 *   user turns).
 * - Output at index `i` depends strictly on `messages[0..i]` and anchors with `activatedAt <= ts`,
 *   so appending future turns never mutates any prior byte in the prefix.
 */
export function projectElapsedTime(
  messages,
  {
    native = false,
    coordinated = false,
    companion = false,
    includeLocalTime = true,
    enableStopwatch = !companion,
    utcOffsetMinutes,
    runStartedAt,
    anchors = [],
    thresholdMs = DEFAULT_LONG_RUN_THRESHOLD_MS,
    idleResetMs = DEFAULT_IDLE_RESET_MS,
  } = {},
) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const stopwatchActive = Boolean(enableStopwatch) && !companion;
  const sortedAnchors = stopwatchActive ? normalizeAnchors(anchors) : [];
  const childStart = stopwatchActive && coordinated ? parseEpochMs(runStartedAt) : undefined;

  let episodeStart = null;
  let lastActivityAt = null;
  let changed = false;
  const projected = [];

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    const ts = validTimestamp(message);

    // Track episode activity on real user / companion-channel user / toolResult / assistant messages.
    const isRealUser = isRealUserMessage(message);
    const isToolResult = message?.role === "toolResult";
    const isAssistant = message?.role === "assistant";
    if (ts !== undefined && (isRealUser || isToolResult || isAssistant)) {
      if (!coordinated && lastActivityAt !== null && ts - lastActivityAt >= idleResetMs) {
        episodeStart = ts;
      } else if (episodeStart === null) {
        episodeStart = ts;
      }
      lastActivityAt = ts;
    }

    const nextIsSameUserGroup = messages[i + 1]?.role === "user" && !isSyntheticUserMessage(messages[i + 1]);
    const isUserBoundary = isRealUser && ts !== undefined && !nextIsSameUserGroup;
    const isToolBoundary = stopwatchActive && native && isToolResult && ts !== undefined && messages[i + 1]?.role !== "toolResult";

    if (!isUserBoundary && !isToolBoundary) {
      projected.push(message);
      continue;
    }

    // Already projected on this boundary (idempotency guard).
    if (native && messages[i + 1]?.role === "system" && messages[i + 1]?.rubatoElapsedClock === true) {
      projected.push(message);
      continue;
    }

    const lines = [];
    let hasElapsed = false;

    // 1. Per-turn local timestamp (real user turns only, time only, no gap prose).
    if (includeLocalTime && isUserBoundary && !hasExistingLocalTime(message)) {
      const localLine = formatLocalTimestamp(ts, { utcOffsetMinutes });
      if (localLine) lines.push(localLine);
    }

    // 2. Work elapsed-time stopwatch (work sessions only; disabled on companions).
    if (stopwatchActive) {
      let effectiveStart;
      let effectiveThreshold = thresholdMs;
      if (coordinated) {
        effectiveStart = childStart ?? sortedAnchors[0]?.runStartedAt ?? episodeStart ?? ts;
        effectiveThreshold = 0;
      } else {
        let activeCoordinated = null;
        for (let a = sortedAnchors.length - 1; a >= 0; a -= 1) {
          const candidate = sortedAnchors[a];
          if (candidate.mode !== "coordinated") continue;
          if (candidate.activatedAt <= ts) {
            if (episodeStart === null || candidate.activatedAt >= episodeStart) {
              activeCoordinated = candidate;
            }
            break;
          }
        }
        if (activeCoordinated) {
          effectiveStart = activeCoordinated.runStartedAt;
          effectiveThreshold = 0;
        } else {
          effectiveStart = episodeStart ?? ts;
          effectiveThreshold = thresholdMs;
        }
      }

      const elapsedMs = Math.max(0, ts - effectiveStart);
      if (elapsedMs >= effectiveThreshold) {
        lines.push(formatElapsedTime(Math.floor(elapsedMs / 1000)));
        hasElapsed = true;
      }
    }

    if (lines.length === 0) {
      projected.push(message);
      continue;
    }

    if (native) {
      projected.push(message);
      projected.push({
        role: "system",
        content: [{ type: "text", text: lines.join("\n") }],
        rubatoEvent: true,
        rubatoElapsedClock: true,
        timestamp: ts,
      });
      changed = true;
    } else {
      const tag = hasElapsed && lines.length === 1 ? "rubato_elapsed" : "rubato_time";
      const updated = appendSignalToUserMessage(message, lines, { tag });
      if (updated !== message) changed = true;
      projected.push(updated);
    }
  }

  return changed ? projected : messages;
}

function readRecordedAnchors(ctx) {
  let branch;
  try { branch = ctx?.sessionManager?.getBranch?.(); } catch { return []; }
  if (!Array.isArray(branch)) return [];
  const anchors = [];
  for (const entry of branch) {
    if (entry?.type !== "custom" || entry.customType !== ELAPSED_CLOCK_ENTRY_TYPE) continue;
    const data = entry.data;
    if (data && Number.isFinite(data.runStartedAt) && Number.isFinite(data.activatedAt)) {
      anchors.push({
        runStartedAt: Math.floor(data.runStartedAt),
        activatedAt: Math.floor(data.activatedAt),
        mode: data.mode === "coordinated" ? "coordinated" : "long",
      });
    }
  }
  return anchors;
}

function sessionIdOf(ctx) {
  try {
    const id = ctx?.sessionManager?.getSessionId?.();
    return typeof id === "string" && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

function firstMessageTimestamp(messages) {
  for (const message of messages ?? []) {
    if (message?.role === "system") continue;
    const ts = validTimestamp(message);
    if (ts !== undefined) return ts;
  }
  return undefined;
}

function lastMessageTimestamp(messages) {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role === "system") continue;
    const ts = validTimestamp(message);
    if (ts !== undefined) return ts;
  }
  return undefined;
}

export function createElapsedTimeExtension({
  env = process.env,
  now = Date.now,
  thresholdMs,
  idleResetMs = DEFAULT_IDLE_RESET_MS,
  includeLocalTime = true,
  utcOffsetMinutes,
} = {}) {
  return (pi) => {
    if (typeof pi?.on !== "function") return;
    const resolvedThresholdMs = resolveThresholdMs(env, thresholdMs);
    const companion = isCompanionEnv(env);
    const coordinatedChild = !companion && isCoordinatedChildEnv(env);
    const memoryAnchors = new Map();
    const lastObservedTs = new Map();

    const sessionKeyOf = (ctx) => sessionIdOf(ctx) ?? "__default__";

    const getAnchors = (ctx) => {
      const id = sessionKeyOf(ctx);
      const recorded = readRecordedAnchors(ctx);
      if (recorded.length > 0) {
        memoryAnchors.set(id, recorded);
        return recorded;
      }
      return memoryAnchors.get(id) ?? [];
    };

    const appendAnchor = (ctx, anchor) => {
      const id = sessionKeyOf(ctx);
      const existing = getAnchors(ctx);
      const next = [...existing, anchor];
      memoryAnchors.set(id, next);
      try { pi.appendEntry?.(ELAPSED_CLOCK_ENTRY_TYPE, anchor); } catch { /* ignore in-memory stub */ }
      return next;
    };

    const propagateKeysFor = (ctx) => {
      const keys = [];
      const id = sessionIdOf(ctx);
      if (id) keys.push(`session:${id}`);
      if (typeof ctx?.cwd === "string" && ctx.cwd) keys.push(`cwd:${ctx.cwd}`);
      return keys;
    };

    pi.on("session_shutdown", (_event, ctx) => {
      clearActiveRunStart(propagateKeysFor(ctx));
    });

    // When a work session (lead or teammate, never a companion) spawns subagents or a team,
    // anchor a shared run start timestamp once for the active episode and propagate it to children.
    pi.on("tool_call", (event, ctx) => {
      if (companion) return;
      if (!COORDINATED_SPAWN_SET.has(event?.toolName)) return;
      const id = sessionKeyOf(ctx);
      const anchors = getAnchors(ctx);
      const currentNow = now();
      const prevTs = lastObservedTs.get(id);
      const latest = anchors.at(-1);
      const reuseAnchor = latest && latest.mode === "coordinated" &&
        (coordinatedChild || currentNow - latest.activatedAt < idleResetMs);
      let runStartedAt;
      if (reuseAnchor) {
        runStartedAt = latest.runStartedAt;
      } else {
        runStartedAt = coordinatedChild
          ? (parseEpochMs(env?.[RUN_STARTED_AT_ENV]) ?? resolveTeamRunStartedAt(env) ?? currentNow)
          : currentNow;
        const activatedAt = prevTs !== undefined ? Math.max(currentNow, prevTs + 1) : currentNow;
        appendAnchor(ctx, { runStartedAt, activatedAt, mode: "coordinated" });
      }
      if (env && typeof env === "object") {
        env[RUN_STARTED_AT_ENV] = String(runStartedAt);
      }
      recordActiveRunStart(propagateKeysFor(ctx), runStartedAt);
    });

    pi.on("context_with_system", (event, ctx) => {
      const messages = event?.messages;
      if (!Array.isArray(messages) || messages.length === 0) return undefined;
      const id = sessionKeyOf(ctx);
      const latestTs = lastMessageTimestamp(messages);
      if (latestTs !== undefined) lastObservedTs.set(id, latestTs);

      let anchors = companion ? [] : getAnchors(ctx);
      let childStart;
      if (coordinatedChild) {
        const pinned = anchors.find((a) => a.mode === "coordinated");
        if (pinned) {
          childStart = pinned.runStartedAt;
        } else {
          childStart = parseEpochMs(env?.[RUN_STARTED_AT_ENV])
            ?? readActiveRunStart(propagateKeysFor(ctx))
            ?? resolveTeamRunStartedAt(env)
            ?? firstMessageTimestamp(messages)
            ?? now();
          anchors = appendAnchor(ctx, { runStartedAt: childStart, activatedAt: 0, mode: "coordinated" });
        }
      }

      const native = ctx?.model?.compat?.supportsMidConvoSystemMessages === true;
      const projected = projectElapsedTime(messages, {
        native,
        coordinated: coordinatedChild,
        companion,
        includeLocalTime,
        enableStopwatch: !companion,
        utcOffsetMinutes,
        runStartedAt: childStart,
        anchors,
        thresholdMs: resolvedThresholdMs,
        idleResetMs,
      });
      return projected === messages ? undefined : { messages: projected };
    });
  };
}

export function createElapsedTimeExtensionFactories(options = {}) {
  return [{
    name: ELAPSED_TIME_FACTORY_NAME,
    factory: createElapsedTimeExtension(options),
  }];
}

export default createElapsedTimeExtensionFactories;
