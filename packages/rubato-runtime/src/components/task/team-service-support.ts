import {
  SenpiTeamSpecError,
  TeamColdCacheError,
  loadTeamRegistry,
  normalizeSenpiTeamSpec,
  readMemberTaskMap,
  resolveTeamRuntimeDirs,
  stopMemberTask,
  validateSenpiTeamMembers,
  type SenpiTeamMemberPorts,
  type ModelCatalog,
  type ShutdownMessenger,
  type StateDirConfig,
  type TaskLifecycle,
  type TaskManager,
  type TeamSpecSource,
} from "@rubato/task"
import type { TeamSpec } from "@rubato/team-core/types"

export type ResolvedTeamSpec = { readonly spec: TeamSpec; readonly source: TeamSpecSource }

// One catalog owns explicit model admission for both Agent and team members.
export function buildMemberPorts(models: ModelCatalog): SenpiTeamMemberPorts {
  const ports: SenpiTeamMemberPorts = {
    isModelAvailable: (model) => models.has(model),
  }
  if (models.list !== undefined) {
    Object.defineProperty(ports, "modelNames", {
      enumerable: true,
      get: () => models.list?.() ?? [],
    })
  }
  return ports
}

function inlineTeamName(inlineSpec: unknown): string {
  if (typeof inlineSpec === "object" && inlineSpec !== null) {
    const name = (inlineSpec as { name?: unknown }).name
    if (typeof name === "string" && name.length > 0) return name
  }
  return "inline-team"
}

/**
 * Resolves the create request into a parsed, member-validated team spec. An inline spec is normalized
 * and validated directly (recorded as the rubato-json / inline source); a named spec is loaded from the
 * project `.rubato/teams` + rubato.json registry, where an unknown or failed name throws the recorded spec
 * error so the tool surfaces spec_error rather than a runtime failure.
 */
export async function resolveTeamSpec(
  input: { readonly teamName?: string; readonly inlineSpec?: unknown },
  ports: SenpiTeamMemberPorts,
  projectRoot: string,
  rubatoTeams: Record<string, unknown> | undefined,
): Promise<ResolvedTeamSpec> {
  if (input.inlineSpec !== undefined) {
    const name = inlineTeamName(input.inlineSpec)
    const spec = normalizeSenpiTeamSpec(input.inlineSpec, name)
    validateSenpiTeamMembers(spec, ports)
    return { spec, source: "rubato-json" }
  }

  const teamName = input.teamName
  if (teamName === undefined) throw new SenpiTeamSpecError("no team_name or inline_spec provided", "INVALID_SPEC", "unknown")

  const registry = await loadTeamRegistry({ projectRoot, ports, ...(rubatoTeams !== undefined ? { rubatoTeams } : {}) })
  const entry = registry.teams.find((candidate) => candidate.name === teamName)
  if (entry !== undefined) return { spec: entry.spec, source: entry.source }

  const failure = registry.errors.find((error) => error.name === teamName)
  if (failure !== undefined) throw new SenpiTeamSpecError(failure.message, "INVALID_SPEC", teamName)

  const declared = registry.teams.map((candidate) => candidate.name)
  const declaredSuffix = declared.length > 0 ? ` Declared teams: ${declared.sort().join(", ")}.` : ""
  const brokenSuffix = registry.errors.length > 0
    ? ` (${registry.errors.length} team spec(s) failed to load: ${registry.errors.map((error) => error.name).sort().join(", ")}.)`
    : ""
  throw new SenpiTeamSpecError(
    `team '${teamName}' not found in project .rubato/teams or rubato.json.${declaredSuffix}${brokenSuffix}`,
    "INVALID_SPEC",
    teamName,
  )
}

async function memberTaskId(stateDir: StateDirConfig, teamRunId: string, memberName: string): Promise<string | undefined> {
  const runtimeDir = resolveTeamRuntimeDirs(stateDir, teamRunId).runtimeDir
  const map = await readMemberTaskMap(runtimeDir)
  return map[memberName]
}

// Delivers a shutdown-protocol notice to the target member's background child as a steer, resolving
// the member->task mapping from the run sidecar. A member with no live task is a silent no-op.
export function makeShutdownMessenger(manager: TaskManager, stateDir: StateDirConfig, teamRunId: string): ShutdownMessenger {
  return async (message) => {
    const taskId = await memberTaskId(stateDir, teamRunId, message.to)
    if (taskId === undefined) return
    const outcome = await manager.sendToTask({
      idOrName: taskId,
      message: `[team ${message.kind}] ${message.body}`,
      deliverAs: "steer",
      ...(message.allowCold === true ? { allowCold: true } : {}),
    })
    if (outcome.kind === "cold_context") {
      throw new TeamColdCacheError("team_shutdown_request", [{
        member: message.to,
        taskId,
        cacheState: outcome.cache_state,
        contextTokens: outcome.context_tokens,
      }])
    }
  }
}

// Stops a removed member's execution (approve-shutdown teardown), resolving its task via the sidecar.
// An idle resident is torn down too; a bare cancel is a noop for it and would leave it running.
export function makeCancelMemberTask(
  manager: TaskManager,
  destruction: Pick<TaskLifecycle, "destroyResidentTask">,
  stateDir: StateDirConfig,
  teamRunId: string,
): (memberName: string) => Promise<void> {
  return async (memberName) => {
    const taskId = await memberTaskId(stateDir, teamRunId, memberName)
    if (taskId === undefined) return
    await stopMemberTask(taskId, `team ${teamRunId} shutdown approved`, { manager, destruction })
  }
}
