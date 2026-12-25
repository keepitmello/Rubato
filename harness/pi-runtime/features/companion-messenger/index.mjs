// Segno's settings by talking (`companion_settings`), and its hands on Telegram, ported from Roo's
// telegram_reply, react and edit_message (~/.claude/roo-channel/pi-roo/roo-runtime.ts,
// plugins/telegram-daemon/telegram-tools.ts).
//
// A profile enables its Telegram transport with `telegram: true`. Sending always belongs to
// `reply` (companion-home); these tools only react to or edit existing transport messages.
//
// Segno writes; the engine's resident messenger decides. Each tool is a thin call into the
// engine's `sessionLink.telegramSend`, which hands the request to the messenger
// (harness/companion/messenger): what is addressed to the person goes out at once and answers with
// its message ids, and anything addressed to another chat waits there until the person approves
// it. The rule is in the code, not in a prompt: this file has no path to Telegram.
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { generateCodexImage, IMAGE_MODELS, resolveCodexImageModel } from "../media-tools/src/imagegen/codex.js";

export const TELEGRAM_SEND_TOOL = "telegram_send";
export const TELEGRAM_REACT_TOOL = "telegram_react";
export const TELEGRAM_EDIT_TOOL = "telegram_edit";
// Sending to the person belongs to reply; these only act on an existing Telegram message.
export const TELEGRAM_TOOL_NAMES = Object.freeze([TELEGRAM_REACT_TOOL, TELEGRAM_EDIT_TOOL]);
/** Segno's settings by talking (harness/companion/settings.mjs, skill companion-settings). */
export const COMPANION_SETTINGS_TOOL = "companion_settings";

const IMAGE_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/**
 * action "icon": the companion's sidebar line icon from its picture (harness/companion/line-icon). The
 * engine says what to draw from, the image model draws on this session's ChatGPT login (the one thing
 * the engine cannot reach), and the engine traces and keeps the result.
 */
