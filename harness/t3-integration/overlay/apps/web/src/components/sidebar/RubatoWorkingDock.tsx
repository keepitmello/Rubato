// The Working block, docked at the bottom of the sidebar while it has work (sidebar-blocks-edits.mjs).
//
// T3's shelves sit at the bottom only while the thread list leaves free space above them: a long
// list pushes Working below the fold, so what is running right now needs a scroll to see. The
// block's rows are wrapped here and the wrapper sticks to the bottom of the scrolling list. Scrolled
// down to its own place it sits there as before; the rows above it pass under it. A tall block keeps
// to part of the sidebar and scrolls inside.
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "../../lib/utils";

export function RubatoWorkingDock(props: {
  readonly before: ReactNode[];
  readonly spacer: boolean;
  readonly children: readonly ReactNode[];
}) {
  const hasDocked = props.children.length > 0;
  const above = useRef<HTMLLIElement>(null);
  const dock = useRef<HTMLLIElement>(null);
  // Clip only the rows sliding behind Working, leaving the window material visible.
  useLayoutEffect(() => {
    const rows = above.current;
    if (!rows) return;
    const block = dock.current;
    if (!hasDocked || !block) {
      rows.style.clipPath = "";
      return;
    }
    const viewport = block.closest("[data-slot=scroll-area-viewport]");
    if (!viewport) return;
    const sync = () => {
      const overlap = rows.getBoundingClientRect().bottom - block.getBoundingClientRect().top;
      rows.style.clipPath = overlap > 0 ? `inset(0 -100% ${overlap}px)` : "";
    };
    const observer = new ResizeObserver(sync);
    for (const element of [rows, block, viewport]) observer.observe(element);
    viewport.addEventListener("scroll", sync);
    sync();
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", sync);
      rows.style.clipPath = "";
    };
  }, [hasDocked, props.before.length]);
  return (
    <>
      {props.before.length > 0 && (
        <li
          ref={above}
          role="presentation"
          className={cn("flex shrink-0 flex-col", hasDocked && "grow")}
        >
          <ul role="presentation" className={cn("flex flex-col gap-px", hasDocked && "grow")}>
            {props.before}
          </ul>
        </li>
      )}
      {hasDocked && (
        <li
          ref={dock}
          data-rubato-working-dock
          role="presentation"
          className={cn("sticky bottom-0 z-[2] list-none", props.spacer && "mt-auto")}
        >
          {/* The bottom padding clears the list's scroll fade, so the last row is not faded under it. */}
          <ul role="presentation" className="flex max-h-[45vh] flex-col gap-px overflow-y-auto overscroll-contain pb-3">
            {props.children}
          </ul>
        </li>
      )}
    </>
  );
}
