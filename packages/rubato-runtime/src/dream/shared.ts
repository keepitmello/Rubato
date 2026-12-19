import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { requestSharedMemory, shareRoute } from "../../../../harness/msearch/src/authority.mjs"
import { normalizeObservations, OBSERVATIONS_OUT } from "../user-memory/observations"
import { captureReport, runCapture } from "./capture"
import type { DreamRunRecord, RunDreamOptions } from "./runner"
import type { CondensedSession } from "./transcript"

export interface SharedProject {
  readonly memoryRoot: string
  readonly cwd: string
  readonly store: string
}

export class SharedDreamUnavailable extends Error {}

// Only the two kinds of records a capture job edits. No config, hidden directories,
// legacy records, archive, other stores or machine-specific paths in either direction.
export function isCapturePath(path: unknown): path is string {
  return typeof path === "string" && /^(decisions|reference)\/(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.md$/.test(path)
    && !path.includes("..") && !path.includes("./")
}

export interface DreamPage {
  readonly base: string
  readonly records: readonly { path: string; content: string }[]
  readonly next?: number
}

// The device with the conversations runs the existing, tool-free capture jobs.
// The workbench is disposable, never a searchable or writable replica. Neither
// transcripts nor job logs, reports or arbitrary files are inputs to the RPC.
export async function captureShared(
  target: SharedProject, options: RunDreamOptions, picked: readonly CondensedSession[],
  runDir: string, outDir: string, runId: string, startedAt: string,
): Promise<Partial<DreamRunRecord> & Pick<DreamRunRecord, "status">> {
  const request = async (operation: object) => {
    try {
      for (const cwd of new Set([target.cwd, ...picked.map(item => item.header.cwd)])) {
        const route = shareRoute(target.memoryRoot, cwd)
        if (route?.mode !== "client" || route.project !== target.store) throw new Error("Shared memory binding changed; run the dream again.")
      }
      return await requestSharedMemory(target.memoryRoot, target.cwd, operation)
    } catch (error) {
      throw new SharedDreamUnavailable(error instanceof Error ? error.message : "Shared memory unavailable")
    }
  }
  if (!options.jobs || options.trial) throw new Error("Run engine dreams and trials on the memory host.")
  const worktree = await mkdtemp(join(runDir, "capture-"))
  try {
    let base: string | undefined
    let offset = 0
    do {
      const page: DreamPage = await request({ op: "dream-context", base, offset })
      if (!page.base || (base && base !== page.base)) throw new Error("Shared memory changed during capture.")
      base = page.base
      for (const { path, content } of page.records) {
        if (!isCapturePath(path)) throw new Error("Invalid shared memory record.")
        const file = join(worktree, path)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, content, { flag: "wx" })
      }
      offset = page.next ?? 0
    } while (offset)
    const capture = await runCapture({
      ...options.jobs, store: target.store, worktree, runDir, outDir,
      sessions: picked.map(session => ({ id: session.header.id, markdown: session.markdown })),
      ladder: options.ladder, launch: options.launch, projectFolders: options.projectFolders,
      // Search only the received records, not a stale index from before linking.
      env: { ...options.env, RUBATO_DREAM_NO_SEARCH: "1" },
    })
    const details = { attempts: capture.attempts, model: capture.attempts.find(item => item.ok)?.model, usage: capture.usage, baseRevision: base }
    if (!capture.ok) return { ...details, status: "failed", reason: capture.reason }
    const edits = await Promise.all(capture.changed.map(async path => {
      if (!isCapturePath(path)) throw new Error("Invalid captured record.")
      return { path, content: await readFile(join(worktree, path), "utf8") }
    }))
    const noticed = await readFile(join(outDir, OBSERVATIONS_OUT), "utf8").catch(() => "")
    const observations = normalizeObservations(noticed, picked, {
      project: target.store, runId, seenAt: startedAt, includeTurnExcerpt: false,
    }).map(({ claim, term, typed, quote, at, situation }) => ({ claim, term, typed, quote, at, situation }))
    const result = await request({ op: "dream-land", base, edits, observations })
    await writeFile(join(outDir, "report.md"), captureReport(picked.length, capture), "utf8")
    return { ...details, status: result.commits.length ? "merged" : "noop", commits: result.commits }
  } finally {
    await rm(worktree, { recursive: true, force: true })
  }
}
