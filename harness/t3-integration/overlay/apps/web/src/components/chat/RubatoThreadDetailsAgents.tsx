/**
 * The Team and Agents sections of the thread details, between Workspace and Version Control
 * (floating-menu-edits.mjs). They answer "what is running for this thread" at a glance:
 * - Team: every taskforce that has not ended, one row each, its members as a strip of model marks
 *   (rubatoAgentModelMark: the model maker's logo, the state as a dot on its corner, from the
 *   Agents surface's own mapping so the two surfaces never disagree), owners first. The strip is
 *   the whole summary: no count text beside it; hovering a member names it, its role, its state
 *   and its job.
 * - Agents: agents working outside a team, up to AGENT_ROW_LIMIT rows, the rest counted. A row is
 *   the model mark, the task and the elapsed time on one line; hovering it names the model.
 * A section shows only while something in it is running; finished work is a count that opens
 * the Agents surface, where the full list lives (RubatoAgentsPanel). An agent row opens that
 * agent's conversation there; a team row and the arrow open the surface itself.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ArrowUpRightIcon, UsersIcon } from "lucide-react";
import { useCallback } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { setOpenedInPanel } from "../../rubatoPanelViews";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentModelMark } from "../rubatoAgentModelMark";
import {
  AGENT_STATE_VISUALS,
  AgentElapsed,
  agentDisplayState,
  agentTaskLabel,
  awaitedWorkLabel,
  isSettled,
  isUnderWay,
  stateCountParts,
  teamMembers,
  type AgentDisplayState,
} from "../rubatoAgentStatus";
import {
  formatSubagentModelLabel,
  type AgentPanelModel,
  type RubatoSubagent,
} from "../rubatoAgentPanelModel";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

export const AGENT_ROW_LIMIT = 3;

export type TeamMemberRole = "owner" | "verifier";

export interface ThreadDetailsTeamMember {
  readonly id: string;
  readonly name: string;
  readonly role: TeamMemberRole;
  readonly model: string | null;
  readonly state: AgentDisplayState;
  /** The job a member on a job waits on, for its tooltip. */
  readonly job: string | null;
}

export interface ThreadDetailsTeamRow {
  readonly id: string;
  readonly name: string;
  /** Owners, then verifiers; each group keeps the team's order. */
  readonly members: ReadonlyArray<ThreadDetailsTeamMember>;
}

export interface ThreadDetailsAgentsSummary {
  readonly teams: ReadonlyArray<ThreadDetailsTeamRow>;
  readonly finishedTeamCount: number;
  readonly agents: ReadonlyArray<RubatoSubagent>;
  readonly moreAgentCount: number;
  readonly finishedAgentCount: number;
}

/** A member without a role (an older answer) draws as an owner. */
function memberRole(member: RubatoSubagent): TeamMemberRole {
  return member.role === "verifier" ? "verifier" : "owner";
}

/** The rows both sections draw: running teams, then at most `limit` direct agents under way. */
export function summarizeThreadDetailsAgents(
  model: AgentPanelModel,
  limit: number = AGENT_ROW_LIMIT,
): ThreadDetailsAgentsSummary {
  const running = model.workflows.filter((group) => !isSettled(group.workflow.status));
  const teams = running.flatMap((group) => {
    const all = teamMembers(group)
      .filter((member) => member.status !== "failed" && member.status !== "cancelled" && member.status !== "interrupted")
      .map((member) => ({
        id: member.id,
        name: member.memberName ?? agentTaskLabel(member),
        role: memberRole(member),
        model: member.model ?? null,
        state: agentDisplayState(member, true),
        job: awaitedWorkLabel(member),
      }));
    if (all.length === 0) return [];
    const members = [
      ...all.filter((member) => member.role === "owner"),
      ...all.filter((member) => member.role === "verifier"),
    ];
    return [{
      id: group.workflow.id,
      name: group.workflow.workflowName ?? agentTaskLabel(group.workflow),
      members,
    }];
  });
  const live = model.directAgents.filter((agent) => isUnderWay(agent));
  return {
    teams,
    finishedTeamCount: model.workflows.length - running.length,
    agents: live.slice(0, limit),
    moreAgentCount: Math.max(0, live.length - limit),
    finishedAgentCount: model.directAgents.length - live.length,
  };
}

/** "Opus 5.5" from "Opus 5.5 · High": the row has room for the model, not the effort. */
export function shortModelLabel(agent: RubatoSubagent): string | null {
  const label = agent.modelLabel ?? formatSubagentModelLabel(agent.model, agent.effort);
  return label ? (label.split(" · ")[0] ?? label) : null;
}

/** ["+2 more", "3 finished"], nonzero parts only; each is its own text so the Korean interface finds it. */
export function overflowParts(more: number, finished: number): string[] {
  return [more > 0 ? `+${more} more` : null, finished > 0 ? `${finished} finished` : null].filter(
    (part): part is string => part !== null,
  );
}

/** "+2 more · 3 finished"; null when there is nothing to count. */
export function overflowLabel(more: number, finished: number): string | null {
  const parts = overflowParts(more, finished);
  return parts.length > 0 ? parts.join(" · ") : null;
}

const ROLE_WORD: Record<TeamMemberRole, string> = { owner: "Owner", verifier: "Verifier" };

function useOpenAgents(environmentId: EnvironmentId, threadId: ThreadId) {
  return useCallback(
    (agentId: string | null) => {
      const ref = scopeThreadRef(environmentId, threadId);
      setOpenedInPanel("agents", scopedThreadKey(ref), agentId);
      useRightPanelStore.getState().open(ref, "agents");
    },
    [environmentId, threadId],
  );
}

