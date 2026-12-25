// Mechanical 1-shot handoff-return gate for agent-to-agent boundaries:
// - Companion-assigned leads (created or messaged by a companion, never ordinary user-facing leads)
// - Agent subagents (`RUBATO_PI_ROLE === "agent"` or coordinated child env)
// - Team members (`RUBATO_PI_ROLE === "teammate"` / `"owner"` / `"verifier"` or `RUBATO_TASK_MEMBER`)
//
// On the 1st over-limit final return of a handoff turn, bounces back once inside the same run
// (via `agent_end` -> hidden `followUp` before `agent_settled`), so parent runners and
// `companion-follow.mjs` do not deliver the rejected draft prematurely. The 2nd attempt always
// passes through automatically.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isCompanionEnv, isCoordinatedChildEnv, isRealUserMessage, messageTextOf } from "./elapsed-time.mjs";

export const HANDOFF_RETURN_FACTORY_NAME = "rubato-handoff-return";
export const HANDOFF_RETURN_MESSAGE_TYPE = "rubato-handoff-return-gate";
export const HANDOFF_RETURN_BOUNCE_ENTRY_TYPE = "rubato.handoff-return-bounce";
export const HANDOFF_RETURN_HOLD_QUERY_EVENT = "rubato.handoff-return.query-hold";
export const WAKE_SOURCE_STATE_EVENT = "wake_source_state";
export const HANDOFF_RETURN_MAX_CHARS = 1200;
export const HANDOFF_RETURN_MAX_LINES = 18;

const SESSION_MESSAGE_TYPE = "rubato-session-message";
const COMPANION_HANDOFF_KINDS = new Set(["create", "message"]);
const TERMINAL_STOP_REASONS = new Set(["stop", "end_turn"]);
const TEAMMATE_ROLES = new Set(["teammate", "owner", "verifier"]);
const OPEN_BOARD_TASK_STATUSES = new Set(["pending", "claimed", "in_progress"]);
const USER_DECIDES_PATTERN = /\[user decides\]/i;

export function isHandoffChildEnv(env = process.env) {
  if (!env || typeof env !== "object") return false;
  if (isCompanionEnv(env)) return false;
  if (isCoordinatedChildEnv(env)) return true;
  const role = String(env.RUBATO_PI_ROLE ?? "").trim().toLowerCase();
  return role === "teammate";
}

export function isTeammateEnv(env = process.env) {
  if (!env || typeof env !== "object") return false;
  if (isCompanionEnv(env)) return false;
  if (String(env.RUBATO_TASK_MEMBER ?? "").trim() || String(env.SENPI_TASK_MEMBER ?? "").trim()) return true;
  const role = String(env.RUBATO_PI_ROLE ?? "").trim().toLowerCase();
  return TEAMMATE_ROLES.has(role);
}

function canonicalToolName(name) {
  if (typeof name !== "string") return "";
  const trimmed = name.trim();
  if (trimmed === "session_send" || trimmed === "team_send") return trimmed;
  const match = trimmed.match(/(?:^|__|_)(session_send|team_send)$/);
  return match ? match[1] : trimmed;
}

export function hasExplicitUserDecisionTag(text) {
  return typeof text === "string" && USER_DECIDES_PATTERN.test(text);
}

function collectToolResultsById(messages) {
  const results = new Map();
  for (const raw of messages) {
    const msg = unwrapMessage(raw);
    if (msg?.role === "toolResult" && typeof msg.toolCallId === "string" && msg.toolCallId) {
      results.set(msg.toolCallId, msg);
    }
  }
  return results;
}

function isCompanionTarget(target, companionFrom) {
  if (typeof target !== "string") return false;
  const normalized = target.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === "companion" || normalized.startsWith("companion:")) return true;
  if (companionFrom && typeof companionFrom === "object") {
    for (const candidate of [companionFrom.sessionId, companionFrom.companionId, companionFrom.title]) {
      if (typeof candidate === "string" && candidate.trim().toLowerCase() === normalized) return true;
    }
  }
  return false;
}

