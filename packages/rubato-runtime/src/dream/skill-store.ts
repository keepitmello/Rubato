import { createHash, randomUUID } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, normalize, resolve } from "node:path"

export const SKILL_PROPOSAL_VERSION = 1 as const
export const MANAGED_SKILL_MARKER = ".rubato-managed.json"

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
  readonly version: typeof SKILL_PROPOSAL_VERSION
  readonly id: string
  readonly status: SkillProposalStatus
  readonly kind: SkillProposalKind
  readonly action: SkillProposalAction
  readonly store: string
  readonly skillName: string
  readonly targetScope: SkillTargetScope
  readonly language: string
  readonly title: string
  readonly summary: string
  readonly behaviorChange: string
  readonly preservedGuarantees: string
  readonly baseHash: string | null
  readonly draftContent: string
  readonly evidence: readonly SkillEvidence[]
  readonly fingerprint: string
  readonly createdAt: string
  readonly decidedAt?: string
  readonly appliedPath?: string
  readonly rejectReason?: string
  readonly runId?: string
  readonly model?: string
}

export interface RejectedFingerprintEntry {
  readonly fingerprint: string
  readonly skillName: string
  readonly rejectedAt: string
  readonly proposalId: string
}

export interface InstalledSkillInfo {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly dirPath: string
  readonly ownership: "user" | "bundled-managed" | "bundled-source"
  readonly resolvedTarget?: string
  readonly contentHash: string
}

export interface AuthorEnvironment {
  readonly isAuthor: boolean
  readonly bundledSourceDir?: string
}

/** Normalize line endings before hashing so macOS/Windows comparisons stay consistent. */
export function normalizeContent(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
}

export function hashContent(text: string): string {
  return createHash("sha256").update(normalizeContent(text), "utf8").digest("hex")
}

export function proposalFingerprint(input: {
  readonly kind: SkillProposalKind
  readonly skillName: string
  readonly title: string
  readonly behaviorChange: string
}): string {
  const canonical = [
    input.kind,
    input.skillName.trim().toLowerCase(),
    input.title.trim().toLowerCase().replace(/\s+/g, " "),
    input.behaviorChange.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 240),
  ].join("\0")
  return createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 24)
}

export function skillProposalsDir(memoryRoot: string): string {
  return join(memoryRoot, "skill-proposals")
}

export function rejectedFingerprintsPath(memoryRoot: string): string {
  return join(skillProposalsDir(memoryRoot), "rejected-fingerprints.json")
}

export function userSkillsRoot(home = homedir()): string {
  return join(home, ".agents", "skills")
}

function inside(parent: string, child: string): boolean {
  const a = normalize(resolve(parent)).replace(/[\\/]+$/, "")
  const b = normalize(resolve(child)).replace(/[\\/]+$/, "")
  if (process.platform === "win32" || process.platform === "darwin") {
    const la = a.toLowerCase()
    const lb = b.toLowerCase()
    return lb === la || lb.startsWith(`${la}\\`) || lb.startsWith(`${la}/`)
  }
  return b === a || b.startsWith(`${a}/`) || b.startsWith(`${a}\\`)
}

/**
 * Determines whether the current checkout is a Rubato author development checkout (a git checkout
 * owning `harness/skills/` rather than a packaged app bundle or `~/.rubato/synced/`).
 * Bundled skill update proposals are only shown to Rubato authors; ordinary users only receive
 * proposals for their own skills.
 */
export function detectAuthorEnvironment(options: {
  readonly repoRoot?: string
  readonly env?: NodeJS.ProcessEnv
  readonly allowBundledProposals?: boolean
} = {}): AuthorEnvironment {
  if (options.allowBundledProposals === false) return { isAuthor: false }
  const env = options.env ?? process.env
  const repoRoot = options.repoRoot
  const bundledSkillsDir = repoRoot ? join(repoRoot, "harness", "skills") : undefined
  if (options.allowBundledProposals === true) {
    return { isAuthor: true, ...(bundledSkillsDir && existsSync(bundledSkillsDir) ? { bundledSourceDir: bundledSkillsDir } : {}) }
  }
  if (env.RUBATO_SKILL_AUTHOR_MODE === "0" || env.RUBATO_SKILL_AUTHOR_MODE === "false") {
    return { isAuthor: false }
  }
  if (!repoRoot || !bundledSkillsDir || !existsSync(bundledSkillsDir)) {
    return { isAuthor: false }
  }
  const normalizedRoot = normalize(resolve(repoRoot)).replaceAll("\\", "/")
  if (
    normalizedRoot.includes("/Contents/Resources/")
    || normalizedRoot.includes("/resources/rubato")
    || normalizedRoot.includes("/.rubato/synced")
  ) {
    return { isAuthor: false }
  }
  if (!existsSync(join(repoRoot, ".git"))) {
    return { isAuthor: false }
  }
  return { isAuthor: true, bundledSourceDir: bundledSkillsDir }
}

function parseSkillDescription(raw: string): string {
  const text = normalizeContent(raw)
  if (!text.startsWith("---\n")) return ""
  const end = text.indexOf("\n---", 4)
  if (end < 0) return ""
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^description:\s*(.*)$/.exec(line)
    if (!match) continue
    const val = match[1]!.trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      return val.slice(1, -1).trim()
    }
    return val
  }
  return ""
}

