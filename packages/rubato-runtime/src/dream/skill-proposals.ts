import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { DEFAULT_JOB_MODEL, addUsage, confinedEnv, NO_USAGE, runJob, type JobUsage, type SpawnJob } from "./job"
import type { ChildLaunch, DreamRung } from "./runner"
import { collectVerifiedSkillInputs, type VerifiedSessionBundle } from "./skill-evidence"
import { evaluateSkillProposalGate } from "./skill-gate"
import {
  bundledSkillNames,
  detectAuthorEnvironment,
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
  "# claude-prompting-lab (core principles)",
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
}

export interface DraftResponse {
  readonly kind: SkillProposalKind
  readonly action: SkillProposalAction
  readonly skillName: string
  readonly title: string
  readonly summary: string
  readonly behaviorChange: string
  readonly preservedGuarantees: string
  readonly draftContent: string
}

export interface SkillProposalPassOptions {
  readonly store: string
  readonly memoryRoot: string
  readonly sessionPaths: readonly string[]
  readonly sinceMs: (sessionId: string) => number
  readonly launch: ChildLaunch
  /** Higher-capability model ladder used for Stage 2 claude-prompting-lab drafting. */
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
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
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
    if (!kind || !action || !skillName || !reason) continue
    out.push({ kind, action, skillName, reason, sessionIds })
  }
  return { value: out }
}

export function parseDraftResponse(raw: string): { value: DraftResponse } | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsonFences(raw))
  } catch (err) {
    return { error: `invalid json: ${String(err)}` }
  }
  if (!parsed || typeof parsed !== "object") return { error: "expected JSON object" }
  const rec = parsed as Record<string, unknown>
  const kind = rec.kind === "structural" ? "structural" : rec.kind === "skill" ? "skill" : undefined
  const action = rec.action === "create" || rec.action === "update" || rec.action === "note" ? rec.action : undefined
  if (!kind || !action) return { error: "missing valid kind/action" }
  const str = (key: string) => (typeof rec[key] === "string" ? (rec[key] as string).trim() : "")
  const skillName = str("skillName").toLowerCase()
  const title = str("title")
  const summary = str("summary")
  const behaviorChange = str("behaviorChange")
  const preservedGuarantees = str("preservedGuarantees")
  const draftContent = typeof rec.draftContent === "string" ? rec.draftContent : ""
  if (!skillName || !title || !summary || !behaviorChange || !preservedGuarantees || !draftContent.trim()) {
    return { error: "missing required draft fields (skillName, title, summary, behaviorChange, preservedGuarantees, draftContent)" }
  }
  return { value: { kind, action, skillName, title, summary, behaviorChange, preservedGuarantees, draftContent } }
}

