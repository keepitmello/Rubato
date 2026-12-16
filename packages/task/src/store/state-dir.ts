import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import type { StateDirConfig } from "./types"

export function resolveStateDir(config: StateDirConfig): string {
  const configured = config.task?.state_dir?.trim()
  if (configured) return resolve(config.project_dir, configured.replace(/^~(?=$|[\\/])/, homedir))
  const next = join(config.project_dir, ".rubato", "task")
  const legacy = join(config.project_dir, ".rubato", "senpi-task")
  if (existsSync(legacy) && !existsSync(next)) return legacy
  return next
}
