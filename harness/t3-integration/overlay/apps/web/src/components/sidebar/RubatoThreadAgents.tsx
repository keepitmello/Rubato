// Under a thread's card in the Working section (status-board-edits.mjs): the agents the thread runs
// right now (state/rubatoWorkingAgents.ts). Folded, one row of their models' logos, so every card
// keeps one height; the row opens a line for each agent with its logo, its name in its team and
// what it last said, and a line opens that agent in the thread's Agents panel. The fold is kept per
// thread (rubatoSidebarFold.ts). The companion leads below Working draw the same lines
// (RubatoCompanionWork.tsx).
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent } from "react";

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

/** The agents' logos side by side, the ones past `max` as "+n"; all of them work, so no state dot. */
export function AgentMarks({ agents, max = MARKS_SHOWN }: { agents: readonly WorkingAgent[]; max?: number }) {
  const extra = agents.length - max;
  return (
    <span className="flex shrink-0 items-center gap-1 [--rb-mark-surface:transparent]">
      {agents.slice(0, max).map((agent) => (
        <AgentModelMark key={agent.id} model={agent.model} size="sm" />
      ))}
      {extra > 0 ? <span className="text-xs tabular-nums text-muted-foreground">+{extra}</span> : null}
    </span>
  );
}

/** One line per agent: its logo, its name in its team, what it last said. A line opens its agent. */
export function AgentLines({
  agents,
  onOpen,
  className,
}: {
  agents: readonly WorkingAgent[];
  onOpen: (agent: WorkingAgent) => void;
  className?: string;
}) {
  return (
    <ul data-rubato-agent-lines="" className={cn("flex flex-col gap-px", className)}>
      {agents.map((agent) => (
        <li key={agent.id}>
          <button
            type="button"
            data-rubato-thread-agent={agent.id}
            aria-label={agent.name ? `Open agent: ${agent.name}` : "Open agent"}
            title={agent.doing ?? undefined}
            onClick={(event) => {
              keep(event);
              onOpen(agent);
            }}
            onKeyDown={keep}
            onPointerDown={keep}
            className="flex h-5 w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-xs [--rb-mark-surface:transparent] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <AgentModelMark model={agent.model} state="working" size="sm" />
            {agent.name ? (
              <span className="shrink-0 text-foreground/85" translate="no">
                {agent.name}
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-muted-foreground" translate="no">
              {agent.doing}
            </span>
          </button>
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

export function RubatoThreadAgents({ environmentId, threadId }: { environmentId: EnvironmentId; threadId: ThreadId }) {
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const agents = useWorkingAgents().get(key);
  const [open, toggle] = useSidebarFold(`agents:${key}`, false);
  const openAgent = useOpenThreadAgent(environmentId, threadId);
  if (!agents || agents.length === 0) return null;
  return (
    <div
      data-rubato-thread-agents=""
      data-open={open ? "" : undefined}
      className="relative z-10 mx-(--sidebar-row-content-inset) mb-(--sidebar-content-inset) -mt-0.5 border-l-[0.5px] border-[var(--rb-hairline-strong)] pl-2"
    >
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
        className="flex h-5 w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <AgentMarks agents={agents} />
        <ChevronDownIcon aria-hidden className={cn("size-3 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? <AgentLines agents={agents} onOpen={openAgent} /> : null}
    </div>
  );
}
