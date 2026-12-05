import { OrchestrationV2ThreadLaunchError, type ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isThreadLaunchError = Schema.is(OrchestrationV2ThreadLaunchError);

/**
 * Rubato (draft-thread-id-edits.mjs): the server refused to create the draft's thread because
 * another thread already holds its id. A draft restored from an older copy of the app's
 * storage can point at a thread that was started and archived since; the archived thread is
 * not in the sidebar, so the app kept offering the draft and every send failed the same way.
 */
export function wasLaunchThreadIdInUse(error: unknown): boolean {
  return isThreadLaunchError(error) && error.threadIdInUse === true;
}

/** The id a failed draft keeps: a fresh one when its old id is taken or its thread is gone. */
export function threadIdAfterFailedDraftLaunch(input: {
  readonly error: unknown;
  readonly bootstrapThreadDeleted: boolean;
  readonly threadId: ThreadId;
  readonly mint: () => ThreadId;
}): ThreadId {
  return input.bootstrapThreadDeleted || wasLaunchThreadIdInUse(input.error)
    ? input.mint()
    : input.threadId;
}