function loadPromptingLabGuide(options: { readonly promptingLabPath?: string; readonly repoRoot?: string; readonly home: string }): string {
  const candidates = [
    options.promptingLabPath,
    options.repoRoot ? join(options.repoRoot, "harness", "skills", "claude-prompting-lab", "SKILL.md") : undefined,
    join(options.home, ".agents", "skills", "claude-prompting-lab", "SKILL.md"),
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
    `TARGET_SKILL_NAME: ${input.candidate.skillName}`,
    `TRIAGE_REASON: ${input.candidate.reason}`,
    "",
    "## claude-prompting-lab reference",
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
  const out: DreamRung[] = [{ model: DEFAULT_JOB_MODEL.model, thinking: DEFAULT_JOB_MODEL.thinking }]
  for (const rung of draftLadder) {
    if (!out.some((existing) => existing.model === rung.model)) out.push(rung)
  }
  return out
}

/**
 * Two-stage verified skill proposal pass (Option A):
 * 1. Hard evidence filter (verifier PASS or >= 2 distinct confirmed sessions) — zero LLM calls if empty.
 * 2. Stage 1 lightweight triage (skill vs structural vs skip).
 * 3. Stage 2 higher-capability drafting guided by `claude-prompting-lab/SKILL.md` and full existing skill text.
 * 4. Landing gate enforcement and staging as `pending` proposals (never writes to live skills).
 */
export async function runSkillProposalPass(options: SkillProposalPassOptions): Promise<SkillProposalPassResult> {
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const now = options.now ?? (() => new Date())

  const bundles = collectVerifiedSkillInputs({
    store: options.store,
    sessionPaths: options.sessionPaths,
    sinceMs: options.sinceMs,
    teamsRuntimeDir: options.teamsRuntimeDir,
  })
  if (bundles.length === 0) {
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

  const candidates = triageJob.value ?? []
  if (candidates.length === 0) {
    return { verifiedSessions: bundles.length, triaged: 0, created: [], structural: 0, rejectedByGate: [], usage }
  }

  const promptingLabGuide = loadPromptingLabGuide({
    promptingLabPath: options.promptingLabPath,
    repoRoot: options.repoRoot,
    home,
  })
  const existingProposals = readProposals(options.memoryRoot)
  const existingPending = existingProposals.filter((p) => p.status === "pending")
  const rejectedFingerprints = readRejectedFingerprints(options.memoryRoot)

  const created: SkillProposal[] = []
  const rejectedByGate: { skillName: string; reasons: readonly string[] }[] = []

  for (const [index, candidate] of candidates.entries()) {
    const matchedBundles = candidate.sessionIds.length > 0
      ? bundles.filter((b) => candidate.sessionIds.includes(b.sessionId))
      : bundles
    const activeBundles = matchedBundles.length > 0 ? matchedBundles : bundles
    const userLanguage = activeBundles[0]?.language ?? "en"
    const existingSkill = installedByName.get(candidate.skillName.toLowerCase())

    // Pre-skip bundled updates for non-authors before spending Stage 2 tokens.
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
    if (!draftJob.value) continue

    const draft = draftJob.value
    const finalExisting = installedByName.get(draft.skillName.toLowerCase())
    const finalExistingContent = finalExisting && existsSync(finalExisting.skillPath)
      ? readFileSync(finalExisting.skillPath, "utf8")
      : undefined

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

    const fingerprint = proposalFingerprint({
      kind: draft.kind,
      skillName: draft.skillName,
      title: draft.title,
      behaviorChange: draft.behaviorChange,
    })

    const gate = evaluateSkillProposalGate({
      proposal: {
        kind: draft.kind,
        action: draft.action,
        skillName: draft.skillName,
        targetScope,
        title: draft.title,
        summary: draft.summary,
        behaviorChange: draft.behaviorChange,
        preservedGuarantees: draft.preservedGuarantees,
        draftContent: draft.draftContent,
        evidence: combinedEvidence,
        fingerprint,
      },
      existingSkill: finalExisting,
      existingContent: finalExistingContent,
      isAuthor: author.isAuthor,
      bundledNames,
      existingPending: [...existingPending, ...created],
      rejectedFingerprints,
    })

    if (!gate.ok) {
      rejectedByGate.push({ skillName: draft.skillName, reasons: gate.reasons })
      continue
    }

    const proposal: SkillProposal = {
      version: 1,
      id: makeProposalId(now()),
      status: "pending",
      kind: draft.kind,
      action: draft.action,
      store: options.store,
      skillName: draft.skillName,
      targetScope,
      language: userLanguage,
      title: draft.title,
      summary: draft.summary,
      behaviorChange: draft.behaviorChange,
      preservedGuarantees: draft.preservedGuarantees,
      baseHash: draft.kind === "skill" && finalExisting ? finalExisting.contentHash : null,
      draftContent: draft.draftContent,
      evidence: combinedEvidence,
      fingerprint,
      createdAt: now().toISOString(),
      ...(options.runId ? { runId: options.runId } : {}),
      ...(draftJob.model ? { model: draftJob.model } : {}),
    }

    await writeProposal(options.memoryRoot, proposal)
    created.push(proposal)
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
