// Under a thread's card in the Working section (status-board-edits.mjs): one line for each agent
// the thread runs right now (state/rubatoWorkingAgents.ts), with its model's mark, its name in its
// team and what it last said. A line opens that agent in the thread's Agents panel.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { KeyboardEvent, MouseEvent } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { setOpenedInPanel } from "../../rubatoPanelViews";
import { type WorkingAgent, useWorkingAgents } from "../../state/rubatoWorkingAgents";
import { AgentModelMark } from "../rubatoAgentModelMark";

export function RubatoThreadAgents({ environmentId, threadId }: { environmentId: EnvironmentId; threadId: ThreadId }) {
  const ref = scopeThreadRef(environmentId, threadId);
  const agents = useWorkingAgents().get(scopedThreadKey(ref));
  const navigate = useNavigate();
  if (!agents || agents.length === 0) return null;
  const open = (agent: WorkingAgent) => {
    setOpenedInPanel("agents", scopedThreadKey(ref), agent.id);
    useRightPanelStore.getState().open(ref, "agents");
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };
  // The card around these lines opens the thread on a click or a key; a line opens its agent instead.
  const keep = (event: MouseEvent | KeyboardEvent) => event.stopPropagation();
  return (
    <ul
      data-rubato-thread-agents=""
      className="relative z-10 mx-(--sidebar-row-content-inset) mb-(--sidebar-content-inset) -mt-0.5 flex flex-col gap-px border-l-[0.5px] border-[var(--rb-hairline-strong)] pl-2"
    >
      {agents.map((agent) => (
        <li key={agent.id}>
          <button
            type="button"
            data-rubato-thread-agent={agent.id}
            aria-label={agent.name ? `Open agent: ${agent.name}` : "Open agent"}
            title={agent.doing ?? undefined}
            onClick={(event) => {
              keep(event);
              open(agent);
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
