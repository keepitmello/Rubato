import { createHash, randomUUID } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { hashContent, MANAGED_SKILL_MARKER, normalizeContent, type SkillProposalKind } from "../../../../harness/companion/proposal-store.mjs"
export * from "../../../../harness/companion/proposal-store.mjs"

export interface InstalledSkillInfo {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly dirPath: string
  readonly ownership: "user" | "bundled-managed" | "bundled-source"
  readonly resolvedTarget?: string
  readonly contentHash: string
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

export function userSkillsRoot(home = homedir()): string {
  return join(home, ".agents", "skills")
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
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return []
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
    let raw: string
    let ownership: InstalledSkillInfo["ownership"] = "user"
    let resolvedTarget: string | undefined
    try {
      const stat = lstatSync(entryPath)
      if (stat.isSymbolicLink()) {
        const targetRaw = readlinkSync(entryPath)
        const targetAbs = resolve(dirname(entryPath), targetRaw)
        resolvedTarget = safeRealpath(targetAbs)
        if (bundledSourceReal && resolvedTarget === join(bundledSourceReal, name)) {
          ownership = "bundled-source"
        } else if (
          resolvedTarget.replaceAll("\\", "/").includes("/harness/skills/")
          || resolvedTarget.replaceAll("\\", "/").includes("/synced/skills/")
        ) {
          ownership = "bundled-managed"
        } else {
          continue
        }
      } else if (lstatSync(join(entryPath, MANAGED_SKILL_MARKER), { throwIfNoEntry: false })) {
        ownership = "bundled-managed"
      }
      const file = lstatSync(skillPath)
      if (!file.isFile() || file.nlink !== 1) continue
      raw = readFileSync(skillPath, "utf8")
    } catch {
      continue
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

export function makeProposalId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
  return `sp-${stamp}-${randomUUID().slice(0, 8)}`
}
