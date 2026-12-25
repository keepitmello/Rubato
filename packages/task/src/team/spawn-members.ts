import { mkdir } from "node:fs/promises"

import type { TeamSpec } from "@rubato/team-core/types"

import type { ManagerStartSpec, StartResult } from "../manager"
import type { ResolvedModelRecord } from "../state"
import { assembleMemberExtensions } from "./member-extensions"
import { projectMemberStatus, type RuntimeMemberStatus } from "./member-projection"
import {
  SenpiTeamRuntimeError,
  type SpawnMemberExtensionConfig,
  type TeamRuntimeManagerPort,
} from "./runtime-types"

type TeamMember = TeamSpec["members"][number]

export type SpawnedMember = {
  readonly taskId: string
  readonly sessionId?: string
  readonly status: RuntimeMemberStatus
  readonly resolvedModel?: ResolvedModelRecord
}

export type SpawnMembersInput = {
  readonly spec: TeamSpec
  readonly teamRunId: string
  readonly manager: TeamRuntimeManagerPort
  readonly leadSessionId: string
  readonly spawnDepth: number
  readonly maxParallel: number
  readonly deadlineAt: number
  readonly now: () => number
  readonly memberExtension?: SpawnMemberExtensionConfig
  readonly attemptId?: string
  readonly initialBoardTaskIds?: ReadonlyMap<string, string>
}

export type SpawnMembersResult = {
  readonly spawned: ReadonlyMap<string, SpawnedMember>
  readonly failure?: Error
}

export function memberTaskName(teamRunId: string, memberName: string): string {
  return `team:${teamRunId}:${memberName}`
}

/**
 * Spawns team members as senpi-task children through the manager, capped at `maxParallel` cooperating
 * workers over a shared index, enforcing the create deadline before each pull. Members run as durable
 * background processes so their sessions remain recoverable across parent or child crashes. The FIRST
 * failure (a rejected start, a thrown start, or a deadline breach) flips the shared flag so the remaining
 * workers drain out and the caller rolls back the members already spawned.
 */
