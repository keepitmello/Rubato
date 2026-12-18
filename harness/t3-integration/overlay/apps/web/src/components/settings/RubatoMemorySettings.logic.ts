import type { DreamModel, DreamReasoning, DreamRunDetail, MemoryStoreSummary } from "../../state/rubatoMemory";

export type SkillModelStage = "find" | "draft";

function normalizedLeaf(slug: string): string {
  const trimmed = slug.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0) return trimmed.toLowerCase();
  const provider = trimmed.slice(0, slash).toLowerCase();
  const rest = trimmed.slice(slash + 1);
  if (provider === "agy") {
    const inner = rest.lastIndexOf("/");
    return (inner >= 0 ? rest.slice(inner + 1) : rest).toLowerCase();
  }
  return rest.toLowerCase();
}

function slugsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const pa = a.trim().split("/")[0]?.toLowerCase() ?? "";
  const pb = b.trim().split("/")[0]?.toLowerCase() ?? "";
  return pa === pb && normalizedLeaf(a) === normalizedLeaf(b);
}

/**
 * Resolve a dream/title model slug against the live available model catalogue.
 * Maps canonical aliases (such as `agy/main/gemini-4-neon`) to the live catalogue slug, or returns
 * `null` when no matching model exists in the current catalogue.
 */
