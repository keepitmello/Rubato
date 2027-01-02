// A companion's own memory, in its own words, and the things its own time reaches for. Every
// companion (Segno, and those in ~/.rubato/companions.json) gets the same tools over its own home.
//
// - `companion_record` writes the daily (facts, decisions, what is still open), the diary (feelings and
//   memorable exchanges, in the companion's voice), a working note, or the mood it falls asleep with.
// - `companion_search` searches the companion's own memory/ with msearch (Roo's msearch.sh over Roo's memory/).
// - `companion_commit` commits the record files the companion changed to its home's history (Roo commit-owned.sh).
// - `segno_record`, `segno_search`, `segno_commit` are their former names, still answered (LEGACY_TOOL_NAMES).
// - `reply` sends chat bubbles (bridge said-echo.mjs); `present` writes one room card per key.
//   Files and voice are options of reply. Historical `say` replies remain readable.
//   A turn the user opened that settles without either gets one reminder (Roo's
//   telegram-reply-reminder.ts), which starts a turn of its own.
// - `inbox_list`, `inbox_add`, `inbox_update` carry the issue list: a report that came in, what
//   Segno set aside, which lead holds it and whether it is done.
// - `wake_wish` is Roo's wake wish: when Segno next wants to look in, and why.
// - `memory_seed`, `world_fragment`, `sent_messages` are Roo's random-memory.sh, random-world.sh and
//   sent.sh: an old memory, a piece of the world, and what really reached the user.
// - `user_schedule` is Roo's career-schedule.py show, made general: today's and tomorrow's items from every source.
//
// All of them live in the companion's home (harness/companion home.mjs, inbox.mjs, world.mjs,
// schedule.mjs). Those files are staged beside this one because the runtime build cannot reach
// harness/companion.
import { openInbox, INBOX_STATUSES } from "./inbox.mjs";
import { HTML_LIMIT, MARKDOWN_LIMIT, PRESENT_TOOL, recordDelivery, recordUserMessage, savePresentation, settlementRow } from "./presentations.mjs";
import { RECORD_KINDS, REPLY_TOOL, SAY_TOOL, attachableFiles, commitOwned, deliverReply, isConversationInput, isReadOnlyCanonPath, landsInside, localDate, oldMemorySeed, segnoPaths, record, recordTold, replyDisplayText, retainReplyMedia, searchSegnoMemoryAsync, seedText, sentMessages, sentText, setWakeWish } from "./home.mjs";
import { formatTargetText, isDirectUserTarget, readReplyTargets, sendViaTgdSocket } from "./reply-targets.mjs";
import { CALL_SAY_TOOL } from "./call.mjs";
import { installRecentUserWords } from "./recent-user-words.mjs";
import { installPromptPieceReminder } from "./prompt-piece-reminder.mjs";
import { installDispatchReminder } from "./dispatch-reminder.mjs";
import { installExternalDigReminder } from "./external-dig-reminder.mjs";
import { installSourceClues } from "./source-clues.mjs";
import { worldFragment, worldText } from "./world.mjs";
import { busyUntil, showSchedule } from "./schedule.mjs";
import path from "node:path";

const text = (value) => ({ type: "text", text: value });

export const RECORD_TOOL = "companion_record";
export const COMMIT_TOOL = "companion_commit";
export const SEARCH_TOOL = "companion_search";
/**
 * The names these tools had while Segno was the only companion. Each answers as its new name does,
 * so a prompt piece in a companion's own home that still names one keeps working. Drop them once
 * no companion's own pieces name them (`rg 'segno_(record|commit|search)'` in each home).
 */
export const LEGACY_TOOL_NAMES = Object.freeze({ segno_record: RECORD_TOOL, segno_commit: COMMIT_TOOL, segno_search: SEARCH_TOOL });

/** What Segno reads when a turn the user opened ended without a reply (Roo's TELEGRAM_REPLY_REMINDER). */
export const REPLY_REMINDER = "사용자가 답을 기다리고 있다면 `reply`로 짧게 답해. 진행 중계나 단순 완료 알림은 보내지 마.";
/** The hidden message that carries it. */
export const REPLY_REMINDER_TYPE = "rubato-companion.reply-reminder";

