// Performance optimizations ported from GOAT (goat-si/goat) for T3 Code:
// 1. (#4028) Stop desktop focus/Space switches from tearing down live shell/thread
//    subscriptions: exclude application-active-probe from resubscribe, and route
//    desktop visibilitychange through a 30s-throttled probe (with 5m sleep-wake
//    promotion to application-active-long).
// 2. (#4002) Bound RunningThreadKeepAlive so background subagents, side chats,
//    workflow steps, delegated tasks, and MCP threads are not kept fully subscribed
//    in the renderer, cap concurrently kept-alive running threads to 4, and isolate
//    backgroundActivityReporter RPCs to connected environments without overlap.
// 3. (#4048) Tighten initial desktop thread history page budget and inline work item
//    limit for faster opens of long threads, and prevent "Load earlier turns" from
//    yanking scroll back to the bottom while history rows settle.
export const goatPerfOverlays = [];

export const goatPerfEdits = {
  'packages/client-runtime/src/connection/wakeups.ts': [
    [
      `export function shouldResubscribeAfterWakeup(reason: ConnectionWakeup): boolean {
  return isApplicationActiveWakeup(reason);
}`,
      `export function shouldResubscribeAfterWakeup(reason: ConnectionWakeup): boolean {
  // Routine focus/short-away probes verify socket liveness without tearing down
  // live shell/thread subscriptions on every window or Space switch.
  return reason === "application-active" || reason === "application-active-long";
}`,
      'replace',
    ],
  ],
  'apps/web/src/connection/platform.ts': [
    [
      `      Stream.callback<"application-active">((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listener = () => {
              if (document.visibilityState === "visible") {
                Queue.offerUnsafe(queue, "application-active");
              }
            };
            document.addEventListener("visibilitychange", listener);
            return listener;
          }),
          (listener) =>
            Effect.sync(() => {
              document.removeEventListener("visibilitychange", listener);
            }),
        ).pipe(Effect.asVoid),
      ),`,
      `      Stream.callback<"application-active" | "application-active-probe" | "application-active-long">(
        (queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const isDesktop =
                typeof window !== "undefined" && window.desktopBridge !== undefined;
              const PROBE_COOLDOWN_MS = 30_000;
              const LONG_AWAY_MS = 300_000;
              let hiddenAtMs: number | null =
                document.visibilityState === "hidden" ? Date.now() : null;
              let lastProbeAtMs = 0;
              const listener = () => {
                if (document.visibilityState !== "visible") {
                  hiddenAtMs = Date.now();
                  return;
                }
                const now = Date.now();
                const awayMs = hiddenAtMs === null ? 0 : now - hiddenAtMs;
                hiddenAtMs = null;
                if (!isDesktop) {
                  Queue.offerUnsafe(queue, "application-active");
                  return;
                }
                if (awayMs >= LONG_AWAY_MS) {
                  lastProbeAtMs = now;
                  Queue.offerUnsafe(queue, "application-active-long");
                  return;
                }
                if (now - lastProbeAtMs >= PROBE_COOLDOWN_MS) {
                  lastProbeAtMs = now;
                  Queue.offerUnsafe(queue, "application-active-probe");
                }
              };
              document.addEventListener("visibilitychange", listener);
              return listener;
            }),
            (listener) =>
              Effect.sync(() => {
                document.removeEventListener("visibilitychange", listener);
              }),
          ).pipe(Effect.asVoid),
      ),`,
      'replace',
    ],
  ],
  'apps/web/src/state/threads.ts': [
    [
      `import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";`,
      `import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";`,
      'replace',
    ],
    [
      `const isRunning = (status: string) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

type KeptThreads = ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;`,
      `const isRunning = (status: string) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

const DEFAULT_MAX_KEPT_RUNNING_THREADS = 4;
const MCP_THREAD_PREFIX = "mcp:";
const DELEGATED_TASK_THREAD_PREFIX = "thread:delegated-task:";

type KeepAliveThreadShell = Pick<OrchestrationV2ThreadShell, "id" | "status"> &
  Partial<
    Pick<
      OrchestrationV2ThreadShell,
      | "lineage"
      | "archivedAt"
      | "deletedAt"
      | "delegatedFrom"
      | "workflowRun"
      | "updatedAt"
      | "createdAt"
    >
  >;

function isKeepAliveEligibleRunningThread(thread: KeepAliveThreadShell): boolean {
  if (!isRunning(thread.status)) return false;
  if (thread.archivedAt != null || thread.deletedAt != null) return false;
  if (thread.lineage?.relationshipToParent === "subagent") return false;
  if (thread.lineage?.sideChat === true || thread.lineage?.workflowStep === true) return false;
  if (thread.delegatedFrom != null || thread.workflowRun != null) return false;
  if (
    thread.id.startsWith(MCP_THREAD_PREFIX) ||
    thread.id.startsWith(DELEGATED_TASK_THREAD_PREFIX)
  ) {
    return false;
  }
  return true;
}

function toEpochMs(value: DateTime.Utc | string | null | undefined): number {
  if (value == null) return 0;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return DateTime.toEpochMillis(value);
}

type KeptThreads = ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;`,
      'replace',
    ],
    [
      `/** Keeps stopped threads mounted until their independent detail stream is live and also reports stopped. */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status">>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}) {
  const runningThreadIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ThreadId> = [];
    return Atom.make((get) => {
      const running = get(input.threadsAtom(environmentId)).flatMap((thread) =>
        isRunning(thread.status) ? [thread.id] : [],
      );
      if (arrayElementsEqual(previous, running)) return previous;
      previous = running;
      return running;
    }).pipe(Atom.withLabel(\`web-running-thread-ids:\${environmentId}\`));
  });`,
      `/**
 * Keeps a bounded set of user-facing running threads mounted (excluding background
 * subagents, side chats, workflow steps, delegated tasks, and MCP threads) and holds
 * stopped threads until their independent detail stream is live and also reports stopped.
 */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<KeepAliveThreadShell>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
  readonly maxKeptRunningThreads?: number;
}) {
  const maxKept = input.maxKeptRunningThreads ?? DEFAULT_MAX_KEPT_RUNNING_THREADS;
  const runningThreadIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ThreadId> = [];
    return Atom.make((get) => {
      const eligible = get(input.threadsAtom(environmentId))
        .filter(isKeepAliveEligibleRunningThread)
        .map((thread) => ({
          id: thread.id,
          updatedMs: toEpochMs(thread.updatedAt),
          createdMs: toEpochMs(thread.createdAt),
        }));
      eligible.sort(
        (a, b) =>
          b.updatedMs - a.updatedMs ||
          b.createdMs - a.createdMs ||
          a.id.localeCompare(b.id),
      );
      const running = eligible.slice(0, maxKept).map((entry) => entry.id);
      if (arrayElementsEqual(previous, running)) return previous;
      previous = running;
      return running;
    }).pipe(Atom.withLabel(\`web-running-thread-ids:\${environmentId}\`));
  });`,
      'replace',
    ],
  ],
  'apps/web/src/lib/backgroundActivityReporter.ts': [
    [
      `import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";`,
      `import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";`,
      'replace',
    ],
    [
      `    const report = Effect.gen(function* () {
      const observedAtMs = yield* Clock.currentTimeMillis;
      const entries = yield* SubscriptionRef.get(registry.entries);
      yield* Effect.forEach(
        entries.keys(),
        (environmentId) =>
          registry
            .run(
              environmentId,
              request(
                WS_METHODS.serverReportClientActivity,
                createActivityReport(environmentId, lastInteractionAtMs, observedAtMs),
              ),
            )
            // Not \`ignore\`: tearing down an environment mid-request interrupts its report,
            // and an interrupt leaking out here would end the reporting loop for good.
            // The timeout covers a live connection that never answers, which would stall it.
            .pipe(Effect.timeout(\`\${REPORT_TIMEOUT_MS} millis\`), Effect.ignoreCause),
        { concurrency: "unbounded", discard: true },
      );
    }).pipe(Effect.withSpan("web.backgroundActivity.report"));`,
      `    const inFlight = new Set<EnvironmentId>();
    const report = Effect.gen(function* () {
      const observedAtMs = yield* Clock.currentTimeMillis;
      const entries = yield* SubscriptionRef.get(registry.entries);
      for (const [environmentId, entry] of entries) {
        if (entry.enabled === false || inFlight.has(environmentId)) continue;
        const state = yield* registry.state(environmentId).pipe(Effect.option);
        if (Option.isNone(state) || state.value.phase !== "connected") continue;
        // Mark in-flight synchronously before forking so overlapping passes never issue
        // duplicate RPCs and stalled peers cannot delay healthy environment lease renewals.
        inFlight.add(environmentId);
        yield* registry
          .run(
            environmentId,
            request(
              WS_METHODS.serverReportClientActivity,
              createActivityReport(environmentId, lastInteractionAtMs, observedAtMs),
            ),
          )
          // Not \`ignore\`: tearing down an environment mid-request interrupts its report,
          // and an interrupt leaking out here would end the reporting loop for good.
          // The timeout covers a live connection that never answers, which would stall it.
          .pipe(
            Effect.timeout(\`\${REPORT_TIMEOUT_MS} millis\`),
            Effect.ignoreCause,
            Effect.ensuring(Effect.sync(() => inFlight.delete(environmentId))),
            Effect.forkScoped,
          );
      }
    }).pipe(Effect.withSpan("web.backgroundActivity.report"));`,
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/threadHistoryPaging.ts': [
    [
      `export const THREAD_HISTORY_PAGE_POLICY = {
  maxUserTurns: 10,
  maxItems: 75,
  maxTurnItems: 500,
  maxEncodedBytes: 1_048_576,
} as const;

export const THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT = 150;`,
      `export const THREAD_HISTORY_PAGE_POLICY = {
  maxUserTurns: 6,
  maxItems: 48,
  maxTurnItems: 250,
  maxEncodedBytes: 393_216,
} as const;

export const THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT = 24;`,
      'replace',
    ],
  ],
  'apps/web/src/components/chat/MessagesTimeline.tsx': [
    [
      `  const [fullscreenAppRowId, setFullscreenAppRowId] = useState<string | null>(null);`,
      `  const [fullscreenAppRowId, setFullscreenAppRowId] = useState<string | null>(null);
  const [historyLoadSettling, setHistoryLoadSettling] = useState(false);
  if (historyControls?.loading && !historyLoadSettling) setHistoryLoadSettling(true);`,
      'replace',
    ],
    [
      `    setPositionedThreadKey(null);
    setSettlingListIdentity(listIdentityKey);`,
      `    setPositionedThreadKey(null);
    setSettlingListIdentity(listIdentityKey);
    setHistoryLoadSettling(false);`,
      'replace',
    ],
    [
      `    if (laidOutData === rows) {
      setSettlingListIdentity((current) => (current === listIdentityKey ? null : current));
    }`,
      `    if (laidOutData === rows) {
      setSettlingListIdentity((current) => (current === listIdentityKey ? null : current));
      if (!historyControls?.loading) setHistoryLoadSettling(false);
    }`,
      'replace',
    ],
    [
      `      {historyControls ? <TimelineHistoryControl {...historyControls} /> : null}`,
      `      {historyControls ? (
        <TimelineHistoryControl
          {...historyControls}
          onLoadEarlier={(throughEntryId) => {
            navigateTimeline();
            setHistoryLoadSettling(true);
            historyControls.onLoadEarlier(throughEntryId);
          }}
        />
      ) : null}`,
      'replace',
    ],
    [
      `                !liveFollowEnabled ||
                fullscreenAppRowId !== null
                  ? false`,
      `                !liveFollowEnabled ||
                fullscreenAppRowId !== null ||
                historyControls?.loading ||
                historyLoadSettling
                  ? false`,
      'replace',
    ],
  ],
};
