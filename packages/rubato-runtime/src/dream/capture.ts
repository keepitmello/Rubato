import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

import { ARCHIVE_DIR, fileRefusals, isReadOnly, protectedSpans, sizeCap, type StoreChange } from "./gate"
import { NO_USAGE, addUsage, confinedEnv, runJob, type JobUsage, type SpawnJob } from "./job"
import type { ChildLaunchInput, DreamAttempt, DreamRung } from "./runner"

// Capture, as narrow jobs instead of one long agent run:
//   1. extract: one batch of condensed sessions -> candidate items as JSON (no store, no tools);
//      the runner drops any quote it cannot find in the user's turns
//   2. the runner finds the closest existing records for each candidate (search, then words)
//   3. integrate: one candidate + its neighbors -> skip, or the one file to write (no tools)
// The runner writes, checks every file through the landing gate's file rules, and reports.

export const EXTRACT_BUDGET_CHARS = 40_000
const NEIGHBORS = 5

export interface TranscriptInput {
  readonly id: string
  readonly markdown: string
}

export interface ProjectCandidate {
  readonly question: string
  readonly answer: string
  readonly rejected: readonly string[]
  readonly quotes: readonly string[]
  readonly symptom: string
  readonly session: string
}

export interface Extraction {
  readonly project: readonly ProjectCandidate[]
  readonly user: readonly { claim: string; situation: string; quote: string; session: string }[]
  readonly terms: readonly { term: string; quote: string; session: string }[]
}

/** Short sessions go together; a long one is cut at user-turn boundaries. Each batch stays near the budget. */
export function batchTranscripts(sessions: readonly TranscriptInput[], budget = EXTRACT_BUDGET_CHARS): string[] {
  const pieces: string[] = []
  for (const session of sessions) {
    if (session.markdown.length <= budget) {
      pieces.push(session.markdown)
      continue
    }
    const [head, ...turns] = session.markdown.split(/\n(?=## user · )/)
    let chunk = head!
    for (const turn of turns) {
      if (chunk.length + turn.length > budget && chunk !== head) {
        pieces.push(chunk)
        chunk = `${head}\n(continued)\n`
      }
      chunk += `\n${turn}`
    }
    pieces.push(chunk)
  }
  const batches: string[] = []
  let current = ""
  for (const piece of pieces) {
    if (current !== "" && current.length + piece.length > budget) {
      batches.push(current)
      current = ""
    }
    current += `${current === "" ? "" : "\n\n---\n\n"}${piece}`
  }
  if (current !== "") batches.push(current)
  return batches
}

/** Everything the user typed in a condensed session: what a quote must be found in. */
export function userWords(markdown: string): string {
  const out: string[] = []
  let inUser = false
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## user · ")) inUser = true
    else if (line.startsWith("## assistant")) inUser = false
    else if (inUser) out.push(line)
  }
  return out.join("\n")
}

const str = (value: unknown) => typeof value === "string" ? value : ""
const list = (value: unknown) => Array.isArray(value) ? value : []

export function parseExtraction(text: string): { value: Extraction } | { error: string } {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start < 0 || end < start) return { error: "no JSON object" }
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch (error) {
    return { error: `JSON does not parse: ${(error as Error).message}` }
  }
  return {
    value: {
      project: list(raw.project).filter((item) => item && typeof item === "object").map((item) => ({
        question: str(item.question).trim(), answer: str(item.answer).trim(),
        rejected: list(item.rejected).map(str).filter(Boolean), quotes: list(item.quotes).map(str).filter(Boolean),
        symptom: str(item.symptom), session: str(item.session),
      })).filter((item) => item.question !== "" && item.answer !== ""),
      user: list(raw.user).filter((item) => item && typeof item === "object").map((item) => ({
        claim: str(item.claim), situation: str(item.situation), quote: str(item.quote), session: str(item.session),
      })).filter((item) => item.claim !== ""),
      terms: list(raw.terms).filter((item) => item && typeof item === "object").map((item) => ({
        term: str(item.term), quote: str(item.quote), session: str(item.session),
      })).filter((item) => item.term !== ""),
    },
  }
}

