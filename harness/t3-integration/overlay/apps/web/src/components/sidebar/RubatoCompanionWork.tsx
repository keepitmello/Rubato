// The companions' leads at work, at the end of the sidebar's Working section
// (state/rubatoCompanionLeads.ts, status-board-edits.mjs), under their companion:
//   a companion   its mark, its name and how many leads it runs; folds its leads away
//   a lead        as the person's own Working threads look (Settings > Sidebar, rubatoWorkingDensity.ts):
//                 a card (its project and status, its title, then its agents or what it last said
//                 and its model's logo in the corner), two lines, or one. A click opens its
//                 conversation; its agents unfold inside it, a line for what the lead last said
//                 first, then its agents by team.
//   an agent      the same line as in a card of the person's own (RubatoThreadAgents.tsx)
// The folds are kept (rubatoSidebarFold.ts).
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { importedWorkSessionId, leadEndStatus } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { workingAgentGroups } from "@t3tools/shared/rubatoWorkingAgents";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ChevronDownIcon, ChevronRightIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { type CompanionLead, type CompanionLeadGroup, threadKeyOfLead } from "../../state/rubatoCompanionLeads";
import { useCompanionIcon } from "../../state/rubatoCompanion";
import { dismissCompanionWorkingLeads, promoteCompanionThread } from "../../state/rubatoSidebarCompanionWork";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { RubatoCompanionFace } from "../chat/RubatoCompanionFace";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { AgentModelMark } from "../rubatoAgentModelMark";
import { RubatoThreadAgentLines, RubatoThreadAgentsSummary, useThreadAgentsOpen } from "./RubatoThreadAgents";
import { companionSvgMarkup } from "./companionSvgIcon";
import { RubatoSegnoIcon } from "./RubatoSegnoIcon";
import { rubatoThreadTimeLabel } from "./RubatoThreadLine";
import { useSidebarFold } from "./rubatoSidebarFold";
import { type WorkingDensity, useCompanionDensity } from "./rubatoWorkingDensity";

/** One group per companion per Mac. */
const groupKey = (group: CompanionLeadGroup) => `${group.companion.environmentId}:${group.companion.id}`;

const isKoreanUi = () => typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("ko");
const l = (ko: string, en: string) => (isKoreanUi() ? ko : en);

function relativeTimeFromMs(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "";
  const label = formatRelativeTimeLabel(new Date(at).toISOString());
  if (label === "just now") return l("방금", "now");
  return label.endsWith(" ago") ? label.slice(0, -4) : label;
}

function sessionIdOfLead(lead: CompanionLead): string {
  return importedWorkSessionId(lead.thread.id) ?? lead.thread.id;
}

type ProjectFor = (thread: EnvironmentThreadShell) => ProjectFaviconProject | null;

