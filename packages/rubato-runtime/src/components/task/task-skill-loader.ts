import { homedir } from "node:os"

import { createFsSkillLoader, type SkillLoader } from "@rubato/task"

import { resolveAgentHome } from "../agent-home/resolve-agent-home"

export interface TaskSkillLoaderOptions {
  readonly agentDir?: string
  readonly homeDir?: string
  readonly env?: Record<string, string | undefined>
}

export function createTaskSkillLoader(options: TaskSkillLoaderOptions = {}): SkillLoader {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? homedir()
  const agentDir = options.agentDir ?? resolveAgentHome({ env, homeDir })
  return createFsSkillLoader({ homeDir, agentDir })
}