/** Drops every quote the user did not type; a person item without its quote goes with it. */
export function keepVerbatim(extraction: Extraction, words: ReadonlyMap<string, string>): Extraction {
  const all = [...words.values()].join("\n")
  const said = (session: string, quote: string) => quote.trim() !== "" && (words.get(session) ?? all).includes(quote)
  return {
    project: extraction.project.map((item) => ({
      ...item,
      quotes: item.quotes.filter((quote) => said(item.session, quote)),
      symptom: said(item.session, item.symptom) ? item.symptom : "",
    })),
    user: extraction.user.filter((item) => said(item.session, item.quote)),
    terms: extraction.terms.filter((item) => said(item.session, item.quote) && item.quote.includes(item.term)),
  }
}

export type Integration = { readonly action: "skip"; readonly reason: string } | { readonly action: "write"; readonly path: string; readonly reason: string; readonly content: string }

export function parseIntegration(text: string): { value: Integration } | { error: string } {
  const trimmed = text.replace(/^\s+/, "")
  const skip = /^SKIP:\s*(.*)/.exec(trimmed)
  if (skip !== null) return { value: { action: "skip", reason: skip[1]!.trim() } }
  const head = /^WRITE\s+`?([^\s`]+)`?\s*\r?\nREASON:\s*(.*)\r?\n/.exec(trimmed)
  if (head === null) return { error: "starts with neither SKIP: nor WRITE <path> and REASON:" }
  let content = trimmed.slice(head[0].length).replace(/^\s*\n/, "")
  const fenced = /^```[a-z]*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(content)
  if (fenced !== null) content = fenced[1]!
  if (!content.startsWith("---")) return { error: "the file does not start with its frontmatter" }
  if (!/^(?:decisions|reference)\/[a-z0-9][a-z0-9._/-]*\.md$/.test(head[1]!) || head[1]!.includes("..")) return { error: `not a record path: ${head[1]}` }
  return { value: { action: "write", path: head[1]!, reason: head[2]!.trim(), content: `${content.trimEnd()}\n` } }
}

/** Records in the worktree, archive and legacy folders left out. */
function storeRecords(worktree: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".md")) out.push(relative(worktree, full).split("\\").join("/"))
    }
  }
  walk(worktree)
  return out.filter((path) => !path.startsWith(ARCHIVE_DIR) && !path.startsWith("system/") && !path.startsWith("scratch/"))
}

const WORD = /[\p{L}\p{N}]{3,}/gu

/**
 * Records sharing the rarest words with the query in their path, description and conclusion. Each
 * record counts once per word and a word is weighed by how few records hold it, so a long record does
 * not win by size and a word every record uses decides nothing.
 */
export function lexicalNeighbors(worktree: string, query: string, count: number): string[] {
  const wanted = new Set((query.toLowerCase().match(WORD) ?? []))
  const heads = storeRecords(worktree).map((path) => {
    const text = readFileSync(join(worktree, path), "utf8")
    const head = `${path.replace(/[-/_.]/g, " ")} ${/^description:(.*)$/m.exec(text)?.[1] ?? ""} ${/## Conclusion\n([\s\S]*?)(?:\n## |$)/.exec(text)?.[1] ?? ""}`.toLowerCase()
    return { path, words: new Set(head.match(WORD) ?? []) }
  })
  const holders = new Map<string, number>()
  for (const { words } of heads) for (const word of words) if (wanted.has(word)) holders.set(word, (holders.get(word) ?? 0) + 1)
  return heads.map(({ path, words }) => {
    let score = 0
    for (const word of wanted) if (words.has(word)) score += Math.log(1 + heads.length / (holders.get(word) ?? 1))
    return { path, score }
  }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, count).map((entry) => entry.path)
}

const MSEARCH = fileURLToPath(new URL("../../../../harness/msearch/msearch", import.meta.url))
const MSEARCH_MJS = fileURLToPath(new URL("../../../../harness/msearch/msearch.mjs", import.meta.url))

/**
 * Closest records, taken in turn from shared rare words and from memory search (logging nothing), so
 * neither source's bias fills the list alone: search ranks long records high for unrelated queries.
 * Only paths the worktree has.
 */