export function resolveDreamCatalogueSlug(
  slug: string,
  catalogue: ReadonlyArray<{ readonly slug: string }>,
): string | null {
  const exact = catalogue.find((item) => item.slug === slug);
  if (exact) return exact.slug;
  const matches = catalogue.filter((item) => slugsMatch(slug, item.slug));
  if (matches.length === 0) return null;
  const preferred =
    matches.find((item) => !/-sub\d*$/i.test(item.slug) && !/\/sub\d*\//i.test(item.slug))
    ?? matches[0];
  return preferred?.slug ?? null;
}

/**
 * Filter an auto-default title or dream ladder strictly to models present in the live catalogue so
 * default rows never show models absent from the user's available list. When `catalogue` is empty
 * (not loaded yet), returns `ladder` unchanged; if filtering removes every default while the
 * catalogue has models, falls back to the first available model in `catalogue`.
 */
export function filterDefaultLadderToCatalogue(
  ladder: readonly DreamModel[],
  catalogue: ReadonlyArray<{ readonly slug: string }>,
): readonly DreamModel[] {
  if (catalogue.length === 0) return ladder;
  const kept: DreamModel[] = [];
  const seen = new Set<string>();
  for (const entry of ladder) {
    const resolved = resolveDreamCatalogueSlug(entry.model, catalogue);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    kept.push({ model: resolved, reasoning: entry.reasoning });
  }
  if (kept.length === 0 && catalogue[0]) {
    kept.push({ model: catalogue[0].slug, reasoning: null });
  }
  return kept;
}

export interface RecommendedSkillModel {
  readonly providerLabel: string;
  readonly model: string;
  readonly name: string;
  readonly reasoning: DreamReasoning;
}

interface ProviderRecommendationRule {
  readonly providerLabel: string;
  readonly reasoning: DreamReasoning;
  readonly match: (slug: string) => number; // lower positive score wins; 0 means no match
}

const FIND_RULES: readonly ProviderRecommendationRule[] = [
  {
    providerLabel: "Gemini",
    reasoning: "low",
    match: (slug) =>
      slug === "agy/main/gemini-helium" ? 1
      : slug === "agy/gemini-helium" ? 2
      : slug.startsWith("agy/") && slug.endsWith("/gemini-helium") ? 3
      : slug === "agy/main/gemini-4-hydrogen" ? 4
      : slug === "agy/gemini-4-hydrogen" ? 5
      : slug.startsWith("agy/") && slug.endsWith("/gemini-4-hydrogen") ? 6
      : 0,
  },
  {
    providerLabel: "GPT",
    reasoning: "low",
    match: (slug) => (slug === "openai-codex/gpt-6-luna" ? 1 : 0),
  },
  {
    providerLabel: "Claude",
    reasoning: "low",
    match: (slug) => (slug === "anthropic/claude-haiku-5-5" ? 1 : 0),
  },
];

const DRAFT_RULES: readonly ProviderRecommendationRule[] = [
  {
    providerLabel: "Gemini",
    reasoning: "medium",
    match: (slug) =>
      slug === "agy/main/gemini-4-neon" ? 1
      : slug === "agy/gemini-4-neon" ? 2
      : slug.startsWith("agy/") && slug.endsWith("/gemini-4-neon") ? 3
      : 0,
  },
  {
    providerLabel: "GPT",
    reasoning: "medium",
    match: (slug) =>
      slug === "openai-codex/gpt-6.2-sol" ? 1
      : slug === "openai-codex/gpt-6.1-sol" ? 2
      : 0,
  },
  {
    providerLabel: "Claude",
    reasoning: "high",
    match: (slug) => (slug === "anthropic/claude-opus-5-5" ? 1 : 0),
  },
];

/** Picks one recommended model per connected provider from the live catalogue for skill finding or drafting. */
export function recommendedSkillModels(
  catalogue: ReadonlyArray<{ readonly slug: string; readonly name: string }>,
  stage: SkillModelStage,
): RecommendedSkillModel[] {
  const rules = stage === "find" ? FIND_RULES : DRAFT_RULES;
  const out: RecommendedSkillModel[] = [];
  for (const rule of rules) {
    let best: { readonly slug: string; readonly name: string; readonly score: number } | null = null;
    for (const item of catalogue) {
      const score = rule.match(item.slug);
      if (score > 0 && (best === null || score < best.score)) {
        best = { slug: item.slug, name: item.name, score };
      }
    }
    if (best) {
      out.push({
        providerLabel: rule.providerLabel,
        model: best.slug,
        name: best.name,
        reasoning: rule.reasoning,
      });
    }
  }
  return out;
}

/** Puts a recommended model at the top of the ladder (deduplicated) while keeping fallbacks intact. */
export function applyRecommendedSkillModel(
  current: readonly DreamModel[] | null | undefined,
  pick: Pick<RecommendedSkillModel, "model" | "reasoning">,
): DreamModel[] {
  const rest = (current ?? []).filter((entry) => entry.model !== pick.model);
  return [{ model: pick.model, reasoning: pick.reasoning }, ...rest].slice(0, 8);
}

/** Just what matching needs from an app project. */
export interface ProjectLike {
  readonly workspaceRoot: string;
}

/**
 * The app project a store's conversation belongs in: one opened at a folder the store serves, else
 * one opened inside such a folder (the shallowest). A store with no known folder has none.
 */
export function projectForStore<P extends ProjectLike>(
  projects: readonly P[],
  roots: readonly string[] | null,
): P | null {
  if (!roots || roots.length === 0) return null;
  const exact = projects.find((project) => roots.includes(project.workspaceRoot));
  if (exact) return exact;
  const inside = projects.filter((project) =>
    roots.some((root) => project.workspaceRoot.startsWith(`${root}/`)),
  );
  return inside.toSorted((a, b) => a.workspaceRoot.length - b.workspaceRoot.length)[0] ?? null;
}

/**
 * What a new thread about a memory starts with: where it is, the file or dream run asked about, and
 * how to change it. The question itself is left for the user to type.
 */
export function chatPrompt(
  store: Pick<MemoryStoreSummary, "store" | "repo">,
  about: { readonly file?: string; readonly run?: Pick<DreamRunDetail, "runId" | "sources"> } = {},
): string {
  const lines = [`About the \`${store.store}\` memory${store.repo ? ` (\`${store.repo}\`)` : ""}. Change it with the memory tools, so every edit is committed with its reason.`];
  if (about.file) lines.push(`- The file: \`${about.file}\``);
  if (about.run) {
    lines.push(`- The dream run \`${about.run.runId}\``);
    if (about.run.sources.report) lines.push(`- Its report: ${about.run.sources.report}`);
    if (store.repo && about.run.sources.range)
      lines.push(`- What it changed: \`git -C ${store.repo} diff ${about.run.sources.range.base} ${about.run.sources.range.head}\``);
  }
  return `${lines.join("\n")}\n\n`;
}

/** The text of a file a diff adds, front matter left out. */
export function addedContent(diff: string): string {
  const rows = diff.split("\n");
  const start = rows.findIndex((row) => row.startsWith("@@"));
  if (start === -1) return "";
  const text = rows
    .slice(start + 1)
    .filter((row) => row.startsWith("+"))
    .map((row) => row.slice(1))
    .join("\n");
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}