export function sentSessionMessageToCompanionInTurn(messages = [], companionFrom = null) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const resultsById = collectToolResultsById(messages);
  for (const raw of messages) {
    const msg = unwrapMessage(raw);
    if (
      msg?.role === "toolResult" &&
      canonicalToolName(msg.toolName) === "session_send" &&
      !msg.isError &&
      msg.details?.to?.companion === true
    ) {
      return true;
    }
  }
  for (const raw of messages) {
    const msg = unwrapMessage(raw);
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (part?.type !== "toolCall" || canonicalToolName(part.name) !== "session_send") continue;
      const result = typeof part.id === "string" ? resultsById.get(part.id) : undefined;
      if (result?.isError) continue;
      if (result?.details?.to?.companion === true) return true;
      const args = part.arguments && typeof part.arguments === "object" ? part.arguments : null;
      if (isCompanionTarget(args?.sessionId, companionFrom)) return true;
    }
  }
  return false;
}

export function sentTeamMessageInTurn(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const resultsById = collectToolResultsById(messages);
  for (const raw of messages) {
    const msg = unwrapMessage(raw);
    if (
      msg?.role === "toolResult" &&
      canonicalToolName(msg.toolName) === "team_send" &&
      !msg.isError &&
      msg.details?.kind !== "cold_context"
    ) {
      return true;
    }
  }
  for (const raw of messages) {
    const msg = unwrapMessage(raw);
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (part?.type !== "toolCall" || canonicalToolName(part.name) !== "team_send") continue;
      const result = typeof part.id === "string" ? resultsById.get(part.id) : undefined;
      if (result && (result.isError || result.details?.kind === "cold_context")) continue;
      return true;
    }
  }
  return false;
}

function expandHomeDir(dirPath, env) {
  const home = String(env?.HOME ?? env?.USERPROFILE ?? "").trim() || homedir();
  if (dirPath === "~") return home;
  if (dirPath.startsWith("~/") || dirPath.startsWith("~\\")) return join(home, dirPath.slice(2));
  return dirPath;
}

export function hasOpenAssignedBoardTask(env = process.env) {
  if (!env || typeof env !== "object") return false;
  const identity = String(env.RUBATO_TASK_MEMBER ?? env.SENPI_TASK_MEMBER ?? "").trim();
  const configRaw = String(env.RUBATO_TASK_TEAM_CONFIG ?? env.SENPI_TASK_TEAM_CONFIG ?? "").trim();
  if (!identity || !configRaw) return false;
  const parts = identity.split("::");
  if (parts.length !== 2) return false;
  const [teamRunId, memberName] = parts;
  if (!teamRunId || !memberName || /[\\/]|^\.\.$/.test(teamRunId) || teamRunId.includes("..")) return false;
  let baseDir;
  try {
    const parsed = JSON.parse(configRaw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const rawBase = typeof parsed.base_dir === "string" && parsed.base_dir.trim()
      ? parsed.base_dir.trim()
      : join(String(env.HOME ?? env.USERPROFILE ?? "").trim() || homedir(), ".rubato");
    baseDir = expandHomeDir(rawBase, env);
  } catch {
    return false;
  }
  const tasksDir = join(baseDir, "runtime", teamRunId, "tasks");
  let files;
  try {
    files = readdirSync(tasksDir);
  } catch {
    return false;
  }
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const task = JSON.parse(readFileSync(join(tasksDir, file), "utf8"));
      if (task?.owner === memberName && OPEN_BOARD_TASK_STATUSES.has(task?.status)) return true;
    } catch {
      // skip unreadable or malformed task files
    }
  }
  return false;
}

/** Extract only the final assistant reply text after the last toolCall part (ACP may merge turns). */
export function extractFinalReplyText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const lastTool = content.findLastIndex((part) => part?.type === "toolCall");
  const tail = lastTool >= 0 ? content.slice(lastTool + 1) : content;
  return messageTextOf(tail);
}

/** Measure trimmed length and non-empty line count against handoff fact-card thresholds. */
export function evaluateHandoffReturn(
  text,
  { maxChars = HANDOFF_RETURN_MAX_CHARS, maxLines = HANDOFF_RETURN_MAX_LINES } = {},
) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return { exceeded: false, chars: 0, lines: 0 };
  const chars = trimmed.length;
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
  return { exceeded: chars > maxChars || lines >= maxLines, chars, lines };
}