export function findNeighbors(input: { worktree: string; store: string; query: string; env: NodeJS.ProcessEnv; count?: number }): string[] {
  const count = input.count ?? NEIGHBORS
  const searched: string[] = []
  const useNodeMsearch = existsSync(MSEARCH_MJS)
  const msearchAvailable = useNodeMsearch || existsSync(MSEARCH)
  if (msearchAvailable && input.env.RUBATO_DREAM_NO_SEARCH !== "1") {
    const msearchArgs = ["--scope", input.store, "--json", "-k", String(count + 2), input.query.slice(0, 500)]
    const cmd = useNodeMsearch ? process.execPath : MSEARCH
    const args = useNodeMsearch ? [MSEARCH_MJS, ...msearchArgs] : msearchArgs
    const childEnv: NodeJS.ProcessEnv = {
      ...input.env,
      ROO_RECALL_LOG: "0",
      DREAM_STORE: input.store,
      PYTHONUTF8: "1",
      ...(useNodeMsearch && process.versions?.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    }
    const result = spawnSync(cmd, args, {
      env: childEnv, encoding: "utf8", timeout: 30_000, cwd: input.worktree, windowsHide: true,
    })
    try {
      for (const hit of JSON.parse(result.stdout || "[]")) {
        const path = str(hit?.rel_path).replace(`${input.store}/repo/`, "")
        if (path !== "" && !searched.includes(path) && !path.startsWith(ARCHIVE_DIR) && existsSync(join(input.worktree, path))) searched.push(path)
      }
    } catch { /* search unavailable: words only */ }
  }
  const lexical = lexicalNeighbors(input.worktree, input.query, count * 2)
  const found: string[] = []
  for (let index = 0; found.length < count && (index < lexical.length || index < searched.length); index += 1) {
    for (const path of [lexical[index], searched[index]]) if (path !== undefined && !found.includes(path) && found.length < count) found.push(path)
  }
  return found
}

export interface CaptureOptions {
  readonly store: string
  readonly worktree: string
  readonly runDir: string
  readonly outDir: string
  readonly sessions: readonly TranscriptInput[]
  readonly ladder: readonly DreamRung[]
  readonly launch: ChildLaunchInput
  readonly prompts: { readonly extract: string; readonly integrate: string }
  readonly env: NodeJS.ProcessEnv
  /** Folders the store's sessions ran in: no job environment may name one. */
  readonly projectFolders?: readonly string[]
  readonly timeoutMs?: number
  readonly spawnJob?: SpawnJob
  readonly findNeighbors?: typeof findNeighbors
}

export interface CaptureResult {
  /** False when some batch got no usable answer: its sessions were not read, so nothing lands. */
  readonly ok: boolean
  readonly reason?: string
  readonly usage: JobUsage
  readonly changed: readonly string[]
  readonly reportLines: readonly string[]
  readonly leftOut: readonly string[]
  readonly attempts: readonly DreamAttempt[]
  readonly candidates: number
}

/** The report of a job run, written by the runner from what each integration said. */
export function captureReport(sessions: number, capture: CaptureResult): string {
  return [
    "## Summary",
    `Read ${sessions} session(s); ${capture.candidates} candidate(s), ${capture.changed.length} record(s) written.`,
    "## Changed",
    ...capture.reportLines,
    ...(capture.leftOut.length === 0 ? [] : ["## Left out", ...capture.leftOut.slice(0, 5).map((line) => `- ${line}`)]),
    "",
  ].join("\n")
}

export async function runCapture(options: CaptureOptions): Promise<CaptureResult> {
  let usage = NO_USAGE
  const attempts: DreamAttempt[] = []
  const jobsDir = join(options.runDir, "jobs")
  const envFor = (dir: string) => confinedEnv(options.env, options.projectFolders ?? [], dir)
  const spawn = { spawnJob: options.spawnJob, timeoutMs: options.timeoutMs }
  const words = new Map(options.sessions.map((session) => [session.id, userWords(session.markdown)]))

  const project: ProjectCandidate[] = []
  const observations: string[] = []
  for (const [index, batch] of batchTranscripts(options.sessions).entries()) {
    const dir = join(jobsDir, `extract-${String(index + 1).padStart(2, "0")}`)
    const job = await runJob({
      launch: options.launch, ladder: options.ladder, systemPrompt: options.prompts.extract, message: batch, dir,
      env: envFor(dir), parse: parseExtraction, ...spawn,
    })
    usage = addUsage(usage, job.usage)
    attempts.push(...job.attempts)
    if (job.value === undefined) {
      return { ok: false, reason: `extraction batch ${index + 1} got no usable answer from any model`, usage, changed: [], reportLines: [], leftOut: [], attempts, candidates: 0 }
    }
    const kept = keepVerbatim(job.value, words)
    await writeFile(join(dir, "kept.json"), `${JSON.stringify(kept, null, 2)}\n`, "utf8")
    project.push(...kept.project)
    for (const item of kept.user) observations.push(JSON.stringify(item))
    for (const item of kept.terms) observations.push(JSON.stringify(item))
  }
  if (observations.length > 0) await writeFile(join(options.outDir, "user-observations.jsonl"), `${observations.join("\n")}\n`, "utf8")

  const changed: string[] = []
  const reportLines: string[] = []
  const leftOut: string[] = []
  const neighborsOf = options.findNeighbors ?? findNeighbors
  for (const [index, candidate] of project.entries()) {
    const neighbors = neighborsOf({ worktree: options.worktree, store: options.store, query: `${candidate.question} ${candidate.answer}`, env: options.env })
    const base = integrationMessage(options.worktree, candidate, neighbors)
    let problems: string[] = []
    let done = false
    for (const round of [1, 2]) {
      const dir = join(jobsDir, `integrate-${String(index + 1).padStart(3, "0")}-${round}`)
      const message = round === 1 ? base : `${base}\n\nYour previous answer was thrown away because:\n${problems.map((problem) => `- ${problem}`).join("\n")}\nAnswer again.`
      const job = await runJob({
        launch: options.launch, ladder: options.ladder, systemPrompt: options.prompts.integrate, message, dir,
        env: envFor(dir), parse: parseIntegration, ...spawn,
      })
      usage = addUsage(usage, job.usage)
      attempts.push(...job.attempts)
      if (job.value === undefined) {
        leftOut.push(`${candidate.question} — no usable answer from any model`)
        done = true
        break
      }
      if (job.value.action === "skip") {
        done = true
        break
      }
      const target = join(options.worktree, job.value.path)
      const exists = existsSync(target)
      const before = exists ? readFileSync(target, "utf8") : undefined
      problems = []
      if (exists && !neighbors.includes(job.value.path)) problems.push(`${job.value.path} exists but was not offered; update an offered record or create a new path`)
      const change: StoreChange = { path: job.value.path, status: exists ? "M" : "A", after: job.value.content, ...(before === undefined ? {} : { before }) }
      problems.push(...fileRefusals(change))
      if (problems.length === 0) {
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, job.value.content, "utf8")
        if (!changed.includes(job.value.path)) changed.push(job.value.path)
        reportLines.push(`- \`${job.value.path}\`: ${job.value.reason}`)
        done = true
        break
      }
    }
    if (!done) leftOut.push(`${candidate.question} — the file failed the check twice: ${problems.join("; ")}`)
  }
  return { ok: true, usage, changed, reportLines, leftOut, attempts, candidates: project.length }
}

