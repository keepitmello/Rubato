import { existsSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"

import { proposalEnvironment, readProposalSource } from "../../../../harness/companion/proposal-target.mjs"
import { DEFAULT_JOB_MODEL, addUsage, confinedEnv, NO_USAGE, runJob, type JobUsage, type SpawnJob } from "./job"
import type { ChildLaunchInput, DreamRung } from "./runner"
import { collectVerifiedSkillInputs, type VerifiedSessionBundle } from "./skill-evidence"
import { evaluateSkillProposalGate } from "./skill-gate"
import {
  bundledSkillNames,
  detectAuthorEnvironment,
  hashContent,
  isAuthorOnly,
  isPendingProposal,
  makeProposalId,
  proposalFingerprint,
  readProposals,
  readRejectedFingerprints,
  scanInstalledSkills,
  userSkillsRoot,
  writeProposal,
  type InstalledSkillInfo,
  type SkillEvidence,
  type SkillProposal,
  type SkillProposalAction,
  type SkillProposalKind,
  type SkillTargetScope,
} from "./skill-store"

const HERE = dirname(fileURLToPath(import.meta.url))
const TRIAGE_PROMPT = readFileSync(join(HERE, "skill-triage.md"), "utf8")
const DRAFT_PROMPT = readFileSync(join(HERE, "skill-draft.md"), "utf8")

const MAX_CANDIDATES_PER_RUN = 3
const TRIAGE_BUDGET_CHARS = 32_000
const DRAFT_EVIDENCE_BUDGET_CHARS = 18_000

const FALLBACK_PROMPTING_LAB = [
  "# harness-engineering (core principles)",
  "- Start from actual behavior and delivered instructions; fix structure (tools/harness/order) before adding warnings.",
  "- Write purpose, discriminating conditions, and verifiable done criteria; avoid rigid step sequences or shouting.",
  "- Replace or refine existing passages rather than appending a new rule after every failure.",
  "- Preserve every existing permission, safety, and user boundary; explain what behavior changes and what protects prior guarantees.",
].join("\n")

export interface TriageCandidate {
  readonly kind: SkillProposalKind
  readonly action: SkillProposalAction
  readonly skillName: string
  readonly reason: string
  readonly sessionIds: readonly string[]
  readonly target: "skill" | "workspace" | "rubato-internal"
}

export interface DraftResponse {
  readonly kind: SkillProposalKind
  readonly action: SkillProposalAction
  readonly skillName: string
  readonly brief: { problem: string; effect: string; action: string; scope: string }
  readonly details: { change: string; guarantees: string; draft: string }
  readonly checkSpec: string
  readonly files: readonly string[]
}

export interface SkillProposalPassOptions {
  readonly store: string
  readonly companionId?: string
  readonly workspacePath?: string
  readonly projectId?: string
  readonly verifiedInputs?: readonly VerifiedSessionBundle[]
  readonly memoryRoot: string
  readonly sessionPaths: readonly (string | import("./transcript").TranscriptSource)[]
  readonly sinceMs: (sessionId: string) => number
  readonly launch: ChildLaunchInput
  /** Higher-capability model ladder used for Stage 2 harness-engineering drafting. */
  readonly draftLadder: readonly DreamRung[]
  /** Lightweight ladder used for Stage 1 triage (defaults to DEFAULT_JOB_MODEL first, then draftLadder). */
  readonly triageLadder?: readonly DreamRung[]
  readonly runDir: string
  readonly runId?: string
  readonly env?: NodeJS.ProcessEnv
  readonly home?: string
  readonly repoRoot?: string
  readonly agentsSkillsDir?: string
  readonly teamsRuntimeDir?: string
  readonly promptingLabPath?: string
  readonly allowBundledProposals?: boolean
  readonly spawnJob?: SpawnJob
  readonly now?: () => Date
}

export interface SkillProposalPassResult {
  readonly verifiedSessions: number
  readonly triaged: number
  readonly created: readonly SkillProposal[]
  readonly structural: number
  readonly rejectedByGate: readonly { readonly skillName: string; readonly reasons: readonly string[] }[]
  readonly usage: JobUsage
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*)```$/i.exec(trimmed)
  return (fenced ? fenced[1]! : trimmed).trim()
}

export function parseTriageResponse(raw: string): { value: TriageCandidate[] } | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsonFences(raw))
  } catch (err) {
    return { error: `invalid json: ${String(err)}` }
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { candidates?: unknown }).candidates)) {
    return { error: "expected { candidates: [...] }" }
  }
  const list = (parsed as { candidates: unknown[] }).candidates
  const out: TriageCandidate[] = []
  for (const item of list.slice(0, MAX_CANDIDATES_PER_RUN)) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const kind = rec.kind === "structural" ? "structural" : rec.kind === "skill" ? "skill" : undefined
    const action = rec.action === "create" || rec.action === "update" || rec.action === "note" ? rec.action : undefined
    const skillName = typeof rec.skillName === "string" ? rec.skillName.trim().toLowerCase() : ""
    const reason = typeof rec.reason === "string" ? rec.reason.trim() : ""
    const sessionIds = Array.isArray(rec.sessionIds)
      ? rec.sessionIds.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : []
    if (!kind || !action || !skillName || !reason || !sessionIds.length) continue
    if ((kind === "structural") !== (action === "note")) continue
    const target = kind === "skill" ? "skill" : rec.target
    if (target !== "workspace" && target !== "rubato-internal" && target !== "skill") continue
    if (kind === "structural" && target === "skill") continue
    out.push({ kind, action, skillName, reason, sessionIds, target })
  }
  return { value: out }
}

// Enforce the visible boundary for machine-shaped output. Ordinary language
// and fidelity to the actual problem are judged by the private reviewer.
const technical = /[`<>\\\r\n]|(?:^|\s)(?:--\w|\.{0,2}\/)|\b\w+\.(?:tsx?|jsx?|mjs|md|py|sh|json|sql)\b|[a-z]+_[a-z]+|\b[A-Za-z]+\(\)|\b(?:CLI|JSON|SDK|SQL|API|diff|regex)\b/i

