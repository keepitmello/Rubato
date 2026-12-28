// The rail left of the thread list holds app controls only: home, one Projects
// button, Segno while the companion is on, and below a hairline the pages (scheduled tasks, memory, pull
// requests, usage, stats, settings), which replace the sidebar's footer row. Projects
// are never bare icons here; the Projects button opens a window that lists them
// by name and edits the shared list (RubatoProjectPicker.tsx). Choosing a
// project narrows the thread list and leaves the main area alone; a page
// opens in the main area and leaves the list alone. AppSidebarLayout renders
// the rail beside the new sidebar only; the legacy tree keeps its layout.
import {
  BrainIcon,
  CalendarClockIcon,
  ActivityIcon,
  ChartNoAxesColumnIcon,
  FoldersIcon,
  HouseIcon,
  PlugIcon,
  SettingsIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";

import { openCommandPalette } from "../../commandPaletteBus";
import { cn } from "../../lib/utils";
import { usePullRequestsSupported } from "../../state/environments";
import { acceptCompanionStatus, rubatoCompanion, selectCompanion, waitForCompanionRoom, useRubatoCompanion, useReadyEnvironmentId } from "../../state/rubatoCompanion";
import { selectExternalCompanion, useRubatoExternalCompanions } from "../../state/rubatoExternalCompanion";
import { useRubatoOnboarding, useRubatoOnboardingDismissed } from "../../state/rubatoOnboarding";
import { useDesktopFocusSync } from "../../state/rubatoPush";
import { rubatoSchedule } from "../../state/rubatoSchedule";
import { useStatsWarmup } from "../../state/rubatoStats";
import { useUiStateStore } from "../../uiStateStore";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { openThreadGroupDialog } from "../ThreadGroupDialog";
import { RubatoProjectPicker } from "./RubatoProjectPicker";
import {
  setRubatoGroupScope,
  useRubatoGroupScope,
  useRubatoThreadGroups,
  type RubatoThreadGroupItem,
} from "./rubatoThreadGroupScope";
import { useRubatoRemoveProject } from "./rubatoRemoveProject";
import { useOpenRubatoProjectList } from "../settings/RubatoProjectListSettings";
import { useSkillProposalSummary } from "../settings/RubatoSkillProposals";
import { companionRailAction } from "./rubatoCompanionRailAction";
import { useOpenListAfterSegno } from "../chat/RubatoSegnoSpace";
import { RubatoCompanionRailIcon } from "./RubatoSegnoIcon";
import { useRubatoProjectList } from "./rubatoProjectList";
import {
  RUBATO_SIGNAL_DOT,
  RUBATO_SIGNAL_LABEL,
  hasCompanionUnread,
  projectsRailSignal,
  type RubatoSignal,
} from "./rubatoProjectRail.logic";

export const RUBATO_RAIL_WIDTH = "52px";

/**
 * The sidebar and the main area now start one rail to the right, so the titlebar
 * inset that clears the window controls shrinks by the rail's width (never below
 * the plain gutter). AppSidebarLayout sets --sidebar-offset-left from md up, where
 * the rail shows; below that the offset falls back to 0 and nothing moves.
 */
export const RUBATO_RAIL_TITLEBAR_STYLE = {
  "--workspace-titlebar-content-left":
    "max(calc(var(--workspace-controls-left) + var(--workspace-titlebar-control-size) + var(--workspace-titlebar-control-gap) - var(--sidebar-offset-left, 0px)), 0.75rem)",
} as const;

function SignalDot({ signal, className }: { signal: RubatoSignal | null; className?: string }) {
  if (signal === null) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute size-2 rounded-full ring-2 ring-sidebar",
        RUBATO_SIGNAL_DOT[signal],
        className,
      )}
    />
  );
}

// Hover and the current page are a tint of the rail's own text color, so they
// read the same over an opaque sidebar and over the see-through material.
const RAIL_BUTTON_CLASS = cn(
  "group/rail relative flex size-9 shrink-0 items-center justify-center rounded-lg text-sidebar-muted-foreground outline-hidden transition-[background-color,color,scale] duration-150",
  "hover:bg-sidebar-foreground/12 hover:text-sidebar-foreground active:scale-94 focus-visible:ring-2 focus-visible:ring-ring",
  "[&_svg:not([class*='size-'])]:size-[18px]",
);
const RAIL_ACTIVE_CLASS =
  "bg-sidebar-foreground/16 text-sidebar-foreground hover:bg-sidebar-foreground/16 before:absolute before:top-2 before:bottom-2 before:-left-[8px] before:w-[3px] before:rounded-r-full before:bg-sidebar-foreground";

