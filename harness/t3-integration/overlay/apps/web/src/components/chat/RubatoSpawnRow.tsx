/**
 * The chat's card for a Rubato spawn. On T3's V2 orchestrator an Agent, task or team_create
 * call arrives as a plain tool row; this draws it in the same card grammar as T3's delegated
 * subagent card (V2LifecycleRow SubagentTimelineLink) — avatar with status dot, title,
 * activity/result summary, status, elapsed time, and chevron — joined on the call id the
 * roster records (state/rubatoSessionState.ts). Clicking opens that agent in the Agents surface.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { OrchestrationV2TurnItem, ScopedThreadRef } from "@t3tools/contracts";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { BotIcon, ChevronRightIcon, UsersIcon } from "lucide-react";
import { type KeyboardEvent, type SyntheticEvent, useMemo, useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { setOpenedInPanel } from "../../rubatoPanelViews";
import { type RubatoSessionState, usePublishedRubatoSessionState } from "../../state/rubatoSessionState";
import { agentMetaParts, agentTaskLabel, teamCountsLabel } from "../RubatoAgentsPanel";
import { type RubatoSubagent, rubatoAgentsFromSessionState } from "../rubatoAgentPanelModel";
import { AgentElapsed } from "../rubatoAgentStatus";

const SPAWN_TOOLS = new Set(["Agent", "task", "team_create"]);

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

const STATUS_DOT_CLASS: Record<RubatoSubagent["status"], string> = {
  pending: "bg-info",
  running: "bg-info",
  waiting: "bg-info",
  idle: "bg-muted-foreground/50",
  completed: "bg-success",
  failed: "bg-destructive",
  cancelled: "bg-muted-foreground/60",
  interrupted: "bg-muted-foreground/60",
};

export type RubatoSpawn =
  | { readonly kind: "agent"; readonly agent: RubatoSubagent }
  | { readonly kind: "team"; readonly team: RubatoSubagent; readonly members: ReadonlyArray<RubatoSubagent> };

/** The spawn call a tool row is, by its Pi call id; null for any other row. */
export function spawnCallId(item: OrchestrationV2TurnItem | undefined): string | null {
  return item?.type === "dynamic_tool" && item.toolName !== null && SPAWN_TOOLS.has(item.toolName)
    ? (item.nativeItemRef?.nativeId ?? null)
    : null;
}

/** The agent or taskforce a spawn call started, once the roster knows it. */
export function rubatoSpawnFor(state: RubatoSessionState, callId: string): RubatoSpawn | null {
  const team = state.teams.find((entry) => entry.spawnToolCallId === callId);
  const agent = state.agents.find((entry) => entry.spawnToolCallId === callId);
  if (!team && !agent) return null;
  const rows = rubatoAgentsFromSessionState(state);
  if (team) {
    const teamRow = rows.find((row) => row.id === team.teamRunId);
    return teamRow
      ? { kind: "team", team: teamRow, members: rows.filter((row) => row.parentAgentId === team.teamRunId) }
      : null;
  }
  const row = rows.find((entry) => entry.id === agent!.taskId);
  return row ? { kind: "agent", agent: row } : null;
}

export function useRubatoSpawn(threadKey: string, item: OrchestrationV2TurnItem | undefined): RubatoSpawn | null {
  const callId = spawnCallId(item);
  const state = usePublishedRubatoSessionState(callId === null ? null : threadKey);
  return useMemo(() => (callId === null ? null : rubatoSpawnFor(state, callId)), [callId, state]);
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

export function RubatoSpawnRow({
  spawn,
  threadRef,
}: {
  spawn: RubatoSpawn;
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
  const task = spawn.kind === "team" ? `Taskforce · ${agent.title}` : agentTaskLabel(agent);
  const metaLine = spawn.kind === "agent" ? agentMetaParts(agent).join(" · ") : "";
  const body = activity?.trim() ?? "";
  const firstLine = body.split("\n").find((line) => line.trim().length > 0) ?? null;
  const canOpenPanel = threadRef !== undefined && threadRef !== null;
  const canExpand = !canOpenPanel && body.length > 0 && body !== firstLine;
  const interactive = canOpenPanel || canExpand;

  const activate = () => {
    if (canOpenPanel) {
      setOpenedInPanel("agents", scopedThreadKey(threadRef), spawn.kind === "agent" ? agent.id : null);
      useRightPanelStore.getState().open(threadRef, "agents");
      return;
    }
    if (canExpand) setOpen((value) => !value);
  };

  const Icon = spawn.kind === "team" ? UsersIcon : BotIcon;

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
          "group/subagent flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors",
          interactive &&
            "cursor-pointer hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        )}
      >
        <span
          aria-hidden
          className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border/70 bg-muted ring-2 ring-background"
        >
          <Icon className="size-3.5 text-muted-foreground" />
          <span
            className={cn(
              "absolute -right-px -bottom-px size-2 rounded-full ring-2 ring-background",
              STATUS_DOT_CLASS[agent.status],
            )}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 truncate text-xs font-medium text-foreground">{task}</span>
            {metaLine ? (
              <span className="min-w-0 truncate font-mono text-[.7rem] text-muted-foreground/70">
                {metaLine}
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              "block truncate text-2xs leading-relaxed",
              failed ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {firstLine ?? statusWord}
          </span>
        </span>
        {firstLine !== null ? (
          <span
            className={cn(
              "shrink-0 text-xs",
              failed ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {statusWord}
          </span>
        ) : null}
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
      </div>
      {open ? (
        <div className="mt-1 cursor-default rounded-md bg-muted/40 px-3 py-2" onClick={stop} onPointerDown={stop}>
          <pre className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{body}</pre>
        </div>
      ) : null}
    </div>
  );
}