export function parseDraftResponse(raw: string): { value: DraftResponse | null } | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsonFences(raw))
  } catch (err) {
    return { error: `invalid json: ${String(err)}` }
  }
  if (!parsed || typeof parsed !== "object") return { error: "expected JSON object" }
  const rec = parsed as Record<string, unknown>
  if (rec.skip === true) return { value: null }
  const kind = rec.kind === "structural" ? "structural" : rec.kind === "skill" ? "skill" : undefined
  const action = rec.action === "create" || rec.action === "update" || rec.action === "note" ? rec.action : undefined
  if (!kind || !action) return { error: "missing valid kind/action" }
  const str = (value: unknown) => typeof value === "string" ? value.trim() : ""
  const skillName = str(rec.skillName).toLowerCase()
  const b = rec.brief as Record<string, unknown> | undefined
  const d = rec.details as Record<string, unknown> | undefined
  const brief = { problem: str(b?.problem), action: str(b?.action), effect: str(b?.effect), scope: str(b?.scope) }
  if (Object.values(brief).some(text => !text || text.length > 300 || technical.test(text))) {
    return { error: "expected a brief with problem, action, effect and scope in plain language" }
  }
  const details = { change: str(d?.change), guarantees: str(d?.guarantees), draft: str(d?.draft) }
  const checkSpec = str(rec.checkSpec)
  if (!skillName || !details.draft || !details.change || !details.guarantees || !checkSpec || checkSpec.length > 800) {
    return { error: "missing skillName, details or observable done check" }
  }
  const files = Array.isArray(rec.files) ? rec.files.map(str) : []
  return { value: { kind, action, skillName, brief, details, checkSpec, files } }
}

function loadPromptingLabGuide(options: { readonly promptingLabPath?: string; readonly repoRoot?: string; readonly home: string }): string {
  const candidates = [
    options.promptingLabPath,
    options.repoRoot ? join(options.repoRoot, "harness", "skills", "harness-engineering", "SKILL.md") : undefined,
    join(options.home, ".agents", "skills", "harness-engineering", "SKILL.md"),
  ].filter((p): p is string => Boolean(p))
  for (const file of candidates) {
    if (existsSync(file)) {
      try {
        return readFileSync(file, "utf8")
      } catch { /* try next */ }
    }
  }
  return FALLBACK_PROMPTING_LAB
}

