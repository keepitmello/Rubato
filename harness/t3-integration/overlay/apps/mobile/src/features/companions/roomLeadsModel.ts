import { importedWorkSessionId, type WorkTarget } from "@t3tools/shared/rubatoCompanionWorkThreads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import type { RoomLaunch } from "./roomModel";

type WorkThread = Pick<EnvironmentThreadShell, "archivedAt" | "deletedAt" | "settledOverride" | "updatedAt">
  & { readonly id: string; readonly environmentId: string; readonly delegatedFrom?: WorkTarget | null | undefined };

export function roomWorkSessions(launches: readonly RoomLaunch[]): ReadonlySet<string> {
  const sessions = new Set<string>();
  for (const launch of launches) {
    if (launch.sessionId && !launch.error) sessions.add(launch.sessionId);
  }
  return sessions;
}

/** The transcript tells us who launched it. Only the live thread list can tell us it still belongs here. */
export function roomWorkThreads<T extends WorkThread>(
  threads: readonly T[], environmentId: string, sessions: ReadonlySet<string>, priority: (thread: T) => number,
  roomThreadId?: string,
): T[] {
  const rows: { thread: T; priority: number }[] = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null ||
        thread.settledOverride === "settled") continue;
    const parent = thread.delegatedFrom;
    if (thread.environmentId === environmentId ? sessions.has(importedWorkSessionId(thread.id) ?? "") :
        parent?.environmentId === environmentId && parent.threadId === roomThreadId) {
      rows.push({ thread, priority: priority(thread) });
    }
  }
  return rows.sort((a, b) => a.priority - b.priority || b.thread.updatedAt.localeCompare(a.thread.updatedAt))
    .map(({ thread }) => thread);
}

export function roomLeadEndStatus(status: string | undefined): "stopped" | "completed" | "failed" | null {
  if (status === "interrupted" || status === "cancelled" || status === "stopped") return "stopped";
  if (status === "completed" || status === "failed") return status;
  return null;
}
