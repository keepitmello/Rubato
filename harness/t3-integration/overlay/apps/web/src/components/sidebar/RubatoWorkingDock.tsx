// The Working block, docked at the bottom of the sidebar while it has work (sidebar-blocks-edits.mjs).
//
// T3's shelves sit at the bottom only while the thread list leaves free space above them: a long
// list pushes Working below the fold, so what is running right now needs a scroll to see. The
// block's rows are wrapped here and the wrapper sticks to the bottom of the scrolling list. Scrolled
// down to its own place it sits there as before; the rows above it pass under it. A tall block keeps
// to part of the sidebar and scrolls inside.
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

export function RubatoWorkingDock(props: { readonly spacer: boolean; readonly children: ReactNode }) {
  return (
    <li
      data-rubato-working-dock
      role="presentation"
      className={cn("sticky bottom-0 z-[2] list-none bg-sidebar", props.spacer && "mt-auto")}
    >
      {/* The bottom padding clears the list's scroll fade, so the last row is not faded under it. */}
      <ul role="presentation" className="flex max-h-[45vh] flex-col gap-px overflow-y-auto overscroll-contain pb-3">
        {props.children}
      </ul>
    </li>
  );
}