function formatSkillInventory(installed: readonly InstalledSkillInfo[], isAuthor: boolean): string {
  if (installed.length === 0) return "(none installed)"
  return installed.map((s) => {
    const tag = s.ownership === "user"
      ? "[user-editable]"
      : isAuthor && s.ownership === "bundled-source"
        ? "[bundled-author-editable]"
        : "[bundled-readonly]"
    return `- ${s.name} ${tag}: ${s.description || "(no description)"}`
  }).join("\n")
}

function formatVerifiedSessionsForTriage(bundles: readonly VerifiedSessionBundle[]): string {
  let out = ""
  for (const b of bundles) {
    const evLines = b.evidence.map((e) =>
      `  - [${e.kind}] session=${e.sessionId}${e.teamRunId ? ` team=${e.teamRunId}` : ""}${e.verdict ? ` verdict=${e.verdict}` : ""}: ${e.excerpt}`,
    ).join("\n")
    const chunk = `### Session ${b.sessionId} (lang=${b.language}, at=${b.lastAt})\nVerified evidence:\n${evLines}\n\n${b.markdown.slice(0, 6000)}\n\n---\n\n`
    if (out.length + chunk.length > TRIAGE_BUDGET_CHARS && out.length > 0) break
    out += chunk
  }
  return out
}

function formatDraftMessage(input: {
  readonly candidate: TriageCandidate
  readonly bundles: readonly VerifiedSessionBundle[]
  readonly existingSkill?: InstalledSkillInfo
  readonly existingContent?: string
  readonly userLanguage: string
  readonly promptingLabGuide: string
}): string {
  const sections: string[] = [
    `USER_LANGUAGE: ${input.userLanguage}`,
    `CANDIDATE_KIND: ${input.candidate.kind}`,
    `CANDIDATE_ACTION: ${input.candidate.action}`,
    `CANDIDATE_TARGET: ${input.candidate.target}`,
    `TARGET_SKILL_NAME: ${input.candidate.skillName}`,
    `TRIAGE_REASON: ${input.candidate.reason}`,
    "",
    "## harness-engineering reference",
    input.promptingLabGuide,
  ]
  if (input.existingContent !== undefined && input.existingSkill) {
    sections.push("", `## Current SKILL.md (${input.existingSkill.name})`, input.existingContent)
  }
  sections.push("", "## Verified session evidence")
  let budget = DRAFT_EVIDENCE_BUDGET_CHARS
  for (const b of input.bundles) {
    const ev = b.evidence.map((e) => `- [${e.kind}] ${e.sessionId}: ${e.excerpt}`).join("\n")
    const excerpt = b.markdown.slice(0, Math.max(1500, Math.min(6000, budget)))
    const block = `### Session ${b.sessionId} (${b.lastAt})\n${ev}\n\n${excerpt}`
    sections.push(block)
    budget -= block.length
    if (budget <= 0) break
  }
  return sections.join("\n")
}

function buildTriageLadder(draftLadder: readonly DreamRung[], explicit?: readonly DreamRung[]): DreamRung[] {
  if (explicit && explicit.length > 0) return [...explicit]
  if (draftLadder.length > 0) return [...draftLadder]
  return [{ model: DEFAULT_JOB_MODEL.model, thinking: DEFAULT_JOB_MODEL.thinking }]
}

// A model may cite files in the supplied evidence, never select a workspace,
// traverse a link or nominate an unrelated file for a future review to read.
function sourceHashes(root: string, files: readonly string[], bundles: readonly VerifiedSessionBundle[], options: SkillProposalPassOptions) {
  if (!files.length || files.length > 8) return
  const hashes: Record<string, string> = {}
  for (const file of [...new Set(files)].sort()) {
    if (!bundles.some(b => b.markdown.replaceAll("\\", "/").includes(file))) return
    try {
      hashes[file] = hashContent(readProposalSource(root, file, options))
    } catch { return }
  }
  return hashes
}

