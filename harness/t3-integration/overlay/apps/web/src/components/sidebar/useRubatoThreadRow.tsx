import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useState, type ReactNode } from "react";
import {
  RubatoThreadAgentLines,
  RubatoThreadAgentsSummary,
  useThreadAgentsOpen,
  useThreadWorkingAgents,
} from "./RubatoThreadAgents";

// Both row layouts share the same action state. Do not reopen a stale menu
// if permissions or preview mode temporarily remove the group button.
export function useRubatoThreadRow(
  thread: EnvironmentThreadShell,
  options: {
    working: boolean;
    canGroup: boolean;
    snoozeMenuOpen: boolean;
  },
) {
  const [open, setOpen] = useState(false);
  if (open && !options.canGroup) setOpen(false);
  const { environmentId, id: threadId } = thread;
  const agents = useThreadWorkingAgents(environmentId, threadId, options.working);
  const [expanded] = useThreadAgentsOpen(environmentId, threadId);
  const unfolded = agents.length > 0 && expanded;
  const props = { environmentId, threadId, agents };
  return {
    groupMenu: { thread, open: open && options.canGroup, onOpenChange: setOpen },
    anyRowMenuOpen: options.snoozeMenuOpen || (open && options.canGroup),
    unfolded,
    summary: agents.length ? <RubatoThreadAgentsSummary {...props} /> : null,
    slimStatus: (icon: ReactNode) =>
      options.working ? (
        <span className="ml-auto flex min-w-0 items-center gap-2">
          {agents.length ? <RubatoThreadAgentsSummary {...props} slim /> : null}
          {icon}
        </span>
      ) : null,
    lines: (compact = false) =>
      unfolded ? (
        <RubatoThreadAgentLines
          {...props}
          {...(compact
            ? { firstHeading: true, className: "mx-(--sidebar-row-content-inset) mb-1 ml-9" }
            : {})}
        />
      ) : null,
  };
}
