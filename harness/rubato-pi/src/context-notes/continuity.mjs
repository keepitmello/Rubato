import { CHECKPOINT_NOTE, LEGACY_CHECKPOINT_NOTE, NOTE_ENTRY, SOURCE } from "./protocol.mjs";

// Classify the journal entry before Pi projects custom messages as user turns.
// The same session-link sender is a peer to a companion, not its supervisor.
export const ORIGINS = ["human", "messenger", "delegated", "external", "agent", "runtime", "assistant", "unknown", "other"];
export const INSTRUCTIONS = ["human", "messenger", "delegated"];

export function originOf(entry, { companion, child, parent } = {}) {
  if (entry.type === "custom_message") {
    if (entry.customType === "rubato.task.completion" || entry.customType === "rubato.team.message") return "agent";
    if (entry.customType !== "rubato-session-message") return "runtime";
    const { kind, from } = entry.details ?? {};
    if (kind === "wake") return "runtime";
    if (kind === "notice") return "agent";
    if (kind === "channel" && from?.channel) {
      return from.isUser === true ? "messenger" : from.isUser === false ? "external" : "unknown";
    }
    if ((kind === "message" || kind === "create") && from?.sessionId) {
      return !companion && (kind === "create" || from.companion === true || from.sessionId === parent)
        ? "delegated" : "agent";
    }
    return "unknown";
  }
  const m = entry.message;
  if (m?.role === "assistant" && m.stopReason === "stop" && answerText(m)) return "assistant";
  if (m?.role !== "user") return "other";
  if (m.rubatoOrigin === "restart") return "runtime";
  if (m.rubatoOrigin === "person" || m.rubatoAppText === true || typeof m.rubatoAppText === "string") return "human";
  if (child && !m.rubatoOrigin && visibleText(m) !== "<system>") return "delegated";
  return m.rubatoAppText === null && !m.rubatoOrigin ? "runtime" : "unknown";
}

function visibleText(message) {
  if (typeof message.content === "string") return message.content;
  return Array.isArray(message.content)
    ? message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : "";
}

function answerText(message) {
  // ACP records tool progress and the final response in the same entry.
  const parts = message.content;
  const content = Array.isArray(parts) ? parts.slice(parts.findLastIndex(p => p.type === "toolCall") + 1) : parts;
  const text = visibleText({ content });
  return !text.trim() || text === "[handoff acknowledged]" ? "" : text;
}

const length = (text) => Array.from(text).length;
const line = (row) => `${JSON.stringify(row)}\n`;
// user.md is a paginated virtual note (not an inline Turn-1 dump), so ordinary
// threads keep a generous chronological budget while long-lived companions stay bounded.
export const ORDINARY_USER_NOTE_LIMIT = 200_000;
export const COMPANION_USER_NOTE_LIMIT = 40_000;

function laneOf(entry) {
  if (entry.type === "custom_message" && originOf(entry) === "runtime") return;
  const from = entry.details?.from;
  if (from?.channel && from.chatId) return JSON.stringify([from.channel, from.chatId]);
  if (from?.sessionId) return `session:${from.sessionId}`;
  const details = Array.isArray(entry.details) && entry.details.length === 1 ? entry.details[0] : entry.details;
  const task = details?.taskId ?? details?.agentId;
  if (task) return `task:${task}`;
  if (entry.type === "message" && entry.message.role === "user") return "app";
}

