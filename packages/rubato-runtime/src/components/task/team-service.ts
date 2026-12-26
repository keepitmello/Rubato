import type { RubatoConfig, RubatoTaskSettings } from "@rubato/config-core"
import { listActiveTeams, loadRuntimeState } from "@rubato/team-core/team-state-store"
import { log } from "@rubato/utils"
import {
  TEAM_LEAD_SENTINEL,
  addTeamMember,
  claimTeamTask,
  createTeam,
  inspectTeamMemberColdCache,
  liveMemberNames,
  readMemberTaskMap,
  replaceTeamMember,
  createTeamTask,
  createTaskRecordStore,
  deleteTeam,
  getTeamTask,
  listTeamTasks,
  reconcileTeamMailboxOnSessionStart,
  parseExtensionEntries,
  resolveMemberExtensionEntryPath,
  refreshTeamMemberStatuses,
  requestShutdown,
  approveShutdown,
  rejectShutdown,
  resolveTeamRuntimeDirs,
  withTeamRuntimeMutation,
  sendTeamMessage,
  teamStorageBaseDir,
  toTeamCoreConfig,
  updateTeamTaskStatus,
  type ActiveTeamSummary,
  type PersistedTaskEvent,
  type StateDirConfig,
  type TaskLifecycle,
  type TaskManager,
  type TeamCoreConfig,
  type ModelCatalog,
  type TeamToolsService,
} from "@rubato/task"

import type { TaskRuntimeContext } from "./runtime-context"
import {
  buildMemberPorts,
  makeCancelMemberTask,
  makeShutdownMessenger,
  resolveTeamSpec,
} from "./team-service-support"

// The team members spawn one level below the current (lead) session, matching the task tool's
// (ancestry.depth + 1) child spawn depth for a top-level lead.
const TEAM_MEMBER_SPAWN_DEPTH = 1
const CANONICAL_TEAM_RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function assertCanonicalTeamRunId(teamRunId: string): void {
  if (!CANONICAL_TEAM_RUN_ID.test(teamRunId)) {
    throw new Error(`Team run id '${teamRunId}' must be a canonical lowercase UUID v4.`)
  }
}

export interface TeamServiceDeps {
  readonly manager: TaskManager
  // Lifecycle single-writer destruction port; team deletion needs it for terminal-resident members
  // whose terminal `cancelTask` is an intentional noop.
  readonly destruction: Pick<TaskLifecycle, "destroyResidentTask">
  // Optional single-writer revival port; `team_send` uses it to wake suspended members whose
  // initial session-start reconciliation deferred or raced with host startup.
  readonly reviveSuspendedTask?: TaskLifecycle["reviveSuspendedTask"]
  readonly runtime: TaskRuntimeContext
  readonly settings: RubatoTaskSettings
  readonly rubatoConfig: RubatoConfig
  readonly models: ModelCatalog
  readonly cwd: string
  readonly appendTaskEvent?: (taskId: string, event: PersistedTaskEvent) => void
  readonly now?: () => number
  readonly newMessageId?: () => string
}

function stateDirConfig(deps: TeamServiceDeps): StateDirConfig {
  return {
    project_dir: deps.cwd,
    ...(deps.settings.state_dir !== undefined ? { task: { state_dir: deps.settings.state_dir } } : {}),
  }
}

