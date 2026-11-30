import { QUOTED, symptomBodies, verbatimSegments } from "./verbatim"
import type { Git } from "./runner"

// The landing gate: what a model job wrote is checked by the runner before it reaches the store. The
// model is trusted with judgement, not with the store's invariants, so the invariants are mechanical:
//
// - the user's words survive byte for byte (verbatim.ts),
// - a `decisions/` or `reference/` record keeps `## Conclusion`,
// - a record stays under its folder's size cap, or shrinks when it is already over,
// - a `read_only: true` record is not changed or removed, in any folder,
// - one run retires (deletes or archives) at most about a tenth of the store,
// - every changed path is named in the report the user reads.
//
// A file that fails is refused and stays as it was; a run that retires too much is refused whole.

export const ARCHIVE_DIR = "archive/"

/**
 * Size caps by folder, in bytes. Set at about the 75th percentile of the rubato store (2026-12) for
 * decisions and the 90th for reference: past that, records were code walkthroughs, and the largest tenth
 * took 41% of top search results. A record already over its cap may still change if it shrinks.
 */
export const SIZE_CAPS: Readonly<Record<string, number>> = {
  "decisions/": 5_000,
  "reference/": 6_000,
  "skills/": 12_000,
}
const DEFAULT_CAP = 6_000
const NEEDS_CONCLUSION = ["decisions/", "reference/"] as const

export interface StoreChange {
  readonly path: string
  readonly status: "A" | "M" | "D"
  readonly before?: string
  readonly after?: string
}

export interface GateVerdict {
  /** Files that may not land as written, with every reason. */
  readonly refused: ReadonlyMap<string, readonly string[]>
  /** Set when the run as a whole may not land. */
  readonly runRefusal?: string
}

/** At most this many records leave the store in one run: about 10%, never fewer than 5. */
export function retireCap(totalRecords: number): number {
  return Math.max(5, Math.ceil(totalRecords * 0.1))
}

export function sizeCap(path: string): number {
  for (const [folder, cap] of Object.entries(SIZE_CAPS)) if (path.startsWith(folder)) return cap
  return DEFAULT_CAP
}

export function isReadOnly(text: string | undefined): boolean {
  if (text === undefined) return false
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  return match !== null && /^read_only:\s*true\s*$/m.test(match[1]!)
}

function hasConclusion(text: string): boolean {
  return /^##\s+Conclusion\s*$/m.test(text)
}

/**
 * The user's words `after` lost from `before`. Looser than the migration's byte-for-byte check where
 * maintenance legitimately differs: a symptom section may gain lines (each old line must stay, in a
 * symptom section), and a quoted span counts as the user's words only outside code spans and when it
 * holds more than one word or any CJK text ("direct", 'phone' are terms; "ㅇㅇ" is an answer).
 */
export function lostUserWords(before: string, after: string): string[] {
  const problems: string[] = []
  const nowLines = new Set(symptomBodies(after).flatMap((body) => body.split("\n")))
  for (const body of symptomBodies(before)) {
    for (const line of body.split("\n")) {
      if (line.trim() !== "" && !nowLines.has(line)) problems.push(`symptom line changed or moved out of its section: ${clip(line)}`)
    }
  }
  for (const quote of statementQuotes(before)) if (!after.includes(quote)) problems.push(`quoted text changed: ${clip(quote)}`)
  for (const quote of verbatimSegments(before).blockquotes) if (!after.includes(quote)) problems.push(`> quote changed: ${clip(quote)}`)
  return problems
}