export async function drawLineIcon({ sessionLink, sessionId, registry, signal, generate = generateCodexImage }) {
  const plan = await sessionLink.companionSettings({ sessionId, action: "icon" });
  if (!plan?.picture) return plan;
  const resolved = resolveCodexImageModel(registry);
  if (!resolved.ok) return { error: "no-image-login", message: resolved.reason };
  const images = await Promise.all(plan.images.map(async (file) => ({
    data: (await readFile(file)).toString("base64"), mimeType: IMAGE_MIME[extname(file).toLowerCase()] ?? "image/png" })));
  const drawn = await generate({ registry, model: resolved.model, imageModel: IMAGE_MODELS.edit, prompt: plan.prompt, images,
    size: plan.size, quality: plan.quality, signal });
  if (!drawn.ok) return { error: drawn.reason, message: drawn.message };
  const dir = await mkdtemp(join(tmpdir(), "rubato-line-icon-"));
  try {
    const strip = join(dir, "strip.png");
    await writeFile(strip, Buffer.from(drawn.data, "base64"));
    return await sessionLink.companionSettings({ sessionId, action: "icon", icon: { strip, accent: plan.accent, source: plan.source } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function text(value) {
  return { type: "text", text: value };
}

const TO = { type: "string", description: "The chat id or title of another chat. Leave it out for the person's own chat." };
const NAME = { type: "string", description: "What to call that chat in the approval the person sees." };

/** What the model reads back: Roo's "sent (id: …)", or that it waits for the person. */
export function describeResult(row) {
  if (!row) return "Nothing was sent.";
  if (row.state === "held") return `Held for the person's approval before it goes anywhere (${row.id}). It is sent only if they approve it.`;
  if (row.state === "queued") return row.note ?? "Queued for the person's Telegram.";
  if (row.op === "react") return "reacted";
  if (row.op === "edit") return `edited (id: ${row.messageId})`;
  const ids = row.messageIds ?? [];
  const note = row.note ?? "";
  return ids.length === 1 ? `sent (id: ${ids[0]})${note}` : `sent ${ids.length} parts (ids: ${ids.join(", ")})${note}`;
}

export function createCompanionMessengerFactories({ sessionLink, telegram = false } = {}) {
  const telegramTools = telegram === true && typeof sessionLink?.telegramSend === "function";
  const settingsTool = typeof sessionLink?.companionSettings === "function";
  if (!telegramTools && !settingsTool) return [];
  const call = async (request, ctx) => {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    const row = await sessionLink.telegramSend({ ...request, ...(sessionId ? { sessionId } : {}) });
    return { content: [text(describeResult(row))],
      details: { id: row?.id, state: row?.state, target: row?.target, ...(row?.messageIds ? { messageIds: row.messageIds } : {}) } };
  };
  return [{
    name: "companion-messenger",
    factory: (pi) => {
      if (telegramTools) registerTelegramTools(pi, call);
      if (settingsTool) registerSettingsTool(pi, sessionLink, telegramTools);
    },
  }];
}

function registerTelegramTools(pi, call) {
  pi.registerTool({
    name: TELEGRAM_REACT_TOOL,
    label: "Telegram reaction",
    searchKeywords: ["telegram", "react", "reaction", "emoji", "반응", "이모지"],
    description:
      "Put one emoji reaction on a Telegram message: by default the person's latest message to you. " +
      "Telegram accepts only its reaction emoji (👍 ❤ 🔥 🥰 👏 😁 🤔 😢 🙏 👌 😴 🤗 and the like). A reaction in another chat waits for the person's approval.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["emoji"],
      properties: {
        emoji: { type: "string", minLength: 1, description: "One reaction emoji." },
        message_id: { type: "integer", description: "The message to react to (the message attribute of a channel message). Default: the person's latest." },
        to: TO,
        name: NAME,
      },
    },
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return call({ op: "react", emoji: params.emoji, messageId: params.message_id, to: params.to, name: params.name }, ctx);
    },
  });
  pi.registerTool({
    name: TELEGRAM_EDIT_TOOL,
    label: "Telegram edit",
    searchKeywords: ["telegram", "edit", "fix", "correct", "message", "수정", "고치기"],
    description:
      "Change a Telegram message you sent, by its message id. This edits that transport copy, not the app history. " +
      "An edit in another chat waits for the person's approval; use reply to send new words to the person.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["message_id", "text"],
      properties: {
        message_id: { type: "integer", description: "The id of your message." },
        text: { type: "string", minLength: 1, description: "The message's new text." },
        to: TO,
        name: NAME,
      },
    },
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return call({ op: "edit", messageId: params.message_id, text: params.text, to: params.to, name: params.name }, ctx);
    },
  });
}

