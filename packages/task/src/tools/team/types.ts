import type { RuntimeState, Task } from "@rubato/team-core/types"
import type { ModelCatalog } from "@rubato/agent-core"

import type { AddTeamMemberInput, AddTeamMemberResult, CreateTeamResult, DeleteTeamResult, SendTeamMessageInput, SendTeamMessageResult, ReplaceTeamMemberInput, ReplaceTeamMemberResult } from "../../team"

export type ActiveTeamSummary = {
  readonly teamRunId: string
  readonly teamName: string
  readonly status: string
  readonly memberCount: number
  readonly scope: "project" | "user"
  readonly leadSessionId?: string
}

export type TeamTaskStatus = Task["status"]

export type CreateTeamToolInput = {
  readonly teamName?: string
  readonly inlineSpec?: unknown
}

export type CreateTeamTaskServiceInput = {
  readonly subject: string
  readonly description: string
  readonly status: TeamTaskStatus
  readonly metadata?: Task["metadata"]
  readonly owner?: string
  readonly blockedBy?: readonly string[]
}

export type UpdateTeamTaskServiceInput = {
  readonly teamRunId: string
  readonly taskId: string
  readonly status: TeamTaskStatus
  readonly metadata?: Task["metadata"]
  readonly owner?: string
}

export type TeamToolsService = {
  createTeam(input: CreateTeamToolInput): Promise<CreateTeamResult>
  addMember(input: AddTeamMemberInput): Promise<AddTeamMemberResult>
  replaceMember(input: ReplaceTeamMemberInput): Promise<ReplaceTeamMemberResult>
  deleteTeam(input: { readonly teamRunId: string; readonly force?: boolean }): Promise<DeleteTeamResult>
  sendMessage(teamRunId: string, input: SendTeamMessageInput): Promise<SendTeamMessageResult>
  status(teamRunId: string): Promise<RuntimeState>
  listTeams(): Promise<readonly ActiveTeamSummary[]>
  createTask(teamRunId: string, input: CreateTeamTaskServiceInput): Promise<Task>
  listTasks(teamRunId: string, filter?: { status?: TeamTaskStatus; owner?: string }): Promise<readonly Task[]>
  updateTask(input: UpdateTeamTaskServiceInput): Promise<Task>
  getTask(teamRunId: string, taskId: string): Promise<Task>
  requestShutdown(teamRunId: string, member: string, options?: { readonly allowCold?: boolean }): Promise<RuntimeState>
  approveShutdown(teamRunId: string, member: string): Promise<RuntimeState>
  rejectShutdown(teamRunId: string, member: string, reason: string): Promise<RuntimeState>
}

export type TeamSeatModelPick = {
  readonly model: string
  readonly effort?: string | null
}

export type ResolveTeamSeatModel = (input: {
  readonly seat: "owner" | "verifier"
  readonly availableModels: readonly string[]
  readonly preferDifferentFamilyFrom?: readonly string[]
  readonly tier?: "standard" | "deep" | "main" | "light"
}) => TeamSeatModelPick | undefined

export type TeamToolDeps = {
  readonly service: TeamToolsService
  readonly models?: ModelCatalog
  readonly resolveSeatModel?: ResolveTeamSeatModel
}

export type LeadTeamToolDeps = TeamToolDeps