/** Quoted spans of more than one word that do not sit inside a code span. */
function statementQuotes(text: string): Set<string> {
  const out = new Set<string>()
  let fence = false
  for (const line of text.split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence
    if (fence) continue
    const code = [...line.matchAll(/`[^`\n]*`/g)].map((match) => [match.index!, match.index! + match[0].length] as const)
    for (const match of line.matchAll(QUOTED)) {
      const start = match.index!
      const end = start + match[0].length
      if (code.some(([from, to]) => start >= from && end <= to)) continue
      const inner = match[0].slice(1, -1).trim()
      // Korean and other CJK speech has no spaces to count: "ㅇㅇ" is a whole answer.
      if (/\s/.test(inner) || /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(inner)) out.add(match[0])
    }
  }
  return out
}

/** The user's words the gate holds a record to: symptom lines, statement quotes and `>` lines, in order, without repeats. */
export function protectedSpans(text: string): string[] {
  const symptom = symptomBodies(text).flatMap((body) => body.split("\n")).filter((line) => line.trim() !== "")
  return [...new Set([...symptom, ...statementQuotes(text), ...verbatimSegments(text).blockquotes])]
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, " ").trim()
  return one.length > 120 ? `${one.slice(0, 120)}…` : one
}

/** Why one changed record may not land as written; empty means it passes. Archive copies are checked through their source. */
export function fileRefusals(change: StoreChange): string[] {
  const { path, status, before, after } = change
  if (!path.endsWith(".md") || path.startsWith(ARCHIVE_DIR)) return []
  const problems: string[] = []
  if (status !== "A" && isReadOnly(before)) problems.push("read_only record changed or removed")
  if (status === "D" || after === undefined) return problems
  if (before !== undefined) problems.push(...lostUserWords(before, after))
  // A record that never had one is not refused for lacking one; the one-time cleanup adds it.
  if (NEEDS_CONCLUSION.some((folder) => path.startsWith(folder)) && !hasConclusion(after) && (before === undefined || hasConclusion(before))) {
    problems.push("no `## Conclusion` section")
  }
  const size = Buffer.byteLength(after)
  const cap = sizeCap(path)
  if (size > cap) {
    const was = before === undefined ? undefined : Buffer.byteLength(before)
    if (was === undefined || size >= was) problems.push(`${size} bytes is over the ${cap}-byte cap${was === undefined ? "" : ` and not smaller than before (${was})`}`)
  }
  return problems
}

/** Store paths a report names: anything that looks like a markdown path, backticked or not. */
export function reportedPaths(report: string): Set<string> {
  return new Set(report.match(/[\w.\-/]+\.md\b/g) ?? [])
}

/**
 * The whole verdict for a run's changes. `totalRecords` is the store's record count at the base; a
 * report of undefined skips the naming check (the runner writes that report itself).
 */
export function landingGate(input: {
  readonly changes: readonly StoreChange[]
  readonly totalRecords: number
  readonly report?: string
}): GateVerdict {
  const refused = new Map<string, string[]>()
  const named = input.report === undefined ? undefined : reportedPaths(input.report)
  const byPath = new Map(input.changes.map((change) => [change.path, change]))
  for (const change of input.changes) {
    const problems = fileRefusals(change)
    if (change.path.startsWith(ARCHIVE_DIR)) problems.push(...archiveRefusals(change, byPath))
    if (change.status === "D" && input.report !== undefined && !change.path.startsWith(ARCHIVE_DIR)) {
      problems.push(...mergeRefusals(change, input.report, byPath))
    }
    if (named !== undefined && !named.has(change.path)) {
      // An archived copy is named through the record it came from.
      const source = change.path.startsWith(ARCHIVE_DIR) ? change.path.slice(ARCHIVE_DIR.length) : undefined
      if (source === undefined || !named.has(source)) problems.push("not named in the report")
    }
    if (problems.length > 0) refused.set(change.path, problems)
  }
  const retired = input.changes.filter((change) => change.status === "D" && change.path.endsWith(".md") && !change.path.startsWith(ARCHIVE_DIR)).length
  const cap = retireCap(input.totalRecords)
  return retired > cap
    ? { refused, runRefusal: `retires ${retired} records; one run may retire at most ${cap}` }
    : { refused }
}

/**
 * The archive only receives exact copies and is never emptied by a run: a restore must bring back what
 * the record said, and emptying the archive is the user's call.
 */
function archiveRefusals(change: StoreChange, byPath: ReadonlyMap<string, StoreChange>): string[] {
  if (change.status === "D") return ["the archive is not emptied by a run"]
  const source = byPath.get(change.path.slice(ARCHIVE_DIR.length))
  if (change.status === "A" && source?.status === "D" && source.before === change.after) return []
  return ["an archive entry must be an unchanged copy of the record it retires"]
}

/**
 * A record deleted on a report line that names another changed record was merged into it: its user
 * words must be in that record now. A deletion that names no other record is a plain retirement.
 */
function mergeRefusals(change: StoreChange, report: string, byPath: ReadonlyMap<string, StoreChange>): string[] {
  if (change.before === undefined) return []
  const targets = new Set<string>()
  for (const line of report.split("\n")) {
    const paths = [...reportedPaths(line)]
    if (!paths.includes(change.path)) continue
    for (const path of paths) {
      const target = byPath.get(path)
      if (path !== change.path && !path.startsWith(ARCHIVE_DIR) && target?.after !== undefined) targets.add(path)
    }
  }
  if (targets.size === 0) return []
  const merged = [...targets].map((path) => byPath.get(path)!.after!).join("\n")
  return lostUserWords(change.before, merged).map((problem) => `merged into ${[...targets].join(", ")}: ${problem}`)
}

/** Changed records between two revisions, with their text on each side. Renames come apart into a delete and an add. */
export async function storeChanges(git: Git, cwd: string, from: string, to: string): Promise<StoreChange[]> {
  const diff = await git(cwd, ["diff", "--no-renames", "--name-status", "-z", from, to])
  if (diff.code !== 0) throw new Error(`git diff failed: ${(diff.stderr || diff.stdout).trim()}`)
  const fields = diff.stdout.split("\0").filter(Boolean)
  const out: StoreChange[] = []
  const blob = async (rev: string, path: string) => {
    const shown = await git(cwd, ["cat-file", "blob", `${rev}:${path}`])
    return shown.code === 0 ? shown.stdout : undefined
  }
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const letter = fields[index]![0]
    const path = fields[index + 1]!
    const status = letter === "A" ? "A" : letter === "D" ? "D" : "M"
    const before = status === "A" ? undefined : await blob(from, path)
    const after = status === "D" ? undefined : await blob(to, path)
    out.push({ path, status, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) })
  }
  return out
}

