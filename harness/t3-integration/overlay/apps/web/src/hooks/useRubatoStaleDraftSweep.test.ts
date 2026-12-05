import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { type DraftThreadState, useComposerDraftStore } from "../composerDraftStore";
import { draftThreadIdsToCheck, rekeyDraftsOnTakenThreadIds } from "./useRubatoStaleDraftSweep";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");

const draft = (
  threadId: string,
  environmentId: EnvironmentId = local,
  promotedTo: DraftThreadState["promotedTo"] = null,
): DraftThreadState => ({
  threadId: ThreadId.make(threadId),
  environmentId,
  projectId: ProjectId.make("writing-workbench"),
  logicalProjectKey: `${environmentId}:writing-workbench`,
  createdAt: "2026-10-16T15:14:24.766Z",
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  envMode: "local",
  startFromOrigin: false,
  promotedTo,
});

beforeEach(() => {
  useComposerDraftStore.setState({
    draftThreadsByThreadKey: {
      // Restored from an older copy of the storage; its thread was started and archived since.
      stale: draft("archived-thread"),
      fresh: draft("never-sent"),
      sending: draft("archived-thread-2", local, { environmentId: local, threadId: ThreadId.make("x") }),
      elsewhere: draft("archived-thread", remote),
    },
  });
});

describe("stale draft sweep", () => {
  it("asks only about unsent drafts of the connected environment", () => {
    expect(draftThreadIdsToCheck(local).sort()).toEqual(["archived-thread", "never-sent"]);
  });

  it("gives a draft whose id is taken a fresh id and leaves the others", () => {
    const rekeyed = rekeyDraftsOnTakenThreadIds(
      local,
      new Set(["archived-thread", "archived-thread-2"]),
      () => ThreadId.make("fresh-id"),
    );
    const drafts = useComposerDraftStore.getState().draftThreadsByThreadKey;
    expect(rekeyed).toBe(1);
    expect(drafts.stale?.threadId).toBe("fresh-id");
    expect(drafts.stale?.promotedTo).toBeNull();
    expect(drafts.fresh?.threadId).toBe("never-sent");
    expect(drafts.sending?.threadId).toBe("archived-thread-2");
    expect(drafts.elsewhere?.threadId).toBe("archived-thread");
  });
});
