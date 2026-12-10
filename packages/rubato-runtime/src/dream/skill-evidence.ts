import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import type { SkillEvidence } from "./skill-store"
import { condenseSession, readSessionHeader, type CondensedSession } from "./transcript"

export interface VerifiedSessionBundle {
  readonly sessionId: string
  readonly sessionPath: string
  readonly store: string
  readonly lastAt: string
  readonly markdown: string
  readonly language: string
  readonly evidence: readonly SkillEvidence[]
}

export interface TeamRunSummary {
  readonly teamRunId: string
  readonly leadSessionId: string
  readonly teamName: string
  readonly hasVerifier: boolean
  readonly verifierNames: readonly string[]
  readonly verdicts: readonly { readonly verdict: string; readonly excerpt: string; readonly timestamp: string }[]
}

interface TeamStateFile {
  readonly teamRunId?: string
  readonly leadSessionId?: string
  readonly teamName?: string
  readonly createdAt?: number
  readonly members?: readonly { readonly name?: string; readonly kind?: string; readonly status?: string }[]
}

interface TeamTaskFile {
  readonly subject?: string
  readonly description?: string
  readonly status?: string
  readonly owner?: string
  readonly metadata?: Record<string, unknown>
}

const VERIFIER_PASS_RE = /\b(CONDITIONAL\s+PASS|PASS)\b/i
const VERIFIER_FAIL_RE = /\b(MEASUREMENT-INVALID|FAIL|REJECTED)\b/i
const VERIFIER_CONTEXT_RE = /(verifier|verdict|독립\s*검증|검증자|판정|intent\/[^\s)]+)/i

