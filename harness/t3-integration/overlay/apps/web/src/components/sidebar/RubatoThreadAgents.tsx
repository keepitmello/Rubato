// The agents a thread in the sidebar's Working section runs right now (state/rubatoWorkingAgents.ts),
// inside its card (status-board-edits.mjs, rubatoWorkingDensity.ts): folded, on the card's own line,
// their models' logos and who they are ("Team imgbox", "2 agents"), so every card keeps its height;
// unfolded, that names the first group and a line follows inside the card for each agent, by team,
// with its logo, its name in its team and what it last said. A line opens that agent in the
// thread's Agents panel. The fold is kept per thread (rubatoSidebarFold.ts). The companions' leads
// below Working draw the same parts (RubatoCompanionWork.tsx).
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { type WorkingAgentGroup, workingAgentGroups, workingMember } from "@t3tools/shared/rubatoWorkingAgents";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ListTreeIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { create } from "zustand";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { setOpenedInPanel } from "../../rubatoPanelViews";
import { type WorkingAgent, useWorkingAgents } from "../../state/rubatoWorkingAgents";
import { AgentModelMark } from "../rubatoAgentModelMark";
import { useSidebarFold } from "./rubatoSidebarFold";

/** Logos a folded row shows before the rest becomes a count. */
const MARKS_SHOWN = 4;

// The card around these rows opens the thread on a click or a key; a row acts on its own instead.
const keep = (event: MouseEvent | KeyboardEvent) => event.stopPropagation();

const NO_AGENTS: readonly WorkingAgent[] = [];

// T3 renders the heading and the rows in separate slots. Only the team fold is durable;
// the member being inspected is local to this visit and scoped to the thread.
const useInspection = create<Record<string, string | null>>(() => ({}));
function useMember(environmentId: EnvironmentId, threadId: ThreadId, agents: readonly WorkingAgent[]) {
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const id = useInspection((state) => state[key] ?? null);
  return [workingMember(agents, id), (member: string | null) => useInspection.setState({ [key]: member })] as const;
}

/** The agents' logos side by side, the ones past `max` as "+n"; all of them work, so no state dot. */
export function AgentMarks({ agents, max = MARKS_SHOWN }: { agents: readonly WorkingAgent[]; max?: number }) {
  const extra = agents.length - max;
  return (
    <span className="flex shrink-0 items-center gap-1 [--rb-mark-surface:transparent]">
      {agents.slice(0, max).map((agent) => (
        <AgentModelMark
          key={agent.id}
          model={agent.model}
          size="sm"
          {...(agent.working === false ? { className: "opacity-55" } : {})}
        />
      ))}
      {extra > 0 ? <span className="text-xs tabular-nums text-muted-foreground">+{extra}</span> : null}
    </span>
  );
}

/** Who works, in words: "Team imgbox" for a team's members, "2 agents" for plain subagents. */
export function AgentGroupLabel({ group }: { group: WorkingAgentGroup }) {
  if (group.team !== null) return <span>{`Team ${group.team}`}</span>;
  return <span>{group.agents.length === 1 ? "1 agent" : `${group.agents.length} agents`}</span>;
}

/** Every group's words, side by side. */
function AgentGroupLabels({ groups }: { groups: readonly WorkingAgentGroup[] }) {
  return (
    <span className="flex min-w-0 items-center gap-1 truncate text-xs">
      {groups.map((group, index) => (
        <span key={group.team ?? ""} className="flex items-center gap-1">
          {index > 0 ? <span aria-hidden>·</span> : null}
          <AgentGroupLabel group={group} />
        </span>
      ))}
    </span>
  );
}

/**
 * The agents' lines by team, each under its words; `firstHeading` false when the row above already
 * names the first group.
 */
export function AgentGroups({
  groups,
  onOpen,
  firstHeading,
  onInspect,
}: {
  groups: readonly WorkingAgentGroup[];
  onOpen: (agent: WorkingAgent) => void;
  firstHeading: boolean;
  onInspect: (id: string) => void;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      {groups.map((group, index) => (
        <div key={group.team ?? ""} data-rubato-agent-group={group.team ?? ""}>
          {index > 0 || firstHeading ? (
            <p className="text-[11px] leading-5 text-muted-foreground">
              <AgentGroupLabel group={group} />
            </p>
          ) : null}
          <AgentLines agents={group.agents} onOpen={onOpen} onInspect={onInspect} />
        </div>
      ))}
    </div>
  );
}