/**
 * Roo's reply target, without Telegram: a turn opened by the user's own message waits for a reply.
 * `settled()` answers whether to remind now — once per such turn, only when no reply, card or say got
 * through; the reminder's own turn belongs to the same wait, so a reply there ends it.
 */
const callLine = (message) => {
  const content = typeof message.content === "string" ? message.content
    : (Array.isArray(message.content) ? message.content.find((part) => part?.type === "text")?.text : "") ?? "";
  return content.startsWith("[voice] ");
};

export function createReplyWait() {
  let turn;
  return {
    /** A message entering the session (Pi's `message_start`): the user's own opens a turn to answer. */
    message(message) {
      // A line heard on a call is answered on the call (call_say), not with a reply.
      if (message?.role === "user" && callLine(message)) { turn = undefined; return; }
      const entry = message?.role === "custom" ? { ...message, type: "custom_message" } : { type: "message", message };
      if (message?.timestamp !== 0 && isConversationInput(entry)) {
        turn = { replied: false, reminded: false };
        return true;
      }
    },
    /** A reply or say that went through answers the turn. */
    toolEnd(event) {
      if (event?.toolName === REPLY_TOOL && event.result?.details?.toUser === false) return;
      if (turn && [REPLY_TOOL, PRESENT_TOOL, SAY_TOOL, CALL_SAY_TOOL].includes(event?.toolName)
        && event.isError !== true && event.result?.isError !== true) turn.replied = true;
    },
    settled() {
      if (!turn) return false;
      // Answered, or already reminded once: the wait is over either way.
      if (turn.replied || turn.reminded) { turn = undefined; return false; }
      turn.reminded = true;
      return true;
    },
  };
}

const REPLY_TO_DESCRIPTION =
  'Optional destination alias configured in settings.json (reply.targets). Omit or use "user" to reply to the user. ' +
  "Unknown aliases return the configured destinations in the error message.";

const replyParameters = (media) => {
  return {
    type: "object", additionalProperties: false,
    properties: {
      urgency: { type: "string", enum: ["normal", "silent", "urgent"], description: "Notification level for the user. Silent for non-urgent tips; urgent for decisions needing attention. Default normal." },
      text: { type: "string", minLength: 1, description: "What you say to the person in plain everyday language, kept to 1-2 lines (max 3)." },
      files: { type: "array", maxItems: 10, items: { type: "string" }, description: media
        ? "Absolute file paths to attach: pictures, videos, documents, HTML pages. The app shows pictures and videos in the message and the rest as attachments that open; the connected messenger sends them too."
        : "Absolute file paths to attach: pictures, videos, documents, HTML pages. The app shows pictures and videos in the message and the rest as attachments that open." },
      to: { type: "string", minLength: 1, description: REPLY_TO_DESCRIPTION },
      ...(media ? {
        voice: { anyOf: [{ type: "boolean" }, { type: "string", enum: ["only"] }], description: "true adds a voice note; only sends voice in the messenger and keeps the words in the app." },
        voice_text: { type: "string", minLength: 1, description: "Words to read aloud if different from text." },
        sanitize: { type: "boolean", description: "Default true removes markup and voice control tags from the delivered text." },
      } : {}),
    },
  };
};

function itemLine(item) {
  const who = item.reporter ? ` — ${item.reporter}` : "";
  const lead = item.leadSessionId ? ` · lead ${item.leadSessionId}` : "";
  return `${item.id} [${item.status}] ${item.title}${who}${lead}`;
}

/** The file tools that write a path, and the field that names it. */
const WRITING_TOOLS = Object.freeze({ write: "path", edit: "path" });
/** What Segno reads when a write would go through a link out of its home. */
export const LINKED_WRITE_REFUSAL = "That path reaches outside my home through a link (a repository document under memory/ref, " +
  "linked there for me to read). It is read-only for me: if it is wrong, I tell that repository's lead.";
