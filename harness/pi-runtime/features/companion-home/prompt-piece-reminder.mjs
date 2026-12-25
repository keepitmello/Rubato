// A non-blocking harness notice emitted when a companion writes one of its own prompt pieces or a
// lead-role prompt without having opened the matching skill in this run:
// - Own prompt pieces (prompt/<piece>.md, memory/MEMORY.md, companion_settings proposals) -> `prompting-principles`
// - Lead-role prompts (prompt/lead-roles/*.md) -> `harness-engineering` (never `prompting-principles`, which excludes leads)
// Delivered as a separate hidden steer message (`triggerTurn: false`, `deliverAs: "steer"`), never
// concatenated into `tool_result.content` (preserving tool-output trust boundaries).
//
// Only a companion session loads this (bootstrap.mjs adds companion-home for RUBATO_PI_ROLE=companion),
// so a lead or any other conversation never sees it. A run that already opened the skill is not
// reminded again; the next run, which is a new turn, is.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { activeSkillReads, opensSkillCall } from "../session-link/model-guide-runtime.mjs";
import { segnoPaths } from "./home.mjs";
import { PIECES } from "./pieces.mjs";

export const PIECE_SKILL = "prompting-principles";
export const LEAD_ROLE_SKILL = "harness-engineering";
export const PIECE_REMINDER_TYPE = "rubato-companion.prompt-piece-reminder";
export const PIECE_REMINDER = `I am editing my own prompt. Open the ${PIECE_SKILL} skill first. ` +
  "Rewrite the section in my own words, the way I want to be, rather than adding a patch or pasting the user's words verbatim.";
export const LEAD_ROLE_REMINDER = `I am editing a lead role prompt. Open the ${LEAD_ROLE_SKILL} skill first. ` +
  "Keep one canonical rule per topic and preserve lead scope instead of piling patches on.";

const PIECE_NAMES = Object.freeze(PIECES.filter((piece) => piece.editable && piece.id !== "memory").map((piece) => piece.id));
const WRITING_TOOLS = Object.freeze({ write: "path", edit: "path" });

/** The files that are the companion's own pieces: absolute paths, and the folder of lead-role pieces. */
export function pieceFiles(env = process.env) {
  const { home, resident } = segnoPaths(env);
  const files = new Set([resident, ...PIECE_NAMES.map((name) => path.join(home, "prompt", `${name}.md`))]);
  // A registered companion's own mapping of a piece to a file elsewhere.
  try {
    for (const file of Object.values(JSON.parse(env.RUBATO_COMPANION_PROMPT_FILES || "{}")))
      if (typeof file === "string" && path.isAbsolute(file)) files.add(path.resolve(file));
  } catch { /* an unreadable mapping names no extra files */ }
  const roles = path.join(home, "prompt", "lead-roles");
  return { files, roles };
}

function classifyFile(file, { files, roles }) {
  const target = path.resolve(file);
  if (files.has(target)) return "piece";
  if (path.dirname(target) === roles && target.endsWith(".md")) return "lead-role";
  return null;
}

/** Every piece file that exists now, with a fingerprint of its text (null for one not there). */
function fingerprints(pieces) {
  const found = new Map();
  const names = new Set(pieces.files);
  try { for (const name of readdirSync(pieces.roles)) if (name.endsWith(".md")) names.add(path.join(pieces.roles, name)); } catch { /* no lead-roles folder */ }
  for (const file of names) {
    try { found.set(file, createHash("sha1").update(readFileSync(file)).digest("hex")); } catch { found.set(file, null); }
  }
  return found;
}

function changedKinds(before, after, pieces) {
  const kinds = new Set();
  for (const [file, hash] of after) {
    if (before.get(file) !== hash) {
      const kind = classifyFile(file, pieces);
      if (kind) kinds.add(kind);
    }
  }
  return kinds;
}

/** Whether this call writes a piece by what it says it does (not for a shell: that one is judged by the files). */
function namedKinds(event, cwd, pieces) {
  const kinds = new Set();
  const record = (target) => {
    if (typeof target !== "string" || !target.trim()) return;
    const kind = classifyFile(path.resolve(cwd, target.trim().replace(/^@/, "")), pieces);
    if (kind) kinds.add(kind);
  };
  const field = WRITING_TOOLS[event?.toolName];
  if (field) {
    record(event.input?.[field]);
    return kinds;
  }
  if (event?.toolName === "apply_patch" && typeof event.input?.input === "string") {
    for (const match of event.input.input.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
      record(match[1]);
    }
    return kinds;
  }
  if (event?.toolName === "companion_settings") {
    if (event.input?.action === "propose" && (typeof event.input?.proposal?.piece === "string" || Array.isArray(event.input?.proposal?.items))) {
      kinds.add("piece");
    }
  }
  return kinds;
}

export function opensSkill(event, name = PIECE_SKILL) {
  return opensSkillCall(event, name);
}

export function installPromptPieceReminder(pi, { env = process.env } = {}) {
  const openedSkills = new Set();
  const shellsBefore = new Map();
  const pieces = () => pieceFiles(env);
  const hasSkill = (ctx, skill) => openedSkills.has(skill) || Boolean(activeSkillReads(ctx)?.hasNativeSkill?.(skill));
  const sendNotice = (skill, content) => {
    if (typeof pi.sendMessage !== "function") return;
    pi.sendMessage({
      customType: PIECE_REMINDER_TYPE,
      content,
      display: false,
      details: { skill },
    }, { triggerTurn: false, deliverAs: "steer" });
  };
  pi.on("agent_start", () => { openedSkills.clear(); shellsBefore.clear(); });
  pi.on("tool_call", (event, ctx) => {
    if (event?.toolName === "bash") shellsBefore.set(event.toolCallId, fingerprints(pieces()));
    return undefined;
  });
  pi.on("tool_result", (event, ctx) => {
    const before = shellsBefore.get(event?.toolCallId);
    shellsBefore.delete(event?.toolCallId);
    if (!event?.isError) {
      if (opensSkill(event, PIECE_SKILL)) openedSkills.add(PIECE_SKILL);
      if (opensSkill(event, LEAD_ROLE_SKILL)) openedSkills.add(LEAD_ROLE_SKILL);
    }
    const set = pieces();
    const kinds = before
      ? changedKinds(before, fingerprints(set), set)
      : namedKinds(event, ctx?.cwd || segnoPaths(env).home, set);
    if (kinds.has("piece") && !hasSkill(ctx, PIECE_SKILL)) {
      sendNotice(PIECE_SKILL, PIECE_REMINDER);
    }
    if (kinds.has("lead-role") && !hasSkill(ctx, LEAD_ROLE_SKILL)) {
      sendNotice(LEAD_ROLE_SKILL, LEAD_ROLE_REMINDER);
    }
    return undefined;
  });
}
