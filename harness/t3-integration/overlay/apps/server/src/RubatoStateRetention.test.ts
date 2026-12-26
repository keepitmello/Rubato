// @effect-diagnostics nodeBuiltinImport:off globalDateInEffect:off -- fixtures are dated against the real clock
// The state DB retention (RubatoStateRetention.ts): what goes, that a thread replays to the same
// rows after it, that freed space reaches the disk, and that the server's layer runs it at
// startup and every interval.
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CheckpointId, CheckpointRef, CheckpointScopeId, EventId, MessageId, NodeId, OrchestrationV2AppThread,
  OrchestrationV2DomainEvent, ProjectId, ProviderDriverKind, ProviderInstanceId, ProviderThreadId, RunAttemptId,
  RunId, ThreadId, TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as EventStore from "./orchestration-v2/EventStore.ts";
import * as ProjectionMaintenance from "./orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { ServerActivation } from "./serverActivation.ts";
import {
  RETENTION, THREAD_STATE_EVENTS, autoVacuumMode, compactEvents, compactOnce, pruneReceipts, releaseFreePages,
  rubatoStateRetentionLayer, runRetention,
  defragmentIfBloated,
  ensureRetentionTables,
  repairOrphanRunProjections,
} from "./RubatoStateRetention.ts";

const storesOver = <E, R>(database: Layer.Layer<SqlClient.SqlClient, E, R>) => {
  const stores = Layer.mergeAll(database, EventStore.layer.pipe(Layer.provideMerge(database)),
    ProjectionStore.layer.pipe(Layer.provideMerge(database)));
  return Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores)), IdAllocator.layer,
    ProjectionMaintenance.layer.pipe(Layer.provide(stores))).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
};
const layer = storesOver(SqlitePersistence.layerMemory);

const DAY = 24 * 60 * 60 * 1000;
const instanceId = ProviderInstanceId.make("rubato");
const threadOf = (id: ThreadId, at: DateTime.Utc): OrchestrationV2AppThread => ({
  createdBy: "user", creationSource: "web", id, projectId: ProjectId.make(`project:${id}`), title: `Thread ${id}`,
  providerInstanceId: instanceId, modelSelection: { instanceId, model: "rubato/model" }, runtimeMode: "full-access",
  interactionMode: "default", branch: null, worktreePath: null, activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, forkedFrom: null,
  createdAt: at, updatedAt: at, archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: null, deletedAt: null,
});
let eventNumber = 0;
const itemUpdate = (threadId: ThreadId, item: string, text: string, at: DateTime.Utc, type: "assistant_message" | "command_execution" = "command_execution"): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:retention:${eventNumber++}`), type: "turn-item.updated", threadId, occurredAt: at,
  payload: type === "assistant_message"
    ? { id: TurnItemId.make(item), threadId, runId: null, nodeId: null, providerThreadId: null, providerTurnId: null,
        nativeItemRef: null, parentItemId: null, ordinal: 0, status: "completed", title: null, startedAt: at, completedAt: at,
        updatedAt: at, type, messageId: MessageId.make(`message:${item}`), text, streaming: false }
    : { id: TurnItemId.make(item), threadId, runId: null, nodeId: null, providerThreadId: null, providerTurnId: null,
        nativeItemRef: null, parentItemId: null, ordinal: 0, status: text === "done" ? "completed" : "running", title: null,
        startedAt: at, completedAt: text === "done" ? at : null, updatedAt: at, type, input: `echo ${item}`,
        output: text, ...(text === "done" ? { exitCode: 0 } : {}) },
});
const subagentUpdate = (threadId: ThreadId, prompt: string, progress: string, at: DateTime.Utc): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:retention:${eventNumber++}`), type: "turn-item.updated", threadId, occurredAt: at,
  payload: { id: TurnItemId.make("subagent-row"), threadId, runId: null, nodeId: null, providerThreadId: null,
    providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal: 0, status: "running", title: null,
    startedAt: at, completedAt: null, updatedAt: at, type: "subagent", subagentId: NodeId.make("subagent:retention"),
    origin: "provider_native", driver: ProviderDriverKind.make("rubato-pi"), providerInstanceId: instanceId,
    childThreadId: null, prompt, progress, result: null },
});
const itemRows = (threadId: ThreadId) => Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly id: string; readonly ordinal: number; readonly payload: string }>`
    SELECT turn_item_id AS id, ordinal, payload_json AS payload FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ${threadId} ORDER BY ordinal`;
});

