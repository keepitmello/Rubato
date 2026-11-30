// Where the composer state checks whether the thread's prompt cache is cold before a send
// (mobile/cold-cache-edits.mjs). Kept dependency-free so unit tests that import
// use-thread-composer-state do not pull in React Native UI or network helpers.
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

export interface ColdCacheBeforeSendInput {
  readonly threadKey: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly contextWindow: ContextWindowSnapshot | null;
}

let confirmHandler: ((input: ColdCacheBeforeSendInput) => Promise<boolean>) | null = null;
let prefetchHandler: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | null = null;

export function answerColdCacheBeforeSend(
  next: (input: ColdCacheBeforeSendInput) => Promise<boolean>,
): void {
  confirmHandler = next;
}

export function answerPrefetchColdCache(
  next: (environmentId: EnvironmentId, threadId: ThreadId) => void,
): void {
  prefetchHandler = next;
}

/** Prefetches the thread's prompt cache state in the background when a thread opens. */
export function prefetchColdCacheState(environmentId: EnvironmentId, threadId: ThreadId): void {
  prefetchHandler?.(environmentId, threadId);
}

/**
 * Confirms sending when the session's prompt cache is cold.
 * Resolves `true` when sending should proceed, `false` when the user cancelled.
 */
export function confirmColdCacheBeforeSend(input: ColdCacheBeforeSendInput): Promise<boolean> {
  return confirmHandler ? confirmHandler(input) : Promise.resolve(true);
}
