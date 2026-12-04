import { spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import { MEMORY_ROOT_ENV_VAR } from "@rubato/memory-core"

import { liveMemoryVerdict } from "../../dream/live-guard"

// Session start and end ask `rubato dream --due` whether a store is due. The dream CLI owns every
// decision (which stores are on, the 20-hour gap, unread sessions, the per-store lock), so this
// side only starts it: detached, output to a log, never awaited, never able to fail the session.
// The launcher publishes the CLI path in RUBATO_DREAM_CLI; a host that does not (bare engine runs)
// launches nothing, and neither does an offline run (PI_OFFLINE, which every test harness sets) or a
// test runner: the dream needs a model on the network. A copy that is not the installed Rubato, or an
// isolated profile, launches nothing either unless it names its own memory root (live-guard.ts): it
// must not touch the live store, not even its log.

export const DREAM_CLI_ENV = "RUBATO_DREAM_CLI"
export const DREAM_LOG_NAME = "dream-due.log"
/** Session start and the end of the session before it land together on /new and /resume. */
const RELAUNCH_GAP_MS = 60_000

export type SpawnDetached = typeof spawn

export interface DreamLauncher {
  /** Starts `rubato dream --due` in the background; returns whether a process was started. */
  launch(reason: string): boolean
}

export function createDreamLauncher(options: {
  readonly env: Record<string, string | undefined>
  readonly now?: () => number
  readonly spawn?: SpawnDetached
  readonly log?: (message: string, details?: Record<string, unknown>) => void
  /** Home the default memory root and the installed wrapper live under. */
  readonly home?: string
}): DreamLauncher {
  const now = options.now ?? Date.now
  const spawnChild = options.spawn ?? spawn
  let lastLaunchAt = Number.NEGATIVE_INFINITY

  return {
    launch(reason) {
      const cli = options.env[DREAM_CLI_ENV]
      if (cli === undefined || cli.trim() === "") return false
      if (options.env.PI_OFFLINE === "1" || options.env.NODE_ENV === "test") return false
      if (now() - lastLaunchAt < RELAUNCH_GAP_MS) return false
      lastLaunchAt = now()
      const home = options.home ?? homedir()
      const verdict = liveMemoryVerdict({ env: options.env, home, cliPath: cli })
      if (!verdict.allowed) {
        options.log?.("rubato dream --due skipped", { reason: verdict.reason })
        return false
      }
      let logFd: number | undefined
      try {
        const override = options.env[MEMORY_ROOT_ENV_VAR]?.trim()
        const memoryRoot = override ? resolve(home, override) : join(home, ".rubato", "memory")
        mkdirSync(memoryRoot, { recursive: true })
        logFd = openSync(join(memoryRoot, DREAM_LOG_NAME), "a")
        const isBundledNode = /\.mjs$/i.test(cli)
        const command = isBundledNode ? process.execPath : (process.platform === "win32" ? "bun.exe" : "bun")
        const childEnv: NodeJS.ProcessEnv = {
          ...options.env,
          RUBATO_DREAM_TRIGGER: reason,
          ...(isBundledNode && process.versions?.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
        }
        const child = spawnChild(command, [cli, "--due"], {
          cwd: homedir(),
          env: childEnv,
          detached: true,
          stdio: ["ignore", logFd, logFd],
          windowsHide: true,
        })
        child.on("error", (error) => options.log?.("rubato dream --due failed to start", { error: String(error) }))
        child.unref()
        return true
      } catch (error) {
        options.log?.("rubato dream --due failed to start", { error: String(error) })
        return false
      } finally {
        if (logFd !== undefined) closeSync(logFd)
      }
    },
  }
}
