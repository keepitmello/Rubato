import {
  normalizeContent,
  type InstalledSkillInfo,
  type RejectedFingerprintEntry,
  type SkillEvidence,
  type SkillProposal,
  type SkillProposalAction,
  type SkillProposalKind,
  type SkillTargetScope,
} from "./skill-store"

export const MAX_SKILL_DRAFT_CHARS = 12_000
const SAFE_SKILL_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/

const SAFETY_RULE_RE = /\b(never|must not|do not|don't|forbidden|prohibit|approval|confirm before|read[- ]only|without permission|no auto)\b|(절대|금지|승인\s*없이|무단|덮어쓰기\s*금지|삭제\s*금지|허락\s*없이|확인\s*후)/i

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

function parseFrontmatter(content: string): { name?: string; description?: string } | undefined {
  const text = normalizeContent(content)
  if (!text.startsWith("---\n")) return undefined
  const end = text.indexOf("\n---", 4)
  if (end < 0) return undefined
  const fields: { name?: string; description?: string } = {}
  for (const line of text.slice(4, end).split("\n")) {
    const m = /^(name|description):\s*(.+)$/.exec(line)
    if (!m) continue
    const val = m[2]!.trim().replace(/^["']|["']$/g, "").trim()
    if (m[1] === "name") fields.name = val
    if (m[1] === "description") fields.description = val
  }
  return fields
}

function extractSafetyLines(content: string): string[] {
  return normalizeContent(content)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= 12 && SAFETY_RULE_RE.test(l))
}

function lineTokens(line: string): Set<string> {
  return new Set(
    line
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 2),
  )
}

function safetyRuleRetained(beforeLine: string, afterLines: readonly string[]): boolean {
  const beforeTokens = lineTokens(beforeLine)
  if (beforeTokens.size === 0) return true
  for (const after of afterLines) {
    const afterTokens = lineTokens(after)
    let overlap = 0
    for (const token of beforeTokens) {
      if (afterTokens.has(token)) overlap += 1
    }
    if (overlap / beforeTokens.size >= 0.45) return true
  }
  return false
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
 * Landing gate for skill proposals before staging into `pending`:
 * - Blocks delete actions and unsafe skill names.
 * - Requires verified evidence (verifier PASS or >= 2 distinct confirmed sessions).
 * - Enforces author-only boundary for Rubato bundled skills.
 * - Enforces claude-prompting-lab metadata (`behaviorChange`, `preservedGuarantees`).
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
  if (proposal.kind === "skill" && proposal.targetScope === "bundled-source" && !input.isAuthor) {
    reasons.push("targetScope 'bundled-source' requires Rubato author environment")
  }

  if (proposal.title.trim().length < 3) reasons.push("title is required")
  if (proposal.summary.trim().length < 8) reasons.push("summary is required")
  if (proposal.behaviorChange.trim().length < 8) {
    reasons.push("behaviorChange is required by claude-prompting-lab standard")
  }
  if (proposal.preservedGuarantees.trim().length < 8) {
    reasons.push("preservedGuarantees is required by claude-prompting-lab standard")
  }

  const draft = normalizeContent(proposal.draftContent).trim()
  if (draft.length === 0) {
    reasons.push("draftContent is empty")
  } else if (draft.length > MAX_SKILL_DRAFT_CHARS) {
    reasons.push(`draftContent exceeds ${MAX_SKILL_DRAFT_CHARS} char cap`)
  }

  if (proposal.kind === "skill" && draft.length > 0) {
    const fm = parseFrontmatter(draft)
    if (!fm?.name || !fm.description) {
      reasons.push("skill draft must include YAML frontmatter with name and description")
    } else if (fm.name !== proposal.skillName) {
      reasons.push(`frontmatter name '${fm.name}' does not match skillName '${proposal.skillName}'`)
    }
  }

  if (proposal.kind === "skill" && proposal.action === "update" && input.existingContent) {
    const before = normalizeContent(input.existingContent).trim()
    if (before === draft) {
      reasons.push("draftContent is identical to existing SKILL.md")
    }
    const beforeSafety = extractSafetyLines(before)
    const afterSafety = extractSafetyLines(draft)
    const dropped = beforeSafety.filter((line) => !safetyRuleRetained(line, afterSafety))
    if (dropped.length > 0) {
      reasons.push(`existing permission/safety rule appears removed: "${dropped[0]!.slice(0, 100)}"`)
    }
    if (before.length >= 400 && draft.length < before.length * 0.5) {
      reasons.push("update shrinks existing SKILL.md by more than 50%; refusing drastic unverified truncation")
    }
  }

  if (input.existingPending.some((p) => p.status === "pending" && p.fingerprint === proposal.fingerprint)) {
    reasons.push("an identical pending proposal already exists")
  }
  if (input.rejectedFingerprints.some((r) => r.fingerprint === proposal.fingerprint)) {
    reasons.push("this proposal pattern was previously rejected by the user")
  }

  return { ok: reasons.length === 0, reasons }
}