/** Markdown records in a revision, the archive and legacy `system/` left out: the base for the retire cap. */
export async function countRecords(git: Git, cwd: string, revision: string): Promise<number> {
  const listed = await git(cwd, ["ls-tree", "-r", "-z", "--name-only", revision])
  return listed.stdout.split("\0").filter((path) => path.endsWith(".md") && !path.startsWith(ARCHIVE_DIR) && !path.startsWith("system/")).length
}

/**
 * Paths to put back with the refused ones: a record deleted on the same report line as a refused path
 * (`- \`old.md\`: merged into \`new.md\``) would otherwise lose its content when the merge target is refused.
 */
export function companionsOfRefused(report: string, refused: ReadonlySet<string>, deleted: ReadonlySet<string>): string[] {
  const out = new Set<string>()
  for (const line of report.split("\n")) {
    const paths = [...reportedPaths(line)]
    if (!paths.some((path) => refused.has(path))) continue
    for (const path of paths) if (deleted.has(path) && !refused.has(path)) out.add(path)
  }
  return [...out]
}

/** The report section the runner appends so the user sees what the gate kept out. */
export function refusedSection(refused: ReadonlyMap<string, readonly string[]>, restored: readonly string[]): string {
  if (refused.size === 0 && restored.length === 0) return ""
  return [
    "## Refused by the landing gate",
    ...[...refused].map(([path, problems]) => `- \`${path}\`: kept as it was — ${problems.join("; ")}`),
    ...restored.map((path) => `- \`${path}\`: kept as it was — its change went with a refused record`),
    "",
  ].join("\n")
}