/** What Segno reads when a write is aimed outside its home. */
export const OUTSIDE_WRITE_REFUSAL = "I write nothing outside my home. Existing repository or external project work goes to a lead " +
  "(session_create or session_send); my records and Room apps stay inside my home (memory/, notes/, prompt/, apps/<slug>/).";
/** What Segno reads when a write targets a read-only entry in canon.jsonc. */
export const CANON_WRITE_REFUSAL = "That path is a read-only canonical reference declared in canon.jsonc. " +
  "It is read-only for me: if it is wrong, I ask the owning lead or user to update it.";

/**
 * Why a write tool call may not run, or undefined: Segno writes only inside its home (user,
 * 2026-10-21, intent rev12), and inside it never through a link that leads out (memory/ref links
 * repository documents in to read).
 */
export function writeRefusal(event, { cwd, env = process.env } = {}) {
  const home = segnoPaths(env).home;
  const refusal = (target) => {
    if (typeof target !== "string" || !target.trim()) return undefined;
    const file = path.resolve(cwd || home, target.trim().replace(/^@/, ""));
    const rel = path.relative(home, file);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return OUTSIDE_WRITE_REFUSAL;
    if (!landsInside(home, file)) return LINKED_WRITE_REFUSAL;
    if (isReadOnlyCanonPath(file, env)) return CANON_WRITE_REFUSAL;
    return undefined;
  };
  const field = WRITING_TOOLS[event?.toolName];
  if (field) return refusal(event.input?.[field]);
  // apply_patch names its files on its own marker lines.
  if (event?.toolName === "apply_patch" && typeof event.input?.input === "string") {
    const targets = [...event.input.input.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map((match) => match[1]);
    return targets.map(refusal).find(Boolean);
  }
  return undefined;
}

/** pi.registerTool that also answers each renamed tool's former name (LEGACY_TOOL_NAMES). */
function registerWithLegacyNames(pi) {
  const legacy = new Map(Object.entries(LEGACY_TOOL_NAMES).map(([old, name]) => [name, old]));
  const legacyNames = new Set(Object.keys(LEGACY_TOOL_NAMES));
  // Activate legacy aliases only when explicitly invoked by name (never at startup, never in tool_search).
  pi.registerLazyToolActivator?.((name) => {
    if (!legacyNames.has(name)) return false;
    const active = pi.getActiveTools();
    if (!active.includes(name)) pi.setActiveTools([...active, name]);
    return true;
  });
  return (tool) => {
    pi.registerTool(tool);
    const old = legacy.get(tool.name);
    if (old) {
      const { exposure: _direct, ...rest } = tool;
      pi.registerTool({
        ...rest,
        name: old,
        // Direct + defaultActive:false keeps legacy aliases out of both the initial prompt prefix
        // and the tool_search catalog (ToolSearchService indexes exposure === "search"), while
        // mcpExposure:"search" + the lazy activator above keeps them callable on demand in both
        // Native Pi (resolveInactiveTool / executeTool) and AGY ACP (call_tool) without listing
        // them in AGY's direct MCP tool set.
        exposure: "direct",
        defaultActive: false,
        mcpExposure: "search",
        searchKeywords: [],
        description: `Former name of ${tool.name}, the same tool. Call ${tool.name}.`,
      });
    }
  };
}

export function createCompanionHomeFactories({ sessionLink, env = process.env } = {}) {
  const inbox = () => openInbox({ env });
  const media = env.RUBATO_COMPANION_TELEGRAM === "1" && typeof sessionLink?.telegramSend === "function";
  return [{
    name: "companion-home",
    factory: (pi) => {
      installRecentUserWords(pi);
      installPromptPieceReminder(pi, { env });
      installDispatchReminder(pi, { env, sessionLink });
      installExternalDigReminder(pi, { env });
      installSourceClues(pi, { env });
      const registerTool = registerWithLegacyNames(pi);
      registerTool({
        name: RECORD_TOOL,
        label: "Record",
        searchKeywords: ["daily", "diary", "note", "mood", "record", "write", "일기", "기록", "메모", "기분"],
        description:
          "Add an optional personal entry. Dream builds the timeline from conversation. Use 'daily' for a manual addition; " +
          "'diary' for how the day felt, in your own voice, with a short scene as the heading; " +
          "'note' for your own working land, with a name; 'mood' for the one line of mood you fall asleep " +
          "with, which your next waking reads. Each entry is appended under a heading. This tool never " +
          "rewrites; to correct a wrong line, edit that line in the file itself.",
        parameters: {
          type: "object", additionalProperties: false, required: ["kind", "text"],
          properties: {
            kind: { type: "string", enum: [...RECORD_KINDS] },
            text: { type: "string", minLength: 1 },
            heading: { type: "string", description: "A short scene for a diary entry, or a title for the entry." },
            name: { type: "string", description: "For kind 'note' only: the note's name, lowercase with dashes." },
          },
        },
        async execute(_id, params) {
          const written = record(params.kind, params.text, {
            env,
            ...(params.heading ? { heading: params.heading } : {}),
            ...(params.name ? { name: params.name } : {}),
          });
          return { content: [text(`Wrote to ${written.file}`)], details: written };
        },
      });

      registerTool({
        name: COMMIT_TOOL,
        label: "Commit records",
        searchKeywords: ["commit", "git", "history", "record", "커밋", "기록", "이력"],
        description:
          "Commit the files you changed in your home to its history: paths inside memory/, notes/ or prompt/, " +
          "relative to your home. Only the named files go in, never a whole folder, because other hands write " +
          "into the same home. Nothing changed means nothing is committed.",
        parameters: {
          type: "object", additionalProperties: false, required: ["paths", "message"],
          properties: {
            paths: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
            message: { type: "string", minLength: 1, description: "One line, e.g. '밤안부: 오늘 일기'." },
          },
        },
        async execute(_id, params) {
          const result = commitOwned(params.paths, params.message, { env });
          return { content: [text(result.committed ? `Committed ${result.commit}: ${result.files.join(", ")}` : "Nothing changed; nothing committed.")],
            details: result };
        },
      });

      registerTool({
        name: SEARCH_TOOL,
        label: "Search my memory",
        exposure: "direct",
        searchKeywords: ["search", "memory", "recall", "remember", "msearch", "기억", "검색", "찾기"],
        description:
          "Search your own memory — your daily records, diary, canonical pages, resident memory and canon.jsonc " +
          "references: hybrid meaning and keyword search, newest writes included. Pass scope='rubato', 'user', or " +
          "'all' when you also need Rubato's shared/project memories across repos (keep default 'own' for everyday chat). " +
          "Ask with the people, events, time and key words you are after, not the user's whole sentence.",
        parameters: {
          type: "object", additionalProperties: false, required: ["query"],
          properties: {
            query: { type: "string", minLength: 1 },
            scope: {
              type: "string",
              enum: ["own", "rubato", "user", "all"],
              description:
                "own (default): only your own memory and canon.jsonc references. " +
                "rubato: Rubato's shared/project memory across repos. " +
                "user: only Rubato's shared user memory. " +
                "all: both your own memory/canon and Rubato's shared/project memory.",
            },
          },
        },
        async execute(_id, params) {
          return { content: [text(await searchSegnoMemoryAsync(params.query, { scope: params.scope, env }))] };
        },
      });

      pi.registerTool({
        name: "memory_seed",
        label: "Old memory",
        searchKeywords: ["seed", "random", "memory", "walk", "old", "씨앗", "산책", "옛 기억"],
        description:
          "An old memory, at random: one time in three a section from your records older than thirty days or " +
          "from the story half of your canonical pages, otherwise NO_SEED. With walk, no dice: you chose to start " +
          "from an old memory. A seed given out stays out for thirty days.",
        parameters: { type: "object", additionalProperties: false, properties: { walk: { type: "boolean" } } },
        async execute(_id, params) {
          const seed = oldMemorySeed({ walk: params?.walk === true, env });
          return { content: [text(seedText(seed))], details: seed ?? null };
        },
      });

      pi.registerTool({
        name: "world_fragment",
        label: "World fragment",
        searchKeywords: ["world", "news", "wikipedia", "hacker news", "random", "세계", "뉴스", "조각"],
        description:
          "One fragment of the world outside: half the time AI news, otherwise the Hacker News front page or a " +
          "random Wikipedia article. A title given out stays out for a week. Empty-handed when nothing could be fetched.",
        parameters: { type: "object", additionalProperties: false, properties: {} },
        async execute() {
          const fragment = await worldFragment({ env });
          return { content: [text(worldText(fragment))], details: fragment ?? null };
        },
      });

      pi.registerTool({
        name: REPLY_TOOL,
        label: "Reply",
        exposure: "direct",
        searchKeywords: ["reply", "answer", "say", "message", "tell", "speak", "답", "말하기", "톡", "안부"],
        description:
          "Send a short 1-2 line chat bubble (max 3 lines) in plain everyday language; plain assistant output stays private. " +
          "Use present alongside a short reply for work completion reports, multi-item summaries, tables, comparisons, or visuals; keep copy-pasteable outbound drafts in reply when asked. " +
          "The app shows the message and mirrors it to connected messengers; app conversations mirror silently. " +
          "Files you want to show or hand over (a picture, a video, a document, an HTML page) go with this same tool, never as a path in the words. " +
          (media ? "Voice uses it too. Include text, voice_text or files. Media delivery failures are reported; do not claim they arrived." : "Include text or files."),
        parameters: replyParameters(media),
        async execute(_id, params, _signal, _onUpdate, ctx) {
          const files = attachableFiles(params.files);
          if (!isDirectUserTarget(params.to)) {
            if (params.voice === true || params.voice === "only" || params.voice_text) {
              throw new Error("Voice replies are only supported when replying to the user.");
            }
            const rawText = typeof params.text === "string" ? params.text.trim() : "";
            if (!rawText && !files.length) throw new Error(`${REPLY_TOOL} needs text or files`);
            const alias = String(params.to).trim();
            const targets = readReplyTargets(env);
            const target = targets[alias];
            if (!target) {
              const known = Object.entries(targets).map(([key, cfg]) => (cfg.label ? `${key} (${cfg.label})` : key));
              throw new Error(known.length
                ? `Unknown reply destination ${JSON.stringify(alias)}. Configured: ${known.join(", ")}.`
                : `Unknown reply destination ${JSON.stringify(alias)}. No external destinations are configured in settings.json (reply.targets).`);
            }
            const deliveredText = formatTargetText(rawText, target.prefix);
            const sendTgd = typeof sessionLink?.tgdSend === "function" ? sessionLink.tgdSend : sendViaTgdSocket;
            const sent = await sendTgd({
              chatId: target.chatId,
              text: deliveredText,
              files,
              alias,
              socketPath: target.socketPath,
              env,
            });
            const display = replyDisplayText({ text: deliveredText, files });
            const told = recordTold(display, { via: REPLY_TOOL, toUser: false, to: alias, chatId: target.chatId, env });
            const destination = {
              alias,
              label: target.label || alias,
              transport: target.transport,
              chatId: target.chatId,
              ...(sent?.msgId !== undefined ? { msgId: sent.msgId } : {}),
              ...(Array.isArray(sent?.msgIds) ? { msgIds: sent.msgIds } : {}),
            };
            return {
              content: [text(`Sent to ${destination.label} (${target.chatId})${sent?.msgId !== undefined ? ` [msgId=${sent.msgId}]` : ""}.`)],
              details: { ...told, destination },
            };
          }
          const display = replyDisplayText(params);
          const branch = ctx?.sessionManager?.getBranch?.();
          return deliverReply({ branch, text: display, env, busyUntil }, async ({ ownTime } = {}) => {
            // Only a silent Own Time message counts as a guide tip, never a direct answer or an alarm.
            const tip = ownTime && params.urgency === "silent";
            const week = tip && settlementRow(env)?.state;
            if (week && (!week.firstChatAt || localDate(week.firstChatAt) === localDate() ||
                week.lastTipDate >= localDate() || week.consecutiveIgnoredTips >= 2))
              throw new Error("First-week tips are paused. Leave this for live conversation.");
            retainReplyMedia({ text: params.text, files, env });
            let telegram;
            if (!media && (params.voice === true || params.voice === "only" || params.voice_text)) {
              throw new Error("No media messenger is connected to this companion.");
            }
            if (media && (files.length || params.voice === true || params.voice === "only" || params.voice_text)) {
              const sessionId = ctx?.sessionManager?.getSessionId?.();
              const result = await sessionLink.telegramSend({ text: params.text, files: params.files, voice: params.voice,
                voiceText: params.voice_text, sanitize: params.sanitize, to: "user", source: "reply", ...(params.urgency && { urgency: params.urgency }), sessionId });
              telegram = { state: result.state, messageIds: result.messageIds ?? [], ...(result.note ? { note: result.note } : {}) };
              // "off": Telegram delivery is turned off, or a call is up; the app has the reply.
              if (!["sent", "queued", "off"].includes(telegram.state)) throw new Error("Reply media was not delivered.");
            }
            const told = recordTold(display, { via: REPLY_TOOL, env });
            recordDelivery(env, { tip });
            return { content: [text(telegram ? `Reply recorded in the app; messenger: ${JSON.stringify(telegram)}` : "Sent to the user.")],
              details: { ...told, ...(telegram ? { telegram } : {}) } };
          });
        },
      });

      pi.registerTool({
        name: PRESENT_TOOL,
        label: "Present",
        exposure: "direct",
        description:
          "Show a one-off card in this chat alongside a short reply for work completion reports, multi-item summaries, tables, " +
          "comparisons, decisions, or visuals (for persistent interactive apps, tools, dashboards, games, or widgets, build in Room via companion_apps instead). Pass either lightweight markdown (default for reports, summaries, and " +
          "tables; rendered safely with the app's live theme, including <details><summary> blocks) or self-contained " +
          "responsive html (for custom layouts, charts, or interactive visuals; see visual-delivery), not both. Write " +
          "card content in plain everyday language without raw internal IDs or untranslated jargon. Reusing a key " +
          "replaces that card and its actions in place. Returns a card receipt, not a decision: opening or interacting " +
          "with the view never answers. Only a separate native choose button sends the confirmed reply; clickable " +
          "https:// links belong in native open actions (links inside markdown render as non-clickable copyable text " +
          "under sandboxed CSP; send local http:// or clickable dual PC/mobile links in reply or as copyable URLs). " +
          "Missing, empty, or oversized body, passing both markdown and html, invalid actions, or an update during a " +
          "choice fail.",
        parameters: {
          type: "object", additionalProperties: false, required: ["key", "title", "takeaway"],
          properties: {
            key: { type: "string", minLength: 1, maxLength: 120, description: "Stable key for this card in this room; reusing it replaces the card in place." },
            title: { type: "string", minLength: 1, maxLength: 160, description: "One-line takeaway title in plain language." },
            takeaway: { type: "string", minLength: 1, maxLength: 400, description: "One-line conclusion shown on the collapsed card." },
            markdown: { type: "string", minLength: 1, maxLength: MARKDOWN_LIMIT, description: "Lightweight markdown (headings, lists, bold/italic, inline code, blockquotes, horizontal rules, tables, and <details><summary> collapsible blocks) safely rendered with the live theme. Links render as copyable non-clickable text under CSP; put clickable https:// links in actions and local http:// or clickable dual PC/mobile links in reply or as copyable URLs. Provide either markdown or html, not both." },
            html: { type: "string", minLength: 1, maxLength: HTML_LIMIT, description: "Self-contained responsive HTML for custom layouts, charts, or interactive visuals; see visual-delivery. Provide either markdown or html, not both." },
            actions: { type: "array", maxItems: 12, items: {
              type: "object", additionalProperties: false, required: ["id", "kind", "label"],
              properties: {
                id: { type: "string", minLength: 1, maxLength: 80, description: "Unique within the card." },
                kind: { type: "string", enum: ["choose", "open"] },
                label: { type: "string", minLength: 1, maxLength: 100 },
                replyText: { type: "string", minLength: 1, maxLength: 500, description: "Choose only: exact reply for confirmation. Defaults to label." },
                target: { type: "string", maxLength: 2048, description: "Open only: required HTTPS URL." },
                primary: { type: "boolean" },
              },
            } },
          },
        },
        async execute(_id, params, _signal, _onUpdate, ctx) {
          const session = ctx.sessionManager;
          return deliverReply({ branch: session.getBranch(), card: true, text: params.takeaway, env, busyUntil }, () => {
            const presentation = savePresentation(params, session.getSessionId(), env);
            return { content: [text(`Card delivered: ${presentation.title}`)], details: { presentation } };
          });
        },
      });

      // Segno writes only in its home, and never through a link out of it (user, 2026-10-21).
      pi.on("tool_call", (event, ctx) => {
        const reason = writeRefusal(event, { cwd: ctx?.cwd, env });
        return reason ? { block: true, reason } : undefined;
      });

      // Roo's reminder: a turn the user opened waits for a reply.
      const wait = createReplyWait();
      pi.on("message_start", (event) => {
        const message = event?.message;
        if (!wait.message(message)) return;
        // A queued message can reach the runtime after another reply was sent.
        const at = message.timestamp;
        recordUserMessage(env, Number.isSafeInteger(at) && at > 0 ? at : undefined);
      });
      pi.on("tool_execution_end", (event) => wait.toolEnd(event));
      pi.on("agent_settled", () => {
        if (!wait.settled()) return;
        pi.sendMessage({ customType: REPLY_REMINDER_TYPE, content: REPLY_REMINDER, display: false }, { deliverAs: "followUp", triggerTurn: true });
      });

      pi.registerTool({
        name: "sent_messages",
        label: "Sent messages",
        searchKeywords: ["sent", "told", "already", "reply", "보낸", "톡", "꺼낸"],
        description:
          "What actually reached the user from you (reply) in the last days, from the record of what was sent: one " +
          "line each, or each in full when you give a keyword. Check here, not from memory, whether you already " +
          "brought something up.",
        parameters: {
          type: "object", additionalProperties: false,
          properties: {
            days: { type: "integer", minimum: 1, maximum: 60 },
            keyword: { type: "string" },
          },
        },
        async execute(_id, params) {
          const days = params?.days ?? 2;
          const keyword = params?.keyword ?? "";
          const rows = sentMessages({ days, keyword, env });
          return { content: [text(sentText(rows, { days, keyword }))], details: { rows } };
        },
      });

      pi.registerTool({
        name: "user_schedule",
        label: "Schedule",
        searchKeywords: ["schedule", "calendar", "deadline", "today", "tomorrow", "일정", "달력", "마감"],
        description:
          "The user's schedule from the sources in your settings (calendar ICS addresses, .ics files, schedule " +
          "files), read where they are: today's and/or tomorrow's items by the real date, and any source that " +
          "could not be read. To add or remove a source, change your settings (schedule.sources).",
        parameters: {
          type: "object", additionalProperties: false,
          properties: { which: { type: "string", enum: ["today", "tomorrow", "both"] } },
        },
        async execute(_id, params) {
          return { content: [text(await showSchedule(params?.which ?? "both", { env }))] };
        },
      });

      pi.registerTool({
        name: "wake_wish",
        label: "Wake wish",
        searchKeywords: ["wake", "wish", "heartbeat", "reflect", "later", "깨워", "하트비트", "다음에"],
        description:
          "When you next want to look in, and why: minutes from now, HH:MM (the next one; a time already past " +
          "today is tomorrow) or an ISO 8601 time. Until then no heartbeat tick comes; you rest (unless your " +
          "heartbeat.quietDuringWish setting is off: then the ticks keep coming, a reflect as a plain tick). " +
          "The first tick at or after that time comes with action=reflect and your reason. The user, a lead's " +
          "ending, a greeting, a tick with a greeting catch-up or a schedule nudge, and sleep still wake you. At " +
          "most six hours from now; a later time is cut to six. Setting it again replaces the earlier one.",
        parameters: {
          type: "object", additionalProperties: false, required: ["when", "reason"],
          properties: {
            when: { type: "string", minLength: 1, description: "Minutes, HH:MM or an ISO 8601 time." },
            reason: { type: "string", description: "One line: what you want to look at then." },
          },
        },
        async execute(_id, params) {
          const wish = setWakeWish({ target: params.when, reason: params.reason }, { env });
          return { content: [text(`WAKE_WISH_SET wishAt=${wish.wishAt}`)], details: wish };
        },
      });

      pi.registerTool({
        name: "inbox_list",
        label: "Inbox",
        searchKeywords: ["inbox", "issue", "bug", "report", "ticket", "인박스", "버그", "리포트"],
        description:
          "The issues you keep: bug reports from other chats, things the user handed over, work it " +
          "set aside. 'open' means still somebody's work (open, in-progress, waiting). Each row says " +
          "its id, status, title, reporter and the lead it is linked to.",
        parameters: {
          type: "object", additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["open", ...INBOX_STATUSES] },
            source: { type: "string" },
            unlinked: { type: "boolean", description: "Only the items no lead holds yet." },
            limit: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        async execute(_id, params) {
          const list = inbox();
          try {
            const items = list.list({ ...(params.status ? { status: params.status } : {}),
              ...(params.source ? { source: params.source } : {}), ...(params.unlinked === true ? { unlinked: true } : {}),
              ...(params.limit ? { limit: params.limit } : {}) });
            const counts = list.counts();
            return {
              content: [text(items.length ? `${items.map(itemLine).join("\n")}\n\nopen: ${counts.open ?? 0}` : `Nothing in the inbox yet.\nopen: ${counts.open ?? 0}`)],
              details: { items, counts },
            };
          } finally { list.close(); }
        },
      });

      pi.registerTool({
        name: "inbox_add",
        label: "Add to inbox",
        searchKeywords: ["inbox", "issue", "bug", "report", "add", "인박스", "추가"],
        description:
          "Put one issue in the inbox so it does not get lost: what it is, as a short title, and the " +
          "details. The person's own words go in the body as they said them.",
        parameters: {
          type: "object", additionalProperties: false, required: ["title"],
          properties: {
            title: { type: "string", minLength: 1 },
            body: { type: "string" },
            reporter: { type: "string" },
            status: { type: "string", enum: [...INBOX_STATUSES] },
          },
        },
        async execute(_id, params) {
          const list = inbox();
          try {
            const { item, duplicate } = list.add({ title: params.title, body: params.body ?? "", source: "agent",
              reporter: params.reporter, status: params.status ?? "open" });
            return { content: [text(`${duplicate ? "Already there" : "Added"}: ${itemLine(item)}`)], details: { item, duplicate } };
          } finally { list.close(); }
        },
      });

      pi.registerTool({
        name: "inbox_update",
        label: "Update inbox",
        searchKeywords: ["inbox", "issue", "status", "link", "close", "인박스", "상태", "닫기"],
        description:
          "Move one issue: its status (open, in-progress, waiting, done, dropped), the lead conversation " +
          "it is handed to, or a line about what happened. Closing is status done or dropped.",
        parameters: {
          type: "object", additionalProperties: false, required: ["id"],
          properties: {
            id: { type: "string", minLength: 1 },
            status: { type: "string", enum: [...INBOX_STATUSES] },
            leadSessionId: { type: "string" },
            note: { type: "string" },
            title: { type: "string" },
          },
        },
        async execute(_id, params) {
          const list = inbox();
          try {
            const item = list.update(params.id, {
              ...(params.status ? { status: params.status } : {}),
              ...(params.leadSessionId ? { leadSessionId: params.leadSessionId } : {}),
              ...(params.note ? { note: params.note } : {}),
              ...(params.title ? { title: params.title } : {}),
            });
            return { content: [text(itemLine(item))], details: { item } };
          } finally { list.close(); }
        },
      });
    },
  }];
}

export default createCompanionHomeFactories;
