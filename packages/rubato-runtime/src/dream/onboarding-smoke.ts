import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runCapture } from "./capture"
import { childEnv } from "./child-env"
import { resolveLaunch } from "./launch"
import type { DreamRung } from "./runner"

// Exercise both real capture jobs, including the file gate, without reading sessions, searching
// any memory index, or publishing anything. Only return counts and model ids, never job logs.
export async function smokeDream(ladder: readonly DreamRung[], env: NodeJS.ProcessEnv) {
  const dir = await mkdtemp(join(tmpdir(), "rubato-dream-probe-"))
  try {
    const worktree = join(dir, "store")
    await mkdir(worktree)
    const result = await runCapture({
      store: "onboarding", worktree, runDir: dir, outDir: dir, findNeighbors: () => [],
      sessions: [{ id: "sample", markdown: `# Session sample
## user · 10:00
For every export in this project we decided on CSV, never XLSX. The warehouse scanner firmware only reads CSV and cannot be upgraded under our maintenance contract. Keep that constraint for future changes.
## assistant
Implemented CSV export and removed the XLSX option.` }],
      prompts: {
        extract: await readFile(new URL("./capture-extract.md", import.meta.url), "utf8"),
        integrate: await readFile(new URL("./capture-integrate.md", import.meta.url), "utf8"),
      },
      ladder, timeoutMs: 45_000, launch: () => resolveLaunch(env),
      env: childEnv({ ...env, RUBATO_MEMORY_HOME: dir }),
    })
    const models = result.attempts.filter((attempt) => attempt.ok).map((attempt) => attempt.model)
    const records = result.changed.length
    const done = result.ok && records > 0 && result.leftOut.length === 0
    return { done, models, records, ...(!done && { error: result.ok ? "no-valid-record" : "extraction-failed" }) }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
