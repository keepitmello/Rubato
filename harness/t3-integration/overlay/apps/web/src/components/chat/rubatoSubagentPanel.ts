/**
 * A Rubato agent's card in the conversation opens the agent's whole conversation in this thread's
 * Agents panel (RubatoAgentSession.tsx), as its spawn row and the sidebar's agent lines do, not the
 * child thread T3 projects for it. That thread holds only what the engine pushed into it: an AGY
 * child's shows its brief and "Thinking". Other providers' subagents open their thread as T3 does.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "../../rightPanelStore";
import { setOpenedInPanel } from "../../rubatoPanelViews";

/**
 * The provider-pi adapter names a Rubato agent's child thread after `rubato:subagent:<task id>`
 * (rubatoExtensions.ts); T3 derives the thread id from that name, URI-encoded, at its end.
 */
const RUBATO_CHILD_THREAD = /native-thread:rubato%3Asubagent%3A([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;

/** The task id of a Rubato agent's child thread; null for any other thread. */
export function rubatoSubagentTaskOfThread(threadId: string): string | null {
  return RUBATO_CHILD_THREAD.exec(threadId)?.[1] ?? null;
}

/** Opens the agent in `threadRef`'s Agents panel when `childThreadId` is a Rubato agent's; false otherwise. */
export function openRubatoSubagentInPanel(threadRef: ScopedThreadRef, childThreadId: string): boolean {
  const taskId = rubatoSubagentTaskOfThread(childThreadId);
  if (taskId === null) return false;
  setOpenedInPanel("agents", scopedThreadKey(threadRef), taskId);
  useRightPanelStore.getState().open(threadRef, "agents");
  return true;
}
