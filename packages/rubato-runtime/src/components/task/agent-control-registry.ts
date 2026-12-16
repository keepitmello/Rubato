import { createHash, randomUUID } from "node:crypto"
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { resolveStateDir } from "@rubato/task"
import { log } from "@rubato/utils"

import { registerAgentControl, type AgentControlHandler } from "./agent-control-server"
import { validTaskId } from "./task-rpc-codec"

export function defaultAgentControlDir(env: NodeJS.ProcessEnv = process.env) {
  const override = env.RUBATO_AGENT_CONTROL_DIR?.trim()
  if (override) return override
  const speedDir = env.RUBATO_AGY_SPEED_DIR?.trim()
  if (speedDir) return path.join(speedDir, "agent-control")
  const t3Home = env.T3CODE_HOME?.trim() || path.join(homedir(), ".rubato", "t3-home")
  return path.join(t3Home, "userdata", "rubato-session-state", "agent-control")
}

function canonical(dir: string) {
  try { return realpathSync(dir) } catch { return path.resolve(dir) }
}

function inside(dir: string, parent: string) {
  const relative = path.relative(parent, dir)
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)
}

function privateDirectory(dir: string, stateDir: string, cwd: string, homeDir: string = homedir()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const real = realpathSync(dir)
  const home = canonical(homeDir)
  const isHomeOrAncestor = (root: string) => root === home || inside(home, root)
  if (inside(real, canonical(stateDir))) {
    throw new Error("Control credentials cannot be stored in a workspace.")
  }
  if ([cwd, process.cwd()].map(canonical).some((root) => !isHomeOrAncestor(root) && inside(real, root))) {
    throw new Error("Control credentials cannot be stored in a workspace.")
  }
  const stats = lstatSync(dir)
  if (!stats.isDirectory() || (process.getuid && stats.uid !== process.getuid())) {
    throw new Error("Control directory is not user-owned.")
  }
  if ((stats.mode & 0o777) !== 0o700) chmodSync(real, 0o700)
  return real
}

function removeOwned(file: string, token: string, pid: number) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (parsed.pid === pid && parsed.token === token) unlinkSync(file)
  } catch { /* Missing, replaced or corrupt entries are not ours to remove. */ }
}

export function createAgentControlRegistry(options: {
  readonly stateDir: string
  readonly cwd: string
  readonly parentSessionId: string
  readonly env?: NodeJS.ProcessEnv
  readonly homeDir?: string
  readonly handle: AgentControlHandler
}) {
  const { parentSessionId, handle } = options
  const pid = process.pid
  const route = registerAgentControl(handle)
  const published = new Map<string, string>()
  let wanted = new Set<string>()
  let disposed = false
  let url: string | undefined

  function publish() {
    if (disposed || !url) return
    for (const [id, file] of published) {
      if (wanted.has(id)) continue
      removeOwned(file, route.token, pid)
      published.delete(id)
    }
    if (published.size === wanted.size) return
    try {
      const stateDir = canonical(resolveStateDir({ project_dir: options.cwd, task: { state_dir: options.stateDir } }))
      const dir = privateDirectory(defaultAgentControlDir(options.env), stateDir, options.cwd, options.homeDir)
      const prefix = createHash("sha256").update(stateDir).digest("hex").slice(0, 16)
      for (const taskId of wanted) {
        if (published.has(taskId)) continue
        const file = path.join(dir, `${prefix}-${taskId}.json`)
        const tmp = path.join(dir, `${randomUUID()}.tmp`)
        try {
          const entry = { version: 1, taskId, stateDir, parentSessionId, url, token: route.token, pid, updatedAt: Date.now() }
          writeFileSync(tmp, JSON.stringify(entry), { flag: "wx", mode: 0o600 })
          renameSync(tmp, file)
          published.set(taskId, file)
        } finally {
          if (!published.has(taskId)) {
            try { unlinkSync(tmp) } catch { /* write did not create the file */ }
          }
        }
      }
    } catch {
      log("rubato-runtime could not publish private child control entries")
    }
  }
  const ready = route.url.then((address) => {
    url = address
    publish()
  }, () => { log("rubato-runtime could not bind child control listener") })
  return {
    ready,
    sync(ids: readonly string[]) {
      wanted = new Set(ids.filter(validTaskId))
      publish()
    },
    dispose() {
      disposed = true
      route.unregister()
      for (const file of published.values()) removeOwned(file, route.token, pid)
      published.clear()
    },
  }
}