function integrationMessage(worktree: string, candidate: ProjectCandidate, neighbors: readonly string[]): string {
  const parts = [
    "# Candidate",
    "",
    `Question: ${candidate.question}`,
    `Answer: ${candidate.answer}`,
    ...(candidate.rejected.length === 0 ? [] : ["Rejected:", ...candidate.rejected.map((line) => `- ${line}`)]),
    ...(candidate.quotes.length === 0 ? [] : ["User's words (verbatim):", ...candidate.quotes.map((quote) => `- ${JSON.stringify(quote)}`)]),
    ...(candidate.symptom === "" ? [] : ["Symptom (verbatim):", candidate.symptom]),
    `Session: ${candidate.session}`,
    "",
    "# Closest records in the store",
  ]
  if (neighbors.length === 0) parts.push("", "(none)")
  for (const path of neighbors) {
    const text = readFileSync(join(worktree, path), "utf8")
    const spans = protectedSpans(text)
    parts.push("", `## ${path}`, `Size ${Buffer.byteLength(text)} bytes; cap ${sizeCap(path)} bytes${isReadOnly(text) ? "; read_only" : ""}.`,
      ...(spans.length === 0 ? [] : ["If you update it, these stay exactly as written:", ...spans.map((span) => `- ${span}`)]), "", text)
  }
  parts.push("", `A new record's cap: decisions/ ${sizeCap("decisions/x.md")} bytes, reference/ ${sizeCap("reference/x.md")} bytes.`)
  return parts.join("\n")
}