/** Two narrow, tool-free jobs produce a private draft. Only verified inputs reach either model. */
export async function runSkillProposalPass(options: SkillProposalPassOptions): Promise<SkillProposalPassResult> {
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const now = options.now ?? (() => new Date())

  const bundles = options.verifiedInputs ?? collectVerifiedSkillInputs({
    store: options.store,
    sessionPaths: options.sessionPaths,
    sinceMs: options.sinceMs,
    teamsRuntimeDir: options.teamsRuntimeDir,
  })
  if (bundles.length === 0 || env.RUBATO_DISABLE_SKILL_PROPOSALS === "1") {
    return { verifiedSessions: 0, triaged: 0, created: [], structural: 0, rejectedByGate: [], usage: NO_USAGE }
  }

  const author = detectAuthorEnvironment({
    repoRoot: options.repoRoot,
    env,
    allowBundledProposals: options.allowBundledProposals,
  })
  const agentsSkillsDir = options.agentsSkillsDir ?? userSkillsRoot(home)
  const installed = scanInstalledSkills({
    agentsSkillsDir,
    bundledSourceDir: author.bundledSourceDir,
    home,
  })
  const bundledNames = bundledSkillNames({ installed, bundledSourceDir: author.bundledSourceDir })
  const installedByName = new Map(installed.map((s) => [s.name.toLowerCase(), s]))

  let usage = NO_USAGE
  const jobEnv = confinedEnv(env, [], options.runDir)
  const triageLadder = buildTriageLadder(options.draftLadder, options.triageLadder)

  const triageMessage = [
    `Store: ${options.store}`,
    `Author mode (bundled skills editable): ${author.isAuthor ? "yes" : "no"}`,
    "",
    "## Installed skills",
    formatSkillInventory(installed, author.isAuthor),
    "",
    "## Verified sessions",
    formatVerifiedSessionsForTriage(bundles),
  ].join("\n")

  const triageJob = await runJob({
    launch: options.launch,
    ladder: triageLadder,
    systemPrompt: TRIAGE_PROMPT,
    message: triageMessage,
    dir: join(options.runDir, "skill-triage"),
    env: jobEnv,
    parse: parseTriageResponse,
    spawnJob: options.spawnJob,
  })
  usage = addUsage(usage, triageJob.usage)

  if (!triageJob.value) throw new Error("Could not assess workflow evidence; retry on the next pass.")
  const candidates = triageJob.value
  if (candidates.length === 0) {
    return { verifiedSessions: bundles.length, triaged: 0, created: [], structural: 0, rejectedByGate: [], usage }
  }

  const promptingLabGuide = loadPromptingLabGuide({
    promptingLabPath: options.promptingLabPath,
    repoRoot: options.repoRoot,
    home,
  })
  const existingProposals = readProposals(options.memoryRoot)
  const existingPending = existingProposals.filter(isPendingProposal)
  const rejectedFingerprints = readRejectedFingerprints(options.memoryRoot)

  const created: SkillProposal[] = []
  const rejectedByGate: { skillName: string; reasons: readonly string[] }[] = []

  for (const [index, candidate] of candidates.entries()) {
    const activeBundles = bundles.filter((b) => candidate.sessionIds.includes(b.sessionId))
    if (activeBundles.length !== new Set(candidate.sessionIds).size) continue
    const userLanguage = activeBundles[0]?.language ?? "en"
    const existingSkill = installedByName.get(candidate.skillName.toLowerCase())

    // Resolve the trusted target, not a path supplied by either model.
    const root = candidate.target === "rubato-internal" ? options.repoRoot : options.workspacePath
    const workspacePath = root && isAbsolute(root) && existsSync(root) ? realpathSync(root) : undefined
    if (candidate.kind === "structural" && (!workspacePath || candidate.target === "rubato-internal" && !author.isAuthor)) {
      rejectedByGate.push({ skillName: candidate.skillName, reasons: ["structural target has no authorized workspace"] })
      continue
    }
    if (
      candidate.kind === "skill"
      && !author.isAuthor
      && (bundledNames.has(candidate.skillName.toLowerCase())
        || existingSkill?.ownership === "bundled-managed"
        || existingSkill?.ownership === "bundled-source")
    ) {
      rejectedByGate.push({
        skillName: candidate.skillName,
        reasons: [`bundled skill '${candidate.skillName}' can only be proposed in Rubato author environments`],
      })
      continue
    }

    const existingContent = existingSkill && existsSync(existingSkill.skillPath)
      ? readFileSync(existingSkill.skillPath, "utf8")
      : undefined

    const draftJob = await runJob({
      launch: options.launch,
      ladder: options.draftLadder,
      systemPrompt: DRAFT_PROMPT,
      message: formatDraftMessage({
        candidate,
        bundles: activeBundles,
        existingSkill,
        existingContent,
        userLanguage,
        promptingLabGuide,
      }),
      dir: join(options.runDir, `skill-draft-${index + 1}`),
      env: jobEnv,
      parse: parseDraftResponse,
      spawnJob: options.spawnJob,
    })
    usage = addUsage(usage, draftJob.usage)
    if (draftJob.value === undefined) throw new Error("Could not prepare a workflow proposal; retry on the next pass.")
    if (draftJob.value === null) continue

    const draft = draftJob.value
    if (draft.kind !== candidate.kind || draft.skillName !== candidate.skillName || draft.action !== candidate.action) continue
    const finalExisting = draft.kind === "skill" ? existingSkill : undefined
    if (draft.kind === "skill" && ((draft.action === "update") !== Boolean(finalExisting))) continue

    const targetScope: SkillTargetScope =
      draft.kind === "skill" && (
        finalExisting?.ownership === "bundled-source"
        || (author.isAuthor && bundledNames.has(draft.skillName.toLowerCase()))
      )
        ? "bundled-source"
        : "user"

    const combinedEvidence: SkillEvidence[] = []
    for (const b of activeBundles) {
      for (const e of b.evidence) {
        if (combinedEvidence.length < 6) combinedEvidence.push(e)
      }
    }

    const title = draft.brief.action
    const fingerprint = proposalFingerprint({
      kind: draft.kind,
      skillName: draft.skillName,
      title,
      behaviorChange: draft.details.change,
    })

    const gate = evaluateSkillProposalGate({
      proposal: {
        kind: draft.kind,
        action: draft.action,
        skillName: draft.skillName,
        targetScope,
        title,
        summary: draft.brief.problem,
        behaviorChange: draft.details.change,
        preservedGuarantees: draft.details.guarantees,
        draftContent: draft.details.draft,
        evidence: combinedEvidence,
        fingerprint,
      },
      existingSkill: finalExisting,
      existingContent,
      isAuthor: author.isAuthor,
      bundledNames,
      existingPending: [...existingPending, ...created],
      rejectedFingerprints,
    })

    if (!gate.ok) {
      rejectedByGate.push({ skillName: draft.skillName, reasons: gate.reasons })
      continue
    }

    const relevantHashes = draft.kind === "skill" ? {} : sourceHashes(workspacePath!, draft.files, activeBundles, options)
    if (!relevantHashes) {
      rejectedByGate.push({ skillName: draft.skillName, reasons: ["missing or unsafe source references"] })
      continue
    }
    const evidenceRefs = [...new Set(combinedEvidence.map(e => e.sessionId))]
    const type = draft.kind === "skill" ? targetScope === "bundled-source" ? "bundled-skill" : "user-skill"
      : candidate.target === "rubato-internal" ? "rubato-internal" : "workspace"
    const proposal: SkillProposal = {
      version: 2,
      revision: 1,
      id: makeProposalId(now()),
      state: "drafted",
      kind: draft.kind,
      operation: draft.action,
      skillName: draft.skillName,
      title,
      origin: {
        environment: proposalEnvironment(env),
        store: options.store, companionId: options.companionId, projectId: options.projectId,
        workspacePath, runIds: options.runId ? [options.runId] : [], evidenceRefs,
      },
      target: {
        type, owner: type === "rubato-internal" || type === "bundled-skill" ? "author" : "user",
        stableId: draft.skillName, relevantHashes, checkSpec: draft.checkSpec,
        baseRevision: draft.kind === "structural" ? hashContent(JSON.stringify(relevantHashes)) : finalExisting?.contentHash ?? null,
      },
      brief: { locale: userLanguage, ...draft.brief },
      details: { ...draft.details, evidenceRefs },
      review: {}, publication: {}, action: {}, decision: {},
      evidence: combinedEvidence,
      fingerprint,
      createdAt: now().toISOString(),
      ...(draftJob.model ? { model: draftJob.model } : {}),
    }
    if (isAuthorOnly(proposal, { repoRoot: options.repoRoot }) && (!author.isAuthor || proposal.target.owner !== "author")) {
      rejectedByGate.push({ skillName: draft.skillName, reasons: ["target requires a Rubato author checkout"] })
      continue
    }
    if (await writeProposal(options.memoryRoot, proposal)) created.push(proposal)
  }

  return {
    verifiedSessions: bundles.length,
    triaged: candidates.length,
    created,
    structural: created.filter((p) => p.kind === "structural").length,
    rejectedByGate,
    usage,
  }
}