export function RubatoCompanionWork(props: {
  groups: readonly CompanionLeadGroup[];
  activeThreadKey: string | null;
  projectFor: ProjectFor;
  onNavigate?: () => void;
}) {
  const density = useCompanionDensity();
  if (props.groups.length === 0) return null;
  return (
    <section
      aria-label="Companion work"
      data-rubato-companion-work=""
      data-density={density}
      className="mx-0.5 mt-1 mb-1 flex flex-col gap-1"
    >
      {props.groups.map((group) => (
        <CompanionGroup
          key={groupKey(group)}
          group={group}
          density={density}
          activeThreadKey={props.activeThreadKey}
          projectFor={props.projectFor}
          {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
        />
      ))}
    </section>
  );
}

/**
 * A companion's mark, for every companion alike: its SVG icon (Settings > Companion > icon, drawn in
 * the text color), else the built-in companion's line drawing, else its picture, else its initial.
 */
function CompanionMark({ companion }: { companion: CompanionLeadGroup["companion"] }) {
  const icon = useCompanionIcon(companion.id);
  const markup = useMemo(() => (icon ? companionSvgMarkup(icon) : null), [icon]);
  if (markup) {
    return (
      <span
        aria-hidden="true"
        data-rubato-companion-svg=""
        className="size-[18px] shrink-0 [&>svg]:size-full"
        dangerouslySetInnerHTML={{ __html: markup }}
      />
    );
  }
  if (icon) return <img src={icon} alt="" draggable={false} className="size-[18px] shrink-0 object-contain" />;
  if (companion.id === "segno") return <RubatoSegnoIcon className="size-[18px] shrink-0" />;
  return <RubatoCompanionFace companion={companion} className="size-[18px] text-[9px]" />;
}

function CompanionGroup(props: {
  group: CompanionLeadGroup;
  density: WorkingDensity;
  activeThreadKey: string | null;
  projectFor: ProjectFor;
  onNavigate?: () => void;
}) {
  const { companion, leads, visibleLeads, overflowIdleLeads, idleCount } = props.group;
  const [open, toggle] = useSidebarFold(`companion:${groupKey(props.group)}`, true);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const idleLeads = useMemo(() => leads.filter((lead) => !lead.active), [leads]);
  const clearAllIdle = (event: MouseEvent) => {
    event.stopPropagation();
    if (idleLeads.length === 0) return;
    void dismissCompanionWorkingLeads(
      companion.environmentId as EnvironmentId,
      idleLeads.map((lead) => ({ sessionId: sessionIdOfLead(lead), activityAt: lead.activityAt })),
    ).catch(() => {});
  };
  const shownLeads = overflowOpen ? leads : visibleLeads;
  return (
    <div data-rubato-companion-group={companion.id}>
      <div className="group/chead flex h-7 w-full min-w-0 items-center rounded-[7px] hover:bg-sidebar-row-hover">
        <button
          type="button"
          data-rubato-companion-header=""
          aria-expanded={open}
          onClick={toggle}
          className="flex h-7 min-w-0 flex-1 items-center gap-2 px-2 text-left text-sidebar-foreground/85 outline-hidden hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CompanionMark companion={companion} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium" translate="no">
            {companion.title}
          </span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{leads.length}</span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")}
          />
        </button>
        {idleCount > 0 ? (
          <button
            type="button"
            data-rubato-companion-clear-all=""
            title={l("완료 항목 모두 치우기", "Clear completed")}
            aria-label={l("완료 항목 모두 치우기", "Clear completed")}
            onClick={clearAllIdle}
            className="mr-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/chead:opacity-100"
          >
            <XIcon aria-hidden className="size-3" />
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="ml-4 flex flex-col gap-px border-l-[0.5px] border-[var(--rb-hairline-strong)] pl-1">
          {shownLeads.map((lead) => (
            <LeadRow
              key={threadKeyOfLead(lead)}
              lead={lead}
              companionId={companion.id}
              density={props.density}
              active={props.activeThreadKey === threadKeyOfLead(lead)}
              project={props.projectFor(lead.thread)}
              {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
            />
          ))}
          {overflowIdleLeads.length > 0 ? (
            <div
              data-rubato-companion-overflow=""
              className="flex h-7 min-w-0 items-center justify-between gap-2 px-2 text-xs text-muted-foreground"
            >
              <button
                type="button"
                onClick={() => setOverflowOpen((prev) => !prev)}
                className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-sidebar-row-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn("size-3 shrink-0 transition-transform", overflowOpen && "rotate-90")}
                />
                <span className="truncate">
                  {overflowOpen
                    ? l("접기", "Show less")
                    : l(`완료 ${overflowIdleLeads.length}건 더 보기`, `${overflowIdleLeads.length} more completed`)}
                </span>
              </button>
              <button
                type="button"
                onClick={clearAllIdle}
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] hover:bg-sidebar-row-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {l("모두 치우기", "Clear all")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// A row acts on its own controls; the rest of it opens the lead's conversation.
const keep = (event: MouseEvent | KeyboardEvent) => event.stopPropagation();

function LeadRow(props: {
  lead: CompanionLead;
  companionId: string;
  density: WorkingDensity;
  active: boolean;
  project: ProjectFaviconProject | null;
  onNavigate?: () => void;
}) {
  const { lead, companionId, density, project } = props;
  const { thread } = lead;
  const router = useRouter();
  const [open] = useThreadAgentsOpen(thread.environmentId, thread.id);
  const hasAgents = lead.agents.length > 0;
  const openThread = () => {
    props.onNavigate?.();
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  };
  const dismissLead = (event?: MouseEvent) => {
    event?.stopPropagation();
    if (lead.active) return;
    void dismissCompanionWorkingLeads(thread.environmentId, [
      { sessionId: sessionIdOfLead(lead), activityAt: lead.activityAt },
    ]).catch(() => {});
  };
  const onContextMenu = (event: MouseEvent) => {
    if (lead.active) return;
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    const sessionId = importedWorkSessionId(thread.id);
    const items = [
      { id: "dismiss", label: l("목록에서 치우기", "Dismiss from list") },
      ...(sessionId ? [{ id: "promote", label: l("일반 스레드로 꺼내기", "Move to ordinary threads") }] : []),
    ];
    void api.contextMenu.show(items, { x: event.clientX, y: event.clientY }).then((picked) => {
      if (picked === "dismiss") dismissLead();
      else if (picked === "promote" && sessionId) {
        void promoteCompanionThread(thread.environmentId, sessionId, companionId).catch(() => {});
      }
    });
  };
  const leadLogo = (
    <AgentModelMark model={thread.modelSelection.model} size="sm" className="opacity-60 [--rb-mark-surface:transparent]" />
  );
  const agents = hasAgents ? (
    <RubatoThreadAgentsSummary
      environmentId={thread.environmentId}
      threadId={thread.id}
      agents={lead.agents}
      slim={density === "slim"}
    />
  ) : null;
  // Without a team, the card's own line says what the lead last said.
  const said = !hasAgents && lead.said ? (
    <span className="min-w-0 truncate text-secondary-label" title={lead.said} translate="no">
      {lead.said}
    </span>
  ) : null;
  const projectIcon = project ? <ProjectFavicon project={project} className="size-4 shrink-0" /> : null;
  const projectName = project ? (
    <span className="min-w-0 shrink truncate text-xs text-secondary-label" translate="no">
      {project.title}
    </span>
  ) : null;
  const endStatus = lead.active ? null : leadEndStatus(thread);
  const timeText = lead.active ? rubatoThreadTimeLabel(thread) : relativeTimeFromMs(lead.activityAt);
  const dismissButton = !lead.active ? (
    <button
      type="button"
      data-rubato-companion-dismiss=""
      title={l("목록에서 치우기", "Dismiss from list")}
      aria-label={l("목록에서 치우기", "Dismiss from list")}
      onClick={dismissLead}
      onKeyDown={keep}
      className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/lead:opacity-100"
    >
      <XIcon aria-hidden className="size-3" />
    </button>
  ) : null;
  const status = lead.active ? (
    <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-info tabular-nums">
      <LoaderCircleIcon aria-hidden className="size-3.5" />
      <span>Working</span>
      <span className="font-normal">{timeText}</span>
    </span>
  ) : (
    <span className="flex shrink-0 items-center gap-1 text-xs tabular-nums">
      <span className={endStatus === "failed" ? "font-medium text-error" : "text-secondary-label"}>
        {endStatus === "failed"
          ? l("실패", "Failed")
          : endStatus === "stopped"
            ? l("중단", "Stopped")
            : l("완료", "Done")}
      </span>
      {timeText ? <span className="text-secondary-label">{timeText}</span> : null}
      {dismissButton}
    </span>
  );
  const time = (
    <span className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-secondary-label">
      <span>{timeText}</span>
      {dismissButton}
    </span>
  );
  const title = (
    <span className="min-w-0 flex-1 truncate text-sm" title={thread.title}>
      {thread.title}
    </span>
  );
  return (
    <div
      role="button"
      tabIndex={0}
      data-rubato-companion-lead={threadKeyOfLead(lead)}
      data-idle={lead.active ? undefined : ""}
      data-open={open && hasAgents ? "" : undefined}
      aria-current={props.active ? "page" : undefined}
      onClick={openThread}
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openThread();
        }
      }}
      className={cn(
        // Contained inline, so a long title or line truncates instead of widening the sidebar.
        "group/lead relative w-full min-w-0 cursor-pointer rounded-md text-left text-sidebar-foreground outline-none select-none [contain:inline-size] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.active ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
        density === "slim" ? "px-2.5" : "px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)",
      )}
    >
      {density === "card" ? (
        <>
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            {projectIcon}
            {projectName}
            <span className="flex-1" />
            {status}
          </div>
          <div className="mt-1 flex h-5 min-w-0 items-center">{title}</div>
          {/* As tall as a thread card's bottom line, so every folded card in Working is one height. */}
          <div className="mt-0.5 flex h-4 min-w-0 items-center gap-1.5 text-xs">
            {agents ?? said}
            <span className="flex-1" />
            {leadLogo}
          </div>
        </>
      ) : density === "mid" ? (
        <>
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            {title}
            {status}
          </div>
          <div className="mt-0.5 flex h-5 min-w-0 items-center gap-1.5 text-xs">
            {projectIcon}
            {projectName}
            {agents ?? said}
            <span className="flex-1" />
            {leadLogo}
          </div>
        </>
      ) : (
        <div className="flex h-9 min-w-0 items-center gap-2.5">
          {project ? <span className="flex shrink-0 opacity-40 grayscale">{projectIcon}</span> : null}
          {title}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {agents}
            {leadLogo}
          </span>
          {time}
        </div>
      )}
      {open && hasAgents ? (
        <div onClick={keep} onKeyDown={keep} onPointerDown={keep} className={density === "slim" ? "pb-1.5 pl-6.5" : undefined}>
          <RubatoThreadAgentLines
            environmentId={thread.environmentId}
            threadId={thread.id}
            agents={lead.agents}
            firstHeading={workingAgentGroups(lead.agents).length > 1}
            leading={
              lead.said ? (
                <button
                  type="button"
                  data-rubato-companion-lead-said=""
                  onClick={(event) => {
                    keep(event);
                    openThread();
                  }}
                  className="flex h-5 w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <AgentModelMark
                    model={thread.modelSelection.model}
                    state="working"
                    size="sm"
                    className="[--rb-mark-surface:transparent]"
                  />
                  <span className="shrink-0 text-foreground/85">Lead</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground" translate="no">
                    {lead.said}
                  </span>
                  <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                </button>
              ) : null
            }
          />
        </div>
      ) : null}
    </div>
  );
}