function createTaskEventAppender(stateDir: StateDirConfig): (taskId: string, event: PersistedTaskEvent) => void {
  const store = createTaskRecordStore(stateDir)
  return (taskId, event) => {
    try {
      store.appendEvent(taskId, event)
    } catch (error) {
      log("rubato-runtime task event append failed", {
        taskId,
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

// The lead is ALWAYS the current session; there is no model-supplied override (dropped per W3-V F2 so
// the "current session IS lead" sentinel cannot be spoofed by a tool argument).
function requireLeadSession(deps: TeamServiceDeps): string {
  const leadSessionId = deps.runtime.sessionId()
  if (leadSessionId === undefined || leadSessionId.length === 0) {
    throw new Error("team tools require an active lead session; none was captured yet")
  }
  return leadSessionId
}

function toTeams(rows: Awaited<ReturnType<typeof listActiveTeams>>): readonly ActiveTeamSummary[] {
  return rows.map((row) => ({
    teamRunId: row.teamRunId,
    teamName: row.teamName,
    status: row.status,
    memberCount: row.memberCount,
    scope: row.scope,
    ...(row.leadSessionId !== undefined ? { leadSessionId: row.leadSessionId } : {}),
  }))
}

// Scoped team surfaces must behave like team_wait: a run id owned by another session is rejected,
// never answered with misleading data (task_list once returned "0 task(s)." for a foreign team).
// Headless/uncaptured sessions stay permissive, and unknown run ids fall through to the existing
// missing-state handling downstream.
async function assertOwnedTeam(deps: TeamServiceDeps, config: TeamCoreConfig, teamRunId: string): Promise<void> {
  const leadSessionId = deps.runtime.sessionId()
  if (leadSessionId === undefined) return
  const rows = await listActiveTeams(config)
  const owned = rows.find((row) => row.teamRunId === teamRunId)
  if (owned === undefined || owned.leadSessionId === undefined) return
  if (owned.leadSessionId !== leadSessionId) {
    throw new Error(`Team ${teamRunId} is not owned by the current session.`)
  }
}

export function createTeamService(deps: TeamServiceDeps): TeamToolsService {
  const stateDir = stateDirConfig(deps)
  const config: TeamCoreConfig = toTeamCoreConfig(deps.settings, teamStorageBaseDir(stateDir))
  const appendTaskEvent = deps.appendTaskEvent ?? createTaskEventAppender(stateDir)
  const ports = buildMemberPorts(deps.models)
  const rubatoTeams = deps.rubatoConfig.teams as Record<string, unknown> | undefined
  const runtimeDir = (teamRunId: string) => resolveTeamRuntimeDirs(stateDir, teamRunId).runtimeDir
  const memberExtensionEntryPath = resolveMemberExtensionEntryPath()

  const service: TeamToolsService = {
    async createTeam(input) {
      const leadSessionId = requireLeadSession(deps)
      const { spec, source } = await resolveTeamSpec(input, ports, deps.cwd, rubatoTeams)
      return createTeam(spec, source, {
        manager: deps.manager,
        stateDir,
        taskSettings: deps.settings,
        leadSessionId,
        spawnDepth: TEAM_MEMBER_SPAWN_DEPTH,
        ...(deps.now !== undefined ? { now: deps.now } : {}),
        memberExtension: {
          entryPath: memberExtensionEntryPath,
          inheritedExtensions: parseExtensionEntries(process.argv),
        },
      })
    },
    async replaceMember(input) {
      assertCanonicalTeamRunId(input.teamRunId)
      await assertOwnedTeam(deps, config, input.teamRunId)
      return replaceTeamMember(input, {
        manager: deps.manager,
        destruction: deps.destruction,
        stateDir,
        taskSettings: deps.settings,
        leadSessionId: requireLeadSession(deps),
        spawnDepth: TEAM_MEMBER_SPAWN_DEPTH,
        memberPorts: ports,
        memberExtension: {
          entryPath: memberExtensionEntryPath,
          inheritedExtensions: parseExtensionEntries(process.argv),
        },
        ...(deps.now !== undefined ? { now: deps.now } : {}),
      })
    },
    async addMember(input) {
      assertCanonicalTeamRunId(input.teamRunId)
      await assertOwnedTeam(deps, config, input.teamRunId)
      return addTeamMember(input, {
        manager: deps.manager,
        destruction: deps.destruction,
        stateDir,
        taskSettings: deps.settings,
        leadSessionId: requireLeadSession(deps),
        spawnDepth: TEAM_MEMBER_SPAWN_DEPTH,
        memberPorts: ports,
        memberExtension: {
          entryPath: memberExtensionEntryPath,
          inheritedExtensions: parseExtensionEntries(process.argv),
        },
        ...(deps.now !== undefined ? { now: deps.now } : {}),
      })
    },
    deleteTeam: async (input) => {
      assertCanonicalTeamRunId(input.teamRunId)
      await assertOwnedTeam(deps, config, input.teamRunId)
      return deleteTeam(input.teamRunId, {
        manager: deps.manager,
        destruction: deps.destruction,
        stateDir,
        taskSettings: deps.settings,
      })
    },
    sendMessage: async (teamRunId, input) => {
      await assertOwnedTeam(deps, config, teamRunId)
      const runtimeState = await loadRuntimeState(teamRunId, config)
      const leadSessionId = deps.runtime.sessionId()
      return sendTeamMessage(input, {
        teamRunId,
        stateDir,
        config,
        activeMembers: liveMemberNames(runtimeState),
        appendEvent: appendTaskEvent,
        inspectMember: (taskId) => {
          const record = deps.manager.get(taskId)
          if (record === undefined) return undefined
          return {
            status: record.status,
            residency_state: record.residency_state,
            ...(record.killed === true ? { killed: true } : {}),
          }
        },
        ...(deps.reviveSuspendedTask !== undefined && leadSessionId !== undefined
          ? {
              reviveSuspendedMember: async (taskId: string) => {
                await deps.reviveSuspendedTask!(leadSessionId, taskId)
              },
            }
          : {}),
        inspectColdCache: (memberName, taskId) => {
          const record = taskId === undefined ? undefined : deps.manager.get(taskId)
          return inspectTeamMemberColdCache({
            stateDir,
            memberName,
            taskId,
            status: record?.status,
            killed: record?.killed,
            model: record?.model,
            nowMs: (deps.now ?? Date.now)(),
          })
        },
        ...(deps.now !== undefined ? { now: deps.now } : {}),
        ...(deps.newMessageId !== undefined ? { newMessageId: deps.newMessageId } : {}),
      })
    },
    status: async (teamRunId) => {
      await assertOwnedTeam(deps, config, teamRunId)
      return withTeamRuntimeMutation(stateDir, teamRunId, () =>
        refreshTeamMemberStatuses(teamRunId, { manager: deps.manager, config, runtimeDir: runtimeDir(teamRunId) }))
    },
    listTeams: async () => toTeams(await listActiveTeams(config)),
    createTask: async (teamRunId, input) => {
      await assertOwnedTeam(deps, config, teamRunId)
      return createTeamTask({ teamRunId, config }, {
        subject: input.subject,
        description: input.description,
        status: input.status,
        ...(input.owner !== undefined ? { owner: input.owner } : {}),
        ...(input.blockedBy !== undefined ? { blockedBy: input.blockedBy } : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      })
    },
    listTasks: async (teamRunId, filter) => {
      await assertOwnedTeam(deps, config, teamRunId)
      return listTeamTasks({ teamRunId, config }, filter)
    },
    updateTask: async (input) => {
      await assertOwnedTeam(deps, config, input.teamRunId)
      const ctx = { teamRunId: input.teamRunId, config }
      const owner = input.owner ?? TEAM_LEAD_SENTINEL
      return input.status === "claimed"
        ? claimTeamTask(ctx, input.taskId, owner, input.metadata)
        : updateTeamTaskStatus(ctx, input.taskId, input.status, owner, input.metadata)
    },
    getTask: async (teamRunId, taskId) => {
      await assertOwnedTeam(deps, config, teamRunId)
      return getTeamTask({ teamRunId, config }, taskId)
    },
    requestShutdown: async (teamRunId, member, options) => {
      await assertOwnedTeam(deps, config, teamRunId)
      return withTeamRuntimeMutation(stateDir, teamRunId, async () => {
        await refreshTeamMemberStatuses(teamRunId, { manager: deps.manager, config, runtimeDir: runtimeDir(teamRunId) })
        const memberMap = await readMemberTaskMap(runtimeDir(teamRunId))
        return requestShutdown(teamRunId, member, {
          config,
          sendMessage: makeShutdownMessenger(deps.manager, stateDir, teamRunId),
          ...(options?.allowCold === true ? { allowCold: true } : {}),
          inspectMemberColdCache: (memberName) => {
            const taskId = memberMap[memberName]
            const record = taskId === undefined ? undefined : deps.manager.get(taskId)
            return inspectTeamMemberColdCache({
              stateDir,
              memberName,
              taskId,
              status: record?.status,
              killed: record?.killed,
              model: record?.model,
              nowMs: (deps.now ?? Date.now)(),
            })
          },
          ...(deps.now !== undefined ? { now: deps.now } : {}),
        })
      })
    },
    approveShutdown: async (teamRunId, member) => {
      await assertOwnedTeam(deps, config, teamRunId)
      return withTeamRuntimeMutation(stateDir, teamRunId, async () => {
        await refreshTeamMemberStatuses(teamRunId, { manager: deps.manager, config, runtimeDir: runtimeDir(teamRunId) })
        return approveShutdown(teamRunId, member, {
          config,
          sendMessage: makeShutdownMessenger(deps.manager, stateDir, teamRunId),
          cancelMemberTask: makeCancelMemberTask(deps.manager, deps.destruction, stateDir, teamRunId),
          ...(deps.now !== undefined ? { now: deps.now } : {}),
        })
      })
    },
    rejectShutdown: async (teamRunId, member, reason) => {
      await assertOwnedTeam(deps, config, teamRunId)
      return withTeamRuntimeMutation(stateDir, teamRunId, () => rejectShutdown(teamRunId, member, reason, {
        config,
        sendMessage: makeShutdownMessenger(deps.manager, stateDir, teamRunId),
        ...(deps.now !== undefined ? { now: deps.now } : {}),
      }))
    },
  }
  return service
}

/**
 * The component `session_start` mailbox reconciler bound to the same state dir + team-core config as the
 * live service: on process start it restores any delivery reservation left dangling by a crash back to
 * unread (across every active team run) so the on-revive injection fallback can redeliver it (W3-V F1a).
 */
export function createTeamMailboxReconciler(deps: TeamServiceDeps): () => Promise<void> {
  const stateDir = stateDirConfig(deps)
  const config: TeamCoreConfig = toTeamCoreConfig(deps.settings, teamStorageBaseDir(stateDir))
  return () => reconcileTeamMailboxOnSessionStart({
    stateDir,
    config,
    currentLeadSessionId: deps.runtime.sessionId(),
  })
}
