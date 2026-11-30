import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { ARCHIVE_DIR } from "./gate"
import type { Git } from "./runner"

// Usage signals for picking tidy candidates. They choose what a model looks at; a count alone never
// retires a record (the tidy job decides, and an uncertain record goes to the archive).

const DAY_MS = 24 * 60 * 60_000
export const COLD_DAYS = 60
// Commits that rewrote without new content: they do not make a record recent.
const NO_BUMP = /^Rubato-No-Bump-Age:\s*true\s*$/m
const TRANSLATION = /^dream: translate .* into English/

/**
 * When each record last gained content, in ms: the newest non-merge commit touching it that is not a
 * maintenance rewrite (no-bump trailer, the one-time English migration).
 */
export async function recordAges(git: Git, cwd: string, revision: string): Promise<Map<string, number>> {
  const log = await git(cwd, ["log", revision, "--no-merges", "--no-renames", "--format=%x1e%ct%x1f%B%x1f", "--name-only"])
  const ages = new Map<string, number>()
  for (const entry of log.stdout.split("\x1e").slice(1)) {
    const [time, body, files] = entry.split("\x1f")
    if (NO_BUMP.test(body ?? "") || TRANSLATION.test(body ?? "")) continue
    const at = Number(time) * 1000
    for (const path of (files ?? "").split("\n").map((line) => line.trim()).filter(Boolean)) {
      if (!ages.has(path)) ages.set(path, at)
    }
  }
  return ages
}

export interface Use {
  /** Distinct days a search returned the record. */
  readonly hitDays: number
  /** Times a working session opened it. */
  readonly opens: number
}

/** Search hits and opens per store path in [sinceMs, untilMs), from msearch's logs. */
export function usageSince(input: { readonly agentsRoot: string; readonly store: string; readonly sinceMs: number; readonly untilMs?: number; readonly env: NodeJS.ProcessEnv }): Map<string, Use> {
  const stateDir = input.env.MSEARCH_STATE_DIR || input.env.ROO_STATE_DIR || join(dirname(input.agentsRoot), "msearch-state")
  const prefix = `${input.store}/repo/`
  const days = new Map<string, Set<string>>()
  const opens = new Map<string, number>()
  const inWindow = (ts: unknown) => {
    const at = typeof ts === "string" ? Date.parse(ts) : Number.NaN
    return Number.isFinite(at) && at >= input.sinceMs && (input.untilMs === undefined || at < input.untilMs) ? new Date(at).toISOString().slice(0, 10) : undefined
  }
  for (const row of readLines(join(stateDir, "recall-log.jsonl"))) {
    const day = inWindow(row.ts)
    if (day === undefined || !Array.isArray(row.hits)) continue
    for (const hit of row.hits) {
      const path = typeof hit?.rel_path === "string" && hit.rel_path.startsWith(prefix) ? hit.rel_path.slice(prefix.length) : undefined
      if (path === undefined) continue
      const set = days.get(path) ?? new Set<string>()
      set.add(day)
      days.set(path, set)
    }
  }
  for (const row of readLines(join(stateDir, "open-log.jsonl"))) {
    if (inWindow(row.ts) === undefined || typeof row.rel_path !== "string" || !row.rel_path.startsWith(prefix)) continue
    const path = row.rel_path.slice(prefix.length)
    opens.set(path, (opens.get(path) ?? 0) + 1)
  }
  const out = new Map<string, Use>()
  for (const path of new Set([...days.keys(), ...opens.keys()])) out.set(path, { hitDays: days.get(path)?.size ?? 0, opens: opens.get(path) ?? 0 })
  return out
}

function readLines(path: string): Record<string, unknown>[] {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return []
  }
  const rows: Record<string, unknown>[] = []
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    try {
      const value = JSON.parse(line)
      if (value !== null && typeof value === "object") rows.push(value)
    } catch { /* partial line */ }
  }
  return rows
}

/** Records that gained no content and were neither returned by search nor opened for `days` days. */
export function coldRecords(input: {
  readonly records: readonly string[]
  readonly ages: ReadonlyMap<string, number>
  readonly use: ReadonlyMap<string, Use>
  readonly now: number
  readonly days?: number
  /** Records a tidy job kept recently: not asked again yet. */
  readonly keptAt?: ReadonlyMap<string, number>
}): string[] {
  const floor = input.now - (input.days ?? COLD_DAYS) * DAY_MS
  return input.records.filter((path) => {
    if (path.startsWith(ARCHIVE_DIR) || path.startsWith("system/") || path.startsWith("scratch/")) return false
    const age = input.ages.get(path)
    if (age === undefined || age > floor) return false
    const kept = input.keptAt?.get(path)
    if (kept !== undefined && kept > floor) return false
    const use = input.use.get(path)
    return use === undefined || (use.hitDays === 0 && use.opens === 0)
  }).sort((a, b) => (input.ages.get(a) ?? 0) - (input.ages.get(b) ?? 0))
}