export async function spawnTeamMembers(input: SpawnMembersInput): Promise<SpawnMembersResult> {
  const spawned = new Map<string, SpawnedMember>()
  let failure: Error | undefined
  let nextIndex = 0
  const workerCount = Math.max(1, Math.min(input.maxParallel, input.spec.members.length))

  const runWorker = async (): Promise<void> => {
    while (failure === undefined) {
      if (input.now() > input.deadlineAt) {
        failure = new SenpiTeamRuntimeError(
          `team '${input.spec.name}' creation exceeded max_wall_clock_minutes`,
          "create_deadline_exceeded",
          input.teamRunId,
        )
        return
      }
      const member = input.spec.members[nextIndex++]
      if (member === undefined) return
      try {
        spawned.set(member.name, await spawnOneMember(input, member))
      } catch (error) {
        failure = toSpawnFailure(input.teamRunId, member.name, error)
        return
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, runWorker))
  return failure !== undefined ? { spawned, failure } : { spawned }
}

// Normalizes any spawn failure into the typed team runtime error. A start that already threw the
// typed error (a rejected StartResult) passes through; a raw throw from the manager is wrapped with
// its original message preserved as the cause so callers always see a SenpiTeamRuntimeError.
function toSpawnFailure(teamRunId: string, memberName: string, error: unknown): SenpiTeamRuntimeError {
  if (error instanceof SenpiTeamRuntimeError) return error
  const wrapped = new SenpiTeamRuntimeError(
    `member '${memberName}' failed to start: ${error instanceof Error ? error.message : String(error)}`,
    "member_start_rejected",
    teamRunId,
  )
  wrapped.cause = error
  return wrapped
}

async function spawnOneMember(input: SpawnMembersInput, member: TeamMember): Promise<SpawnedMember> {
  if (member.worktreePath !== undefined) await mkdir(member.worktreePath, { recursive: true })

  const result = await input.manager.start(buildMemberStartSpec(input, member))
  if (result.kind !== "started") {
    throw new SenpiTeamRuntimeError(
      `member '${member.name}' failed to start: ${describeStartResult(result)}`,
      "member_start_rejected",
      input.teamRunId,
    )
  }

  const record = input.manager.get(result.task_id)
  const sessionId = input.manager.getResidentHandle(result.task_id)?.sessionId ?? record?.child_session_id
  const status = projectMemberStatus(record?.status ?? (result.status === "pending" ? "pending" : "running"))
  const resolvedModel = result.resolved_model ?? record?.resolved_model
  return {
    taskId: result.task_id,
    ...(sessionId !== undefined ? { sessionId } : {}),
    status,
    ...(resolvedModel !== undefined ? { resolvedModel } : {}),
  }
}

function buildMemberStartSpec(input: SpawnMembersInput, member: TeamMember): ManagerStartSpec {
  const launch = input.memberExtension
  const extensions = launch === undefined
    ? undefined
    : assembleMemberExtensions(launch.entryPath, launch.inheritedExtensions)
  return {
    prompt: buildMemberPrompt(input.spec, member, input.initialBoardTaskIds?.get(member.name)),
    parent_session_id: input.leadSessionId,
    root_session_id: input.leadSessionId,
    depth: input.spawnDepth,
    name: memberTaskName(input.teamRunId, member.name) + (input.attemptId === undefined ? "" : `@${input.attemptId}`),
    execution_mode: "process",
    run_in_background: true,
    model: member.model,
    ...(member.task_summary !== undefined ? { task_summary: member.task_summary } : {}),
    ...(member.effort !== undefined ? { reasoning: member.effort } : {}),
    ...(member.worktreePath !== undefined ? { cwd: member.worktreePath } : {}),
    ...(extensions !== undefined ? { extensions } : {}),
    ...(launch !== undefined ? {
      memberEnv: {
        RUBATO_TASK_MEMBER: `${input.teamRunId}::${member.name}`,
        RUBATO_TASK_TEAM_CONFIG: launch.teamConfig,
        RUBATO_PI_ROLE: member.kind,
      },
    } : {}),
  }
}

// Every member bootstrap frames the injection protocol FIRST so members end their initial turn while
// remaining resident; later lead mail steers into that same session's running turn.
function buildMemberPrompt(spec: TeamSpec, member: TeamMember, boardTaskId?: string): string {
  const role = member.prompt ?? `You are team member '${member.name}' in team '${spec.name}'.`
  const boardLine = boardTaskId !== undefined
    ? `The user follows the team on that board. Your initial board task is #${boardTaskId} (already in_progress and owned by you); update it to completed with team_task_update when your assignment finishes.`
    : "The user follows the team on that board. Keep the board task you own current with team_task_update: in_progress when you start on it, completed when it is done."
  return [
    `You are '${member.name}', a member of team '${spec.name}' running under the Rubato team runtime.`,
    `## Runtime-assigned role\n\nRole: ${member.kind}\n` + (member.kind === "verifier"
      ? "I give an independent, evidence-backed judgment under the independent-verifier contract; the owner makes the fix."
      : "I own the assigned outcome under the workstream-owner contract, including its integration when assigned."),
    member.kind === "verifier"
      ? "Work arrives as injected messages from the lead and other members; coordinate with team_send. You are a teammate, not the lead's worker. Keep verification in this session; do not spawn Agent subagents without explicit lead approval. The shared board is team_task_create, team_task_list, team_task_get, and team_task_update."
      : "Work arrives as injected messages from the lead and other members; coordinate with team_send. You are a teammate, not the lead's worker. Run independent slices as Agent subagents; continue them with AgentSend; stop them with AgentCancel. Those subagents are not teammates. The shared board is team_task_create, team_task_list, team_task_get, and team_task_update.",
    boardLine,
    "Persist results on the artifact or board; team_send affected peers only when new evidence or a handoff changes their work or judgment. End your turn when immediate work is finished or waiting on a dependency. Injected messages resume this resident session; a quiet turn needs no report or acknowledgement.",
    "Closing assigned board work and parking the team produces the lead's aggregate completion notice automatically. Do not send a separate routine completion message to the lead; use your taskforce role contract for decisions that need escalation.",
    role,
  ].join("\n\n")
}

function describeStartResult(result: Exclude<StartResult, { kind: "started" }>): string {
  switch (result.kind) {
    case "depth_denied":
      return result.reason
    case "plan_unresolved":
      return result.error.message
    case "start_failed":
      return result.error_message
    case "residency_denied":
      return result.reason
    default:
      return assertNever(result)
  }
}

function assertNever(value: never): never {
  throw new Error(`unexpected start result: ${JSON.stringify(value)}`)
}
