export type SkillProposalStatus = "pending" | "approved" | "rejected" | "superseded"
export type SkillProposalKind = "skill" | "structural"
export type SkillProposalAction = "create" | "update" | "note"
export type SkillTargetScope = "user" | "bundled-source"
export type SkillEvidenceKind = "verifier_pass" | "intent_verified" | "repeated_success"

export interface SkillEvidence {
  readonly kind: SkillEvidenceKind
  readonly sessionId: string
  readonly timestamp: string
  readonly teamRunId?: string
  readonly verdict?: string
  readonly excerpt: string
}

export interface SkillProposal {
  readonly version: 2
  readonly revision: number
  readonly id: string
  readonly kind: SkillProposalKind
  readonly operation: SkillProposalAction
  readonly skillName: string
  readonly evidence: readonly SkillEvidence[]
  readonly fingerprint: string
  readonly createdAt: string
  readonly model?: string
  readonly title?: string
  readonly origin: {
    readonly environment: string
    readonly projectId?: string
    readonly store?: string
    readonly workspacePath?: string
    readonly companionId?: string
    readonly runIds: readonly string[]
    readonly evidenceRefs: readonly string[]
  }
  readonly target: {
    readonly type: "user-skill" | "bundled-skill" | "workspace" | "rubato-internal"
    readonly owner: "author" | "user"
    readonly stableId: string
    readonly baseRevision: string | null
    readonly relevantHashes: Readonly<Record<string, string>>
    readonly checkSpec: string
  }
  readonly brief: { locale: string; problem: string; effect: string; action: string; scope: string }
  readonly details: { draft: string; change: string; guarantees: string; evidenceRefs: readonly string[] }
  readonly state: "drafted" | "reviewing" | "auto_resolved" | "auto_dismissed" | "ready_for_user" | "in_progress" | "approved" | "rejected"
  readonly review: {
    reviewer?: string; policyGeneration?: number | string; leaseId?: string; expiresAt?: string | number
    checkedRevision?: number; verdict?: string; summary?: string; recommendation?: string; basis?: string; error?: string
  }
  readonly publication: { revision?: number; chatDeliveryId?: string; sentAt?: string }
  readonly action: { requestId?: string; sessionId?: string; threadId?: string; result?: unknown }
  readonly decision: { kind?: string; at?: string; reason?: string; appliedPath?: string; agySync?: "pending" | "synced" | "failed" }
}

export interface RejectedFingerprintEntry {
  readonly fingerprint: string
  readonly skillName: string
  readonly rejectedAt: string
  readonly proposalId: string
}

export interface AuthorEnvironment {
  readonly isAuthor: boolean
  readonly bundledSourceDir?: string
}

export interface StoreOptions {
  readonly repoRoot?: string
  readonly env?: NodeJS.ProcessEnv
  readonly allowBundledProposals?: boolean
}
export const SKILL_PROPOSAL_VERSION: 2
export const MANAGED_SKILL_MARKER: ".rubato-managed.json"
export const MAX_SKILL_DRAFT_CHARS: 12000
export const SAFE_SKILL_NAME: RegExp
export function skillProposalsDir(root: string): string
export function rejectedFingerprintsPath(root: string): string
export function normalizeContent(text: string): string
export function hashContent(text: string): string
export function detectAuthorEnvironment(options?: StoreOptions): AuthorEnvironment
export function isAuthorOnly(p: SkillProposal, options?: StoreOptions): boolean
export function isPendingProposal(p: SkillProposal): boolean
export function isPublicProposal(p: SkillProposal): boolean
export function draftProblems(input: { kind: SkillProposalKind; skillName: string; draftContent: string; existingContent?: string }): string[]
export function readProposals(root: string): SkillProposal[]
export function readRejectedFingerprints(root: string): RejectedFingerprintEntry[]
export function writeProposal(root: string, proposal: SkillProposal): Promise<string | undefined>
export function mutateProposal(root: string, id: string, callback: (p: SkillProposal) => SkillProposal | undefined): Promise<SkillProposal>
export function recordRejectedFingerprint(root: string, entry: RejectedFingerprintEntry): Promise<void>
export function migrateProposal(p: unknown): SkillProposal | null
export class SkillProposalError extends Error {
  constructor(status: number, code: string, message: string, extra?: unknown)
  status: number
  code: string
  extra?: unknown
}
export function inspectSkillTarget(p: SkillProposal, options: StoreOptions & { agentsSkillsDir: string }): {
  targetPath: string; beforeContent: string; currentHash: string | null; conflict: boolean; bundled: boolean
}
export function applySkill(p: SkillProposal, options: StoreOptions & { agentsSkillsDir: string }): string