it.live("an item's older updates go once they are old; the thread rebuilds to the same rows, in order", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const nowMs = Date.now();
    const old = DateTime.makeUnsafe(nowMs - (RETENTION.eventDays + 1) * DAY);
    const recent = DateTime.makeUnsafe(nowMs - 60_000);
    const threadId = ThreadId.make("thread:retention-items");
    yield* sink.write({ events: [{ id: EventId.make("event:retention:create"), type: "thread.created", threadId,
      providerInstanceId: instanceId, occurredAt: old, payload: threadOf(threadId, old) }] });
    // Two tool rows written side by side, then each updated; a reply; a row still changing; a
    // row with more updates than one statement takes; a row updated once.
    for (const [item, text, at] of [["tool-a", "running", old], ["tool-b", "running", old], ["tool-a", "half", old],
      ["tool-b", "half", old], ["tool-a", "done", old], ["tool-b", "done", old], ["tool-c", "running", old],
      ["tool-c", "done", recent], ["tool-once", "done", old]] as const) yield* sink.write({ events: [itemUpdate(threadId, item, text, at)] });
    yield* sink.write({ events: [itemUpdate(threadId, "reply", "the answer", old, "assistant_message")] });
    // A subagent row: its prompt is stored once, four days ago; the later ticks point at it.
    const prompt = "Review the migration plan and report the risks.";
    yield* sink.write({ events: [subagentUpdate(threadId, prompt, "started", old)] });
    yield* sink.write({ events: [subagentUpdate(threadId, prompt, "reading", old)] });
    yield* sink.write({ events: [subagentUpdate(threadId, prompt, "writing the report", recent)] });
    const pointing = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM orchestration_events
      WHERE event_type = 'turn-item.updated' AND json_type(payload_json, '$.promptSequence') = 'integer'`;
    assert.isAbove(pointing[0]?.n ?? 0, 0, "the event store stores the subagent prompt once");
    for (let index = 0; index < RETENTION.chunk + 20; index += 1)
      yield* sink.write({ events: [itemUpdate(threadId, "tool-long", index === RETENTION.chunk + 19 ? "done" : `line ${index}`, old)] });
    const before = yield* itemRows(threadId);

    const { supersededTurnItems: deleted } = yield* compactEvents(nowMs);
    // tool-a and tool-b lose two each, tool-c its old update (a newer one exists), the subagent its
    // middle tick (the first holds the prompt the newest points at), tool-long all but its last.
    assert.strictEqual(deleted, 2 + 2 + 1 + 1 + (RETENTION.chunk + 19));
    const left = yield* sql<{ readonly item: string; readonly n: number }>`
      SELECT json_extract(payload_json, '$.id') AS item, COUNT(*) AS n FROM orchestration_events
      WHERE event_type = 'turn-item.updated' AND stream_id = ${threadId} GROUP BY item ORDER BY item`;
    assert.deepStrictEqual(left.map((row) => [row.item, row.n]),
      [["reply", 1], ["subagent-row", 2], ["tool-a", 1], ["tool-b", 1], ["tool-c", 1], ["tool-long", 1], ["tool-once", 1]]);
    assert.deepStrictEqual(yield* itemRows(threadId), before);
    assert.deepStrictEqual(yield* itemRows(threadId), before);
    assert.deepStrictEqual(before.map((row) => row.id), ["tool-a", "tool-b", "tool-c", "tool-once", "reply", "subagent-row", "tool-long"]);
    const subagent = (yield* itemRows(threadId)).find((row) => row.id === "subagent-row");
    assert.strictEqual(JSON.parse(subagent!.payload).prompt, prompt);
    assert.deepStrictEqual(yield* compactEvents(nowMs), { compactedEvents: 0, supersededTurnItems: 0 });
  }).pipe(Effect.provide(layer)));

it.live("a recent row that points at an old prompt keeps it, even when a newer row has another prompt", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const nowMs = Date.now();
    const old = DateTime.makeUnsafe(nowMs - (RETENTION.eventDays + 1) * DAY);
    const recent = DateTime.makeUnsafe(nowMs - 60_000);
    const threadId = ThreadId.make("thread:retention-prompts");
    yield* sink.write({ events: [{ id: EventId.make("event:retention:prompts-create"), type: "thread.created", threadId,
      providerInstanceId: instanceId, occurredAt: old, payload: threadOf(threadId, old) }] });
    yield* sink.write({ events: [subagentUpdate(threadId, "prompt A", "started", old)] });
    yield* sink.write({ events: [subagentUpdate(threadId, "prompt A", "still on A", recent)] });
    yield* sink.write({ events: [subagentUpdate(threadId, "prompt B", "moved on to B", recent)] });
    const stored = yield* sql<{ readonly points: number | null }>`
      SELECT json_extract(payload_json, '$.promptSequence') AS points FROM orchestration_events
      WHERE stream_id = ${threadId} AND event_type = 'turn-item.updated' ORDER BY sequence`;
    assert.deepStrictEqual(stored.map((row) => row.points !== null), [false, true, false]);

    assert.strictEqual((yield* compactEvents(nowMs)).supersededTurnItems, 0);
    // Replaying every kept row, the middle one included, still finds its prompt.
    const replayed = yield* sql<{ readonly prompt: string | null }>`
      SELECT json_extract(payload_json, '$.prompt') AS prompt FROM orchestration_events AS event
      WHERE event.sequence = (SELECT json_extract(payload_json, '$.promptSequence') FROM orchestration_events
        WHERE stream_id = ${threadId} AND json_type(payload_json, '$.promptSequence') = 'integer')`;
    assert.strictEqual(replayed[0]?.prompt, "prompt A");
    const row = (yield* itemRows(threadId)).find((item) => item.id === "subagent-row");
    assert.strictEqual(JSON.parse(row!.payload).prompt, "prompt B");
  }).pipe(Effect.provide(layer)));

it("every event the contracts give a whole thread as payload counts as thread state, except thread.created", () => {
  // thread.created stays: the legacy importer treats a thread without it as not yet imported.
  const wholeThread = OrchestrationV2DomainEvent.members.flatMap((member) => {
    if (!("payload" in member.fields) || member.fields.payload !== OrchestrationV2AppThread) return [];
    const type = member.fields.type;
    return "literals" in type ? [...type.literals] : [type.literal];
  });
  assert.sameMembers([...THREAD_STATE_EVENTS, "thread.created"], wholeThread);
});

it.live("only V2 receipts older than the line go; V1 messages and pending V1 receipts stay", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const nowMs = Date.now();
    const oldIso = new Date(nowMs - (RETENTION.receiptDays + 1) * DAY).toISOString();
    const recentIso = new Date(nowMs - 60_000).toISOString();
    yield* sql`INSERT INTO orchestration_command_receipts
      (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type) VALUES
      ('old-v2', 'thread', 't', ${oldIso}, 1, 'accepted', 'message.dispatch'),
      ('recent-v2', 'thread', 't', ${recentIso}, 1, 'accepted', 'message.dispatch'),
      ('old-legacy', 'thread', 't', ${oldIso}, 1, 'accepted', 'legacy')`;
    yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('v1-message', 't', NULL, 'user', 'kept for the lazy V1 import', 0, ${oldIso}, ${oldIso})`;

    assert.strictEqual(yield* pruneReceipts(nowMs), 1);
    const receipts = yield* sql<{ readonly id: string }>`SELECT command_id AS id FROM orchestration_command_receipts ORDER BY id`;
    assert.deepStrictEqual(receipts.map((row) => row.id), ["old-legacy", "recent-v2"]);
    const messages = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM projection_thread_messages`;
    assert.strictEqual(messages[0]?.n, 1);
    assert.strictEqual(yield* pruneReceipts(nowMs), 0);
  }).pipe(Effect.provide(layer)));

it.live("a new file starts in incremental auto-vacuum, so the one-time switch has nothing to do", () => {
  const folder = mkdtempSync(join(tmpdir(), "rubato-retention-"));
  const file = join(folder, "statev2.sqlite");
  return Effect.gen(function* () {
    assert.strictEqual(yield* autoVacuumMode, 2);
    assert.isFalse(yield* compactOnce);
  }).pipe(Effect.provide(SqlitePersistence.layerFromPath(file).pipe(Layer.provide(NodeServices.layer))),
    Effect.ensuring(Effect.sync(() => rmSync(folder, { recursive: true, force: true }))));
});

it.live("a file from before incremental auto-vacuum is switched once and gives freed pages back to the disk", () => {
  const folder = mkdtempSync(join(tmpdir(), "rubato-retention-"));
  const file = join(folder, "statev2.sqlite");
  // A file that already has tables keeps the mode it was created with (persistence/Sqlite.ts).
  const before = new DatabaseSync(file);
  before.exec("CREATE TABLE rubato_retention_fill (body TEXT NOT NULL)");
  before.close();
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const body = "x".repeat(8_000);
    yield* sql.withTransaction(Effect.gen(function* () {
      for (let index = 0; index < 3_000; index += 1) yield* sql`INSERT INTO rubato_retention_fill (body) VALUES (${body})`;
    }));
    assert.notStrictEqual(yield* autoVacuumMode, 2);
    assert.isTrue(yield* compactOnce);
    assert.strictEqual(yield* autoVacuumMode, 2);
    assert.isFalse(yield* compactOnce);
    // The database's own size, which the file shrinks to at the next checkpoint.
    const pages = () => sql<{ readonly page_count: number }>`PRAGMA page_count`.pipe(
      Effect.map((rows) => Number(rows[0]?.page_count ?? 0)));
    const full = yield* pages();
    yield* sql`DELETE FROM rubato_retention_fill`;
    assert.isAbove(yield* releaseFreePages, 5_000);
    const free = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
    assert.strictEqual(Number(free[0]?.freelist_count), 0);
    assert.isBelow(yield* pages(), full / 4);
    yield* sql.unsafe("PRAGMA wal_checkpoint(TRUNCATE)").raw;
    assert.isAtMost(statSync(file).size, full * 4096);
  }).pipe(Effect.provide(storesOver(SqlitePersistence.layerFromPath(file).pipe(Layer.provide(NodeServices.layer)))),
    Effect.ensuring(Effect.sync(() => rmSync(folder, { recursive: true, force: true }))));
});

it.effect("retention waits for server activation and initial UI loading, then repeats every interval", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const receipt = (id: string) => sql`INSERT INTO orchestration_command_receipts
      (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type)
      VALUES (${id}, 'thread', 't', '2020-01-01T00:00:00.000Z', 1, 'accepted', 'message.dispatch')`;
    const left = () => sql<{ readonly id: string }>`SELECT command_id AS id FROM orchestration_command_receipts ORDER BY id`;
    yield* TestClock.setTime(Date.now());
    yield* receipt("before-start");
    const activation = yield* Deferred.make<void>();
    yield* Layer.build(rubatoStateRetentionLayer).pipe(
      Effect.provideService(ServerActivation, Deferred.await(activation)),
    );
    yield* TestClock.adjust(Duration.hours(1));
    assert.deepStrictEqual((yield* left()).map((row) => row.id), ["before-start"], "no scan before activation");
    yield* Deferred.succeed(activation, undefined);
    yield* TestClock.adjust(Duration.seconds(1));
    assert.deepStrictEqual((yield* left()).map((row) => row.id), ["before-start"], "initial UI load has priority");
    yield* TestClock.adjust(RETENTION.startupDelay);
    for (let turn = 0; turn < 50 && (yield* left()).length > 0; turn += 1) yield* TestClock.adjust(Duration.millis(10));
    assert.deepStrictEqual(yield* left(), []);
    yield* receipt("after-first-pass");
    yield* TestClock.adjust(Duration.hours(1));
    assert.deepStrictEqual((yield* left()).map((row) => row.id), ["after-first-pass"]);
    yield* TestClock.adjust(RETENTION.interval);
    for (let turn = 0; turn < 50 && (yield* left()).length > 0; turn += 1) yield* TestClock.adjust(Duration.millis(10));
    assert.deepStrictEqual(yield* left(), []);
    // A pass reports what it did, and a second pass right after finds nothing more.
    const report = yield* runRetention;
    assert.deepStrictEqual({ ...report, freedPages: 0 }, { compactedEvents: 0, supersededTurnItems: 0, legacyEvents: 0,
      legacyReceipts: 0, receipts: 0, freedPages: 0 });
  }).pipe(Effect.scoped, Effect.provide(layer)));

it.live("passes that each read only what is new leave what one pass over the whole history leaves", () =>
  Effect.gen(function* () {
    // Raw rows: thread-state events, message and node versions, and types nothing supersedes.
    // One database takes one pass over the whole history; the other takes the same events in
    // three batches with a pass after each.
    const types = ["thread.visited", "thread.settled", "thread.metadata-updated", "message.updated", "node.updated",
      "run.updated", "thread.created"] as const;
    assert.includeMembers([...THREAD_STATE_EVENTS], ["thread.visited", "thread.settled", "thread.metadata-updated"]);
    let seed = 11;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const fixture = Array.from({ length: 900 }, (_, index) => {
      const type = types[random(types.length)]!;
      return { id: `raw:${index}`, stream: `thread:raw-${random(4)}`, type,
        entity: type === "message.updated" || type === "node.updated" ? `${type}:${random(6)}` : undefined };
    });
    const insert = (rows: typeof fixture) => Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const row of rows) yield* sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version,
          event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version)
        VALUES (${row.id}, 'thread', ${row.stream},
          COALESCE((SELECT MAX(stream_version) + 1 FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ${row.stream}), 0),
          ${row.type}, ${new Date().toISOString()}, 'server', ${JSON.stringify(row.entity === undefined ? {} : { id: row.entity })}, '{}', 2)`;
    });
    const left = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return (yield* sql<{ readonly id: string }>`SELECT event_id AS id FROM orchestration_events ORDER BY sequence`).map((row) => row.id);
    });
    const whole = yield* Effect.gen(function* () {
      yield* insert(fixture);
      yield* compactEvents(Date.now());
      return yield* left;
    }).pipe(Effect.provide(Layer.fresh(layer)));
    const passes = yield* Effect.gen(function* () {
      const nowMs = Date.now();
      let compacted = 0;
      for (const batch of [fixture.slice(0, 300), fixture.slice(300, 301), fixture.slice(301)]) {
        yield* insert(batch);
        compacted += (yield* compactEvents(nowMs)).compactedEvents;
      }
      assert.deepStrictEqual(yield* compactEvents(nowMs), { compactedEvents: 0, supersededTurnItems: 0 });
      return { compacted, rows: yield* left };
    }).pipe(Effect.provide(Layer.fresh(layer)));
    assert.isBelow(whole.length, fixture.length / 2, "the fixture supersedes most of its events");
    assert.deepStrictEqual(passes.rows, whole);
    assert.strictEqual(passes.compacted, fixture.length - whole.length);
  }));