export function buildHandoffBounceMessage({
  chars,
  lines,
  maxChars = HANDOFF_RETURN_MAX_CHARS,
  maxLines = HANDOFF_RETURN_MAX_LINES,
}) {
  return (
    `Your final return is too long for an agent-to-agent handoff (${chars} chars, ${lines} lines; keep it within ${maxChars} chars and under ${maxLines} lines). ` +
    "Return a short plain-language fact card covering only: the outcome, why it happened, the decisive check and its result, open risks or choices, and a path to a separate detail file if lengthy details belong outside. " +
    "Move bulky tables, diffs, code coordinates, or raw logs to a separate file if needed and link it without repeating them. " +
    "If this full length is genuinely required here, resend your answer once and it will pass through automatically."
  );
}

function unwrapMessage(entryOrMessage) {
  if (!entryOrMessage || typeof entryOrMessage !== "object") return undefined;
  if (entryOrMessage.type === "message") return entryOrMessage.message;
  if (entryOrMessage.type === "custom_message") {
    return {
      role: "custom",
      customType: entryOrMessage.customType,
      content: entryOrMessage.content,
      details: entryOrMessage.details,
    };
  }
  return entryOrMessage;
}

/**
 * Classify an entry or runtime message as an authoritative turn origin:
 * - "user": a real human user message (disables gating on ordinary or user-taken-over leads)
 * - "companion": a companion create/message handoff (enables gating for lead-to-companion returns)
 * - null: internal messages, wakes, notices, assistant replies, tool results
 */
export function classifyTurnOrigin(entryOrMessage) {
  const message = unwrapMessage(entryOrMessage);
  if (!message || typeof message !== "object") return null;
  if (isRealUserMessage(message)) return "user";
  if (
    message.role === "custom" &&
    message.customType === SESSION_MESSAGE_TYPE &&
    COMPANION_HANDOFF_KINDS.has(message.details?.kind) &&
    message.details?.from?.companion === true
  ) {
    return "companion";
  }
  return null;
}

export function latestTurnOriginInfo(runMessages = [], branch = []) {
  for (let i = runMessages.length - 1; i >= 0; i -= 1) {
    const origin = classifyTurnOrigin(runMessages[i]);
    if (origin !== null) {
      const msg = unwrapMessage(runMessages[i]);
      return { origin, from: origin === "companion" ? (msg?.details?.from ?? null) : null };
    }
  }
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const origin = classifyTurnOrigin(branch[i]);
    if (origin !== null) {
      const msg = unwrapMessage(branch[i]);
      return { origin, from: origin === "companion" ? (msg?.details?.from ?? null) : null };
    }
  }
  return null;
}

export function latestTurnOrigin(runMessages = [], branch = []) {
  return latestTurnOriginInfo(runMessages, branch)?.origin ?? null;
}

export function isCompanionAssignedTurn(runMessages = [], branch = []) {
  return latestTurnOrigin(runMessages, branch) === "companion";
}

function isWakeSourceStateEvent(data) {
  return Boolean(data) && typeof data === "object" && typeof data.source === "string" && typeof data.activeCount === "number";
}