function OpenAgentsAction({ onOpen }: { onOpen: () => void }) {
  return (
    <ThreadDetailsControl part="icon" aria-label="Open Agents" title="Open Agents" onClick={onOpen}>
      <ArrowUpRightIcon className="size-3.5 text-muted-foreground" />
    </ThreadDetailsControl>
  );
}

function OverflowRow({ parts, onOpen }: { parts: ReadonlyArray<string>; onOpen: () => void }) {
  return (
    <ThreadDetailsControl part="meta" className="ms-7.5 self-start" onClick={onOpen}>
      {parts.map((part, index) => (
        <span key={part}>
          {index > 0 ? <span aria-hidden> · </span> : null}
          <span>{part}</span>
        </span>
      ))}
    </ThreadDetailsControl>
  );
}

function TeamRow({ team, onOpen }: { team: ThreadDetailsTeamRow; onOpen: () => void }) {
  return (
    <ThreadDetailsControl onClick={onOpen} aria-label={`${team.name}: open Agents`}>
      <UsersIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
      <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)} translate="no">
        {team.name}
      </span>
      {team.members.length > 0 ? (
        <span className="flex shrink-0 items-center gap-2.5 pe-0.5">
          {team.members.map((member) => (
            <MemberMark key={member.id} member={member} />
          ))}
        </span>
      ) : null}
    </ThreadDetailsControl>
  );
}

/** One member; hovering it names the member, its role and its state, since the strip only draws them. */
function MemberMark({ member }: { member: ThreadDetailsTeamMember }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-role={member.role}
            data-state={member.state}
            data-name={member.name}
            className="inline-flex"
          >
            <AgentModelMark model={member.model} state={member.state} size="sm" />
          </span>
        }
      />
      <TooltipPopup side="top">
        <span className="flex items-center gap-1.5">
          <span className="font-medium" translate="no">{member.name}</span>
          <span className="text-muted-foreground">{ROLE_WORD[member.role]}</span>
          <span className="text-muted-foreground">{AGENT_STATE_VISUALS[member.state].label}</span>
          {member.job ? <span className="max-w-48 truncate text-muted-foreground">{member.job}</span> : null}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

function AgentRow({ agent, onOpen }: { agent: RubatoSubagent; onOpen: () => void }) {
  const task = agentTaskLabel(agent);
  const model = shortModelLabel(agent);
  return (
    <ThreadDetailsControl onClick={onOpen} aria-label={`${task}: open conversation`} title={model ?? undefined}>
      <AgentModelMark model={agent.model} state={agentDisplayState(agent)} />
      <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)} translate="no">
        {task}
      </span>
      <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
        <AgentElapsed agent={agent} />
      </span>
    </ThreadDetailsControl>
  );
}

export function RubatoThreadDetailsAgents({
  model,
  environmentId,
  threadId,
  separated,
  onOpenThread,
}: {
  model: AgentPanelModel;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  separated: boolean;
  onOpenThread?: ((threadId: ThreadId) => void) | undefined;
}) {
  const openAgents = useOpenAgents(environmentId, threadId);
  const openSurface = useCallback(() => openAgents(null), [openAgents]);
  const openAgentRow = useCallback(
    (agent: RubatoSubagent) => {
      if (agent.childThreadId && onOpenThread) {
        onOpenThread(ThreadId.make(agent.childThreadId));
        return;
      }
      openAgents(agent.id);
    },
    [onOpenThread, openAgents],
  );
  const summary = summarizeThreadDetailsAgents(model);
  const workingCount = summary.agents.length + summary.moreAgentCount;
  const underWay = model.directAgents.filter((agent) => isUnderWay(agent));
  const headerParts = stateCountParts(underWay.map((agent) => agentDisplayState(agent)));
  const teamOverflow = overflowParts(0, summary.finishedTeamCount);
  const agentOverflow = overflowParts(summary.moreAgentCount, summary.finishedAgentCount);
  return (
    <>
      {summary.teams.length > 0 ? (
        <ThreadDetailsSection
          headingId="thread-details-team-heading"
          title="Team"
          separated={separated}
          actions={<OpenAgentsAction onOpen={openSurface} />}
        >
          <div className="flex flex-col [--rb-mark-surface:var(--popover)]">
            {summary.teams.map((team) => (
              <TeamRow key={team.id} team={team} onOpen={openSurface} />
            ))}
            {teamOverflow.length > 0 ? <OverflowRow parts={teamOverflow} onOpen={openSurface} /> : null}
          </div>
        </ThreadDetailsSection>
      ) : null}
      {workingCount > 0 ? (
        <ThreadDetailsSection
          headingId="thread-details-agents-heading"
          title="Agents"
          separated={separated}
          actions={
            <>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                {headerParts.map((part, index) => (
                  <span key={part}>
                    {index > 0 ? <span aria-hidden> · </span> : null}
                    <span>{part}</span>
                  </span>
                ))}
              </span>
              <OpenAgentsAction onOpen={openSurface} />
            </>
          }
        >
          <div className="flex flex-col [--rb-mark-surface:var(--popover)]">
            {summary.agents.map((agent) => (
              <AgentRow key={agent.id} agent={agent} onOpen={() => openAgentRow(agent)} />
            ))}
            {agentOverflow.length > 0 ? <OverflowRow parts={agentOverflow} onOpen={openSurface} /> : null}
          </div>
        </ThreadDetailsSection>
      ) : null}
    </>
  );
}
