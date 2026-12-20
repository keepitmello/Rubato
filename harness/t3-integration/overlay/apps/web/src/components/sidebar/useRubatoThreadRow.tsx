import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { type ReactNode } from "react";
import {
  AgentMarks,
  RubatoThreadAgentLines,
  RubatoThreadAgentsSummary,
  useThreadAgentsOpen,
  useThreadWorkingAgents,
} from "./RubatoThreadAgents";

export function useRubatoThreadRow(thread: EnvironmentThreadShell, working: boolean) {
  const { environmentId, id: threadId } = thread;
  const agents = useThreadWorkingAgents(environmentId, threadId);
  const [expanded] = useThreadAgentsOpen(environmentId, threadId);
  const unfolded = working && agents.length > 0 && expanded;
  const props = { environmentId, threadId, agents };
  return {
    unfolded,
    agentCount: agents.length || (thread.runningSubagentCount ?? 0),
    marks: agents.length ? <AgentMarks agents={agents} /> : null,
    summary: working && agents.length ? <RubatoThreadAgentsSummary {...props} /> : null,
    slimStatus: (icon: ReactNode) =>
      working ? (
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