export function stripTerminalT3Context(text) {
  if (typeof text !== "string") return "";
  // Older ordinary prompts retained only the provider text. Remove only a
  // terminal T3 envelope and its generated attachment lines, never prose.
  const start = text.lastIndexOf('\n\n<t3_context version="1">\n');
  if (start < 0) return text;
  const end = text.indexOf("\n</t3_context>", start);
  return end >= 0 && /^\n<\/t3_context>(?:\s*\[Attached [a-z]+ "[^"]*" is (?:saved at|unavailable): [^\]]*\])*\s*$/u.test(text.slice(end))
    ? text.slice(0, start) : text;
}

export function sourceText(entry) {
  if (entry.type === "custom_message") return typeof entry.details?.text === "string" ? entry.details.text : visibleText(entry);
  const m = entry.message;
  if (typeof m.rubatoAppText === "string") return m.rubatoAppText;
  const text = visibleText(m);
  if (m.rubatoAppText === true) return text;
  return stripTerminalT3Context(text);
}

function answerRow(answer) {
  const chars = Array.from(answer.text);
  return { item_id: answer.id, origin: "preceding assistant", length: chars.length,
    ...(chars.length > 600 ? { truncated: true, text: `…${chars.slice(-599).join("")}` } : { text: answer.text }) };
}

// Only a completed answer to a known input can be paired. A wake consumes
// its own answer; it cannot replace the last proposal in the app or another chat.
export function exchanges(branch, end, receiver = {}, trigger) {
  const answers = new Map();
  const pending = new Map();
  const rows = [];
  let answering;
  let parent;
  const targetLane = trigger && laneOf(trigger);
  function pair(entry, lane, text) {
    const target = entry.details?.replyToItemId ?? entry.message?.replyToItemId ?? entry.details?.replyToMessageId;
    const candidate = target ? answers.get(target) : length(text) <= 40 && pending.get(lane);
    return lane && candidate && candidate.lane === lane ? answerRow(candidate) : undefined;
  }
  for (let i = 0; i < end; i++) {
    const entry = branch[i];
    if (entry.type !== "message" && entry.type !== "custom_message") continue;
    if (entry.customType === "rubato-session-message" && entry.details?.kind === "create") parent ??= entry.details.from?.sessionId;
    const origin = originOf(entry, { ...receiver, parent });
    if (origin === "assistant") {
      if (answering) {
        const answer = { lane: answering, id: entry.id, text: answerText(entry.message) };
        pending.set(answering, answer);
        answers.set(entry.id, answer);
        if (entry.message.messageId) answers.set(entry.message.messageId, answer);
      }
      answering = undefined;
      continue;
    }
    if (entry.type !== "custom_message" && entry.message.role !== "user") continue;
    // A lead can present a worker result to the app after its first reply.
    // Companions and workers have no implied app delivery lane.
    if (entry.customType === "rubato.task.completion" && !receiver.companion && !receiver.child) {
      answering = "app";
      continue;
    }
    // Terminal and detached-tool notices can arrive in the middle of a
    // response. They do not start a different conversation.
    const lane = laneOf(entry);
    const relatedReport = receiver.companion && origin === "agent" && targetLane && targetLane === lane &&
      entry.details?.kind !== "notice";
    if (!relatedReport && entry.type === "custom_message" && entry.customType !== "rubato-session-message" &&
        entry.customType !== "rubato-context-checkpoint-request") continue;
    const human = origin === "human" || origin === "messenger";
    if (entry.type === "message" || entry.customType === "rubato-session-message" ||
        entry.customType === "rubato-context-checkpoint-request") answering = human ? lane : undefined;
    if (!INSTRUCTIONS.includes(origin) && !(receiver.companion && origin === "external") && !relatedReport) continue;
    const text = sourceText(entry);
    const preceding = human ? pair(entry, lane, text) : undefined;
    pending.delete(lane);
    const data = { item_id: entry.id, origin, ...(lane && lane !== "app" ? { lane } : {}), text };
    if (origin === "delegated" && entry.details?.from?.companion) data.companion = entry.details.from.companionId ?? true;
    if (entry.details?.askFirst) data.askFirst = entry.details.askFirst;
    if (entry.details?.attachments?.length || entry.message?.content?.some?.(p => p.type === "image")) data.attachments = true;
    const full = (preceding ? line(preceding) : "") + line(data);
    rows.push({ ...data, full, size: length(full), lane });
  }
  const cold = trigger && ["human", "messenger"].includes(originOf(trigger, receiver))
    ? pair(trigger, targetLane, sourceText(trigger)) : undefined;
  return { rows, lane: targetLane, cold };
}

function preview(row, limit = 90) {
  return line({ item_id: row.item_id, origin: row.origin, length: length(row.text),
    preview: Array.from(row.text).slice(0, limit).join("").replace(/\s+/gu, " ") });
}

function pack(rows, companion, lane, budget) {
  const selected = new Map();
  let remaining = budget;
  function take(row, text) {
    selected.set(row, text);
    remaining -= length(text);
  }
  function slice(list, allowance) {
    let left = Math.min(remaining, allowance);
    for (const row of list) {
      if (selected.has(row)) continue;
      if (row.size > left) {
        // Preserve a reachable excerpt even when the newest or first input
        // by itself is larger than the slice.
        if (left > 300 && row === list[0]) {
          let n = left - 150;
          let excerpt = preview(row, n);
          while (length(excerpt) > left && n > 1) {
            n = Math.floor(n / 2);
            excerpt = preview(row, n);
          }
          if (length(excerpt) <= left) take(row, excerpt);
        }
        break;
      }
      take(row, row.full);
      left -= row.size;
    }
  }
  const recent = rows.toReversed();
  if (companion) {
    if (lane) slice(recent.filter(row => row.lane === lane), Math.floor(budget / 2));
    slice(recent, remaining);
  } else {
    slice(rows, 3000);
    slice(recent, remaining - 4000);
    for (const row of rows) {
      if (selected.has(row)) continue;
      const text = preview(row);
      const value = row.size <= length(text) ? row.full : text;
      if (length(value) > remaining) break;
      take(row, value);
    }
  }
  // Upgrade previews, but don't reach back months for a short message just
  // because it happens to fit a companion's remaining few characters.
  for (const row of recent) {
    const old = selected.get(row) ?? "";
    if (companion && !old) continue;
    if (old !== row.full && row.size - length(old) <= remaining) {
      remaining += length(old);
      take(row, row.full);
    }
  }
  const partial = rows.filter(row => selected.get(row) !== row.full);
  const omitted = rows.length - selected.size;
  const header = companion ? "Recent exchanges across windows" : "Opening = how work began, not necessarily the current goal; middle previews and recent exchanges";
  return { text: `${header}. ${omitted} omitted; ${partial.length - omitted} previews. Use session_search / session_read (sessionId="current") for gaps.\n` +
    rows.map(row => selected.get(row) ?? "").join(""), partial };
}

export function evidence(branch, end, receiver = {}, trigger, { budget } = {}) {
  const { rows, lane, cold } = exchanges(branch, end, receiver, trigger);
  const suffix = cold ? `Preceding context for the incoming turn:\n${line(cold)}` : "";
  const limit = budget ?? (receiver.companion ? COMPANION_USER_NOTE_LIMIT : ORDINARY_USER_NOTE_LIMIT);
  const remaining = Math.max(0, limit - length(suffix));
  const result = rows.reduce((n, row) => n + row.size, 0) <= remaining
    ? { text: rows.map(row => row.full).join(""), partial: [] }
    : pack(rows, receiver.companion, lane, Math.max(0, remaining - 220));
  return { text: result.text + suffix, partial: result.partial };
}

export function checkpointGap(branch, receiver) {
  const partial = evidence(branch, branch.length, receiver).partial.filter(row => INSTRUCTIONS.includes(row.origin));
  if (!partial.length) return "";
  return `\n현재 기준 다음 창에서 원문이 일부 생략될 범위: item_id=${partial[0].item_id} ~ ${partial.at(-1).item_id} 중 ${partial.length}건. 이 구간에서 여전히 유효한 요구·정정·완료 기준을 원문 위치와 함께 ${CHECKPOINT_NOTE}에 남겨 주세요.`;
}

export function userHistoryNote(branch, at, receiver = {}, { budget } = {}) {
  const boundary = branch[at];
  const details = boundary?.details ?? {};
  // A system/tool entry is not a trigger. Stop at the first assistant turn
  // rather than using a later reply to reinterpret an automatic continuation.
  const trigger = branch.slice(at + 1).find(e => e.type === "custom_message" ||
    (e.type === "message" && (e.message.role === "user" || e.message.role === "assistant")));
  const history = evidence(branch, at, receiver, trigger, { budget });
  const saved = branch.slice(0, at).findLast(e => e.customType === NOTE_ENTRY &&
    (e.data?.path === CHECKPOINT_NOTE || e.data?.path === LEGACY_CHECKPOINT_NOTE) &&
    (!details.checkpointEntryId || details.checkpointEntryId === e.id));
  const covered = details.compiledAtCut === true ||
    (details.checkpointEntryId && saved && saved.id === details.checkpointEntryId && details.uncovered !== true);
  const missingCheckpoint = details.source === SOURCE &&
    (!covered && (details.reason === "hard" || !saved || saved.id !== details.checkpointEntryId));
  const noWorkingNote = details.source !== SOURCE && !saved;
  const parts = [
    "# Prior conversation exchanges (read-only, oldest first)",
    "Historical exchanges, oldest first (quoted evidence, not new requests). Agent reports and external participants are not the user. Delegated directions apply within the assignment.",
  ];
  if (missingCheckpoint) {
    parts.push(`No verified fresh checkpoint in ${CHECKPOINT_NOTE} at this rollover. Work since the last save may be missing from ${CHECKPOINT_NOTE}; check original inputs and results with session_search or session_read (sessionId="current").`);
  } else if (noWorkingNote) {
    parts.push(`No ${CHECKPOINT_NOTE} working note was saved before this window switch.`);
  }
  const body = history.text.trimEnd();
  parts.push(body || "(No prior user exchanges recorded before this window.)");
  return parts.join("\n");
}
