// The companions' leads at work, at the end of the sidebar's Working section
// (state/rubatoCompanionLeads.ts, status-board-edits.mjs). Three levels, each a step quieter:
//   a companion   its face, its name and how many leads it runs; folds its leads away
//   a lead        one line: its model's logo, its title, its agents' logos, when it last moved;
//                 a click unfolds what it last said, a line per agent and "Open conversation"
//   an agent      the same line as under a card of the person's own (RubatoThreadAgents.tsx)
// Every lead line keeps one height until the person unfolds it, and the folds are kept
// (rubatoSidebarFold.ts).
import { useRouter } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { type CompanionLead, type CompanionLeadGroup, threadKeyOfLead } from "../../state/rubatoCompanionLeads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RubatoCompanionFace } from "../chat/RubatoCompanionFace";
import { AgentModelMark } from "../rubatoAgentModelMark";
import { AgentLines, AgentMarks, useOpenThreadAgent } from "./RubatoThreadAgents";
import { rubatoThreadTimeLabel } from "./RubatoThreadLine";
import { useSidebarFold } from "./rubatoSidebarFold";

/** Agent logos on a folded lead line; its unfolded lines name them all. */
const LEAD_MARKS_SHOWN = 3;

export function RubatoCompanionWork(props: {
  groups: readonly CompanionLeadGroup[];
  activeThreadKey: string | null;
  onNavigate?: () => void;
}) {
  if (props.groups.length === 0) return null;
  return (
    <section aria-label="Companion work" data-rubato-companion-work="" className="mx-0.5 mt-1 mb-1 flex flex-col gap-1">
      {props.groups.map((group) => (
        <CompanionGroup
          key={group.companion.id}
          group={group}
          activeThreadKey={props.activeThreadKey}
          {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
        />
      ))}
    </section>
  );
}

function CompanionGroup(props: { group: CompanionLeadGroup; activeThreadKey: string | null; onNavigate?: () => void }) {
  const { companion, leads } = props.group;
  const [open, toggle] = useSidebarFold(`companion:${companion.id}`, true);
  return (
    <div data-rubato-companion-group={companion.id}>
      <button
        type="button"
        data-rubato-companion-header=""
        aria-expanded={open}
        onClick={toggle}
        className="flex h-7 w-full min-w-0 items-center gap-2 rounded-[7px] px-2 text-left text-sidebar-foreground/85 outline-hidden hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <RubatoCompanionFace companion={companion} className="size-4 shrink-0 text-[9px]" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium" translate="no">
          {companion.title}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{leads.length}</span>
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")}
        />
      </button>
      {open ? (
        <div className="ml-4 flex flex-col gap-px border-l-[0.5px] border-[var(--rb-hairline-strong)] pl-1">
          {leads.map((lead) => (
            <LeadLine
              key={threadKeyOfLead(lead)}
              lead={lead}
              active={props.activeThreadKey === threadKeyOfLead(lead)}
              {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function LeadLine(props: { lead: CompanionLead; active: boolean; onNavigate?: () => void }) {
  const { lead } = props;
  const { thread } = lead;
  const router = useRouter();
  const key = threadKeyOfLead(lead);
  const [open, toggle] = useSidebarFold(`lead:${key}`, false);
  const openAgent = useOpenThreadAgent(thread.environmentId, thread.id);
  const openThread = () => {
    props.onNavigate?.();
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  };
  return (
    <div data-rubato-companion-lead={key} data-open={open ? "" : undefined}>
      <button
        type="button"
        data-rubato-companion-lead-toggle=""
        aria-expanded={open}
        aria-current={props.active ? "page" : undefined}
        title={thread.title}
        onClick={toggle}
        className={cn(
          "flex h-7 w-full min-w-0 items-center gap-2 rounded-[7px] px-2 text-left text-[13px] text-sidebar-foreground/85 outline-hidden",
          "hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring",
          props.active ? "bg-sidebar-row-active text-sidebar-foreground" : open && "bg-sidebar-row-hover text-sidebar-foreground",
        )}
      >
        <AgentModelMark model={thread.modelSelection.model} size="sm" className="[--rb-mark-surface:transparent]" />
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {!open && lead.agents.length > 0 ? <AgentMarks agents={lead.agents} max={LEAD_MARKS_SHOWN} /> : null}
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground/80">{rubatoThreadTimeLabel(thread)}</span>
      </button>
      {open ? (
        <div className="mt-0.5 mb-1 ml-[1.625rem] flex min-w-0 flex-col gap-px">
          {lead.said ? (
            <p className="truncate text-xs leading-5 text-muted-foreground" title={lead.said} translate="no">
              {lead.said}
            </p>
          ) : null}
          {lead.agents.length > 0 ? <AgentLines agents={lead.agents} onOpen={openAgent} /> : null}
          <button
            type="button"
            data-rubato-companion-lead-open=""
            onClick={openThread}
            className="flex h-5 w-fit items-center gap-0.5 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            Open conversation
            <ChevronRightIcon aria-hidden className="size-3" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
