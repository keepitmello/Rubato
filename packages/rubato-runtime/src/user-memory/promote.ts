// Executed on the user store's authority, never a client's former local store.
// A link checks a committed target without receiving any private text. A move
// converges on one record even if another device retries after a lost reply.
import { createHash } from "node:crypto"
import { lstat, mkdir, unlink, writeFile } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { createNodeGitExec, renderMemoryFile, USER_STORE_ID, userStorePaths } from "@rubato/memory-core"
import { prepareMemoryEngineSession } from "../components/memory/engine-session"
import { parseRecord } from "./records"

const record = /^(?:[\p{L}\p{N}_-][\p{L}\p{N}._-]*\/)*[\p{L}\p{N}_-][\p{L}\p{N}._-]*\.md$/u
const normalize = (value: string) => value.trim().replace(/\s+/g, " ")

async function safeDirectory(root: string, dir: string) {
  let current = root
  for (const part of ["", ...relative(root, dir).split(sep)]) {
    current = join(current, part)
    const stat = await lstat(current).catch(error => {
      if (error.code !== "ENOENT") throw error
    })
    if (!stat) break
    if (!stat.isDirectory()) throw new Error("Invalid memory directory.")
  }
}

export async function promote(root: string, input: { confirmed: unknown; sharedPath?: unknown; selection?: unknown }) {
  const { confirmed, selection, sharedPath } = input
  if (confirmed !== true || (sharedPath !== undefined
    ? typeof sharedPath !== "string" || !record.test(sharedPath) || selection !== undefined
    : typeof selection !== "string" || !selection.trim() || selection.includes("\0") || selection.length > 16_000)) {
    throw new Error("Expected a confirmed selection or shared record.")
  }
  const paths = userStorePaths(root)
  await safeDirectory(root, join(paths.repo, ".git"))
  await safeDirectory(root, paths.locks)
  if (sharedPath !== undefined && !await lstat(join(paths.repo, ".git")).catch(() => false)) return { conflict: true }
  // Concurrent first shares may wait for both the initial Git commit and
  // another promotion. Allow a Git operation's budget at each lock boundary.
  const { repo, lock, author } = await prepareMemoryEngineSession(USER_STORE_ID, paths, { lockWaitTimeoutMs: 30_000 })
  return lock("memory-write", async () => {
    if ((await repo.status()).trim()) throw new Error("Pending user memory edits.")
    const names = (await repo.lsTree()).filter(name => record.test(name))
    const wanted = typeof selection === "string" ? normalize(selection) : null
    for (const name of names) {
      if (sharedPath !== undefined && name !== sharedPath) continue
      const file = join(repo.dir, name)
      await safeDirectory(repo.dir, dirname(file))
      const stat = await lstat(file)
      if (!stat.isFile() || stat.nlink !== 1) continue
      if (sharedPath !== undefined) return { path: name }
      const text = await repo.show("HEAD", name)
      const { conclusion } = parseRecord(name, text)
      if (conclusion.some(line => normalize(line) === wanted) || normalize(conclusion.join(" ")) === wanted ||
          normalize(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")) === wanted) return { path: name }
    }
    if (typeof selection !== "string" || !wanted) return { conflict: true }
    const key = createHash("sha256").update(wanted).digest("hex").slice(0, 24)
    const path = `preferences/shared-${key}.md`
    if (names.includes(path)) return { conflict: true } // An edited version already exists.
    const file = join(repo.dir, path)
    await safeDirectory(repo.dir, dirname(file))
    await mkdir(dirname(file), { recursive: true })
    const body = `## Conclusion\n- ${selection.replace(/\r?\n/g, "\n- ")}\n`
    // Only a separately enabled rule becomes resident. Its description is
    // what a session actually loads, so never substitute a generic title.
    const description = /^[>|]/.test(wanted) ? `Shared: ${wanted}` : wanted
    const content = renderMemoryFile({ description }, body)
    await writeFile(file, content, { flag: "wx", mode: 0o600 })
    try {
      await repo.commitWrite([path], "Share a selection from Settings > Memory", author)
    } catch (error) {
      await createNodeGitExec().run(["reset", "-q", "HEAD", "--", path], { cwd: repo.dir, timeoutMs: 10_000 })
      await unlink(file)
      throw error
    }
    return { path }
  })
}
