import { expect, it } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ProviderDriverKind, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  backgroundNoticeCommand,
  backgroundOriginOpen,
  coalesceQueuedBackgroundNotices,
} from "./RubatoBackgroundNotice.ts";

const thread = { archivedAt: null, deletedAt: null, providerInstanceId: "agy" };
const origin = { id: "origin", ordinal: 1, status: "completed", providerInstanceId: thread.providerInstanceId };

it("reports may queue behind active work but never resume stopped or rolled-back work", () => {
  for (const status of ["completed", "running", "waiting"]) {
    expect(backgroundOriginOpen(thread, [{ ...origin, status }], origin.id)).toBe(true);
  }
  for (const status of ["cancelled", "interrupted", "rolled_back", "failed"]) {
    expect(backgroundOriginOpen(thread, [{ ...origin, status }], origin.id)).toBe(false);
  }
  expect(backgroundOriginOpen(thread, [origin, { ...origin, id: "new", ordinal: 2, status: "running" }], origin.id)).toBe(true);
  expect(backgroundOriginOpen(thread, [origin, { ...origin, id: "new", ordinal: 2, status: "interrupted" }], origin.id)).toBe(false);
  expect(backgroundOriginOpen(thread, [], origin.id)).toBe(false);
  expect(backgroundOriginOpen({ ...thread, backgroundStoppedThroughRunOrdinal: origin.ordinal }, [origin], origin.id)).toBe(false);
  expect(backgroundOriginOpen({ ...thread, backgroundStoppedThroughRunOrdinal: origin.ordinal },
    [{ ...origin, ordinal: origin.ordinal + 1 }], origin.id)).toBe(true);
});

it("reports do not reopen archived/deleted threads or a different provider", () => {
  for (const changed of [{ ...thread, archivedAt: "now" }, { ...thread, deletedAt: "now" },
    { ...thread, providerInstanceId: "different" }]) {
    expect(backgroundOriginOpen(changed, [origin], origin.id)).toBe(false);
  }
});

it("a retry keeps its command id, origin and queue mode, and reports are not user messages", () => {
  const request = { id: "event", action: "notify" as const, sessionId: "child", threadId: "parent",
    runId: origin.id, text: "Finished", outcome: "completed" };
  const command = backgroundNoticeCommand(request);
  expect(backgroundNoticeCommand({ ...request })).toEqual(command);
  expect(command).toMatchObject({ commandId: request.id, messageId: request.id, threadId: request.threadId,
    backgroundOriginRunId: request.runId, dispatchMode: { type: "queue_after_active" },
    createdBy: "agent", creationSource: "server", notification: { outcome: "completed" } });
  expect(backgroundNoticeCommand({ ...request, outcome: "needs-attention" }).notification.outcome).toBe("updated");
  expect(backgroundNoticeCommand({ ...request, outcome: "stopped" }).notification.outcome).toBe("cancelled");
  expect(backgroundNoticeCommand({ ...request, outcome: "lost" }).notification.outcome).toBe("failed");
  expect(backgroundNoticeCommand({ ...request, summary: "Background agent completed" }).notification.summary)
    .toBe("Background agent completed");
});

// The real app command queue and SQLite receipts, without a provider process or a model call.
const instanceId = ProviderInstanceId.make("background-fixture");
const modelSelection = { instanceId, model: "fixture" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("This test must not run a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const database = SqlitePersistence.layerMemory;
const layer = Layer.mergeAll(database, ProjectionStore.layer.pipe(Layer.provide(database)),
  ProviderReplayHarness.layerWithRegistry({ name: "background-notice" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]), { databaseLayer: database, runEffectWorker: false })).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );

const createOrigin = Effect.fn("test.backgroundOrigin")(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make("thread:background-notice");
  yield* orchestrator.dispatch({ type: "thread.create", commandId: CommandId.make("create-origin"), threadId,
    projectId: ProjectId.make("project:background-notice"), title: "Background origin", modelSelection,
    runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
    createdBy: "user", creationSource: "web" });
  yield* orchestrator.dispatch({ type: "message.dispatch", commandId: CommandId.make("origin-message"), threadId,
    messageId: MessageId.make("origin-message"), text: "Hand work to another conversation", attachments: [],
    dispatchMode: { type: "defer_start" }, createdBy: "user", creationSource: "web" });
  const records = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
  const run = records.runs[0]!;
  const notice = backgroundNoticeCommand({ id: "background-event", action: "notify", sessionId: "child",
    threadId, runId: run.id, text: "Work finished", outcome: "completed" });
  return { orchestrator, threadId, run, notice };
});

effectIt.effect("the real app queues a report once behind active work and replays its receipt", () =>
  Effect.gen(function* () {
    const { orchestrator, threadId, run, notice } = yield* createOrigin();
    yield* orchestrator.dispatch(notice);
    yield* orchestrator.dispatch(notice);
    const records = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    expect(records.runs).toHaveLength(2);
    expect(records.runs.find(item => item.id === run.id)?.status).toBe(run.status);
    expect(records.runs.find(item => item.id !== run.id)?.status).toBe("queued");
    expect(records.messages.filter(item => item.id === notice.messageId)).toHaveLength(1);
  }).pipe(Effect.provide(layer)));