function registerSettingsTool(pi, sessionLink, telegram) {
  let reviewId = randomUUID();
  pi.on?.("agent_start", () => { reviewId = randomUUID(); });
  const edit = {
    piece: { type: "string" }, label: { type: "string", maxLength: 120 },
    before: { type: "string" }, after: { type: "string" },
    mode: { type: "string", enum: ["patch", "rewrite"] },
    summary: { type: "string", maxLength: 400 },
    updateIds: { type: "array", items: { type: "string", maxLength: 120 }, maxItems: 32 },
    resetCompanion: { type: "boolean" },
  };
  const editRequired = ["piece", "label", "before", "after"];
  pi.registerTool({
    name: COMPANION_SETTINGS_TOOL,
    label: "Companion settings",
    searchKeywords: ["settings", "setting", "heartbeat", "greeting", "schedule", "prompt", "updates", "proposal", "summary", "onboarding", "picture", "icon",
      ...(telegram ? ["voice", "telegram", "pair"] : []),
      "설정", "하트비트", "인사", "일정", "업데이트", "고치기", "프사", "첫 만남", ...(telegram ? ["목소리"] : [])],
    description:
      "Read or change your own settings, the ones in Settings › Companion: heartbeat (quietHours also covers greetings and document reports), greetings (morningTime/nightTime HH:MM local), schedule sources, prompts.autoProposeUpdates (automatic upstream prompt update proposals)" +
      (telegram ? ", Telegram (on/off, approval hold, voice, pairing)" : "") + ", and propose changes to who you are. Open the companion-settings skill first: " +
      "it says what each one does. action \"show\" gives the current values, your two profile cards and your first meeting if it is still on " +
      "(or one prompt piece's text with piece=<id>); action \"change\" applies a settings patch, checked by the same rules as the Settings page. " +
      "action \"propose\" puts all edits from one review in one card (proposal.items), or proposes one picture. " +
      "Only the user can apply edits. Use action \"proposals\" to read cards and outcomes. action \"acknowledge\" with piece=<id> keeps the current piece and marks pending default updates resolved. " +
      "action \"summary\" writes your two profile cards. action \"onboarding\" records your first meeting. " +
      "action \"icon\" draws your sidebar icon from your picture as a line drawing; it takes no other field. " +
      "Only a user turn permits settings changes, acknowledge, or onboarding. Action \"settlement\" updates first-week bookkeeping on any turn." +
      (telegram ? " The bot token and the Fish Audio key are set here too (botToken, fishKey)." : ""),
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["show", "change", "propose", "proposals", "acknowledge", "summary", "onboarding", "settlement", "icon"] },
        piece: { type: "string", description: "With show or acknowledge: the id of one prompt piece." },
        change: {
          type: "object",
          description: telegram
            ? "With change: { companion?: <settings patch>, telegram?: <Telegram settings patch>, botToken?: string, " +
              "fishKey?: string|null, pairing?: \"pair\"|\"unpair\", personaReview?: true }."
            : "With change: { companion?: <settings patch>, personaReview?: true }.",
        },
        proposal: {
          type: "object",
          properties: {
            items: { type: "array", minItems: 1, items: { type: "object", properties: edit, required: editRequired, additionalProperties: false } },
            ...edit, image: { type: "string" }, target: { type: "string", enum: ["avatar", "icon"] },
          },
          description: "With propose: { items: [{ piece, label, before, after }, ...] } across any editable pieces. " +
            "Use disjoint excerpts in the same piece. A single edit also works. before is an exact excerpt of the piece now (found once) " +
            "or \"\" when initializing an empty optional piece (work). Optional: mode ('patch'|'rewrite'), summary (what personalization was kept), " +
            "updateIds (upstream update IDs resolved by this edit), resetCompanion: true (on work only, atomically writes work.md and resets companion.md). " +
            "Or { image: <absolute path of a picture you made>, label } for your profile picture. " +
            "A sidebar icon comes from action \"icon\"; an icon you made yourself is { target: 'icon', image: <absolute path of the SVG or PNG>, label }. " +
            "label is a short title in the user's language, e.g. \"말투\".",
        },
        summary: {
          type: "object",
          description: "With summary: { who?: { line?, nature?, speech?, bond? }, me?: { work?, now?, talk?, trust? } }, each a short line in the user's language.",
        },
        settlement: { type: "object", description: "First-week bookkeeping only, on any turn. Partial fields from companion-first-week; graduate: true to finish." },
        onboarding: {
          type: "object",
          description: "Rename the built-in companion with onboarding: { set: { name } }. First meeting: { set?: { name?, callsUser?, work?, relationship?, look?, speech?, closeness? }, defer?: [keys], finish?: true }.",
        },
      },
    },
    async execute(_id, params, signal, _onUpdate, ctx) {
      const sessionId = ctx?.sessionManager?.getSessionId?.();
      if (params.action === "icon") {
        const drawn = await drawLineIcon({ sessionLink, sessionId, registry: ctx?.modelRegistry, signal });
        return { content: [text(JSON.stringify(drawn, null, 2))], details: drawn };
      }
      const answer = await sessionLink.companionSettings({ sessionId, action: params.action, piece: params.piece, change: params.change,
        ...(params.action === "propose" && { reviewId }), proposal: params.proposal, summary: params.summary, onboarding: params.onboarding, settlement: params.settlement });
      return { content: [text(JSON.stringify(answer, null, 2))], details: answer };
    },
  });
}

export default createCompanionMessengerFactories;
