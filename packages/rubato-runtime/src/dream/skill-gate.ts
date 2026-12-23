import {
  draftProblems,
  isPendingProposal,
  SAFE_SKILL_NAME,
  type InstalledSkillInfo,
  type RejectedFingerprintEntry,
  type SkillEvidence,
  type SkillProposal,
  type SkillProposalAction,
  type SkillProposalKind,
  type SkillTargetScope,
} from "./skill-store"

export { MAX_SKILL_DRAFT_CHARS } from "./skill-store"

export interface SkillGateInput {
  readonly proposal: {
    readonly kind: SkillProposalKind
    readonly action: string
    readonly skillName: string
    readonly targetScope: SkillTargetScope
    readonly title: string
    readonly summary: string
    readonly behaviorChange: string
    readonly preservedGuarantees: string
    readonly draftContent: string
    readonly evidence: readonly SkillEvidence[]
    readonly fingerprint: string
  }
  readonly existingSkill?: InstalledSkillInfo
  readonly existingContent?: string
  readonly isAuthor: boolean
  readonly bundledNames: ReadonlySet<string>
  readonly existingPending: readonly SkillProposal[]
  readonly rejectedFingerprints: readonly RejectedFingerprintEntry[]
}

export interface SkillGateResult {
  readonly ok: boolean
  readonly reasons: readonly string[]
}

export function hasValidEvidence(evidence: readonly SkillEvidence[]): { ok: boolean; reason?: string } {
  if (evidence.length === 0) return { ok: false, reason: "missing verification evidence" }
  const hasVerifier = evidence.some((e) =>
    (e.kind === "verifier_pass" || e.kind === "intent_verified")
    && e.sessionId.trim().length > 0
    && e.excerpt.trim().length > 0,
  )
  if (hasVerifier) return { ok: true }
  const repeatedSessions = new Set(
    evidence
      .filter((e) => e.kind === "repeated_success" && e.sessionId.trim().length > 0)
      .map((e) => e.sessionId.trim()),
  )
  if (repeatedSessions.size >= 2) return { ok: true }
  return {
    ok: false,
    reason: "evidence requires an independent verifier PASS or repeated confirmed success across at least 2 sessions",
  }
}

/**
 * Landing gate for skill proposals before staging a private draft:
 * - Blocks delete actions and unsafe skill names.
 * - Requires verified evidence (verifier PASS or >= 2 distinct confirmed sessions).
 * - Enforces author-only boundary for Rubato bundled skills.
 * - Enforces harness-engineering metadata (`behaviorChange`, `preservedGuarantees`).
 * - Blocks silent removal of existing safety/permission rules or drastic unbacked shrinking.
 * - Suppresses duplicates and previously rejected fingerprints.
 */
export function evaluateSkillProposalGate(input: SkillGateInput): SkillGateResult {
  const reasons: string[] = []
  const { proposal } = input

  const validActions: readonly SkillProposalAction[] = ["create", "update", "note"]
  if (!validActions.includes(proposal.action as SkillProposalAction)) {
    reasons.push(`forbidden action '${proposal.action}': automatic deletion or unknown actions are blocked`)
  }
  if (proposal.kind === "skill" && proposal.action === "note") {
    reasons.push("skill proposal cannot use 'note' action")
  }
  if (proposal.kind === "structural" && proposal.action !== "note") {
    reasons.push("structural proposal must use 'note' action and never mutate skill files")
  }

  if (!SAFE_SKILL_NAME.test(proposal.skillName)) {
    reasons.push(`invalid skill name '${proposal.skillName}': must be lowercase kebab-case`)
  }

  const evCheck = hasValidEvidence(proposal.evidence)
  if (!evCheck.ok && evCheck.reason) reasons.push(evCheck.reason)

  const lowerName = proposal.skillName.toLowerCase()
  const touchesBundled = input.bundledNames.has(lowerName)
    || input.existingSkill?.ownership === "bundled-managed"
    || input.existingSkill?.ownership === "bundled-source"
    || proposal.targetScope === "bundled-source"

  if (proposal.kind === "skill" && touchesBundled && !input.isAuthor) {
    reasons.push(`bundled skill '${proposal.skillName}' can only be proposed in Rubato author environments`)
  }

  if (proposal.title.trim().length < 3) reasons.push("title is required")
  if (proposal.summary.trim().length < 8) reasons.push("summary is required")
  if (proposal.behaviorChange.trim().length < 8) {
    reasons.push("behaviorChange is required by harness-engineering standard")
  }
  if (proposal.preservedGuarantees.trim().length < 8) {
    reasons.push("preservedGuarantees is required by harness-engineering standard")
  }

  reasons.push(...draftProblems({
    ...proposal,
    existingContent: proposal.action === "update" ? input.existingContent : undefined,
  }))

  if (input.existingPending.some((p) => isPendingProposal(p) && p.fingerprint === proposal.fingerprint)) {
    reasons.push("an identical pending proposal already exists")
  }
  if (input.rejectedFingerprints.some((r) => r.fingerprint === proposal.fingerprint)) {
    reasons.push("this proposal pattern was previously rejected by the user")
  }

  return { ok: reasons.length === 0, reasons }
}
