import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { ModelSelection } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { isCompanionThread } from "~/state/rubatoCompanion";
import type { RubatoCacheSnapshot } from "~/state/rubatoSessionState";
import type { SessionPhase } from "~/types";
import { rubatoCacheIsCold } from "./RubatoCacheSection";
import { confirmRubatoColdCacheSend } from "./RubatoColdCacheConfirm";
import { prepareRubatoSessionPrompt } from "./RubatoSessionPrompt";
import { wasLaunchThreadIdInUse } from "./rubatoDraftThreadIdInUse";

export { landRubatoStepRewind as landRewind } from "./RubatoStepRewind";
export { threadIdAfterFailedDraftLaunch } from "./rubatoDraftThreadIdInUse";

export interface SendContext {
  readonly routeThreadKey: string;
  readonly isServerThread: boolean;
  readonly phase: SessionPhase;
  readonly rubatoCache?: RubatoCacheSnapshot | null;
  readonly rubatoContextWindow?: ContextWindowSnapshot | null;
}

// The common path stays synchronous. A detached attachment send may finish in
// the background, but must never open or accept a dialog on another thread.
export function cacheConfirmation(
  input: SendContext,
  freshArm: number | undefined,
  multipleModels: boolean,
  isCurrentRouteThread: () => boolean,
): Promise<boolean> | null {
  if (
    !input.isServerThread ||
    freshArm ||
    input.phase === "running" ||
    multipleModels ||
    !rubatoCacheIsCold(input.rubatoCache, Date.now())
  ) {
    return null;
  }
  if (!isCurrentRouteThread()) return Promise.resolve(false);
  return confirmRubatoColdCacheSend({
    threadKey: input.routeThreadKey,
    cache: input.rubatoCache ?? null,
    contextWindow: input.rubatoContextWindow ?? null,
  });
}

// Enter the same recovery path as a failed attachment or launch.
export async function prepareDraft(input: Parameters<typeof prepareRubatoSessionPrompt>[0]) {
  const result = await settlePromise(() => prepareRubatoSessionPrompt(input));
  return result._tag === "Failure" ? result : null;
}

// The companion owns its model and name, even on its first message.
export function turnDefaults(threadId: string, modelSelection: ModelSelection, titleSeed: string) {
  return isCompanionThread(threadId) ? {} : { modelSelection, titleSeed };
}

export function draftErrorMessage(error: unknown) {
  return wasLaunchThreadIdInUse(error)
    ? m(msg("This draft's thread had already started, so it got a new thread. Send again."))
    : null;
}
