import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { THREAD_LIST_SETTLED_PAGE_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type { ThreadGroup } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import type { ComponentProps, RefObject } from "react";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useCompanionLeadGroups } from "../../state/rubatoCompanionLeads";
import { RubatoCompanionWork } from "./RubatoCompanionWork";
import { RubatoRecentBox } from "./RubatoRecentBox";
import { RubatoScopeLabel } from "./RubatoScopeLabel";
import { useRubatoSidebarBlocks } from "./RubatoSidebarBlockDrag";
import { createWorkingDock } from "./RubatoWorkingDock";
import { SortableSidebarMarker } from "./SidebarListMarkers";
import { buildSidebarBlockItems } from "./rubatoSidebarBlocks";
import { RubatoGroupScopeLabel } from "./rubatoThreadGroupScope";
import { useWorkingDensity } from "./rubatoWorkingDensity";

interface SettledPage {
  olderSettledShelf: { loading: boolean; retry: () => void };
  olderSettledFailed: boolean;
  hiddenSettledCount: number;
  showMoreSettled: () => void;
  className: string;
}

function SettledMore({
  olderSettledShelf,
  olderSettledFailed,
  hiddenSettledCount,
  showMoreSettled,
  className,
}: SettledPage) {
  const gt = useGT();
  const count = Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT);
  return (
    <button
      type="button"
      data-sidebar-row="settled:more"
      data-sidebar-parent="shelf:settled"
      aria-disabled={olderSettledShelf.loading}
      onClick={() => {
        if (olderSettledShelf.loading) return;
        olderSettledShelf.retry();
        // A failed page was already counted when it was first requested.
        if (!olderSettledFailed) showMoreSettled();
      }}
      className={className}
    >
      <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
      {olderSettledShelf.loading
        ? gt`Loading`
        : olderSettledFailed
          ? gt`Could not load older threads. Retry`
          : gt`${plural(
              { count },
              {
                one: part`Show ${{ count }} more`,
                other: part`Show ${{ count }} more`,
              },
            )}`}
    </button>
  );
}

type Rows = Parameters<typeof buildSidebarBlockItems>[0];
type SectionMarker =
  | "rubato-recent"
  | "rubato-title"
  | "rubato-companion-work"
  | "rubato-settled-more";

// Build the marker list and its contents from the same state, including the
// scoped empty list (where there is no SortableContext to host the markers).
export function useRubatoSidebarSections(input: {
  threadListRef: RefObject<HTMLElement | null>;
  recentThreads: readonly EnvironmentThreadShell[];
  project: SidebarProjectSnapshot | null;
  group: ThreadGroup | null;
  groupCount: number;
  navigation: Omit<ComponentProps<typeof RubatoRecentBox>, "threads">;
  workingShelfEnabled: boolean;
  workingShelfExpanded: boolean;
  settled: SettledPage;
}) {
  const blocks = useRubatoSidebarBlocks(input.threadListRef);
  const density = useWorkingDensity();
  const leads = useCompanionLeadGroups();
  const leadCount = input.workingShelfEnabled
    ? leads.reduce((sum, group) => sum + group.leads.length, 0)
    : 0;
  const title = input.project ? (
    <RubatoScopeLabel group={input.project} />
  ) : input.group ? (
    <RubatoGroupScopeLabel group={input.group} count={input.groupCount} />
  ) : null;
  const recent =
    input.recentThreads.length > 0 ? (
      <RubatoRecentBox threads={input.recentThreads} {...input.navigation} />
    ) : null;
  const contents = {
    "rubato-recent": recent,
    "rubato-title": title,
    "rubato-companion-work": <RubatoCompanionWork groups={leads} {...input.navigation} />,
    "rubato-settled-more": <SettledMore {...input.settled} />,
  };
  return {
    ...blocks,
    density,
    leadCount,
    empty: (
      <>
        {recent}
        {title}
      </>
    ),
    createDock: () => createWorkingDock(blocks.order),
    buildItems: (
      rows: Pick<Rows, "pinned" | "active" | "working" | "snoozed" | "settled" | "settledMore">,
    ) =>
      buildSidebarBlockItems({
        ...rows,
        order: blocks.order,
        recent: recent !== null,
        title: title !== null,
        companions: !leadCount ? null : input.workingShelfExpanded ? "shown" : "folded",
      }),
    marker: (marker: SectionMarker, spacer: boolean) => (
      <SortableSidebarMarker
        key={marker}
        marker={marker}
        data-testid={`sidebar-${marker}`}
        className={spacer ? "mt-auto" : ""}
      >
        {contents[marker]}
      </SortableSidebarMarker>
    ),
  };
}
