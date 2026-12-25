// Mechanical 1-shot handoff-return gate for agent-to-agent boundaries:
// - Companion-assigned leads (created or messaged by a companion, never ordinary user-facing leads)
// - Agent subagents (`RUBATO_PI_ROLE === "agent"` or coordinated child env)
// - Team members (`RUBATO_PI_ROLE === "teammate"` / `"owner"` / `"verifier"` or `RUBATO_TASK_MEMBER`)
//
// On the 1st over-limit final return of a handoff turn, bounces back once inside the same run
// (via `agent_end` -> hidden `followUp` before `agent_settled`), so parent runners and
// `companion-follow.mjs` do not deliver the rejected draft prematurely. The 2nd attempt always
// passes through automatically.
import { isCompanionEnv, isCoordinatedChildEnv, isRealUserMessage, messageTextOf } from "./elapsed-time.mjs";

export const HANDOFF_RETURN_FACTORY_NAME = "rubato-handoff-return";
export const HANDOFF_RETURN_MESSAGE_TYPE = "rubato-handoff-return-gate";
export const HANDOFF_RETURN_BOUNCE_ENTRY_TYPE = "rubato.handoff-return-bounce";
export const HANDOFF_RETURN_HOLD_QUERY_EVENT = "rubato.handoff-return.query-hold";
export const WAKE_SOURCE_STATE_EVENT = "wake_source_state";
export const HANDOFF_RETURN_MAX_CHARS = 700;
export const HANDOFF_RETURN_MAX_LINES = 10;

const SESSION_MESSAGE_TYPE = "rubato-session-message";
const COMPANION_HANDOFF_KINDS = new Set(["create", "message"]);
const TERMINAL_STOP_REASONS = new Set(["stop", "end_turn"]);

export function isHandoffChildEnv(env = process.env) {
  if (!env || typeof env !== "object") return false;
  if (isCompanionEnv(env)) return false;
  if (isCoordinatedChildEnv(env)) return true;
  const role = String(env.RUBATO_PI_ROLE ?? "").trim().toLowerCase();
  return role === "teammate";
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

export function latestTurnOrigin(runMessages = [], branch = []) {
  for (let i = runMessages.length - 1; i >= 0; i -= 1) {
    const origin = classifyTurnOrigin(runMessages[i]);
    if (origin !== null) return origin;
  }
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const origin = classifyTurnOrigin(branch[i]);
    if (origin !== null) return origin;
  }
  return null;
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
    const awaitedWakes = new Map();
    let bounced = false;
    let aborted = false;
    let lastOrigin = null;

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
        const observedOrigin = latestTurnOrigin(messages, branch);
        if (observedOrigin !== null) lastOrigin = observedOrigin;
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

      const reply = extractFinalReplyText(answer.content);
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
