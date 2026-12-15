/**
 * A child agent's conversation drawn by the lead's own timeline (MessagesTimeline). The rows
 * come from packages/shared rubatoAgentTranscript.ts, which the phone's agent screen reads too.
 */
import type { RunId } from "@t3tools/contracts";
import { agentTurnItems, type AgentLaunch, type AgentTranscriptItem } from "@t3tools/shared/rubatoAgentTranscript";

import { deriveTimelineEntriesFromVisibleTurnItems } from "../session-logic";
import type { TimelineEntry } from "../session-logic";
import type { TimelineLatestRun } from "./chat/MessagesTimeline.logic";

export interface AgentTimeline {
  readonly launches: ReadonlyMap<string, AgentLaunch>;
  readonly entries: TimelineEntry[];
  readonly latestRun: TimelineLatestRun | null;
  readonly runningRunId: RunId | null;
  readonly activeTurnStartedAt: string | null;
}

export function agentTimeline(
  items: ReadonlyArray<AgentTranscriptItem>,
  { taskId, live }: { taskId: string; live: boolean },
): AgentTimeline {
  const { visibleTurnItems, runs, launches } = agentTurnItems(items, { taskId });
  const entries = deriveTimelineEntriesFromVisibleTurnItems({ visibleTurnItems, optimisticMessages: [] });
  const last = runs.at(-1);
  if (!last) return { launches, entries, latestRun: null, runningRunId: null, activeTurnStartedAt: null };
  return {
    launches,
    entries,
    latestRun: {
      runId: last.id,
      status: live ? "running" : "completed",
      startedAt: last.startedAt,
      completedAt: live ? null : last.lastAt,
    },
    runningRunId: live ? last.id : null,
    activeTurnStartedAt: live ? last.startedAt : null,
  };
}