export function createHandoffReturnExtension({
  env = process.env,
  maxChars = HANDOFF_RETURN_MAX_CHARS,
  maxLines = HANDOFF_RETURN_MAX_LINES,
  now = Date.now,
} = {}) {
  return (pi) => {
    if (typeof pi?.on !== "function") return;
    if (isCompanionEnv(env)) return;
    const isChild = isHandoffChildEnv(env);
    const isTeammate = isTeammateEnv(env);
    const awaitedWakes = new Map();
    let bounced = false;
    let aborted = false;
    let lastOrigin = null;
    let lastCompanionFrom = null;

    const hasActiveAwaitedWake = () => {
      const currentNow = now();
      for (const wait of awaitedWakes.values()) {
        if (wait.count > 0 && (wait.until === null || wait.until > currentNow)) return true;
      }
      return false;
    };

    const isHeldByCompanionWorkflow = () => {
      const query = { hold: false };
      pi.events?.emit(HANDOFF_RETURN_HOLD_QUERY_EVENT, query);
      return query.hold === true;
    };

    pi.events?.on(WAKE_SOURCE_STATE_EVENT, (data) => {
      if (!isWakeSourceStateEvent(data)) return;
      awaitedWakes.set(data.source, {
        count: Number.isFinite(data.awaitedCount) ? Math.max(0, data.awaitedCount) : 0,
        until: Number.isFinite(data.awaitedUntilMs) ? data.awaitedUntilMs : null,
      });
    });

    const resetAll = () => {
      bounced = false;
      aborted = false;
      lastOrigin = null;
      lastCompanionFrom = null;
      awaitedWakes.clear();
    };

    pi.on("session_start", resetAll);
    pi.on("session_shutdown", resetAll);
    pi.on("session_abort", () => { aborted = true; });
    pi.on("agent_start", () => {
      if (!bounced) aborted = false;
    });

    pi.on("agent_end", (event, ctx) => {
      if (aborted || event?.aborted || event?.error || event?.willRetry || ctx?.signal?.aborted) return;
      const messages = Array.isArray(event?.messages) ? event.messages : [];
      if (messages.length === 0) return;

      let branch = [];
      if (!isChild) {
        try { branch = ctx?.sessionManager?.getBranch?.() ?? []; } catch { branch = []; }
        const observed = latestTurnOriginInfo(messages, branch);
        if (observed !== null) {
          lastOrigin = observed.origin;
          lastCompanionFrom = observed.from;
        }
      }

      // 2nd attempt always passes through automatically (zero infinite loops).
      if (bounced) return;
      if (messages.some((msg) => msg?.role === "custom" && msg.customType === HANDOFF_RETURN_MESSAGE_TYPE)) return;

      const answer = messages.at(-1);
      if (
        answer?.role !== "assistant" ||
        !TERMINAL_STOP_REASONS.has(answer.stopReason) ||
        answer.errorMessage
      ) {
        return;
      }

      // Ordinary user-facing leads are NEVER gated.
      if (!isChild && lastOrigin !== "companion") return;

      // Do not bounce intermediate turns while a goal is still active or awaited work will wake the turn.
      if (hasActiveAwaitedWake() || isHeldByCompanionWorkflow()) return;

      // Skip when a companion-assigned lead already sent a session_send to the companion this turn.
      if (!isChild && lastOrigin === "companion" && sentSessionMessageToCompanionInTurn(messages, lastCompanionFrom)) return;

      // Skip when a resident teammate sent a team_send this turn or still holds open assigned board tasks.
      if (isTeammate && (sentTeamMessageInTurn(messages) || hasOpenAssignedBoardTask(env))) return;

      const reply = extractFinalReplyText(answer.content);
      // Skip explicit [user decides] decision proposals so real options are not truncated into a bounce.
      if (hasExplicitUserDecisionTag(reply)) return;

      const check = evaluateHandoffReturn(reply, { maxChars, maxLines });
      if (!check.exceeded) return;

      bounced = true;
      // Append a marker entry synchronously inside agent_end (before Pi emits agent_end to
      // public/RPC listeners) so child runners hold the turn open and discard the rejected draft.
      try {
        pi.appendEntry?.(HANDOFF_RETURN_BOUNCE_ENTRY_TYPE, { chars: check.chars, lines: check.lines });
      } catch {
        // ignore lightweight test stubs without appendEntry
      }
      pi.sendMessage(
        {
          customType: HANDOFF_RETURN_MESSAGE_TYPE,
          display: false,
          content: buildHandoffBounceMessage({ ...check, maxChars, maxLines }),
          details: { chars: check.chars, lines: check.lines },
        },
        { triggerTurn: true, deliverAs: "followUp" },
      );
    });

    pi.on("agent_settled", () => {
      bounced = false;
      aborted = false;
    });
  };
}

export function createHandoffReturnExtensionFactories(options = {}) {
  return [{
    name: HANDOFF_RETURN_FACTORY_NAME,
    factory: createHandoffReturnExtension(options),
  }];
}

export default createHandoffReturnExtensionFactories;
