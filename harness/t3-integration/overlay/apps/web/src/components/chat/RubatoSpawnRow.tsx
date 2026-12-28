/**
 * The chat's card for a Rubato spawn. AGY tool rows join the roster by call id;
 * Pi projects the members instead and joins by native task id. Both use the same
 * card and open the thread's Agents surface.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { turnItemDetailRevision, turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { nativeTeamSlot, rubatoSubagentTaskId } from "@t3tools/shared/rubatoSubagentTask";
import { ChevronRightIcon } from "lucide-react";
import { createContext, Fragment, type ReactElement, type KeyboardEvent, type SyntheticEvent, useMemo, useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { setOpenedInPanel } from "../../rubatoPanelViews";
import { useTurnItemDetail } from "../../state/queries";
import { type RubatoSessionState, usePublishedRubatoSessionState } from "../../state/rubatoSessionState";
import { AgentMetaLine, agentTaskLabel, teamCountsLabel, teamCountsParts } from "../RubatoAgentsPanel";
import {
  type RubatoSubagent,
  formatSubagentModelLabel,
  rubatoAgentsFromSessionState,
} from "../rubatoAgentPanelModel";
import { AgentModelMark } from "../rubatoAgentModelMark";
import { AgentElapsed, StatusDot, agentDisplayState, type AgentDisplayState } from "../rubatoAgentStatus";
import { toolOutputText } from "./rubatoWorkCardModel";

const SPAWN_TOOLS = new Set(["Agent", "task", "team_create"]);
const RUBATO_MCP_PREFIX =
  /^(?:Run(?:ning)?\s+)?(?:mcp_(?:rubato-tools|rubato_session|rubato_companion)_|(?:rubato-tools|rubato_session|rubato_companion)\.)(?<tool>[A-Za-z0-9_.-]+)\??$/i;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i;
const TASK_ID_RE = /\bst_[a-zA-Z0-9]+\b/;

export function normalizeSpawnToolName(toolName: string | null | undefined): string | null {
  if (typeof toolName !== "string") return null;
  const trimmed = toolName.trim();
  if (!trimmed) return null;
  const stripped = RUBATO_MCP_PREFIX.exec(trimmed)?.groups?.tool ?? trimmed;
  return SPAWN_TOOLS.has(stripped) ? stripped : null;
}

/** Whether a turn item is an Agent, task, or team_create call (native or AGY MCP). */
export function isRubatoSpawnItem(
  item: Pick<OrchestrationV2TurnItem, "type"> & {
    readonly toolName?: string | null;
    readonly status?: OrchestrationV2TurnItem["status"] | null;
  },
): boolean {
  return item.type === "dynamic_tool" && item.status === "completed" && normalizeSpawnToolName(item.toolName) !== null;
}

const STATUS_WORD: Record<RubatoSubagent["status"], string> = {
  pending: "Working",
  running: "Working",
  waiting: "Working",
  idle: "Idle",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Stopped",
  interrupted: "Stopped",
};

export type RubatoSpawn =
  | { readonly kind: "agent"; readonly agent: RubatoSubagent }
  | { readonly kind: "team"; readonly team: RubatoSubagent; readonly members: ReadonlyArray<RubatoSubagent> };