function safeRealpath(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

/**
 * Inspects installed skills in `~/.agents/skills` and classifies ownership:
 * - `bundled-source`: symlink pointing directly into the author's local git `harness/skills/<name>`
 * - `bundled-managed`: symlink into Rubato bundle/synced dir OR Windows `.rubato-managed.json` marker
 * - `user`: a real user-owned directory without a managed marker
 */
export function scanInstalledSkills(options: {
  readonly agentsSkillsDir?: string
  readonly bundledSourceDir?: string
  readonly home?: string
} = {}): InstalledSkillInfo[] {
  const dir = options.agentsSkillsDir ?? userSkillsRoot(options.home)
  if (!existsSync(dir)) return []
  const bundledSourceReal = options.bundledSourceDir && existsSync(options.bundledSourceDir)
    ? safeRealpath(options.bundledSourceDir)
    : undefined

  let entries: string[] = []
  try {
    entries = readdirSync(dir).filter((name) => !name.startsWith(".")).sort()
  } catch {
    return []
  }

  const out: InstalledSkillInfo[] = []
  for (const name of entries) {
    const entryPath = join(dir, name)
    const skillPath = join(entryPath, "SKILL.md")
    if (!existsSync(skillPath)) continue
    let raw: string
    try {
      raw = readFileSync(skillPath, "utf8")
    } catch {
      continue
    }
    let ownership: InstalledSkillInfo["ownership"] = "user"
    let resolvedTarget: string | undefined
    try {
      const stat = lstatSync(entryPath)
      if (stat.isSymbolicLink()) {
        const targetRaw = readlinkSync(entryPath)
        const targetAbs = resolve(dirname(entryPath), targetRaw)
        resolvedTarget = safeRealpath(targetAbs)
        if (bundledSourceReal && inside(bundledSourceReal, resolvedTarget)) {
          ownership = "bundled-source"
        } else if (
          resolvedTarget.replaceAll("\\", "/").includes("/harness/skills/")
          || resolvedTarget.replaceAll("\\", "/").includes("/synced/skills/")
        ) {
          ownership = "bundled-managed"
        }
      } else if (existsSync(join(entryPath, MANAGED_SKILL_MARKER))) {
        ownership = "bundled-managed"
      }
    } catch {
      ownership = "user"
    }
    out.push({
      name,
      description: parseSkillDescription(raw),
      skillPath,
      dirPath: entryPath,
      ownership,
      ...(resolvedTarget ? { resolvedTarget } : {}),
      contentHash: hashContent(raw),
    })
  }
  return out
}

export function bundledSkillNames(options: {
  readonly installed: readonly InstalledSkillInfo[]
  readonly bundledSourceDir?: string
}): Set<string> {
  const names = new Set<string>()
  for (const skill of options.installed) {
    if (skill.ownership === "bundled-managed" || skill.ownership === "bundled-source") {
      names.add(skill.name.toLowerCase())
    }
  }
  if (options.bundledSourceDir && existsSync(options.bundledSourceDir)) {
    try {
      for (const entry of readdirSync(options.bundledSourceDir, { withFileTypes: true })) {
        if (!entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink())) {
          if (existsSync(join(options.bundledSourceDir, entry.name, "SKILL.md"))) {
            names.add(entry.name.toLowerCase())
          }
        }
      }
    } catch { /* unreadable */ }
  }
  return names
}

async function atomicWriteJson(target: string, value: unknown): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8")
  try {
    await rename(tmp, target)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

export function readProposals(memoryRoot: string): SkillProposal[] {
  const dir = skillProposalsDir(memoryRoot)
  if (!existsSync(dir)) return []
  let files: string[] = []
  try {
    files = readdirSync(dir).filter((name) => name.endsWith(".json") && name !== "rejected-fingerprints.json")
  } catch {
    return []
  }
  const items: SkillProposal[] = []
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, file), "utf8")) as SkillProposal
      if (parsed && parsed.version === SKILL_PROPOSAL_VERSION && typeof parsed.id === "string") {
        items.push(parsed)
      }
    } catch { /* skip corrupt */ }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function readRejectedFingerprints(memoryRoot: string): RejectedFingerprintEntry[] {
  const file = rejectedFingerprintsPath(memoryRoot)
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is RejectedFingerprintEntry =>
      Boolean(entry && typeof entry === "object" && typeof (entry as RejectedFingerprintEntry).fingerprint === "string"))
  } catch {
    return []
  }
}

export async function writeProposal(memoryRoot: string, proposal: SkillProposal): Promise<string> {
  if (!/^[a-zA-Z0-9._-]+$/.test(proposal.id)) {
    throw new Error(`Invalid skill proposal id: ${proposal.id}`)
  }
  const target = join(skillProposalsDir(memoryRoot), `${proposal.id}.json`)
  await atomicWriteJson(target, proposal)
  return target
}

export async function recordRejectedFingerprint(
  memoryRoot: string,
  entry: RejectedFingerprintEntry,
): Promise<void> {
  const existing = readRejectedFingerprints(memoryRoot).filter((item) => item.fingerprint !== entry.fingerprint)
  existing.unshift(entry)
  await atomicWriteJson(rejectedFingerprintsPath(memoryRoot), existing.slice(0, 500))
}

export function makeProposalId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
  return `sp-${stamp}-${randomUUID().slice(0, 8)}`
}