it.live("an item update too young to go waits until a later pass finds it old, and that pass reads only what is new", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const nowMs = Date.now();
    const old = DateTime.makeUnsafe(nowMs - (RETENTION.eventDays + 2) * DAY);
    const recent = DateTime.makeUnsafe(nowMs - 60 * 60_000);
    const threadId = ThreadId.make("thread:retention-aging");
    yield* sink.write({ events: [{ id: EventId.make("event:retention:aging-create"), type: "thread.created", threadId,
      providerInstanceId: instanceId, occurredAt: old, payload: threadOf(threadId, old) }] });
    yield* sink.write({ events: [itemUpdate(threadId, "tool-old", "running", old)] });
    yield* sink.write({ events: [itemUpdate(threadId, "tool-young", "running", recent)] });
    yield* sink.write({ events: [itemUpdate(threadId, "tool-young", "done", recent)] });
    const count = (item: string) => sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM orchestration_events
      WHERE stream_id = ${threadId} AND event_type = 'turn-item.updated' AND json_extract(payload_json, '$.id') = ${item}`
      .pipe(Effect.map((rows) => Number(rows[0]?.n ?? 0)));

    // Both young updates stay today; the old item's only update is its newest.
    assert.deepStrictEqual(yield* compactEvents(nowMs), { compactedEvents: 0, supersededTurnItems: 0 });
    assert.deepStrictEqual([yield* count("tool-old"), yield* count("tool-young")], [1, 2]);
    const before = yield* itemRows(threadId);

    // A newer update of the old item removes its old one at once; the young item's first update
    // goes once a pass four days later finds it old.
    yield* sink.write({ events: [itemUpdate(threadId, "tool-old", "done", recent)] });
    const last = yield* sql<{ readonly last: number }>`SELECT MAX(sequence) AS last FROM orchestration_events`;
    const lowerBounds: Array<number> = [];
    const record: Statement.Transformer = (statement) => {
      const [query, params] = statement.compile();
      if (/FROM orchestration_events/.test(query) && /sequence > \?/.test(query)) lowerBounds.push(Number(params[0]));
      return Effect.succeed(statement);
    };
    assert.deepStrictEqual(yield* compactEvents(nowMs).pipe(Effect.provideService(Statement.CurrentTransformer, record)),
      { compactedEvents: 0, supersededTurnItems: 1 });
    assert.isAbove(lowerBounds.length, 0);
    assert.isTrue(lowerBounds.every((bound) => bound >= Number(last[0]!.last) - 1), "only the new event is read");
    assert.deepStrictEqual(yield* compactEvents(nowMs + (RETENTION.eventDays + 1) * DAY),
      { compactedEvents: 0, supersededTurnItems: 1 });
    assert.deepStrictEqual([yield* count("tool-old"), yield* count("tool-young")], [1, 1]);
    const after = yield* itemRows(threadId);
    assert.deepStrictEqual(after.map((row) => row.id), before.map((row) => row.id));
    assert.strictEqual(JSON.parse(after.find((row) => row.id === "tool-old")!.payload).output, "done");
  }).pipe(Effect.provide(layer)));

it.live("defragmentIfBloated runs VACUUM once cumulative deletions cross the threshold and resets the counter", () => {
  const folder = mkdtempSync(join(tmpdir(), "rubato-defrag-"));
  const file = join(folder, "statev2.sqlite");
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureRetentionTables;
    // Below threshold: skipped
    assert.isFalse(yield* defragmentIfBloated);
    yield* sql`INSERT INTO rubato_retention_marks (name, value) VALUES ('deleted_since_vacuum', ${String(RETENTION.vacuumDeletedThreshold)})
      ON CONFLICT (name) DO UPDATE SET value = excluded.value`;
    // At threshold: runs VACUUM, resets counter to 0, records last_vacuum_at
    assert.isTrue(yield* defragmentIfBloated);
    const marks = yield* sql<{ readonly name: string; readonly value: string }>`SELECT name, value FROM rubato_retention_marks`;
    const map = Object.fromEntries(marks.map((r) => [r.name, r.value]));
    assert.strictEqual(map.deleted_since_vacuum, "0");
    assert.isDefined(map.last_vacuum_at);
    // Immediate second call: skipped
    assert.isFalse(yield* defragmentIfBloated);
  }).pipe(Effect.provide(storesOver(SqlitePersistence.layerFromPath(file).pipe(Layer.provide(NodeServices.layer)))),
    Effect.ensuring(Effect.sync(() => rmSync(folder, { recursive: true, force: true }))));
});

it.effect("rubatoStateRetentionLayer never runs blocking full VACUUM online after activation or intervals", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureRetentionTables;
    yield* sql`INSERT INTO rubato_retention_marks (name, value) VALUES ('deleted_since_vacuum', ${String(RETENTION.vacuumDeletedThreshold)})
      ON CONFLICT (name) DO UPDATE SET value = excluded.value`;
    const readMarks = () => sql<{ readonly name: string; readonly value: string }>`SELECT name, value FROM rubato_retention_marks`
      .pipe(Effect.map((rows) => Object.fromEntries(rows.map((row) => [row.name, row.value]))));
    const executed: Array<string> = [];
    const record: Statement.Transformer = (statement) => {
      const [query] = statement.compile();
      executed.push(query);
      return Effect.succeed(statement);
    };
    yield* TestClock.setTime(Date.now());
    // Queue an expired receipt so we can confirm the retention pass itself did run.
    yield* sql`INSERT INTO orchestration_command_receipts
      (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type)
      VALUES ('old-no-vacuum', 'thread', 't', '2020-01-01T00:00:00.000Z', 1, 'accepted', 'message.dispatch')`;
    const activation = yield* Deferred.make<void>();
    yield* Layer.build(rubatoStateRetentionLayer).pipe(
      Effect.provideService(ServerActivation, Deferred.await(activation)),
      Effect.provideService(Statement.CurrentTransformer, record),
    );
    yield* Deferred.succeed(activation, undefined);
    yield* TestClock.adjust(RETENTION.startupDelay);
    for (let turn = 0; turn < 50; turn += 1) {
      const left = yield* sql<{ readonly id: string }>`SELECT command_id AS id FROM orchestration_command_receipts WHERE command_id = 'old-no-vacuum'`;
      if (left.length === 0) break;
      yield* TestClock.adjust(Duration.millis(10));
    }
    yield* TestClock.adjust(RETENTION.interval);
    for (let turn = 0; turn < 20; turn += 1) yield* TestClock.adjust(Duration.millis(10));

    const fullVacuums = executed.filter((query) => /^\s*VACUUM\b/i.test(query));
    assert.deepStrictEqual(fullVacuums, [], "live retention must never execute blocking full VACUUM");
    const marks = yield* readMarks();
    assert.isUndefined(marks.last_vacuum_at, "live retention must never run defragmentIfBloated");
    assert.isAtLeast(Number(marks.deleted_since_vacuum), RETENTION.vacuumDeletedThreshold);
  }).pipe(Effect.scoped, Effect.provide(layer)));

it.effect("repairOrphanRunProjections removes orphan run_attempts and checkpoints only on live threads", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-12-15T05:00:00.000Z";
    const insertThread = (id: string, deletedAt: string | null) =>
      sql`INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
        interaction_mode, created_at, updated_at, deleted_at, payload_json
      ) VALUES (
        ${id}, 'proj-1', ${id}, 'rubato', 'rubato', 'full-access',
        'default', ${now}, ${now}, ${deletedAt}, '{}'
      )`;
    const insertRun = (runId: string, threadId: string, ordinal: number) =>
      sql`INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
      ) VALUES (${runId}, ${threadId}, ${ordinal}, 'rubato', 'rubato', 'completed', ${now}, '{}')`;
    const insertAttempt = (attemptId: string, threadId: string, runId: string) =>
      sql`INSERT INTO orchestration_v2_projection_run_attempts (
        attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider, provider_instance_id,
        provider_thread_id, status, payload_json
      ) VALUES (${attemptId}, ${threadId}, ${runId}, 1, 'node-1', 'rubato', 'rubato', 'pt-1', 'completed', '{}')`;
    const insertCheckpoint = (cpId: string, threadId: string, scopeId: string, runId: string | null, ord: number) =>
      sql`INSERT INTO orchestration_v2_projection_checkpoints (
        checkpoint_id, thread_id, scope_id, run_id, node_id, ordinal_within_scope, app_run_ordinal,
        status, captured_at, payload_json
      ) VALUES (${cpId}, ${threadId}, ${scopeId}, ${runId}, 'node-1', ${ord}, ${ord}, 'ready', ${now}, '{}')`;

    yield* insertThread("t-live", null);
    yield* insertThread("t-deleted", now);
    yield* insertRun("run-live-1", "t-live", 1);
    // Valid rows + baseline checkpoint (run_id IS NULL) on live thread
    yield* insertAttempt("att-live-valid", "t-live", "run-live-1");
    yield* insertCheckpoint("cp-live-valid", "t-live", "scope-live", "run-live-1", 1);
    yield* insertCheckpoint("cp-live-baseline", "t-live", "scope-live", null, 0);
    // Orphan rows on live thread (must be removed)
    yield* insertAttempt("att-live-orphan", "t-live", "run-live-stale");
    yield* insertCheckpoint("cp-live-orphan", "t-live", "scope-live", "run-live-stale", 99);
    // Orphan rows on deleted thread (must be preserved for usage history)
    yield* insertAttempt("att-deleted-orphan", "t-deleted", "run-deleted-1");
    yield* insertCheckpoint("cp-deleted-orphan", "t-deleted", "scope-deleted", "run-deleted-1", 1);

    const result = yield* repairOrphanRunProjections;
    assert.deepStrictEqual(result, { runAttempts: 1, checkpoints: 1 });

    const attempts = yield* sql<{ readonly attempt_id: string }>`
      SELECT attempt_id FROM orchestration_v2_projection_run_attempts ORDER BY attempt_id`;
    assert.deepStrictEqual(attempts.map((r) => r.attempt_id), ["att-deleted-orphan", "att-live-valid"]);

    const checkpoints = yield* sql<{ readonly checkpoint_id: string }>`
      SELECT checkpoint_id FROM orchestration_v2_projection_checkpoints ORDER BY checkpoint_id`;
    assert.deepStrictEqual(checkpoints.map((r) => r.checkpoint_id), [
      "cp-deleted-orphan", "cp-live-baseline", "cp-live-valid",
    ]);

    // Idempotent second run
    assert.deepStrictEqual(yield* repairOrphanRunProjections, { runAttempts: 0, checkpoints: 0 });
  }).pipe(Effect.provide(layer)));

it.effect("ProjectionStore replaces stale run_attempt and checkpoint rows occupying the same unique slot", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const now = DateTime.makeUnsafe("2026-12-15T05:00:00.000Z");
    const threadId = ThreadId.make("t-reused-slot");
    const runId = RunId.make("run:thread:t-reused-slot:ordinal:133");
    const scopeId = CheckpointScopeId.make("scope:t-reused-slot:root");
    const nodeId = NodeId.make("node:new-133");
    const providerInstanceId = ProviderInstanceId.make("rubato");
    const providerThreadId = ProviderThreadId.make("pt:t-reused-slot");

    // Seed stale rows with legacy deterministic ids occupying the same unique slots.
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts (
      attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider, provider_instance_id,
      provider_thread_id, status, payload_json
    ) VALUES (
      'run-attempt:legacy-deterministic:133', ${threadId}, ${runId}, 1, 'node:old-133',
      'rubato', 'rubato', ${providerThreadId}, 'completed', '{}'
    )`;
    yield* sql`INSERT INTO orchestration_v2_projection_checkpoints (
      checkpoint_id, thread_id, scope_id, run_id, node_id, ordinal_within_scope, app_run_ordinal,
      status, captured_at, payload_json
    ) VALUES (
      'checkpoint:legacy-deterministic:133', ${threadId}, ${scopeId}, ${runId}, 'node:old-133',
      133, 133, 'ready', '2026-11-03T12:00:00.000Z', '{}'
    )`;

    const newAttemptId = RunAttemptId.make("run-attempt:random-nanoid-133:1");
    const newCheckpointId = CheckpointId.make("checkpoint:random-nanoid-133");

    yield* store.apply({
      id: EventId.make("event:new-attempt-133"),
      type: "run-attempt.created",
      threadId,
      runId,
      nodeId,
      driver: ProviderDriverKind.make("rubato-pi"),
      occurredAt: now,
      payload: {
        id: newAttemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    });

    yield* store.apply({
      id: EventId.make("event:new-checkpoint-133"),
      type: "checkpoint.captured",
      threadId,
      occurredAt: now,
      payload: {
        id: newCheckpointId,
        threadId,
        scopeId,
        runId,
        nodeId,
        parentCheckpointId: null,
        ordinalWithinScope: 133,
        appRunOrdinal: 133,
        ref: CheckpointRef.make("refs/t3/t-reused-slot/133"),
        status: "ready",
        files: [],
        capturedAt: now,
      },
    });

    const attempts = yield* sql<{ readonly attempt_id: string }>`
      SELECT attempt_id FROM orchestration_v2_projection_run_attempts WHERE run_id = ${runId}`;
    assert.deepStrictEqual(attempts.map((r) => r.attempt_id), [newAttemptId]);

    const checkpoints = yield* sql<{ readonly checkpoint_id: string }>`
      SELECT checkpoint_id FROM orchestration_v2_projection_checkpoints WHERE scope_id = ${scopeId}`;
    assert.deepStrictEqual(checkpoints.map((r) => r.checkpoint_id), [newCheckpointId]);
  }).pipe(Effect.provide(layer)));