/** One line per agent: its logo, its name in its team, what it last said. A line opens its agent. */
export function AgentLines({
  agents,
  onOpen,
  className,
  onInspect,
  nested = false,
}: {
  agents: readonly WorkingAgent[];
  onOpen: (agent: WorkingAgent) => void;
  className?: string;
  onInspect?: (id: string) => void;
  nested?: boolean;
}) {
  return (
    <ul data-rubato-agent-lines="" className={cn("flex flex-col gap-px", className)}>
      {agents.map((agent) => (
        <li key={agent.id} className="flex min-w-0 items-center">
          <button
            type="button"
            data-rubato-thread-agent={agent.id}
            aria-label={agent.name || agent.task ? `Open agent: ${agent.name ?? agent.task}` : "Open agent"}
            title={(nested ? agent.task ?? agent.doing : agent.doing) ?? undefined}
            onClick={(event) => {
              keep(event);
              onOpen(agent);
            }}
            onKeyDown={keep}
            onPointerDown={keep}
            className="flex h-5 w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-xs [--rb-mark-surface:transparent] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <AgentModelMark model={agent.model} state={agent.working === false ? "waiting" : "working"} size="sm" />
            {agent.name ? (
              <span className="shrink-0 text-foreground/85" translate="no">
                {agent.name}
              </span>
            ) : null}
            <span className={cn("min-w-0 flex-1 truncate", !nested && "text-muted-foreground")}>
              {agent.children?.length && (agent.role === "owner" || agent.role === "verifier") ? (
                <><span>{agent.role === "owner" ? "Owner" : "Verifier"}</span> · </>
              ) : null}
              <span translate="no">{nested || agent.children?.length ? agent.task ?? agent.doing : agent.doing}</span>
            </span>
            {nested ? <ChevronRightIcon aria-hidden className="size-3 text-muted-foreground" /> : null}
          </button>
          {onInspect && agent.children?.length ? (
            <button
              type="button"
              data-rubato-member-work={agent.id}
              aria-label={agent.children.length === 1 ? "1 subagent" : `${agent.children.length} subagents`}
              onClick={(event) => { keep(event); onInspect(agent.id); }}
              onKeyDown={keep}
              onPointerDown={keep}
              className="flex h-5 shrink-0 items-center gap-1 rounded-sm pl-1.5 text-xs text-muted-foreground tabular-nums hover:text-foreground focus-visible:outline-ring"
            >
              <ListTreeIcon aria-hidden className="size-3" />
              {agent.children.length}
              <ChevronRightIcon aria-hidden className="size-3" />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Opens an agent in its thread's Agents panel, on that thread. */
export function useOpenThreadAgent(environmentId: EnvironmentId, threadId: ThreadId) {
  const navigate = useNavigate();
  return (agent: WorkingAgent) => {
    const ref = scopeThreadRef(environmentId, threadId);
    setOpenedInPanel("agents", scopedThreadKey(ref), agent.id);
    useRightPanelStore.getState().open(ref, "agents");
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };
}

/** The agents a Working thread runs now; none outside Working, where the row draws T3's own badge. */
export function useThreadWorkingAgents(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  inWorking: boolean,
): readonly WorkingAgent[] {
  const agents = useWorkingAgents().get(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
  return inWorking && agents ? agents : NO_AGENTS;
}


/** Whether a thread's agents are unfolded (kept per thread, rubatoSidebarFold.ts). */
export function useThreadAgentsOpen(environmentId: EnvironmentId, threadId: ThreadId): [boolean, () => void] {
  return useSidebarFold(`agents:${scopedThreadKey(scopeThreadRef(environmentId, threadId))}`, false);
}

/**
 * The agents on the thread's own line (T3's "Running subagents" item): folded, their logos and who
 * they are; unfolded, the first group's name, the lines following below (RubatoThreadAgentLines).
 * On a slim row, only their logos, boxed apart from the provider's.
 */
export function RubatoThreadAgentsSummary({
  environmentId,
  threadId,
  agents,
  slim = false,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  agents: readonly WorkingAgent[];
  slim?: boolean;
}) {
  const [open, toggle] = useThreadAgentsOpen(environmentId, threadId);
  const [member, inspect] = useMember(environmentId, threadId, agents);
  const groups = workingAgentGroups(agents);
  if (open && member) {
    return (
      <button
        type="button"
        data-rubato-thread-agents-toggle=""
        aria-label="Back to team"
        onClick={(event) => { keep(event); inspect(null); }}
        onKeyDown={keep}
        onPointerDown={keep}
        className="relative z-10 flex h-5 min-w-0 items-center gap-1 rounded-sm text-xs text-secondary-label hover:text-foreground focus-visible:outline-ring"
      >
        <ChevronLeftIcon aria-hidden className="size-3 shrink-0" />
        <span className="truncate" translate="no">{slim ? member.name : `${member.team} / ${member.name}`}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      data-rubato-thread-agents-toggle=""
      aria-expanded={open}
      aria-label={open ? "Hide agents" : "Show agents"}
      onClick={(event) => {
        keep(event);
        toggle();
      }}
      onKeyDown={keep}
      onPointerDown={keep}
      className={cn(
        "relative z-10 flex h-5 min-w-0 shrink items-center gap-1.5 rounded-sm text-left text-xs text-secondary-label hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
        slim && "shrink-0 rounded-[5px] bg-muted/70 px-1",
      )}
    >
      {/* Unfolded, the lines below show the logos, and this names the first group they fall in. */}
      {open && !slim ? null : <AgentMarks agents={agents} max={slim ? 3 : 4} />}
      {slim ? null : <AgentGroupLabels groups={open ? groups.slice(0, 1) : groups} />}
      <ChevronDownIcon aria-hidden className={cn("size-3 shrink-0 transition-transform", open && "rotate-180")} />
    </button>
  );
}

/** The unfolded lines, under the thread's own line inside its card. */
export function RubatoThreadAgentLines({
  environmentId,
  threadId,
  agents,
  firstHeading = false,
  leading,
  className,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  agents: readonly WorkingAgent[];
  firstHeading?: boolean;
  /** A line before the agents' (a companion's lead, what it last said). */
  leading?: ReactNode;
  className?: string;
}) {
  const openAgent = useOpenThreadAgent(environmentId, threadId);
  const [member, inspect] = useMember(environmentId, threadId, agents);
  return (
    <div
      data-rubato-thread-agents=""
      // Contained inline, so a long line truncates instead of widening the sidebar's scroll area.
      className={cn("relative z-10 mt-1 border-l-[0.5px] border-[var(--rb-hairline-strong)] pl-2 [contain:inline-size]", className)}
    >
      {member?.children ? (
        <AgentLines agents={member.children} onOpen={openAgent} nested />
      ) : (
        <>
          {leading}
          <AgentGroups groups={workingAgentGroups(agents)} onOpen={openAgent} firstHeading={firstHeading} onInspect={inspect} />
        </>
      )}
    </div>
  );
}