effectIt.effect("a stopped origin suppresses a report inside dispatch and records that no-op once", () =>
  Effect.gen(function* () {
    const { orchestrator, threadId, run, notice } = yield* createOrigin();
    yield* orchestrator.dispatch({ type: "run.interrupt", commandId: CommandId.make("stop-origin"),
      threadId, runId: run.id });
    yield* orchestrator.dispatch(notice);
    yield* orchestrator.dispatch(notice);
    const records = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    expect(records.runs).toHaveLength(1);
    expect(records.messages.some(item => item.id === notice.messageId)).toBe(false);
  }).pipe(Effect.provide(layer)));

effectIt.effect("Stop holds an already queued report and retires later reports from the same origin", () =>
  Effect.gen(function* () {
    const { orchestrator, threadId, run, notice } = yield* createOrigin();
    yield* orchestrator.dispatch(notice);
    yield* orchestrator.dispatch({ type: "thread.stop", commandId: CommandId.make("stop-thread"), threadId });
    const later = { ...notice, commandId: CommandId.make("later-event"), messageId: MessageId.make("later-event") };
    yield* orchestrator.dispatch(later);
    const records = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    expect(records.runs).toHaveLength(2);
    expect(records.runs.find(item => item.id !== run.id)).toMatchObject({ status: "queued", queueHeld: true });
    expect(records.messages.some(item => item.id === later.messageId)).toBe(false);
  }).pipe(Effect.provide(layer)));

effectIt.effect("coalesceQueuedBackgroundNotices merges consecutive queued background wakes and stops at user messages", () =>
  Effect.gen(function* () {
    const { orchestrator, threadId, run } = yield* createOrigin();
    const firstNotice = backgroundNoticeCommand({ id: "agy-bg:1", action: "notify", sessionId: "child",
      threadId, runId: run.id, text: "First background job done", outcome: "completed" });
    const secondNotice = backgroundNoticeCommand({ id: "agy-bg:2", action: "notify", sessionId: "child",
      threadId, runId: run.id, text: "Second background job failed", outcome: "failed" });
    yield* orchestrator.dispatch(firstNotice);
    yield* orchestrator.dispatch(secondNotice);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("user-queued"),
      messageId: MessageId.make("user-queued"),
      threadId,
      text: "Human follow-up prompt",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
    const thirdNotice = backgroundNoticeCommand({ id: "agy-bg:3", action: "notify", sessionId: "child",
      threadId, runId: run.id, text: "Third background job after user", outcome: "completed" });
    yield* orchestrator.dispatch(thirdNotice);
    // A non-Rubato background_task notice (e.g. buffered provider continuation) must not be absorbed.
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("provider-cont-1"),
      messageId: MessageId.make("provider-cont-1"),
      threadId,
      text: "Buffered provider continuation",
      notification: { source: { kind: "background_task" }, outcome: "completed", summary: "Provider continuation" },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });

    const records = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    const queued = records.runs
      .filter((candidate) => candidate.status === "queued")
      .toSorted((left, right) => left.ordinal - right.ordinal);
    expect(queued).toHaveLength(5);

    const coalesced = coalesceQueuedBackgroundNotices(records, queued[0]!, queued);
    expect(coalesced).toBeDefined();
    expect(coalesced?.primaryRun.id).toBe(queued[0]!.id);
    expect(coalesced?.absorbedRuns.map((item) => item.id)).toEqual([queued[1]!.id]);
    expect(coalesced?.updatedMessage.text).toBe("First background job done\n\nSecond background job failed");
    expect(coalesced?.updatedMessage.notification?.outcome).toBe("failed");
    expect(coalesced?.updatedMessage.notification?.summary).toBe("2 background updates");

    // Third Rubato notice followed by non-Rubato provider continuation must NOT coalesce.
    expect(coalesceQueuedBackgroundNotices(records, queued[3]!, queued)).toBeUndefined();

    // Cancelling a consumed queued notice removes it cleanly before the next turn starts,
    // and must NOT block subsequent completions from the same origin run.
    yield* orchestrator.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make("cancel-bg-1"),
      threadId,
      runId: queued[0]!.id,
    });
    const afterCancel = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
    expect(afterCancel.runs.find((item) => item.id === queued[0]!.id)?.status).toBe("cancelled");

    const fourthNotice = backgroundNoticeCommand({ id: "agy-bg:4", action: "notify", sessionId: "child",
      threadId, runId: run.id, text: "Later independent background job done", outcome: "completed" });
    yield* orchestrator.dispatch(fourthNotice);
    const afterLater = yield* orchestrator.getThreadRecords(threadId, ["runs", "messages"]);
    expect(afterLater.messages.some((item) => item.id === fourthNotice.messageId)).toBe(true);
  }).pipe(Effect.provide(layer)));