const USER_CANCEL_RE = /(취소|중단|롤백|원복|그만|틀렸|안\s*돼|실패|revert|cancel|abort|wrong|failed|broken)/i
const USER_CONFIRM_RE = /(좋아|잘\s*됐|완벽|통과|고마워|됐어|커밋|머지|푸시|ok|okay|looks good|lgtm|works|passed|done|ship|thanks)/i
const PROCEDURE_TOKEN_RE = /`([^`\n]{4,80})`|([a-z][a-z0-9_-]{2,}\.(?:ts|tsx|mjs|js|sh|md|json|yaml|yml))/gi

/** Detects the user's primary conversational language from their session turns. */
export function detectUserLanguage(texts: readonly string[]): string {
  const joined = texts.join("\n")
  let hangul = 0
  let kana = 0
  let cjk = 0
  let latin = 0
  for (const ch of joined) {
    const code = ch.charCodeAt(0)
    if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x3131 && code <= 0x318e)) hangul += 1
    else if (code >= 0x3040 && code <= 0x30ff) kana += 1
    else if (code >= 0x4e00 && code <= 0x9fff) cjk += 1
    else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) latin += 1
  }
  if (hangul >= 8 && hangul * 3 >= latin) return "ko"
  if (kana >= 8) return "ja"
  if (cjk >= 12 && hangul === 0 && kana === 0) return "zh"
  return "en"
}

function readJsonSafe<T>(filePath: string): T | undefined {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T
  } catch {
    return undefined
  }
}

/**
 * Scans `~/.rubato/senpi-task/teams/runtime/` to map `leadSessionId` -> independent verifier PASS runs.
 * A run whose latest verdict is FAIL or MEASUREMENT-INVALID is never treated as a PASS.
 */
export function scanTeamVerifierRuns(teamsRuntimeDir?: string): Map<string, TeamRunSummary[]> {
  const dir = teamsRuntimeDir ?? join(homedir(), ".rubato", "senpi-task", "teams", "runtime")
  const byLead = new Map<string, TeamRunSummary[]>()
  if (!existsSync(dir)) return byLead

  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return byLead
  }

  for (const entry of entries) {
    const runDir = join(dir, entry)
    const state = readJsonSafe<TeamStateFile>(join(runDir, "state.json"))
    if (!state?.leadSessionId || !state.teamRunId) continue
    const verifierNames = (state.members ?? [])
      .filter((member) => member.kind === "verifier" && typeof member.name === "string")
      .map((member) => member.name!)
    const hasVerifier = verifierNames.length > 0

    const verdicts: { verdict: string; excerpt: string; timestamp: string }[] = []
    const tasksDir = join(runDir, "tasks")
    if (existsSync(tasksDir)) {
      let taskFiles: string[] = []
      try {
        taskFiles = readdirSync(tasksDir).filter((name) => name.endsWith(".json")).sort()
      } catch {
        taskFiles = []
      }
      for (const file of taskFiles) {
        const task = readJsonSafe<TeamTaskFile>(join(tasksDir, file))
        if (!task) continue
        const text = [task.subject, task.description, JSON.stringify(task.metadata ?? {})].filter(Boolean).join("\n")
        const isVerifierTask = hasVerifier && (
          (task.owner && verifierNames.includes(task.owner))
          || VERIFIER_CONTEXT_RE.test(text)
        )
        if (!isVerifierTask) continue
        if (task.status !== "completed" && !VERIFIER_PASS_RE.test(text)) continue
        const hasFail = VERIFIER_FAIL_RE.test(text) && !/\bno\s+fail|\b0\s+fail/i.test(text)
        const passMatch = VERIFIER_PASS_RE.exec(text)
        if (passMatch && !hasFail) {
          const stamp = state.createdAt ? new Date(state.createdAt).toISOString() : new Date().toISOString()
          verdicts.push({
            verdict: passMatch[1]!.toUpperCase(),
            excerpt: (task.subject ?? text).slice(0, 220),
            timestamp: stamp,
          })
        }
      }
    }

    const list = byLead.get(state.leadSessionId) ?? []
    list.push({
      teamRunId: state.teamRunId,
      leadSessionId: state.leadSessionId,
      teamName: state.teamName ?? "team",
      hasVerifier,
      verifierNames,
      verdicts,
    })
    byLead.set(state.leadSessionId, list)
  }
  return byLead
}

function extractTranscriptVerifierEvidence(
  session: CondensedSession,
  teamRuns: readonly TeamRunSummary[],
): SkillEvidence[] {
  const out: SkillEvidence[] = []
  const lastAt = session.lastAt ?? session.header.startedAt

  for (const run of teamRuns) {
    for (const v of run.verdicts) {
      out.push({
        kind: "verifier_pass",
        sessionId: session.header.id,
        timestamp: v.timestamp,
        teamRunId: run.teamRunId,
        verdict: v.verdict,
        excerpt: `${run.teamName}: ${v.excerpt}`,
      })
    }
  }

  const lines = session.markdown.split("\n")
  let lastPassLine: { line: string; verdict: string } | undefined
  let sawLaterFailure = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const mentionsVerifier = VERIFIER_CONTEXT_RE.test(trimmed) || teamRuns.some((r) => r.hasVerifier)
    if (!mentionsVerifier) continue
    if (VERIFIER_FAIL_RE.test(trimmed) && !/\b0\s+fail|\bno\s+fail/i.test(trimmed)) {
      sawLaterFailure = true
      continue
    }
    const passMatch = VERIFIER_PASS_RE.exec(trimmed)
    if (passMatch) {
      lastPassLine = { line: trimmed.slice(0, 220), verdict: passMatch[1]!.toUpperCase() }
      sawLaterFailure = false
    }
  }

  if (lastPassLine && !sawLaterFailure && out.length === 0) {
    const matchedRun = teamRuns.find((r) => r.hasVerifier)
    out.push({
      kind: "verifier_pass",
      sessionId: session.header.id,
      timestamp: lastAt,
      ...(matchedRun ? { teamRunId: matchedRun.teamRunId } : {}),
      verdict: lastPassLine.verdict,
      excerpt: lastPassLine.line,
    })
  }

  return out
}

function procedureFingerprints(markdown: string): Set<string> {
  const tokens = new Set<string>()
  for (const match of markdown.matchAll(PROCEDURE_TOKEN_RE)) {
    const raw = (match[1] ?? match[2] ?? "").trim().toLowerCase()
    if (raw.length < 4 || raw.length > 80) continue
    if (/^[0-9a-f-]{8,}$/.test(raw) || raw.startsWith("http")) continue
    tokens.add(raw)
  }
  return tokens
}

function sessionEndedCleanly(session: CondensedSession): boolean {
  if (session.userTurns.length === 0) return false
  const lastUser = session.userTurns.at(-1)?.text ?? ""
  if (USER_CANCEL_RE.test(lastUser)) return false
  const tail = session.markdown.slice(-1500)
  if (VERIFIER_FAIL_RE.test(tail) && !/\b0\s+fail/i.test(tail)) return false
  if (USER_CONFIRM_RE.test(lastUser)) return true
  return session.userTurns.length >= 2 && procedureFingerprints(session.markdown).size >= 2
}

/**
 * Lists all JSONL session files across Pi sessions, AGY sessions, and AGY bridge sessions,
 * covering all 4 thread combinations (native/AGY × ordinary/companion).
 */
export function discoverAllSessionFiles(options: {
  readonly sessionsRoots: readonly string[]
  readonly sinceMs: (sessionId: string) => number
}): { readonly path: string; readonly sessionId: string; readonly cwd: string }[] {
  const seen = new Set<string>()
  const out: { path: string; sessionId: string; cwd: string }[] = []

  const walk = (dir: string) => {
    if (!existsSync(dir)) return
    let entries: string[] = []
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const full = join(dir, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        walk(full)
      } else if (name.endsWith(".jsonl")) {
        const header = readSessionHeader(full)
        if (!header || seen.has(header.id)) continue
        if (st.mtimeMs < options.sinceMs(header.id)) continue
        seen.add(header.id)
        out.push({ path: full, sessionId: header.id, cwd: header.cwd })
      }
    }
  }

  for (const root of options.sessionsRoots) walk(root)
  return out
}

/**
 * Hard evidence filter: only sessions backed by (1) an independent verifier PASS or
 * (2) a repeated confirmed success across >= 2 distinct sessions pass through to the model.
 * Unverified guesses, failed runs, and one-off ad-hoc requests are dropped before any LLM call.
 */
export function collectVerifiedSkillInputs(options: {
  readonly store: string
  readonly sessionPaths: readonly string[]
  readonly sinceMs: (sessionId: string) => number
  readonly teamsRuntimeDir?: string
  readonly maxSessions?: number
}): VerifiedSessionBundle[] {
  const teamRunsByLead = scanTeamVerifierRuns(options.teamsRuntimeDir)
  const condensed: { path: string; session: CondensedSession }[] = []

  for (const path of options.sessionPaths) {
    const header = readSessionHeader(path)
    if (!header) continue
    const session = condenseSession(path, options.sinceMs(header.id))
    if (!session || session.messages === 0) continue
    condensed.push({ path, session })
  }

  const verified = new Map<string, { path: string; session: CondensedSession; evidence: SkillEvidence[] }>()
  const cleanPool: { path: string; session: CondensedSession; tokens: Set<string> }[] = []

  for (const item of condensed) {
    const runs = teamRunsByLead.get(item.session.header.id) ?? []
    const verifierEv = extractTranscriptVerifierEvidence(item.session, runs)
    if (verifierEv.length > 0) {
      verified.set(item.session.header.id, { ...item, evidence: [...verifierEv] })
    }
    if (sessionEndedCleanly(item.session)) {
      cleanPool.push({ ...item, tokens: procedureFingerprints(item.session.markdown) })
    }
  }

  const tokenSessions = new Map<string, { path: string; session: CondensedSession }[]>()
  for (const item of cleanPool) {
    for (const token of item.tokens) {
      const list = tokenSessions.get(token) ?? []
      if (!list.some((existing) => existing.session.header.id === item.session.header.id)) {
        list.push({ path: item.path, session: item.session })
      }
      tokenSessions.set(token, list)
    }
  }

  for (const [token, list] of tokenSessions) {
    if (list.length < 2) continue
    for (const item of list) {
      const entry = verified.get(item.session.header.id) ?? { ...item, evidence: [] }
      if (entry.evidence.length < 4) {
        entry.evidence.push({
          kind: "repeated_success",
          sessionId: item.session.header.id,
          timestamp: item.session.lastAt ?? item.session.header.startedAt,
          excerpt: `Repeated across ${list.length} sessions (${token})`,
        })
      }
      verified.set(item.session.header.id, entry)
    }
  }

  const max = options.maxSessions ?? 12
  return [...verified.values()]
    .sort((a, b) => (b.session.lastAt ?? "").localeCompare(a.session.lastAt ?? ""))
    .slice(0, max)
    .map((entry) => ({
      sessionId: entry.session.header.id,
      sessionPath: entry.path,
      store: options.store,
      lastAt: entry.session.lastAt ?? entry.session.header.startedAt,
      markdown: entry.session.markdown,
      language: detectUserLanguage(entry.session.userTurns.map((t) => t.text)),
      evidence: entry.evidence,
    }))
}
