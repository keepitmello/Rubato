// The native id of a Rubato provider thread is its engine session id (bridge rpc-connection.mjs).
// v0.1.70 and v0.1.71 stored it joined to the thread's cwd; these threads must still map to and
// from their session (pi-adapter-edits.mjs nativeSessionId).
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EventId, ProjectId, ProviderInstanceId, ProviderSessionId, ThreadId, type OrchestrationV2AppThread } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { appThreadOfSession, cleanupArchivedOrDeletedThread, piSessionOfThread, repairCwdJoinedNativeIds, threadOfPiSession } from "./RubatoPiSessions.ts";

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.mergeAll(database, EventStore.layer.pipe(Layer.provideMerge(database)),
    ProjectionStore.layer.pipe(Layer.provideMerge(database)));
  return Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores)), IdAllocator.layer).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
})();

const instanceId = ProviderInstanceId.make("rubato");
const threadOf = (id: ThreadId, at: DateTime.Utc): OrchestrationV2AppThread => ({
  createdBy: "user", creationSource: "web", id, projectId: ProjectId.make("project:sessions"), title: `Thread ${id}`,
  providerInstanceId: instanceId, modelSelection: { instanceId, model: "rubato/model" }, runtimeMode: "full-access",
  interactionMode: "default", branch: null, worktreePath: null, activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, forkedFrom: null,
  createdAt: at, updatedAt: at, archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: null, deletedAt: null,
});

/** A thread whose Rubato provider thread stores `nativeId`. */
const threadOnNativeId = Effect.fn(function* (name: string, nativeId: string) {
  const sink = yield* EventSink.EventSinkV2;
  const sql = yield* SqlClient.SqlClient;
  const at = yield* DateTime.now;
  const threadId = ThreadId.make(`thread:sessions-${name}`);
  yield* sink.write({ events: [{ id: EventId.make(`event:sessions:${name}`), type: "thread.created", threadId,
    providerInstanceId: instanceId, occurredAt: at, payload: threadOf(threadId, at) }] });
  const providerThreadId = `provider-thread:sessions-${name}`;
  const payload = { id: providerThreadId, driver: "rubato-pi", providerInstanceId: "rubato", appThreadId: threadId,
    nativeThreadRef: { driver: "rubato-pi", nativeId, strength: "strong" }, status: "idle" };
  yield* sql`INSERT INTO orchestration_v2_projection_provider_threads
      (provider_thread_id, thread_id, provider, status, updated_at, payload_json, driver, provider_instance_id)
    VALUES (${providerThreadId}, ${threadId}, 'rubato', 'idle', ${DateTime.formatIso(at)}, ${JSON.stringify(payload)},
      'rubato-pi', 'rubato')`;
  return threadId;
});

