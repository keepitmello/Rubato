import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { discoverAntigravitySkills } from "./Drivers/AntigravitySkills.ts";

const MAX_INLINE_SKILL_BYTES = 256 * 1024;

// Matches composer `$skill` chips (`ClaudeSkillDispatch.ts` / `composerInlineTokens.ts`),
// excluding currency amounts like `$100` or `$5k`.
const DOLLAR_SKILL_PATTERN =
  /(^|\s)\p{Sc}(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)/gu;

// Matches explicit `/skill` tokens at line/whitespace boundaries that are NOT file paths
// (rejects `/foo/bar` by requiring whitespace, punctuation, or end-of-string right after).
const SLASH_SKILL_PATTERN =
  /(^|\s)\/(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=$|[\s,.:;!?)\]}'"])/gu;

const SAFE_SKILL_DIR_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

export function extractAgySkillMentions(text: string): ReadonlyArray<string> {
  const hits: Array<{ readonly index: number; readonly name: string }> = [];
  for (const pattern of [DOLLAR_SKILL_PATTERN, SLASH_SKILL_PATTERN]) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const name = match[2];
      if (name) hits.push({ index: match.index, name });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const ordered: Array<string> = [];
  for (const hit of hits) {
    const key = hit.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(hit.name);
  }
  return ordered;
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function formatInlineSkill(name: string, location: string, body: string): string {
  return `<skill name="${escapeXmlAttr(name)}" location="${escapeXmlAttr(location)}">\n${body.trim()}\n</skill>`;
}

const readSkillBody = Effect.fnUntraced(function* (skillPath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* fileSystem.stat(skillPath).pipe(Effect.orElseSucceed(() => undefined));
  if (info?.type !== "File" || info.size > BigInt(MAX_INLINE_SKILL_BYTES)) return undefined;
  return yield* fileSystem
    .readFileString(skillPath)
    .pipe(Effect.orElseSucceed(() => undefined));
});

const resolveFallbackAgentsSkill = Effect.fnUntraced(function* (
  userHome: string,
  mentionName: string,
) {
  if (!SAFE_SKILL_DIR_NAME.test(mentionName)) return undefined;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidate = path.join(userHome, ".agents", "skills", mentionName, "SKILL.md");
  const info = yield* fileSystem.stat(candidate).pipe(Effect.orElseSucceed(() => undefined));
  return info?.type === "File" ? { name: mentionName, path: candidate } : undefined;
});

/**
 * Resolves `$skill` and `/skill` mentions in an Antigravity ACP turn and prepends
 * each matched SKILL.md body as a `<skill>` block. Non-skill slash commands such as
 * `/compact` are left untouched so ACP native slash-command detection still handles them.
 */
export const expandAgySkillMentions = Effect.fn("expandAgySkillMentions")(function* (input: {
  readonly text: string;
  readonly inlineContextLength?: number;
  readonly cwd: string;
  readonly userHome: string;
  readonly profileDirectory: string;
}): Effect.fn.Return<string, never, FileSystem.FileSystem | Path.Path> {
  const offset =
    typeof input.inlineContextLength === "number" && input.inlineContextLength > 0
      ? Math.min(input.inlineContextLength, input.text.length)
      : 0;
  const userBody = input.text.slice(offset);
  const mentions = extractAgySkillMentions(userBody);
  if (mentions.length === 0) return input.text;

  const discovered = yield* discoverAntigravitySkills({
    cwd: input.cwd,
    userHome: input.userHome,
    profileDirectory: input.profileDirectory,
    expandsHome: true,
  }).pipe(Effect.orElseSucceed(() => [] as const));

  const byName = new Map<string, { readonly name: string; readonly path: string }>();
  for (const skill of discovered) {
    const key = skill.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, { name: skill.name, path: skill.path });
  }

  const blocks: Array<string> = [];
  for (const mention of mentions) {
    const target =
      byName.get(mention.toLowerCase()) ??
      (yield* resolveFallbackAgentsSkill(input.userHome, mention));
    if (!target) continue;
    const body = yield* readSkillBody(target.path);
    if (!body || !body.trim()) continue;
    blocks.push(formatInlineSkill(target.name, target.path, body));
  }

  if (blocks.length === 0) return input.text;
  const prefix = input.text.slice(0, offset);
  return `${prefix}${blocks.join("\n\n")}\n\n${userBody}`;
});
