import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { DraftId, restoreFailedDraftThread, useComposerDraftStore } from "../composerDraftStore";
import { newThreadId } from "../lib/utils";
import { useConnectedEnvironmentIds } from "../state/environments";
import { threadTitlesRead } from "../state/orchestration";
import { useAtomCommand } from "../state/use-atom-command";

/**
 * Rubato (draft-thread-id-edits.mjs): drafts not yet sent whose thread id this environment
 * already holds. The app reuses a project's draft while no thread with its id is loaded, and
 * archived threads are never loaded, so such a draft looked unused and every send failed.
 */
export function draftThreadIdsToCheck(environmentId: EnvironmentId): ThreadId[] {
  const drafts = useComposerDraftStore.getState().draftThreadsByThreadKey;
  return Object.values(drafts)
    .filter((draft) => draft.environmentId === environmentId && draft.promotedTo == null)
    .map((draft) => draft.threadId);
}

/** Gives each unsent draft whose id is taken a fresh one; its text and settings stay. */
export function rekeyDraftsOnTakenThreadIds(
  environmentId: EnvironmentId,
  takenThreadIds: ReadonlySet<string>,
  mint: () => ThreadId = newThreadId,
): number {
  let rekeyed = 0;
  // Read again after the lookup: a draft sent meanwhile is promoting and is left alone.
  const drafts = useComposerDraftStore.getState().draftThreadsByThreadKey;
  for (const [draftId, draft] of Object.entries(drafts)) {
    if (draft.environmentId !== environmentId || draft.promotedTo != null) continue;
    if (!takenThreadIds.has(draft.threadId)) continue;
    restoreFailedDraftThread(DraftId.make(draftId), draft, mint());
    rekeyed += 1;
  }
  return rekeyed;
}

/** Once per connected environment, before a send can hit a taken id. */
export function useRubatoStaleDraftSweep(): void {
  const connected = useConnectedEnvironmentIds();
  const readTitles = useAtomCommand(threadTitlesRead);
  const swept = useRef(new Set<EnvironmentId>());
  useEffect(() => {
    for (const environmentId of connected) {
      if (swept.current.has(environmentId)) continue;
      const threadIds = draftThreadIdsToCheck(environmentId);
      swept.current.add(environmentId);
      if (threadIds.length === 0) continue;
      void readTitles({ environmentId, input: { threadIds } }).then((result) => {
        // An older server or a dropped connection: look again on the next connection.
        if (result._tag === "Failure") {
          swept.current.delete(environmentId);
          return;
        }
        rekeyDraftsOnTakenThreadIds(environmentId, new Set(Object.keys(result.value)));
      });
    }
  }, [connected, readTitles]);
}