/** The spawn call a tool row is, by its Pi call id; null for any other row. */
export function spawnCallId(item: OrchestrationV2TurnItem | undefined): string | null {
  return item?.type === "dynamic_tool" && normalizeSpawnToolName(item.toolName) !== null
    ? (item.nativeItemRef?.nativeId ?? null)
    : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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

function extractTeamIdentity(item: OrchestrationV2TurnItem): {
  readonly teamRunId: string | null;
  readonly teamName: string | null;
  readonly spec: Record<string, unknown> | null;
} {
  if (item.type !== "dynamic_tool") return { teamRunId: null, teamName: null, spec: null };
  const input = asRecord(item.input);
  const spec = parseInlineSpec(input);
  const outputText = toolOutputText(item.output);
  let teamRunId: string | null = null;
  let outputName: string | null = null;
  if (outputText) {
    try {
      const parsed = asRecord(JSON.parse(outputText));
      if (typeof parsed?.teamRunId === "string") teamRunId = parsed.teamRunId;
      else if (typeof parsed?.team_run_id === "string") teamRunId = parsed.team_run_id;
      if (typeof parsed?.teamName === "string") outputName = parsed.teamName;
      else if (typeof parsed?.name === "string") outputName = parsed.name;
    } catch {
      const match = outputText.match(UUID_RE);
      if (match) teamRunId = match[0];
    }
  }
  const teamName =
    outputName ??
    (typeof spec?.name === "string" && spec.name.trim() ? spec.name.trim() : null) ??
    (typeof input?.team_name === "string" && input.team_name.trim() ? input.team_name.trim() : null);
  return { teamRunId, teamName, spec };
}

function extractAgentIdentity(item: OrchestrationV2TurnItem): {
  readonly taskId: string | null;
  readonly summary: string | null;
  readonly model: string | null;
  readonly effort: string | null;
} {
  if (item.type !== "dynamic_tool") return { taskId: null, summary: null, model: null, effort: null };
  const input = asRecord(item.input);
  const outputText = toolOutputText(item.output);
  let taskId: string | null = null;
  if (outputText) {
    const match = outputText.match(TASK_ID_RE);
    if (match) taskId = match[0];
  }
  const summary =
    typeof input?.summary === "string" && input.summary.trim()
      ? input.summary.trim()
      : typeof input?.description === "string" && input.description.trim()
        ? input.description.trim()
        : null;
  const model = typeof input?.model === "string" && input.model.trim() ? input.model.trim() : null;
  const effort = typeof input?.effort === "string" && input.effort.trim() ? input.effort.trim() : null;
  return { taskId, summary, model, effort };
}

function fallbackSpawnFromItem(item: OrchestrationV2TurnItem): RubatoSpawn | null {
  if (item.type !== "dynamic_tool") return null;
  const normalized = normalizeSpawnToolName(item.toolName);
  if (normalized === null) return null;
  const nowIso = item.startedAt ? String(item.startedAt) : new Date().toISOString();
  const failed = item.status === "failed" || item.status === "interrupted" || item.status === "cancelled";
  const status = failed ? "failed" : "running";

  if (normalized === "team_create") {
    const { teamRunId, teamName, spec } = extractTeamIdentity(item);
    const rawMembers = Array.isArray(spec?.members) ? spec.members : [];
    const teamId = teamRunId ?? item.nativeItemRef?.nativeId ?? "team-pending";
    const sessionAgents = rawMembers
      .map((entry, index) => {
        const rec = asRecord(entry);
        if (!rec) return null;
        const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : `member-${index + 1}`;
        const model = typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : null;
        const effort = typeof rec.effort === "string" && rec.effort.trim() ? rec.effort.trim() : null;
        const role =
          typeof rec.kind === "string" && rec.kind.trim()
            ? rec.kind.trim()
            : typeof rec.role === "string" && rec.role.trim()
              ? rec.role.trim()
              : null;
        const modelLabel = formatSubagentModelLabel(model, effort);
        return {
          taskId: `${teamId}:${name}`,
          parentAgentId: teamId,
          teamRunId: teamId,
          title: name,
          memberName: name,
          role,
          model,
          effort,
          modelLabel,
          status: status as "running" | "failed",
          startedAt: nowIso,
          updatedAt: nowIso,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const syntheticState: RubatoSessionState = {
      speedIndex: null,
      cache: null,
      agents: sessionAgents,
      teams: [
        {
          teamRunId: teamId,
          runtimeTeamRunId: teamRunId,
          name: teamName ?? "Team",
          status: status as "running" | "failed",
          members: sessionAgents.map((member) => member.taskId),
          board: null,
          startedAt: nowIso,
          updatedAt: nowIso,
        },
      ],
    };
    const rows = rubatoAgentsFromSessionState(syntheticState);
    const teamRow = rows.find((row) => row.id === teamId);
    if (!teamRow) return null;
    return {
      kind: "team",
      team: teamRow,
      members: rows.filter((row) => row.parentAgentId === teamId),
    };
  }

  const { taskId, summary, model, effort } = extractAgentIdentity(item);
  const agentId = taskId ?? item.nativeItemRef?.nativeId ?? "agent-pending";
  const modelLabel = formatSubagentModelLabel(model, effort);
  const syntheticState: RubatoSessionState = {
    speedIndex: null,
    cache: null,
    agents: [
      {
        taskId: agentId,
        title: summary ?? "Subagent task",
        label: summary,
        model,
        effort,
        modelLabel,
        status: status as "running" | "failed",
        startedAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    teams: [],
  };
  const row = rubatoAgentsFromSessionState(syntheticState)[0];
  return row ? { kind: "agent", agent: row } : null;
}

function teamSpawn(rows: ReadonlyArray<RubatoSubagent>, id: string): RubatoSpawn | null {
  const team = rows.find((row) => row.id === id);
  return team ? { kind: "team", team, members: rows.filter((row) => row.parentAgentId === id) } : null;
}

/** A native member still opens as an ordinary subagent until the roster arrives. */
export function RubatoNativeTeamSlot({ item, threadKey, threadRef, children }: {
  item: OrchestrationV2TurnItem;
  threadKey: string;
  threadRef: ScopedThreadRef | null;
  children: ReactElement;
}) {
  const state = usePublishedRubatoSessionState(rubatoSubagentTaskId(item.nativeItemRef) ? threadKey : null);
  const slot = nativeTeamSlot(item, state.teams);
  if (slot === "covered") return null;
  if (!slot) return children;
  const spawn = teamSpawn(rubatoAgentsFromSessionState(state), slot.teamRunId);
  return spawn ? <RubatoSpawnRow spawn={spawn} threadRef={threadRef} /> : children;
}

/** The agent or taskforce a spawn call started, once the roster knows it. */
export function rubatoSpawnFor(
  state: RubatoSessionState,
  callId: string,
  item?: OrchestrationV2TurnItem,
): RubatoSpawn | null {
  if (item?.type === "dynamic_tool" && item.status !== "completed") return null;
  let team = state.teams.find((entry) => entry.spawnToolCallId === callId);
  let agent = state.agents.find((entry) => entry.spawnToolCallId === callId);

  if (!team && !agent && item && item.type === "dynamic_tool") {
    const normalized = normalizeSpawnToolName(item.toolName);
    if (normalized === "team_create") {
      const { teamRunId, teamName } = extractTeamIdentity(item);
      team = teamRunId
        ? state.teams.find((entry) => entry.teamRunId === teamRunId || entry.runtimeTeamRunId === teamRunId)
        : undefined;
      // Only match by unique team name when the call has not returned a run id yet.
      if (!team && !teamRunId && teamName) {
        const byName = state.teams.filter((entry) => entry.name === teamName);
        if (byName.length === 1) team = byName[0];
      }
    } else if (normalized === "Agent" || normalized === "task") {
      const { taskId } = extractAgentIdentity(item);
      agent = taskId ? state.agents.find((entry) => entry.taskId === taskId) : undefined;
    }
  }

  if (!team && !agent) return item ? fallbackSpawnFromItem(item) : null;
  const rows = rubatoAgentsFromSessionState(state);
  if (team) {
    return teamSpawn(rows, team.teamRunId) ?? (item ? fallbackSpawnFromItem(item) : null);
  }
  const row = rows.find((entry) => entry.id === agent!.taskId);
  return row ? { kind: "agent", agent: row } : (item ? fallbackSpawnFromItem(item) : null);
}

export function useRubatoSpawn(threadKey: string, item: OrchestrationV2TurnItem | undefined): RubatoSpawn | null {
  const callId = spawnCallId(item);
  const isSpawn = item !== undefined && isRubatoSpawnItem(item);
  const state = usePublishedRubatoSessionState(isSpawn ? threadKey : null);
  return useMemo(
    () => (isSpawn ? rubatoSpawnFor(state, callId ?? "", item) : null),
    [callId, isSpawn, item, state],
  );
}

export function RubatoTimelineSpawnCard({
  projectedItem,
  threadKey,
  threadRef,
  environmentId,
}: {
  projectedItem: OrchestrationV2ProjectedTurnItem;
  threadKey: string;
  threadRef?: ScopedThreadRef | null;
  environmentId: EnvironmentId | null | undefined;
}) {
  const needsDetail = turnItemNeedsDetailFetch(projectedItem.item);
  const detail = useTurnItemDetail(
    needsDetail && environmentId
      ? {
          environmentId,
          threadId: projectedItem.sourceThreadId,
          itemId: projectedItem.sourceItemId,
          revision: turnItemDetailRevision(projectedItem.item),
        }
      : null,
  );
  const fetched = detail.data?.item;
  const item = fetched?.type === projectedItem.item.type ? fetched : projectedItem.item;
  const spawn = useRubatoSpawn(threadKey, item);
  if (!spawn) return null;
  return (
    <div data-rubato-grouped-card="" className="my-1.5 overflow-hidden">
      <RubatoSpawnRow spawn={spawn} threadRef={threadRef ?? null} />
    </div>
  );
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

export const NestedAgentCardContext = createContext<((id: string) => ReactElement | null) | null>(null);

export function RubatoSpawnRow({
  spawn,
  onOpen,
  threadRef,
}: {
  spawn: RubatoSpawn;
  onOpen?: () => void;
  threadRef?: ScopedThreadRef | null;
}) {
  const [open, setOpen] = useState(false);
  const agent = spawn.kind === "agent" ? spawn.agent : spawn.team;
  const live = isActiveSubagentStatus(agent.status);
  const failed = agent.status === "failed";
  const activity =
    spawn.kind === "team"
      ? teamCountsLabel(spawn.members, true)
      : live
        ? (agent.progress ?? (agent.lastToolName ? `▸ ${agent.lastToolName}` : null))
        : (agent.error ?? agent.result ?? agent.progress ?? null);
  const durationMs =
    agent.startedAt && agent.completedAt ? Date.parse(agent.completedAt) - Date.parse(agent.startedAt) : null;
  const statusWord = STATUS_WORD[agent.status];
  const task = spawn.kind === "team" ? agent.title : agentTaskLabel(agent);
  const body = activity?.trim() ?? "";
  const firstLine = body.split("\n").find((line) => line.trim().length > 0) ?? null;
  const canOpenPanel = !!onOpen || threadRef != null;
  const canExpand = !canOpenPanel && body.length > 0 && body !== firstLine;
  const interactive = canOpenPanel || canExpand;

  const activate = () => {
    if (onOpen) return onOpen();
    if (threadRef) {
      setOpenedInPanel("agents", scopedThreadKey(threadRef), spawn.kind === "agent" ? agent.id : null);
      useRightPanelStore.getState().open(threadRef, "agents");
      return;
    }
    if (canExpand) setOpen((value) => !value);
  };

  const teamState = spawn.kind === "team" ? spawnTeamState(spawn) : null;

  return (
    <div className="flex flex-col">
      <div
        role={interactive ? "button" : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-label={interactive ? `Open ${task}` : undefined}
        aria-description={statusWord}
        aria-expanded={canExpand ? open : undefined}
        onClick={interactive ? activate : undefined}
        onKeyDown={
          interactive
            ? (event: KeyboardEvent) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  activate();
                }
              }
            : undefined
        }
        data-rubato-spawn-row={spawn.kind}
        className={cn(
          "group/subagent flex w-full min-w-0 items-start gap-2.5 px-4 py-2.5 text-left transition-colors",
          interactive &&
            "cursor-pointer hover:bg-[var(--rb-fill-quiet)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        )}
      >
        {spawn.kind === "agent" ? (
          <AgentModelMark model={agent.model} state={agentDisplayState(agent)} size="lg" className="mt-px" />
        ) : null}
        <span className="min-w-0 flex-1">
          <span className="flex min-h-[1.125rem] items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground" translate="no">
              {task}
            </span>
            <span
              className={cn(
                "shrink-0 text-xs",
                failed ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {statusWord}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {!live && durationMs !== null && durationMs >= 0 ? (
                formatDuration(durationMs)
              ) : agent.startedAt ? (
                <AgentElapsed agent={agent} />
              ) : null}
            </span>
            {canOpenPanel ? (
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover/subagent:text-foreground"
              />
            ) : null}
          </span>
          {spawn.kind === "team" ? (
            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              {teamState ? <StatusDot state={teamState} /> : null}
              <span>Team</span>
              {teamCountsParts(spawn.members, true).map((part) => (
                <Fragment key={part}>
                  <span aria-hidden>·</span>
                  <span>{part}</span>
                </Fragment>
              ))}
            </span>
          ) : (
            <>
              {firstLine ? (
                <span
                  className={cn(
                    "mt-0.5 block truncate text-xs",
                    failed ? "text-destructive" : "text-muted-foreground",
                  )}
                  translate="no"
                >
                  {firstLine}
                </span>
              ) : null}
              <AgentMetaLine agent={agent} compact={!!onOpen} className="mt-0.5 block truncate text-[11px] text-muted-foreground/80" />
            </>
          )}
        </span>
      </div>
      {open ? (
        <div className="mx-4 mb-2.5 cursor-default rounded-md bg-muted/40 px-3 py-2" onClick={stop} onPointerDown={stop}>
          <pre className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{body}</pre>
        </div>
      ) : null}
      {spawn.kind === "team" && spawn.members.length > 0 ? (
        <div className="mx-4 flex flex-col border-t-[0.5px] border-[var(--rb-hairline)] py-1">
          {spawn.members.map((member) => (
            <div key={member.id} className="flex min-h-7 min-w-0 items-center gap-2.5 text-xs">
              <AgentModelMark model={member.model} state={agentDisplayState(member, true)} size="sm" />
              <span className="min-w-0 flex-1 truncate text-foreground/90" translate="no">
                {member.memberName ?? member.title}
              </span>
              <AgentMetaLine
                agent={member}
                compact
                className="min-w-0 shrink truncate text-[11px] text-muted-foreground"
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The team's one state for its header: a failed member shows, then the team's own. */
function spawnTeamState(spawn: Extract<RubatoSpawn, { kind: "team" }>): AgentDisplayState {
  return spawn.members.some((member) => member.status === "failed") ? "failed" : agentDisplayState(spawn.team);
}