it.layer(layer)("Rubato native ids", (it) => {
  it.effect("resolves peer callers by engine session or ACP app thread, not another conversation in the same project", () =>
    Effect.gen(function* () {
      const ordinary = yield* threadOnNativeId("ordinary", "pi-session");
      const companion = yield* threadOnNativeId("companion", "companion-session");
      const acp = yield* threadOnNativeId("acp", "acp-native");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_provider_threads SET driver = 'antigravity' WHERE thread_id = ${acp}`;
      assert.equal(yield* appThreadOfSession("pi-session"), ordinary);
      assert.equal(yield* appThreadOfSession(acp), acp);
      assert.equal(yield* appThreadOfSession("acp-native"), acp);
      // Both Pi and AGY companion turns use the companion's engine session.
      assert.equal(yield* appThreadOfSession("companion-session"), companion);
      assert.isNull(yield* appThreadOfSession("unbound-session"));
    }));

  it.effect("map a thread stored as <cwd>/<id> to its session and back", () =>
    Effect.gen(function* () {
      const joined = yield* threadOnNativeId("joined", "/Users/me/포트폴리오/01a27808-902a-7278-8590-223bac337978");
      const windows = yield* threadOnNativeId("windows", "C:\\Users\\me\\work\\01a27810-da6c-7278-8590-223bac337978");
      const bare = yield* threadOnNativeId("bare", "01a27490-3127-7537-9ce4-75607d4c1836");

      // The bridge attaches what this answers: the session, whatever form the id was stored in.
      assert.equal((yield* piSessionOfThread(joined))?.sessionId, "01a27808-902a-7278-8590-223bac337978");
      assert.equal((yield* piSessionOfThread(windows))?.sessionId, "01a27810-da6c-7278-8590-223bac337978");
      assert.equal((yield* piSessionOfThread(bare))?.sessionId, "01a27490-3127-7537-9ce4-75607d4c1836");

      // From the session to its thread the lookup matches the stored id exactly; the startup repair
      // puts the id back, so the inventory does not import the session as a second thread.
      assert.isNull(yield* threadOfPiSession("01a27808-902a-7278-8590-223bac337978"));
      assert.equal(yield* repairCwdJoinedNativeIds(), 2);
      assert.equal(yield* threadOfPiSession("01a27808-902a-7278-8590-223bac337978"), joined);
      assert.equal(yield* threadOfPiSession("01a27810-da6c-7278-8590-223bac337978"), windows);
      assert.equal(yield* threadOfPiSession("01a27490-3127-7537-9ce4-75607d4c1836"), bare);
      assert.equal(yield* repairCwdJoinedNativeIds(), 0);
    }));

  it.effect("leave a row another writer changed after the repair read it", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const raced = yield* threadOnNativeId("raced", "/work/01a27900-0000-7000-8000-00000000000a");
      // Between the repair's read and its write, the thread registers on another session and runs.
      let interleaved = false;
      const interleave: Statement.Transformer = (statement) => {
        const [query] = statement.compile();
        if (interleaved || !/^\s*UPDATE orchestration_v2_projection_provider_threads/.test(query))
          return Effect.succeed(statement);
        interleaved = true;
        return sql`UPDATE orchestration_v2_projection_provider_threads
            SET status = 'running',
              payload_json = json_set(payload_json, '$.nativeThreadRef.nativeId', '01a27900-0000-7000-8000-00000000000b')
            WHERE thread_id = ${raced}`.pipe(Effect.orDie, Effect.as(statement));
      };
      const repaired = yield* repairCwdJoinedNativeIds().pipe(
        Effect.provideService(Statement.CurrentTransformer, interleave));
      assert.isTrue(interleaved);
      assert.equal(repaired, 0);
      const [row] = yield* sql<{ readonly native_id: string; readonly status: string }>`
          SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id, status
          FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${raced}`;
      assert.deepEqual(row, { native_id: "01a27900-0000-7000-8000-00000000000b", status: "running" });
      assert.equal(yield* threadOfPiSession("01a27900-0000-7000-8000-00000000000b"), raced);
    }));

  it.effect("cleanupArchivedOrDeletedThread releases T3 session and unloads engine session on archive/delete, skipping companions and active turns", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const ordinary = yield* threadOnNativeId("cleanup-ordinary", "sess-ordinary");
      const companion = yield* threadOnNativeId("cleanup-companion", "sess-companion");
      const running = yield* threadOnNativeId("cleanup-running", "sess-running");
      const deleted = yield* threadOnNativeId("cleanup-deleted", "sess-deleted");
      const released: Array<{ id: string; reason: string; detail?: string | undefined }> = [];
      const unloaded: Array<{ sessionId: string; options: unknown }> = [];
      const fakeBridge = {
        companionSession: async (id: string) => id === "sess-companion",
        unloadSession: async (sessionId: string, options?: { readonly clearTerminal?: boolean }) => {
          unloaded.push({ sessionId, options });
        },
      };
      const psId = ProviderSessionId.make("ps-live");
      const makeDeps = (runs: ReadonlyArray<{ readonly status: string }>) => ({
        orchestrator: {
          getThreadRecords: () =>
            Effect.succeed({
              thread: { modelSelection: { instanceId } },
              runs,
              providerSessions: [{ id: psId }],
            }),
        },
        providerSessions: {
          isLive: () => Effect.succeed(true),
          release: (args: { readonly providerSessionId: ProviderSessionId; readonly reason: "manual_shutdown"; readonly detail?: string }) =>
            Effect.sync(() => {
              released.push({ id: args.providerSessionId, reason: args.reason, detail: args.detail });
            }),
        },
        registry: { listInstances: Effect.succeed([{ instanceId, enabled: true }]) },
        sql,
        bridgeFor: () => fakeBridge as never,
      });

      // 1. Archiving an idle ordinary thread releases the T3 session and unloads the engine session with clearTerminal.
      assert.isTrue(yield* cleanupArchivedOrDeletedThread({ threadId: ordinary, reason: "thread.archived", ...makeDeps([]) }));
      assert.deepEqual(released, [{ id: psId, reason: "manual_shutdown", detail: "thread.archived" }]);
      assert.deepEqual(unloaded, [{ sessionId: "sess-ordinary", options: { clearTerminal: true } }]);

      // 2. Archiving a thread with an active turn leaves it alone.
      released.length = 0;
      unloaded.length = 0;
      assert.isFalse(yield* cleanupArchivedOrDeletedThread({ threadId: running, reason: "thread.archived", ...makeDeps([{ status: "running" }]) }));
      assert.deepEqual(released, []);
      assert.deepEqual(unloaded, []);

      // 3. Archiving a companion room leaves it alone.
      assert.isFalse(yield* cleanupArchivedOrDeletedThread({ threadId: companion, reason: "thread.archived", ...makeDeps([]) }));
      assert.deepEqual(released, []);
      assert.deepEqual(unloaded, []);

      // 4. Deleting a thread releases and unloads cleanly.
      assert.isTrue(yield* cleanupArchivedOrDeletedThread({ threadId: deleted, reason: "thread.deleted", ...makeDeps([]) }));
      assert.deepEqual(released, [{ id: psId, reason: "manual_shutdown", detail: "thread.deleted" }]);
      assert.deepEqual(unloaded, [{ sessionId: "sess-deleted", options: { clearTerminal: true } }]);
    }));
});
