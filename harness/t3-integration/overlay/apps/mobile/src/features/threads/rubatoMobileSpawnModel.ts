/**
 * Pure model for Rubato's inline mobile spawn cards (Agent / task / team_create).
 *
 * The roster identifies native team members by task id and dynamic calls by call id.
 */
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { nativeTeamSlot } from "@t3tools/shared/rubatoSubagentTask";
import type {
  RubatoMobileSessionAgent,
  RubatoMobileSessionState,
  RubatoMobileSessionTeam,
} from "./rubatoThreadAgentsModel";

const SPAWN_TOOLS = new Set(["Agent", "task", "team_create"]);
const RUBATO_MCP_PREFIX =
  /^(?:Run(?:ning)?\s+)?(?:mcp_(?:rubato-tools|rubato_session|rubato_companion)_|(?:rubato-tools|rubato_session|rubato_companion)\.)(?<tool>[A-Za-z0-9_.-]+)\??$/i;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i;
const TASK_ID_RE = /\bst_[a-zA-Z0-9]+\b/;

export type RubatoMobileSpawnStatus =
  | "pending"
  | "running"
  | "waiting"
  | "idle"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface RubatoMobileSpawnAgentCard {
  readonly kind: "agent";
  readonly taskId: string | null;
  readonly title: string;
  readonly model: string | null;
  readonly status: RubatoMobileSpawnStatus;
  readonly working: boolean;
  readonly failed: boolean;
  readonly doing: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface RubatoMobileSpawnTeamCard {
  readonly kind: "team";
  readonly teamRunId: string | null;
  readonly title: string;
  readonly status: RubatoMobileSpawnStatus;
  readonly working: boolean;
  readonly failed: boolean;
  readonly memberCount: number;
  /** Roster order, not a set of vendors: two people on one model get two marks. */
  readonly memberModels: readonly (string | null)[];
  readonly workingMemberCount: number;
  readonly completedMemberCount: number;
  readonly failedMemberCount: number;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export type RubatoMobileSpawnCardModel = RubatoMobileSpawnAgentCard | RubatoMobileSpawnTeamCard;

const WORKING_STATUSES = new Set<string>(["pending", "running", "waiting"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonempty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function extractOutputText(output: unknown): string | null {
  if (typeof output === "string") return output.trim() || null;
  if (Array.isArray(output)) {
    const joined = output
      .map((entry) => {
        if (typeof entry === "string") return entry;
        const rec = asRecord(entry);
        return nonempty(rec?.text) ?? nonempty(rec?.content) ?? "";
      })
      .filter(Boolean)
      .join("\n")
      .trim();
    return joined || null;
  }
  const rec = asRecord(output);
  if (!rec) return null;
  const direct = nonempty(rec.text) ?? nonempty(rec.content);
  if (direct) return direct;
  if (Array.isArray(rec.content)) return extractOutputText(rec.content);
  try {
    return JSON.stringify(rec);
  } catch {
    return null;
  }
}

function normalizeStatus(raw: string | null | undefined): RubatoMobileSpawnStatus {
  switch (raw) {
    case "pending":
    case "running":
    case "waiting":
    case "idle":
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return raw;
    case "stopped":
      return "cancelled";
    default:
      return "running";
  }
}

function parseInlineSpec(input: Record<string, unknown> | null): Record<string, unknown> | null {
  const raw = input?.inline_spec;
  if (typeof raw === "string") {
    try {
      return asRecord(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return asRecord(raw);
}

export function normalizeRubatoMobileSpawnToolName(toolName: string | null | undefined): string | null {
  if (typeof toolName !== "string") return null;
  const trimmed = toolName.trim();
  if (!trimmed) return null;
  const stripped = RUBATO_MCP_PREFIX.exec(trimmed)?.groups?.tool ?? trimmed;
  return SPAWN_TOOLS.has(stripped) ? stripped : null;
}

export function isRubatoMobileSpawnItem(
  item: (Pick<OrchestrationV2TurnItem, "type"> & { readonly toolName?: string | null }) | null | undefined,
): boolean {
  return item?.type === "dynamic_tool" && normalizeRubatoMobileSpawnToolName(item.toolName) !== null;
}

function extractTeamIdentity(item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>) {
  const input = asRecord(item.input);
  const spec = parseInlineSpec(input);
  const outputText = extractOutputText(item.output);
  let teamRunId: string | null = null;
  let outputName: string | null = null;
  if (outputText) {
    try {
      const parsed = asRecord(JSON.parse(outputText));
      teamRunId = nonempty(parsed?.teamRunId) ?? nonempty(parsed?.team_run_id);
      outputName = nonempty(parsed?.teamName) ?? nonempty(parsed?.name);
    } catch {
      const match = outputText.match(UUID_RE);
      if (match) teamRunId = match[0];
    }
  }
  const teamName =
    outputName ??
    nonempty(spec?.name) ??
    nonempty(input?.team_name) ??
    nonempty(input?.toolSummary);
  const rawMembers = Array.isArray(spec?.members) ? spec.members : [];
  const memberModels = rawMembers.map((member) => nonempty(asRecord(member)?.model));
  return { teamRunId, teamName, memberModels };
}

function extractAgentIdentity(item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>) {
  const input = asRecord(item.input);
  const outputText = extractOutputText(item.output);
  let taskId: string | null = null;
  if (outputText) {
    const match = outputText.match(TASK_ID_RE);
    if (match) taskId = match[0];
  }
  const summary =
    nonempty(input?.summary) ??
    nonempty(input?.description) ??
    nonempty(input?.toolSummary) ??
    nonempty(item.title);
  const model = nonempty(input?.model);
  return { taskId, summary, model };
}

function agentCardFromSession(agent: RubatoMobileSessionAgent): RubatoMobileSpawnAgentCard {
  const status = normalizeStatus(agent.status);
  const working = WORKING_STATUSES.has(status);
  const failed = status === "failed";
  const doing = working
    ? (nonempty(agent.activity) ?? (nonempty(agent.lastToolName) ? `▸ ${nonempty(agent.lastToolName)}` : null))
    : (nonempty(agent.error) ?? nonempty(agent.resultSummary) ?? nonempty(agent.activity));
  const completedAt = working ? null : (nonempty(agent.completedAt) ?? nonempty(agent.updatedAt));
  return {
    kind: "agent",
    taskId: agent.taskId,
    title: nonempty(agent.label) ?? nonempty(agent.title) ?? agent.taskId,
    model: nonempty(agent.model),
    status,
    working,
    failed,
    doing,
    startedAt: nonempty(agent.startedAt),
    completedAt,
  };
}

function teamCardFromSession(
  team: RubatoMobileSessionTeam,
  allAgents: readonly RubatoMobileSessionAgent[],
): RubatoMobileSpawnTeamCard {
  const memberIds = new Set(team.members ?? []);
  const members = allAgents.filter(
    (agent) =>
      memberIds.has(agent.taskId) ||
      agent.teamRunId === team.teamRunId ||
      agent.parentAgentId === team.teamRunId,
  );
  const models = new Map(members.map((member) => [member.taskId, nonempty(member.model)]));
  for (const id of models.keys()) memberIds.add(id);
  let workingMemberCount = 0;
  let completedMemberCount = 0;
  let failedMemberCount = 0;
  for (const member of members) {
    const s = normalizeStatus(member.status);
    if (WORKING_STATUSES.has(s)) workingMemberCount += 1;
    else if (s === "completed") completedMemberCount += 1;
    else if (s === "failed") failedMemberCount += 1;
  }
  const status = normalizeStatus(team.status);
  const working = WORKING_STATUSES.has(status) || workingMemberCount > 0;
  const failed = status === "failed";
  const completedAt = working ? null : (nonempty(team.completedAt) ?? nonempty(team.updatedAt));
  return {
    kind: "team",
    teamRunId: team.teamRunId,
    title: nonempty(team.name) ?? team.teamRunId,
    status,
    working,
    failed,
    memberCount: memberIds.size,
    memberModels: Array.from(memberIds, (id) => models.get(id) ?? null),
    workingMemberCount,
    completedMemberCount,
    failedMemberCount,
    startedAt: nonempty(team.startedAt),
    completedAt,
  };
}

export function resolveNativeMobileTeam(
  state: RubatoMobileSessionState | null,
  item: OrchestrationV2TurnItem,
): RubatoMobileSpawnTeamCard | "covered" | null {
  const slot = nativeTeamSlot(item, state?.teams);
  return slot === "covered" || slot === null ? slot : teamCardFromSession(slot, state?.agents ?? []);
}

export function resolveRubatoMobileSpawn(
  state: RubatoMobileSessionState | null,
  item: OrchestrationV2TurnItem,
  locale?: string,
): RubatoMobileSpawnCardModel | null {
  if (item.type !== "dynamic_tool") return null;
  const normalized = normalizeRubatoMobileSpawnToolName(item.toolName);
  if (normalized === null) return null;
  const ko = typeof locale === "string" && locale.trim().toLowerCase().startsWith("ko");

  const callId = item.nativeItemRef?.nativeId ?? null;
  const agents = Array.isArray(state?.agents) ? state.agents : [];
  const teams = Array.isArray(state?.teams) ? state.teams : [];
  const failedCall =
    item.status === "failed" || item.status === "interrupted" || item.status === "cancelled";

  let matchedTeam = callId ? teams.find((t) => t.spawnToolCallId === callId) : undefined;
  let matchedAgent = callId ? agents.find((a) => a.spawnToolCallId === callId) : undefined;

  if (!matchedTeam && !matchedAgent && !failedCall) {
    if (normalized === "team_create") {
      const { teamRunId, teamName } = extractTeamIdentity(item);
      if (teamRunId) {
        matchedTeam = teams.find(
          (t) => t.teamRunId === teamRunId || t.runtimeTeamRunId === teamRunId,
        );
      } else if (teamName) {
        const byName = teams.filter((t) => t.name === teamName);
        if (byName.length === 1) matchedTeam = byName[0];
      }
    } else {
      const { taskId } = extractAgentIdentity(item);
      if (taskId) matchedAgent = agents.find((a) => a.taskId === taskId);
    }
  }

  if (matchedTeam) return teamCardFromSession(matchedTeam, agents);
  if (matchedAgent) return agentCardFromSession(matchedAgent);

  const startedAt = item.startedAt ? String(item.startedAt) : null;
  const fallbackStatus: RubatoMobileSpawnStatus = failedCall ? "failed" : "running";

  if (normalized === "team_create") {
    const { teamRunId, teamName, memberModels } = extractTeamIdentity(item);
    const memberCount = memberModels.length;
    return {
      kind: "team",
      teamRunId,
      title: teamName ?? (ko ? "팀" : "Team"),
      status: fallbackStatus,
      working: !failedCall,
      failed: failedCall,
      memberCount,
      memberModels,
      workingMemberCount: failedCall ? 0 : memberCount,
      completedMemberCount: 0,
      failedMemberCount: failedCall ? memberCount : 0,
      startedAt,
      completedAt: failedCall ? (item.completedAt ? String(item.completedAt) : startedAt) : null,
    };
  }

  const { taskId, summary, model } = extractAgentIdentity(item);
  return {
    kind: "agent",
    taskId,
    title: summary ?? (ko ? "서브에이전트 작업" : "Subagent task"),
    model,
    status: fallbackStatus,
    working: !failedCall,
    failed: failedCall,
    doing: null,
    startedAt,
    completedAt: failedCall ? (item.completedAt ? String(item.completedAt) : startedAt) : null,
  };
}