function RailButton(props: {
  label: string;
  active?: boolean;
  signal?: RubatoSignal | null;
  unread?: boolean;
  badgeCount?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  const tooltip = props.signal
    ? `${props.label} · ${RUBATO_SIGNAL_LABEL[props.signal]}`
    : props.unread
      ? `${props.label} · New message`
      : props.label;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={tooltip}
            aria-current={props.active ? "true" : undefined}
            data-rubato-rail-item=""
            onClick={props.onClick}
            className={cn(
              RAIL_BUTTON_CLASS,
              props.active && RAIL_ACTIVE_CLASS,
              !props.active && props.unread && "text-sidebar-foreground/90",
            )}
          >
            {props.children}
            {props.badgeCount && props.badgeCount > 0 ? (
              <span
                aria-hidden="true"
                data-rubato-rail-badge=""
                className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground shadow-xs"
              >
                {props.badgeCount > 9 ? "9+" : props.badgeCount}
              </span>
            ) : props.signal ? (
              <SignalDot signal={props.signal} className="top-1 right-1" />
            ) : props.unread ? (
              <span
                aria-hidden="true"
                data-rubato-unread-dot=""
                className="pointer-events-none absolute top-1/2 -left-[8px] h-2.5 w-[3px] -translate-y-1/2 rounded-r-full bg-primary"
              />
            ) : null}
          </button>
        }
      />
      <TooltipPopup side="right">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

function RailSeparator() {
  return <div aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-sidebar-border" />;
}

// A cheap revision poll; the task list is fetched only when it changes.
const SCHEDULE_POLL_MS = 30_000;

function useScheduleSignal(): RubatoSignal | null {
  const [signal, setSignal] = useState<RubatoSignal | null>(null);
  useEffect(() => {
    let cancelled = false;
    let lastRevision: number | null = null;
    const check = async () => {
      try {
        const { revision } = await rubatoSchedule.revision(null);
        if (cancelled || revision === lastRevision) return;
        lastRevision = revision;
        const list = await rubatoSchedule.list(null);
        if (cancelled) return;
        // Only a failure asks for the user; a run in progress needs nothing.
        const failed = list.tasks.some((task) => task.enabled && task.lastRun?.status === "failed");
        setSignal(failed ? "failed" : null);
      } catch {
        // No scheduler on this server: the icon simply carries no dot.
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), SCHEDULE_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return signal;
}

/** ⌘G (Ctrl+G off the Mac) toggles the project window from anywhere in the app. */
function isProjectWindowShortcut(event: KeyboardEvent): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "g" &&
    !(event.target instanceof HTMLElement && event.target.closest("[data-keybinding-capture]"))
  );
}

export function RubatoProjectRail() {
  useStatsWarmup();
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { open, setOpen, isMobile } = useSidebar();
  // T3 scopes the list to any set of projects; the rail picks one, or all.
  const scopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const scopeKey = scopeKeys.length === 1 ? (scopeKeys[0] ?? null) : null;
  const scopedToProjects = scopeKeys.length > 0;
  const setScopeKey = (key: string | null) => setScopeKeys(key === null ? [] : [key]);
  const pullRequestsSupported = usePullRequestsSupported();
  const scheduleSignal = useScheduleSignal();
  const { threads, list, signals, lastActivity, remove, add, move } = useRubatoProjectList();
  const localLastVisitedAt = useUiStateStore((store) => store.threadLastVisitedAtById);
  const [pickerOpen, setPickerOpen] = useState(false);
  const removeProject = useRubatoRemoveProject();
  const openProjectList = useOpenRubatoProjectList();
  const companion = useRubatoCompanion();
  const externalCompanions = useRubatoExternalCompanions();
  const environmentId = useReadyEnvironmentId();
  useDesktopFocusSync(environmentId, !isMobile);
  const { status: onboardingStatus } = useRubatoOnboarding(environmentId);
  const onboardingDismissed = useRubatoOnboardingDismissed();
  const onboardingPending = !onboardingDismissed && onboardingStatus !== null && !onboardingStatus.allDone;
  const skillSummary = useSkillProposalSummary(environmentId);
  const pendingSkills = skillSummary?.pendingCount ?? 0;
  // T3 thread groups sit above the projects in the same window (rubatoThreadGroupScope.tsx).
  const threadGroups = useRubatoThreadGroups();
  const groupScopeId = useRubatoGroupScope();

  useEffect(() => {
    if (isMobile) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isProjectWindowShortcut(event)) return;
      event.preventDefault();
      setPickerOpen((value) => !value);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isMobile]);

  const scopedGroup =
    scopeKey === null
      ? null
      : ([...list.listed, ...list.quiet].find((group) => group.projectKey === scopeKey) ?? null);
  const projectsSignal = projectsRailSignal(signals);
  const scopedThreadGroup =
    !scopedToProjects && groupScopeId !== null ? (threadGroups.byId.get(groupScopeId) ?? null) : null;
  const projectsLabel = scopedGroup
    ? `Projects: ${scopedGroup.displayName} (⌘G)`
    : scopedThreadGroup
      ? `Group: ${scopedThreadGroup.group.name} (⌘G)`
      : "Projects (⌘G)";
  const onPage = (prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
  // The router's pathname is percent-encoded, and Segno's thread id (an inventory import) has ':'.
  const onSegno = companion.companions.some(item => item.threadId !== null &&
    (pathname.endsWith(`/${encodeURIComponent(item.threadId)}`) || pathname.endsWith(`/${item.threadId}`)));
  // A project's thread list belongs to the ordinary routes, so a choice made in Segno's space
  // leaves it for home (user 412eb407), as the rail's other buttons do.
  const openListAfterSegno = useOpenListAfterSegno(onSegno);
  const choose = (key: string | null) => {
    setRubatoGroupScope(null);
    setScopeKey(key);
    setPickerOpen(false);
    if (onSegno) {
      if (key !== null) openListAfterSegno();
      void navigate({ to: "/" });
      return;
    }
    if (key !== null && !open) void setOpen(true);
  };
  // Single-entry focus on one T3 thread group: replaces any project scope and closes the picker.
  const chooseThreadGroup = (groupId: string) => {
    setScopeKey(null);
    setRubatoGroupScope(groupId);
    setPickerOpen(false);
    if (onSegno) {
      openListAfterSegno();
      void navigate({ to: "/" });
      return;
    }
    if (!open) void setOpen(true);
  };
  const editThreadGroup = (item: RubatoThreadGroupItem, kind: "rename" | "dissolve") => {
    setPickerOpen(false);
    openThreadGroupDialog({ kind, group: item.group, threads: item.members });
  };
  const onRailPage =
    onSegno ||
    ["/scheduled", "/memory", "/pull-requests", "/usage", "/stats", "/settings"].some(onPage);

  // Phones get the sidebar as a sheet with its own footer; the rail is a desktop column.
  if (isMobile) return null;

  return (
    <nav
      aria-label="App"
      data-rubato-rail=""
      className={cn(
        "relative z-20 flex h-svh w-[52px] shrink-0 flex-col items-center bg-sidebar surface-grain text-sidebar-foreground",
        "pt-[var(--workspace-topbar-height)]",
        // The hairline starts under the titlebar row, so the window controls
        // sit on one unbroken surface across the rail and the sidebar header.
        "after:pointer-events-none after:absolute after:top-[var(--workspace-topbar-height)] after:right-0 after:bottom-0 after:w-px after:bg-sidebar-border",
      )}
    >
      <div className="flex min-h-11 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-2 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <RailButton
          label="All projects"
          active={!scopedToProjects && scopedThreadGroup === null && !onRailPage}
          onClick={() => {
            setRubatoGroupScope(null);
            setScopeKey(null);
            void navigate({ to: "/" });
          }}
        >
          <HouseIcon />
        </RailButton>
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      aria-label={projectsLabel}
                      data-rubato-rail-item=""
                      data-rubato-projects-button=""
                      className={cn(RAIL_BUTTON_CLASS, (pickerOpen || scopedGroup || scopedThreadGroup) && RAIL_ACTIVE_CLASS)}
                    >
                      {/* Always the folder: the list's title names the chosen project. */}
                      <FoldersIcon />
                      <SignalDot signal={projectsSignal} className="top-1 right-1" />
                    </button>
                  }
                />
              }
            />
            <TooltipPopup side="right">{projectsLabel}</TooltipPopup>
          </Tooltip>
          <PopoverPopup
            side="right"
            align="start"
            sideOffset={10}
            padding="none"
            data-rubato-project-window=""
          >
            <RubatoProjectPicker
              list={list}
              signals={signals}
              lastActivity={lastActivity}
              scopeKey={scopeKey}
              onChoose={choose}
              onRemove={remove}
              onAdd={add}
              onMove={move}
              onAddProject={() => {
                setPickerOpen(false);
                openCommandPalette({ open: "add-project" });
              }}
              onEditProjects={() => {
                setPickerOpen(false);
                void openProjectList();
              }}
              onProjectSettings={(group) => {
                setPickerOpen(false);
                void navigate({ to: "/projects/$projectKey", params: { projectKey: group.projectKey } });
              }}
              onRemoveProject={(group) => void removeProject(group)}
              threadGroups={threadGroups.groups}
              threadGroupsEnabled={threadGroups.anyEnabled}
              groupScopeId={scopedThreadGroup?.group.id ?? null}
              onChooseGroup={chooseThreadGroup}
              onEditGroup={editThreadGroup}
            />
          </PopoverPopup>
        </Popover>
        {companion.companions.map(item => {
          const active = item.threadId !== null && (pathname.endsWith(`/${encodeURIComponent(item.threadId)}`) || pathname.endsWith(`/${item.threadId}`));
          const unread = !active && hasCompanionUnread(item, threads, localLastVisitedAt);
          return (
          <RailButton
            key={item.id}
            label={!item.settings.enabled ? `${item.title} (off) · Click to enable` : item.threadId === null ? `${item.title} (starting)` : item.title}
            active={active}
            unread={unread}
            onClick={() => {
              selectExternalCompanion(null);
              selectCompanion(item.id);
              const action = companionRailAction(item, environmentId);
              if (action.kind === "enable") {
                void rubatoCompanion.saveSettings(action.environmentId, { enabled: true })
                  .then(acceptCompanionStatus).catch(() => void navigate({ to: "/settings/companion" }));
                return;
              }
              if (action.kind === "wait") {
                const location = router.state.location;
                void waitForCompanionRoom(action.environmentId, action.companionId).catch(() => null).then(threadId => {
                  if (router.state.location !== location) return;
                  if (threadId) void navigate({ to: "/$environmentId/$threadId", params: { environmentId: action.environmentId, threadId } });
                  else void navigate({ to: "/settings/companion" });
                });
                return;
              }
              if (action.kind === "settings") {
                void navigate({ to: "/settings/companion" });
                return;
              }
              void navigate({
                to: "/$environmentId/$threadId",
                params: { environmentId: action.environmentId, threadId: action.threadId },
              });
            }}
          >
            <span className={item.settings.enabled ? "" : "opacity-40"}>
              <RubatoCompanionRailIcon companion={item} />
            </span>
          </RailButton>
          );
        })}
        {externalCompanions.companions.map((item) => {
          const active =
            onPage("/settings/companion") && externalCompanions.selectedId === item.id;
          return (
            <RailButton
              key={item.id}
              label={item.enabled ? `${item.title} · External` : `${item.title} · External (off)`}
              active={active}
              onClick={() => {
                selectExternalCompanion(item.id);
                void navigate({ to: "/settings/companion" });
              }}
            >
              <span className={item.enabled ? "" : "opacity-40"}>
                <PlugIcon />
              </span>
            </RailButton>
          );
        })}
      </div>
      <div data-rubato-rail-actions="" className="flex min-h-0 flex-col items-center gap-1 px-2 pt-2 pb-3">
        <RailSeparator />
        <RailButton
          label="Scheduled tasks"
          active={onPage("/scheduled")}
          signal={scheduleSignal}
          onClick={() => void navigate({ to: "/scheduled" })}
        >
          <CalendarClockIcon />
        </RailButton>
        <RailButton
          label={pendingSkills > 0 ? `Memory · ${pendingSkills} improvement proposal${pendingSkills === 1 ? "" : "s"}` : "Memory"}
          active={onPage("/memory")}
          badgeCount={pendingSkills}
          onClick={() => void navigate({ to: "/memory" })}
        >
          <BrainIcon />
        </RailButton>
        {pullRequestsSupported ? (
          <RailButton
            label="Pull requests"
            active={onPage("/pull-requests")}
            onClick={() =>
              void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() })
            }
          >
            <PullRequestGlyph.pullRequest />
          </RailButton>
        ) : null}
        <RailButton label="Usage" active={onPage("/usage")} onClick={() => void navigate({ to: "/usage" })}>
          <ChartNoAxesColumnIcon />
        </RailButton>
        <RailButton label="Stats" active={onPage("/stats")} onClick={() => void navigate({ to: "/stats" })}>
          <ActivityIcon />
        </RailButton>
        <RailButton
          label={
            onboardingPending
              ? `Settings · Getting started (${onboardingStatus.completedCount}/${onboardingStatus.totalCount})`
              : "Settings"
          }
          active={onPage("/settings")}
          signal={onboardingPending ? "attention" : null}
          onClick={() => void navigate({ to: "/settings" })}
        >
          <SettingsIcon className={onboardingPending ? "text-primary" : undefined} />
        </RailButton>
      </div>
    </nav>
  );
}
