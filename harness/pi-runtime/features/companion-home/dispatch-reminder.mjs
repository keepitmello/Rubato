// A check before the companion hands work to a lead: `session_create` (always a brief) and a
// `session_send` long enough to be one. The call is stopped once with one line that points at the two
// skills, and goes through once this context window has read both. The skill's own "read before every
// spawn" never reaches a companion, which starts leads with session tools instead of `Agent`, and a
// reminder after the send came too late: the brief had already left.
//
// The one condition to pass is the two reads, nothing else: a second try with no reading is stopped
// again. Reads persist for the rest of the current context window (so dispatching several leads does
// not reload ~17.5KB of the same two skill files on every turn), and reset on compaction, branch
// switch, or context-notes window cut. The window's reads are rebuilt from the branch, so a restart of
// the same session keeps what the transcript shows was read. A short `session_send` (under SHORT_SEND
// chars: a stop, a yes, a decision handed on) is an operating message, not a brief, and is never
// stopped. The skills' content is not carried here; the line only says what to read and to do.
//
// Only a companion session loads this (bootstrap.mjs adds companion-home for RUBATO_PI_ROLE=companion), so a
// lead or any other conversation never sees it.
import { opensSkill } from "./prompt-piece-reminder.mjs";

export const DISPATCH_SKILL = "dispatching";
export const MODEL_SKILL = "model-guide";
const SKILLS = [DISPATCH_SKILL, MODEL_SKILL];
export const SHORT_SEND = 200;
export const DISPATCH_BLOCK = `일을 넘기기 전에 skill(${DISPATCH_SKILL})(~/.agents/skills/${DISPATCH_SKILL}/SKILL.md)로 브리프를 쓰고 ` +
  `skill(${MODEL_SKILL})(~/.agents/skills/${MODEL_SKILL}/SKILL.md)로 모델을 고른 뒤 다시 보내.`;

/** Whether this call hands over work: a new lead, or a message long enough to be a brief. */
export function sendsBrief(event) {
  if (event?.toolName === "session_create") return true;
  return event?.toolName === "session_send" && String(event.input?.text ?? "").trim().length >= SHORT_SEND;
}

function isWindowBoundary(entry) {
  if (entry?.type === "compaction") return true;
  const message = entry?.type === "message" ? entry.message : undefined;
  return message?.role === "assistant" && Array.isArray(message.content) &&
    message.content.some((block) => block?.type === "providerNative" && block.subtype === "compaction" &&
      block.raw?.type === "compaction" && typeof block.raw.content === "string" && block.raw.content.length > 0);
}

/** The latest window boundary on the branch, and the skills a successful call opened after it. */
function currentWindow(ctx) {
  const branch = ctx?.sessionManager?.getBranch?.();
  if (!Array.isArray(branch)) return undefined;
  const start = branch.findLastIndex(isWindowBoundary);
  const boundary = start < 0 ? null : String(branch[start].id ?? start);
  const opened = new Map();
  const reads = new Set();
  for (const entry of branch.slice(start + 1)) {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== "toolCall") continue;
        const skill = SKILLS.find((name) => opensSkill({ toolName: block.name, input: block.arguments }, name));
        if (skill) opened.set(block.id, skill);
      }
    } else if (message?.role === "toolResult" && !message.isError && opened.has(message.toolCallId)) {
      reads.add(opened.get(message.toolCallId));
    }
  }
  return { boundary, reads };
}

export function installDispatchReminder(pi) {
  const read = new Set();
  const reading = new Map();
  let windowBoundary;

  const resetWindow = () => {
    read.clear();
    reading.clear();
    windowBoundary = undefined;
  };
  const syncWindow = (ctx) => {
    const window = currentWindow(ctx);
    if (!window || window.boundary === windowBoundary) return;
    read.clear();
    reading.clear();
    for (const skill of window.reads) read.add(skill);
    windowBoundary = window.boundary;
  };

  for (const event of ["session_start", "session_shutdown", "session_switch", "session_compact", "session_tree"]) {
    pi.on(event, resetWindow);
  }
  pi.on("agent_start", (_event, ctx) => {
    reading.clear();
    syncWindow(ctx);
  });
  pi.on("tool_call", (event, ctx) => {
    syncWindow(ctx);
    if (sendsBrief(event)) return read.has(DISPATCH_SKILL) && read.has(MODEL_SKILL) ? undefined : { block: true, reason: DISPATCH_BLOCK };
    for (const skill of SKILLS) if (opensSkill(event, skill)) reading.set(event.toolCallId, skill);
    return undefined;
  });
  // A read that failed has not opened the skill.
  pi.on("tool_result", (event) => {
    const skill = reading.get(event?.toolCallId);
    reading.delete(event?.toolCallId);
    if (skill && !event?.isError) read.add(skill);
    return undefined;
  });
}
