// The Working block, docked at the bottom of the sidebar while it has work (sidebar-blocks-edits.mjs).
//
// T3's shelves sit at the bottom only while the thread list leaves free space above them: a long
// list pushes Working below the fold, so what is running right now needs a scroll to see. The
// block's rows are wrapped here and the wrapper sticks to the bottom of the scrolling list. Scrolled
// down to its own place it sits there as before; the rows above it pass behind the opaque dock
// without needing JS clip-path synchronization. A tall block keeps to part of the sidebar and
// scrolls inside.
import type { ReactNode } from "react";

import type { SidebarListItem } from "../Sidebar.logic";
import { blockAfterSidebarItem, type RubatoSidebarBlock } from "./rubatoSidebarBlocks";
import { cn } from "../../lib/utils";

export function RubatoWorkingDock(props: {
  readonly before: ReactNode[];
  readonly spacer: boolean;
  readonly children: readonly ReactNode[];
}) {
  const hasDocked = props.children.length > 0;
  return (
    <>
      {props.before.length > 0 && (
        <li
          role="presentation"
          className={cn("flex shrink-0 flex-col", hasDocked && "grow")}
        >
          <ul data-rubato-row-list="" role="presentation" className={cn("flex flex-col gap-px", hasDocked && "grow")}>
            {props.before}
          </ul>
        </li>
      )}
      {hasDocked && (
        <li
          data-rubato-working-dock
          role="presentation"
          className={cn("sticky bottom-0 z-[2] list-none bg-sidebar", props.spacer && "mt-auto")}
        >
          {/* The bottom padding clears the list's scroll fade, so the last row is not faded under it. */}
          <ul data-rubato-row-list="" role="presentation" className="flex max-h-[45vh] flex-col gap-px overflow-y-auto overscroll-contain pb-3">
            {props.children}
          </ul>
        </li>
      )}
    </>
  );
}

// One list item may emit zero, one or several React nodes. Track boundaries at
// the time each item is rendered, not by indexing the finished React array.
export function createWorkingDock(order: readonly RubatoSidebarBlock[]) {
  const working = order.indexOf("working");
  let block: RubatoSidebarBlock | null = null;
  let start: number | undefined;
  let end: number | undefined;
  let after: number | undefined;
  return {
    visit(item: SidebarListItem, index: number) {
      block = blockAfterSidebarItem(block, item);
      if (block === "working") {
        start ??= index;
      } else {
        if (start !== undefined) end ??= index;
        if (block !== null && working >= 0 && order.indexOf(block) > working) after ??= index;
      }
    },
    render(items: ReactNode[], spacer: boolean) {
      // Keep the same wrapper around preceding rows when Working empties (#80).
      const from = start ?? after ?? items.length;
      const to = start === undefined ? from : end ?? items.length;
      return [
        <RubatoWorkingDock key="rubato-working-dock" before={items.slice(0, from)} spacer={spacer}>
          {items.slice(from, to)}
        </RubatoWorkingDock>,
        ...items.slice(to),
      ];
    },
  };
}
