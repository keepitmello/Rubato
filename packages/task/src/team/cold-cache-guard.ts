import { join } from "node:path"

import { readAgyContextTokens } from "../runners/agy/agy-transcript"
import type { TaskStatus } from "../state"
import {
  COLD_SEND_TOKENS,
  findLatestChildSessionPath,
  inspectSessionColdCache,
  shouldWarnColdRevive,
} from "../steering/cold-cache"
import { resolveStateDir, type StateDirConfig } from "../store"

export type TeamColdCacheAction = "team_send" | "team_shutdown_request"

export type ColdMemberEntry = {
  readonly member: string
  readonly taskId?: string
  readonly cacheState: "cold" | "unknown"
  readonly contextTokens: number
}

export type InspectTeamMemberColdCacheInput = {
  readonly stateDir: string | StateDirConfig
  readonly memberName: string
  readonly taskId: string | undefined
  readonly status?: TaskStatus
  readonly killed?: boolean
  readonly model?: string
  readonly nowMs: number
}

/**
 * Inspects a team member's persisted session to see whether waking it would trigger a cold-cache
 * full-context re-read above COLD_SEND_TOKENS. Active (`running`/`pending`) and permanently dead
 * (`killed`/`cancelled`/`lost`) members are skipped because sending to them does not revive a cold
 * idle session.
 */
export function inspectTeamMemberColdCache(input: InspectTeamMemberColdCacheInput): ColdMemberEntry | undefined {
  if (input.taskId === undefined) return undefined
  if (input.status === "pending" || input.status === "running") return undefined
  if (input.killed === true || input.status === "cancelled" || input.status === "lost") return undefined

  const resolvedStateDir = typeof input.stateDir === "string" ? input.stateDir : resolveStateDir(input.stateDir)
  const sessionPath = findLatestChildSessionPath(resolvedStateDir, input.taskId)
  // ACP records usage beside the child, not in a resumable Pi session. Cache hits are opaque.
  const inspection = sessionPath === undefined
    ? {
        hasSession: false,
        cacheState: "unknown" as const,
        contextTokens: readAgyContextTokens(join(resolvedStateDir, "children", input.taskId)),
      }
    : inspectSessionColdCache(sessionPath, input.nowMs, input.model)
  if (!shouldWarnColdRevive(inspection)) return undefined

  return {
    member: input.memberName,
    taskId: input.taskId,
    cacheState: inspection.cacheState,
    contextTokens: inspection.contextTokens,
  }
}

export function formatTeamColdCacheWarning(
  action: TeamColdCacheAction,
  members: readonly ColdMemberEntry[],
): string {
  const details = members
    .map((entry) => `${entry.member} (${entry.cacheState}, ~${entry.contextTokens} tokens)`)
    .join(", ")

  if (action === "team_shutdown_request") {
    const first = members[0]
    if (first !== undefined && members.length === 1) {
      return (
        `Team member '${first.member}' has a ${first.cacheState} prompt cache with about ${first.contextTokens} tokens ` +
        `(the limit is ${COLD_SEND_TOKENS}), so waking it for a shutdown turn would read the whole context again at full price. ` +
        "Nothing was sent. Call team_shutdown_request again with allowCold: true if you need it to run a wrap-up turn."
      )
    }
    return (
      `Team member(s) ${details} have a cold/unknown prompt cache above ${COLD_SEND_TOKENS} tokens, ` +
      "so waking them for a shutdown turn would read the whole context again at full price. " +
      "Nothing was sent. Call team_shutdown_request again with allowCold: true if you need them to run a wrap-up turn."
    )
  }

  if (members.length === 1) {
    const first = members[0]!
    return (
      `Team member '${first.member}' has a ${first.cacheState} prompt cache with about ${first.contextTokens} tokens ` +
      `(the limit is ${COLD_SEND_TOKENS}), so waking it with team mail would read the whole context again at full price. ` +
      "Nothing was sent. Replace or remove the member if that context is not needed, or call team_send again with allowCold: true."
    )
  }

  return (
    `Team member(s) ${details} have a cold/unknown prompt cache above ${COLD_SEND_TOKENS} tokens, ` +
    "so waking them with team mail would read the whole context again at full price. " +
    "Nothing was sent. Target warm members individually or call team_send again with allowCold: true."
  )
}

export class TeamColdCacheError extends Error {
  readonly action: TeamColdCacheAction
  readonly members: readonly ColdMemberEntry[]

  constructor(action: TeamColdCacheAction, members: readonly ColdMemberEntry[]) {
    super(formatTeamColdCacheWarning(action, members))
    this.name = "TeamColdCacheError"
    this.action = action
    this.members = members
  }
}
