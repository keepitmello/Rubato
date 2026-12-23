import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import type { SkillEvidence } from "./skill-store"
import { journals } from "../../../../harness/companion/dream/journal.mjs"
import { condenseSession, journalSource, readSessionHeader, type ConversationRow, type TranscriptSource } from "./transcript"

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
  readonly updatedAt?: number
  readonly subject?: string
  readonly description?: string
  readonly status?: string
  readonly owner?: string
  readonly metadata?: Record<string, unknown>
}

// Verdict labels are case-insensitive; the outcome is not an English verb. Never match
// the user's instructions, a conditional result, or a free-floating PASS in a checklist.
const VERDICT = /^(?:(?:independent\s+)?verifier\s+(?:final\s+)?(?:verdict|result)|independent verification|독립\s*검증(?:자)?\s*(?:최종\s*)?(?:판정|결과))\s*[:：]\s*/i
const NEGATIVE = /\b(?:FAIL(?:ED|URE)?|MEASUREMENT-INVALID|REJECTED|REVOKED|PENDING|INCOMPLETE|NOT YET|CONDITIONAL)\b|실패|취소|철회|미완료|조건부|예정|보류|완료\s*(?:전|아님|아니|필요|대기|후에|하면)/i
const CANCEL = /취소|중단|롤백|원복|그만|틀렸|안\s*(돼|됐|되)|실패|\b(?:revert|cancel|abort|wrong|failed|broken|not|didn't)\b/i
const CONFIRM = /^(?:좋아|잘\s*됐(?:어|네)?|완벽(?:해)?|통과|됐어|확인했어|looks good|lgtm|it works|works perfectly|that worked|perfect|confirmed|passed)(?:[\s!,.。👍]+(?:완벽해|고마워|thanks|thank you))?[\s!,.。👍]*$/i

function verdictLine(text: string, owned = false): string | undefined {
  if (NEGATIVE.test(text)) return
  const line = text.trim().split("\n", 1)[0]!.trim().replaceAll("**", "")
  if (/\b(?:if|unless|once|when|would|should|will|may|might|todo|awaiting)\b|하면|한다면|할\s*경우|할\s*때|예상/i.test(line)) return
  const label = VERDICT.exec(line) ?? (owned ? /^(?:verdict|판정)\s*[:：]\s*/i.exec(line) : null)
  if (label && /^PASS(?:[.!。]|\s+[—–-]\s+.+|\s+after (?:running|checking|verifying) .+)?$/.test(line.slice(label[0].length))) return line
  if (/^독립\s*검증자?\s+PASS\s+판정\s+완료(?:했습니다|했어)?(?:[.!。]|\s|$)/.test(line)) return line
}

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
export function scanTeamVerifierRuns(teamsRuntimeDir?: string, leadIds?: ReadonlySet<string>): Map<string, TeamRunSummary[]> {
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
    if (!state?.leadSessionId || !state.teamRunId || (leadIds && !leadIds.has(state.leadSessionId))) continue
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
        if (!task?.owner || !verifierNames.includes(task.owner) || task.status !== "completed") continue
        const text = [task.subject, task.description, task.metadata?.verdict, task.metadata?.result].filter(Boolean).join("\n")
        if (NEGATIVE.test(text)) {
          verdicts.length = 0
          break
        }
        const result = task.metadata?.verdict === "PASS" || task.metadata?.result === "PASS"
          ? "Verdict: PASS" : verdictLine(task.subject ?? "", true) ?? verdictLine(task.description ?? "", true)
        if (!result) continue
        const stamp = task.updatedAt ?? state.createdAt ?? statSync(join(tasksDir, file)).mtimeMs
        verdicts.push({ verdict: "PASS", excerpt: result.slice(0, 220), timestamp: new Date(stamp).toISOString() })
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

/** Retain only a short, confirmed example, not a copy of the session. */
export interface ConfirmedExample {
  readonly signature: string
  readonly task: string
  readonly bundle: Omit<VerifiedSessionBundle, "evidence">
}

function normalized(text: string): string {
  return text.toLowerCase().replace(/\b\d{4}-\d\d-\d\d\b|\b(?:today|yesterday|this week|last week)\b|오늘|어제|이번\s*주|지난\s*주/gi, " ")
    .replace(/[\s.,!。]+/g, " ").trim()
}

/** Require agreement on the actual job AND how it was completed. Incidental literals,
 * file names and user politeness are not procedures or successful outcomes. */
function workflow(request: string, reply: string): string | undefined {
  if (NEGATIVE.test(reply) || CANCEL.test(reply)) return
  if (/\b(?:will|would|if|could|should|plan|planned|once)\b|할게|예정|하면/i.test(reply)) return
  if (!/(?:완료|통과|성공|저장했|발송했|정리했|전송했|\b(?:completed|passed|succeeded|sent|saved|delivered|published|exported)\b)/i.test(reply)) return
  // A named test runner can be requested with different wording. It must be the requested
  // action, used in the answer, and have a positive test result, not merely a shared path.
  const runner = /`([\w-]*(?:test|verify|check)[\w-]*\.(?:sh|mjs|py|ps1))`/.exec(request)?.[1]
  if (runner && /테스트|검증|\b(?:tests?|verify)\b/i.test(request.replace(/`[^`]+`/g, "")) &&
    reply.includes(`\`${runner}\``) && /통과|\bpassed\b/i.test(reply)) {
    const target = normalized(request.replace(`\`${runner}\``, "").replace(/테스트(?: 트리에서)?|검증(?:하자)?|이번에도|돌려줘|로(?=\s)|\b(?:tests?|run|verify|using|via|with|again)\b/gi, " "))
    return `test:${target}:${runner}:passed`
  }
  const purpose = normalized(request)
  const procedure = normalized(reply)
  // Non-code work needs no command or markup: e.g. group receipts by category, then
  // export the totals. Compare the whole method/result, not just a common noun.
  if (purpose.replace(/`[^`]+`/g, "").length < 6 || procedure.length < 12 ||
    !/(?:\b(?:using|by|then|after|via|with|first|procedure|method)\b|절차|방법|한 뒤|해서|하고|한 후|별로|으로|→)/i.test(procedure)) return
  return JSON.stringify([purpose, procedure])
}

/** Reuse the journal identity check and branch selection; a bridge header alone is not input. */
export function discoverAllSessionFiles(options: {
  readonly sessionsRoots: readonly string[]
  readonly sinceMs: (sessionId: string) => number
  readonly profile?: { id: string; home: string }
  readonly skipSession?: (id: string) => boolean
}) {
  const out = []
  for (const file of journals(options.sessionsRoots, options)) {
    const since = options.sinceMs(file.id)
    if (file.mtimeMs <= since) continue
    const source = journalSource(file.path, since)
    if (source?.rows.length && source.header.id === file.id && source.header.cwd === file.cwd) {
      out.push({ path: file.path, sessionId: file.id, cwd: file.cwd, source })
    }
  }
  return out
}

interface EvidenceOptions {
  readonly store: string
  readonly sessionPaths: readonly (string | TranscriptSource)[]
  readonly sinceMs: (sessionId: string) => number
  readonly teamsRuntimeDir?: string
  readonly maxSessions?: number
}

export function collectVerifiedSkillInputs(options: EvidenceOptions): VerifiedSessionBundle[] {
  return collectSkillEvidence(options).verified
}

export interface EvidenceState {
  readonly examples: readonly ConfirmedExample[]
  readonly teamVerdicts: readonly string[]
  readonly tails: readonly { id: string; rows: readonly ConversationRow[] }[]
}

/** A confirmation may arrive on a different night than the result. Never count an old
 * example on its own: at least one new human confirmation must close the pair. */
export function collectSkillEvidence(options: EvidenceOptions, prior?: EvidenceState) {
  const ids = options.sessionPaths.flatMap(input => typeof input === "string" ? [] : [input.header.id])
  const teams = scanTeamVerifierRuns(options.teamsRuntimeDir, ids.length === options.sessionPaths.length ? new Set(ids) : undefined)
  const verified = new Map<string, VerifiedSessionBundle>()
  const examples = [...prior?.examples ?? []]
  const consumed = new Set(prior?.teamVerdicts)
  const tails = new Map(prior?.tails.map(t => [t.id, t.rows]))
  function add(bundle: ConfirmedExample["bundle"], evidence: SkillEvidence) {
    const old = verified.get(bundle.sessionId)
    verified.set(bundle.sessionId, { ...old ?? bundle, evidence: [...old?.evidence ?? [], evidence].slice(0, 4) })
  }
  for (const input of options.sessionPaths) {
    const header = typeof input === "string" ? readSessionHeader(input) : input.header
    if (!header) continue
    const id = header.id
    const since = options.sinceMs(id)
    const source = typeof input === "string" ? journalSource(input, since) : input
    const fresh = source?.rows.filter(r => r.through > since)
    if (!source || !fresh?.length) continue
    const previous = tails.get(id)
    const continuation = fresh[0]!.role === "assistant" || CONFIRM.test(fresh[0]!.text)
    const rows = previous && continuation ? [...previous, ...fresh] : fresh
    const session = condenseSession({ ...source, rows }, -Infinity)!
    const bundle = {
      sessionId: id, sessionPath: source.path, store: options.store, lastAt: session.lastAt!,
      markdown: session.markdown, language: detectUserLanguage(session.userTurns.map(t => t.text)),
    }
    tails.delete(id)
    const lastUser = rows.findLastIndex(r => r.role === "user")
    if (lastUser < 0) continue
    const tail = rows.slice(lastUser)
    if (tail.every(r => r.text.length <= 1000) && (tail.length === 1 ||
      (tail.length === 2 && workflow(tail[0]!.text, tail[1]!.text)))) tails.set(id, tail)
    if (CANCEL.test(rows[lastUser]!.text)) {
      for (let i = examples.length - 1; i >= 0; i--) if (examples[i]!.bundle.sessionId === id) examples.splice(i, 1)
      continue
    }
    const runs = teams.get(id)?.filter(run => run.hasVerifier) ?? []
    const reply = fresh.at(-1)!
    if (reply.role === "assistant" && !NEGATIVE.test(reply.text)) {
      const line = verdictLine(reply.text)
      if (runs.length === 0 && line) add(bundle, { kind: "verifier_pass", sessionId: id, timestamp: bundle.lastAt,
        verdict: "PASS", excerpt: line.slice(0, 220) })
      for (const run of runs) for (const v of run.verdicts) {
        const key = `${run.teamRunId}:${v.timestamp}`
        if (consumed.has(key) || Date.parse(v.timestamp) <= since || Date.parse(v.timestamp) < rows[lastUser]!.at) continue
        consumed.add(key)
        add(bundle, { kind: "verifier_pass", sessionId: id, timestamp: v.timestamp, teamRunId: run.teamRunId,
          verdict: v.verdict, excerpt: `${run.teamName}: ${v.excerpt}` })
      }
    }
    for (let i = Math.max(2, rows.length - fresh.length); i < rows.length; i++) {
      const confirm = rows[i]!, result = rows[i - 1]!, request = rows[i - 2]!
      if (confirm.role !== "user" || !CONFIRM.test(confirm.text) || result.role !== "assistant" || request.role !== "user") continue
      if (request.text.length > 1000 || result.text.length > 1000) continue
      const signature = workflow(request.text, result.text)
      if (!signature) continue
      const task = `${request.at}:${request.text}`
      const example = { signature, task, bundle: { ...bundle, lastAt: new Date(confirm.through).toISOString(),
        markdown: condenseSession({ ...source, rows: [request, result, confirm] }, -Infinity)!.markdown } }
      const match = examples.findLast(e => e.signature === signature && e.task !== task && e.bundle.sessionId !== id)
      if (match) for (const item of [match, example]) {
        add(item.bundle, { kind: "repeated_success", sessionId: item.bundle.sessionId, timestamp: item.bundle.lastAt,
          excerpt: `Confirmed in ${match.bundle.sessionId} and ${id}: ${signature.slice(0, 180)}` })
      }
      examples.push(example)
    }
  }
  const state: EvidenceState = { teamVerdicts: [...consumed].slice(-64), examples: examples.slice(-32), tails: [...tails].slice(-32).map(([id, rows]) => ({ id, rows })) }
  return { state, verified: [...verified.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, options.maxSessions ?? 12) }
}
