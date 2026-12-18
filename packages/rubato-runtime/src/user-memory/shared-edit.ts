import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises"
import { join, sep } from "node:path"

import { buildIdentityPaths, createNodeGitExec } from "@rubato/memory-core"
import { underWriterLock } from "../dream/runner"

// The settings editor replaces a whole record. Check the version the person
// saw *inside* the same writer lock held by agent tools and dream merges.
export async function editSharedRecord(memoryRoot: string, store: string | null, input: {
  path: string; revision: string; remove?: boolean; content?: string; message?: string
}) {
  if (!store || !/^[a-z0-9][a-z0-9-]*$/.test(store) || typeof input.path !== "string"
      || !/^(?:[a-zA-Z0-9][\w.-]*\/)*[a-zA-Z0-9][\w.-]*\.md$/.test(input.path)
      || (!input.remove && (typeof input.content !== "string" || input.content.length > 1024 * 1024))) {
    throw new Error("Invalid shared memory edit.")
  }
  const paths = buildIdentityPaths(memoryRoot, store)
  const file = join(paths.repo, input.path)
  const git = createNodeGitExec()
  const run = async (args: string[]) => {
    const result = await git.run(["--literal-pathspecs", ...args], { cwd: paths.repo, timeoutMs: 30_000 })
    if (result.code !== 0) throw new Error("Could not commit this change.")
    return result.stdout.trim()
  }
  await mkdir(paths.locks, { recursive: true })
  return underWriterLock(paths, store, "shared settings edit", async () => {
    if (!(await lstat(file)).isFile() || !(await realpath(file)).startsWith(await realpath(paths.repo) + sep))
      throw new Error("Invalid memory file.")
    await run(["ls-files", "--error-unmatch", "--", input.path])
    const before = await readFile(file)
    const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex")
    if (input.remove ? await run(["rev-parse", "HEAD"]) !== input.revision || Boolean(await run(["status", "--porcelain", "--", input.path]))
      : hash(before) !== input.revision) return { conflict: true }
    const content = input.remove ? undefined : input.content!
    if (content !== undefined && hash(content) === input.revision)
      return { store, path: input.path, content, revision: input.revision, commit: null }
    const temp = `${file}.${randomUUID()}.tmp`
    const message = typeof input.message === "string" && input.message.trim().split("\n")[0].slice(0, 120)
    const subject = message || `${input.remove ? "Delete" : "Edit"} ${input.path} (Settings > Memory)`
    if (content === undefined) await unlink(file)
    else {
      await writeFile(temp, content, { flag: "wx", mode: 0o600 })
      await rename(temp, file)
    }
    try {
      await run(["-c", "user.name=Rubato", "-c", "user.email=rubato@localhost", "commit", "-q", "--no-verify",
        "-m", subject, "-m", "Rubato-Writer: settings", "--", input.path])
    } catch (error) {
      await writeFile(file, before)
      throw error
    }
    return { store, path: input.path, content, revision: content === undefined ? null : hash(content), commit: await run(["rev-parse", "HEAD"]) }
  })
}
