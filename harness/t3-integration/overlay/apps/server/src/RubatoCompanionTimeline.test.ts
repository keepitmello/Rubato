// @effect-diagnostics globalDateInEffect:off -- local-calendar fixtures
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { HttpServerRequest } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as EventStore from "./orchestration-v2/EventStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { buildBoundedThreadProjection } from "./orchestration-v2/threadHistoryPaging.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as Importer from "./provider/RubatoThreadImporter.ts";
import { timelineIdleMs, timelineRequest } from "./RubatoCompanion.ts";
import { decideEvent, eventLimit, parseDecision, type RoomEvent } from "./RubatoCompanionEvents.ts";
import { installTimeline, readEvents, readTimeline, registerRoom, WINDOW_SECONDS } from "./RubatoCompanionTimeline.ts";
import { queueBackfill, runTimelineJob } from "./RubatoCompanionTimelineWorker.ts";

const db = SqlitePersistence.layerMemory;
const stores = Layer.mergeAll(db, EventStore.layer.pipe(Layer.provideMerge(db)), ProjectionStore.layer.pipe(Layer.provideMerge(db)));
const sink = Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores)), IdAllocator.layer);
const layer = Importer.layer.pipe(Layer.provideMerge(sink), Layer.provideMerge(NodeCrypto.layer));
const at = (hour: number, minute = 0, day = 12) => new Date(2025, 4, day, hour, minute).toISOString();
const room = { threadId: "room", windows: [] };
const dayKey = "2025-05-12";
const milestone = (kind: "user" | "companion" = "user") => ({
  action: "new" as const, kind, start: 0, title: kind === "user" ? "출근" : "리서치 완료", summary: "기록한 내용",
});
const makeMessage = (i: number, day = 12) => ({
  role: i % 2 === 0 ? "user" as const : "assistant" as const, text: `아침 ${i}`, createdAt: at(8, i, day),
});
const seed = (sql: SqlClient.SqlClient, count = 7) => Effect.gen(function* () {
  yield* installTimeline(sql);
  for (let i = 0; i < count; i++) yield* add(sql, `m${i}`, makeMessage(i));
  yield* registerRoom(sql, room.threadId, "session", "segno");
});
const add = (sql: SqlClient.SqlClient, id: string,
  message: { role: string; createdAt: string; text: string }, streaming = false, run: string | null = null) =>
  sql`INSERT INTO orchestration_v2_projection_messages
    (message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
    VALUES (${id},${room.threadId},${run},${message.role},${streaming ? 1 : 0},${message.createdAt},${message.createdAt},
      ${JSON.stringify(message)})`;
const settle = (sql: SqlClient.SqlClient) => sql`UPDATE rubato_companion_progress SET due=0 WHERE due IS NOT NULL`;

describe("sparse landmarks", () => {
  it("rejects malformed output, unsupported actions and anchors outside the burst", () => {
    for (const raw of ["", "```json\n{}\n```", "null", '{"action":"ignore","title":"bad"}',
      JSON.stringify({ ...milestone(), start: 2 }), JSON.stringify({ ...milestone(), kind: "bot" }),
      JSON.stringify({ ...milestone(), title: "a\nb" })]) expect(parseDecision(raw, 2)).toBeNull();
    expect(parseDecision('{"action":"ignore"}', 1)).toEqual({ action: "ignore" });
  });
  it("unwraps only one complete JSON or plain fence without relaxing validation", () => {
    const raw = JSON.stringify(milestone());
    for (const tag of ["json", ""]) {
      expect(parseDecision(" ```" + tag + "\r\n" + raw + "\r\n``` ", 1)).toEqual(milestone());
    }
    for (const invalid of ["```json\n" + raw + "\n```", JSON.stringify({ ...milestone(), start: "0" }),
      JSON.stringify({ ...milestone(), title: "x".repeat(49) }), JSON.stringify({ ...milestone(), extra: true }),
      JSON.stringify({ ...milestone(), summary: "x".repeat(161) })]) {
      expect(parseDecision("```json\n" + invalid + "\n```", 1)).toBeNull();
    }
    expect(parseDecision("note\n```json\n" + raw + "\n```", 1)).toBeNull();
  });
  it("bounds over-eager output by real message count, cooldown and the daily cap", () => {
    for (const total of [3, 7, 14, 21, 24, 100]) {
      const events: RoomEvent[] = [];
      for (let i = 0; i < total; i++) {
        const event = decideEvent({ ...room, dayKey, total, events, previous: undefined, decision: milestone(),
          burst: [{ ...makeMessage(i), createdAt: at(0, i * 10), entryId: `${i}` }] });
        if (event) events.push(event);
      }
      expect(events.length).toBe(eventLimit(total));
      expect(events.length / total).toBeLessThanOrEqual(0.15);
      expect(events.length).toBeLessThanOrEqual(4);
      expect(events[1]?.startEntryId ?? "6").toBe("6");
    }
  });
});

it.live("backs off empty timelines but wakes for the next fixed deadline", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* installTimeline(sql);
    expect(yield* timelineIdleMs(sql)).toBe(30_000);
    yield* seed(sql);
    yield* sql`UPDATE rubato_companion_progress SET due=unixepoch()+4`;
    expect(yield* timelineIdleMs(sql)).toBeLessThanOrEqual(4000);
    yield* settle(sql);
    expect(yield* timelineIdleMs(sql)).toBe(500);
  }).pipe(Effect.provide(db)));

it.live("classifies fixed windows; sends only new text and events; continue and rename keep one anchor", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(sql);
    yield* installTimeline(sql);
    yield* registerRoom(sql, room.threadId, "session", "segno");
    const prompts: string[] = [];
    const replies = [milestone(), { action: "continue" }, { action: "rename", title: "회사 도착", summary: "도착했어" },
      milestone("companion"), { action: "ignore" }];
    const bridge = { generateText: async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      return JSON.stringify(replies.shift());
    } };
    expect(yield* runTimelineJob(sql, bridge)).toBe(false);
    expect(WINDOW_SECONDS).toBe(3_600);
    yield* settle(sql);
    yield* runTimelineJob(sql, bridge);
    yield* add(sql, "m7", makeMessage(7), true);
    yield* add(sql, "system", { ...makeMessage(8), role: "system", text: "hidden" });
    yield* add(sql, "empty", { ...makeMessage(8), text: "" });
    expect(yield* runTimelineJob(sql, bridge)).toBe(false);
    yield* sql`UPDATE orchestration_v2_projection_messages SET streaming=0 WHERE message_id='m7'`;
    yield* settle(sql);
    yield* runTimelineJob(sql, bridge);
    expect(JSON.parse(prompts[1]!)).toMatchObject({ events: [{ title: "출근" }], burst: [{ text: "아침 7" }] });
    expect(prompts[1]).not.toContain("아침 0");
    yield* add(sql, "m8", makeMessage(8));
    yield* settle(sql);
    yield* runTimelineJob(sql, bridge);
    for (let i = 9; i < 14; i++) yield* add(sql, `m${i}`, { ...makeMessage(i), createdAt: at(12, i) });
    yield* settle(sql);
    yield* runTimelineJob(sql, bridge);
    yield* add(sql, "m14", { ...makeMessage(14), createdAt: at(13, 0) });
    yield* settle(sql);
    yield* runTimelineJob(sql, bridge);
    expect(yield* runTimelineJob(sql, bridge)).toBe(false);
    expect(prompts).toHaveLength(5);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toMatchObject([
      { title: "회사 도착", kind: "user", source: "model", startEntryId: "m0", endEntryId: "m8" },
      { kind: "companion", startEntryId: "m9", endEntryId: "m13" },
    ]);
    const timeline = yield* readTimeline(sql, room, { query: "아침" });
    expect(timeline.matches).toHaveLength(15);
    expect(timeline.ticks.map(tick => tick.event?.title)).toEqual([
      ...Array(9).fill("회사 도착"), ...Array(5).fill("리서치 완료"), undefined,
    ]);
    expect(timeline.ticks[8]?.event).toMatchObject({ source: "model", startEntryId: "m0" });
    expect(timeline.days).toMatchObject([{ turnCount: 15, eventCount: 2, matchCount: 15, indexStatus: "indexed" }]);
  }).pipe(Effect.provide(db)));

it.live("offline gaps, Dream retry, historical inserts, rewinds and a stale in-flight answer", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(sql);
    for (let i = 7; i < 14; i++) yield* add(sql, `m${i}`, { ...makeMessage(i), createdAt: at(13, i) }, false, "later");
    yield* settle(sql);
    yield* runTimelineJob(sql, { generateText: () => Promise.reject(new Error("offline")) });
    const offline = yield* readTimeline(sql, room, {});
    expect(offline.days[0]?.indexStatus).toBe("fallback");
    expect(offline.ticks[0]?.event).toMatchObject({ source: "fallback", title: "", summary: "" });
    expect(offline.ticks[1]?.event).toBeUndefined();
    expect(yield* readEvents(sql, room.threadId, dayKey)).toMatchObject([
      { source: "fallback", startEntryId: "m0" }, { source: "fallback", startEntryId: "m7" },
    ]);
    expect(yield* queueBackfill(sql, room.threadId, { overnight: true })).toHaveLength(1);
    const bridge = { generateText: async () => JSON.stringify(milestone()) };
    expect(yield* runTimelineJob(sql, bridge)).toBe(true);
    expect(yield* runTimelineJob(sql, bridge)).toBe(false);
    expect(yield* queueBackfill(sql, room.threadId, { overnight: true })).toHaveLength(0);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toMatchObject([{ source: "model", endEntryId: "m13" }]);
    yield* add(sql, "missed", { ...makeMessage(0), createdAt: at(7, 59) });
    yield* settle(sql);
    yield* runTimelineJob(sql, bridge);
    expect((yield* readEvents(sql, room.threadId, dayKey))[0]?.startEntryId).toBe("missed");
    yield* add(sql, "m14", { ...makeMessage(14), createdAt: at(14) });
    yield* settle(sql);
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    yield* runTimelineJob(sql, { generateText: async () => {
      await run(sql`INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
        VALUES ('later','room',1,'rubato','rolled_back',${at(13)},'{}')`);
      return JSON.stringify(milestone());
    } });
    expect(yield* readEvents(sql, room.threadId, dayKey)).toHaveLength(0);
    expect((yield* readTimeline(sql, room, {})).ticks).toHaveLength(9);
    yield* settle(sql);
    yield* runTimelineJob(sql, bridge);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toHaveLength(1);
    yield* sql`UPDATE orchestration_v2_projection_messages SET run_id='later' WHERE message_id='missed'`;
    expect((yield* readTimeline(sql, room, {})).ticks).toHaveLength(8);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toHaveLength(0);
  }).pipe(Effect.provide(db)));

for (const model of ["native", "agy/main/test"]) {
  it.live(`${model}: actual imported room, session/CLI lookup, cross-day search and throughEntryId jump; refuses ordinary threads`, () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const importer = yield* Importer.RubatoThreadImporter;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* installTimeline(sql);
      const threadId = ThreadId.make(room.threadId);
      for (const id of [threadId, ThreadId.make("ordinary")]) {
        yield* importer.importPiSessionThread({
          projectId: ProjectId.make("project"), threadId: id, sessionId: `session-${id}`, title: "test",
          modelSelection: { instanceId: ProviderInstanceId.make("rubato"), model },
          runtimeMode: "full-access", interactionMode: "default", createdAt: at(7, 59, 1),
          messages: Array.from({ length: 80 }, (_, i) => ({
            ...makeMessage(i % 8, 1 + Math.floor(i / 8)),
            text: i === 0 || i === 75 ? "오늘 Lunch 회의" : i === 4 ? "[voice] call only" : "…",
          })),
        });
      }
      const bridge = { companionSession: async (id: string) => id === "session-room",
        roomCallWindows: () => [{ from: at(8, 2, 1), to: at(8, 4, 1) }] };
      const wake = yield* Queue.dropping<void>(1);
      const request = (action: "timeline" | "timeline-backfill", body: unknown) =>
        timelineRequest(HttpServerRequest.fromWeb(new Request(`http://localhost/rubato/companion/${action}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        })), action, sql, bridge, wake);
      expect((yield* request("timeline", { threadId: "ordinary" })).status).toBe(404);
      expect((yield* request("timeline-backfill", { sessionId: "session-ordinary" })).status).toBe(404);
      expect((yield* request("timeline", { sessionId: "session-room", query: "회의" })).status).toBe(200);
      const timeline = yield* readTimeline(sql, { threadId, windows: bridge.roomCallWindows() }, { query: "lunch" });
      expect(timeline.days).toHaveLength(10);
      expect(timeline.ticks).toHaveLength(8);
      expect(timeline.days[0]).toMatchObject({ dayKey: "2025-05-01", matchCount: 1, turnCount: 7, indexStatus: "missing" });
      expect(timeline.days.at(-1)).toMatchObject({ dayKey: "2025-05-10", matchCount: 1, indexStatus: "pending" });
      expect(timeline.matches).toHaveLength(2);
      const older = timeline.matches[0]!;
      expect(timeline.days[0]?.firstEntryId).toBe(older.entryId);
      const page = yield* readTimeline(sql, { threadId, windows: bridge.roomCallWindows() }, { dayKey: older.dayKey, query: "call" });
      expect(page.matches).toHaveLength(0);
      expect(page.ticks[0]?.entryId).toBe(older.entryId);
      expect((yield* readTimeline(sql, room, { query: "회" })).matches).toHaveLength(2);
      expect((yield* readTimeline(sql, room, { query: '" OR "' })).matches).toHaveLength(0);
      const window = yield* store.getThreadSnapshotWindow(threadId, { rowLimit: 12, userTurnLimit: 6 });
      const bounded = buildBoundedThreadProjection(window);
      expect(bounded.historyCursor).not.toBeNull();
      const jump = yield* store.getThreadHistoryPage(threadId, bounded.historyCursor!, older.entryId, true);
      expect(jump.items.some(({ item }) => "messageId" in item && item.messageId === older.entryId)).toBe(true);
      const assistant = page.ticks[1]!;
      expect(assistant.role).toBe("assistant");
      const reply = yield* store.getThreadHistoryPage(threadId, bounded.historyCursor!, assistant.entryId, true);
      expect(reply.items.some(({ item }) => item.type === "assistant_message" &&
        item.id !== assistant.entryId && item.messageId === assistant.entryId)).toBe(true);
      expect(Queue.takeUnsafe(wake)).toBeUndefined();
      expect((yield* request("timeline-backfill", { sessionId: "session-room", overnight: true })).status).toBe(200);
      expect(Queue.takeUnsafe(wake)).toBeDefined();
      expect(yield* sql`SELECT * FROM rubato_companion_progress`).toHaveLength(10);
      expect(yield* queueBackfill(sql, threadId, { dayKey: older.dayKey, force: true })).toHaveLength(1);
      expect(yield* queueBackfill(sql, threadId, { force: true })).toHaveLength(10);
      expect(yield* sql`SELECT * FROM rubato_companion_ticks WHERE thread_id='ordinary'`).toHaveLength(0);
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at=${at(9)} WHERE thread_id=${threadId}`;
      expect((yield* request("timeline", { threadId })).status).toBe(404);
      expect(yield* sql`SELECT * FROM rubato_companion_ticks`).toHaveLength(0);
      expect(yield* sql`SELECT * FROM rubato_companion_progress`).toHaveLength(0);
    }).pipe(Effect.provide(layer)));
}

it.live("keeps the first deadline and commits a full window despite appends during the call", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(sql, 0);
    yield* add(sql, "m0", { ...makeMessage(0), text: "a".repeat(900) });
    const remaining = () => sql<{ seconds: number }>`SELECT due-unixepoch() AS seconds FROM rubato_companion_progress`;
    expect((yield* remaining())[0]?.seconds).toBeGreaterThanOrEqual(WINDOW_SECONDS - 1);
    yield* sql`UPDATE rubato_companion_progress SET due=unixepoch()+120`;
    for (let i = 1; i < 25; i++) yield* add(sql, `m${i}`, { ...makeMessage(i), createdAt: at(8, i + 22) });
    expect((yield* remaining())[0]?.seconds).toBeLessThanOrEqual(120);
    expect(yield* runTimelineJob(sql, null)).toBe(false);
    yield* settle(sql);
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const sizes: number[] = [];
    const bridge = { generateText: async ({ prompt, systemPrompt, timeoutMs }: {
      prompt: string; systemPrompt?: string; timeoutMs?: number;
    }) => {
      expect(timeoutMs).toBe(300_000);
      expect(systemPrompt).toMatch(/follow-up, revision or final step.*prefer .*rename/);
      const { burst } = JSON.parse(prompt);
      sizes.push(burst.length);
      if (sizes.length === 1) {
        expect(burst[0].text).toHaveLength(800);
        await run(add(sql, "later", { ...makeMessage(25), createdAt: at(9) }));
        return JSON.stringify(milestone());
      }
      return '{"action":"ignore"}';
    } };
    expect(yield* runTimelineJob(sql, bridge)).toBe(true);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toMatchObject([{ source: "model", endEntryId: "m24" }]);
    expect((yield* remaining())[0]?.seconds).toBeGreaterThanOrEqual(WINDOW_SECONDS - 1);
    expect(yield* runTimelineJob(sql, bridge)).toBe(false);
    expect(yield* queueBackfill(sql, room.threadId, { dayKey })).toHaveLength(1);
    expect(yield* runTimelineJob(sql, bridge)).toBe(true);
    expect(sizes).toEqual([25, 1]);
  }).pipe(Effect.provide(db)));

it.live("replays a timed-out one-slot window on the next append with no fallback anchor or cooldown", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(sql, 0);
    yield* add(sql, "m0", { ...makeMessage(0), text: "# **오늘**\n- *확인* `[문서](https://example.org)`" });
    for (let i = 1; i < 7; i++) yield* add(sql, `m${i}`, makeMessage(i));
    yield* settle(sql);
    yield* runTimelineJob(sql, { generateText: async () => { throw new Error("timeout"); } });
    expect(yield* sql`SELECT processed,retry FROM rubato_companion_progress`).toEqual([{ processed: 0, retry: 1 }]);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toMatchObject([
      { source: "fallback", title: "오늘 확인 문서", summary: "오늘 확인 문서" },
    ]);
    yield* add(sql, "m7", makeMessage(7));
    yield* settle(sql);
    yield* runTimelineJob(sql, { generateText: async ({ prompt }) => {
      const data = JSON.parse(prompt);
      expect(data.events).toEqual([]);
      expect(data.burst).toHaveLength(8);
      return JSON.stringify({ ...milestone("companion"), start: 1 });
    } });
    expect(yield* readEvents(sql, room.threadId, dayKey)).toMatchObject([
      { source: "model", kind: "companion", startEntryId: "m1" },
    ]);
    expect(yield* sql`SELECT processed,retry FROM rubato_companion_progress`).toEqual([{ processed: 8, retry: 0 }]);
  }).pipe(Effect.provide(db)));

it.live("runs an expired window as soon as seven real bubbles are eligible", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(sql, 6);
    yield* settle(sql);
    const bridge = { generateText: async () => JSON.stringify(milestone()) };
    yield* runTimelineJob(sql, bridge);
    expect(yield* runTimelineJob(sql, bridge)).toBe(false);
    yield* add(sql, "m6", makeMessage(6));
    expect(yield* runTimelineJob(sql, bridge)).toBe(true);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toMatchObject([{ source: "model", endEntryId: "m6" }]);
  }).pipe(Effect.provide(db)));

it.live("drops an in-flight answer if a late insert changes the prefix; bounds large replays", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(sql, 62);
    yield* settle(sql);
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const sizes: number[] = [];
    const bridge = { generateText: async ({ prompt }: { prompt: string }) => {
      sizes.push(JSON.parse(prompt).burst.length);
      if (sizes.length === 1) await run(add(sql, "missed", { ...makeMessage(0), createdAt: at(7, 59) }));
      return JSON.stringify(milestone());
    } };
    yield* runTimelineJob(sql, bridge);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toHaveLength(0);
    yield* runTimelineJob(sql, bridge);
    yield* runTimelineJob(sql, bridge);
    expect(yield* runTimelineJob(sql, bridge)).toBe(false);
    expect(sizes).toEqual([60, 60, 3]);
    expect((yield* readEvents(sql, room.threadId, dayKey))[0]?.startEntryId).toBe("missed");
  }).pipe(Effect.provide(db)));

it.live("upgrades old fallback cursors and removes provisional text even if Dream returns ignore", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(sql);
    yield* settle(sql);
    yield* runTimelineJob(sql, null);
    for (const name of ["tick_INSERT", "tick_UPDATE", "tick_DELETE", "rollback_INSERT", "rollback_UPDATE"]) {
      yield* sql.unsafe(`DROP TRIGGER rubato_companion_${name}`);
    }
    yield* sql`ALTER TABLE rubato_companion_progress DROP COLUMN next_due`;
    yield* sql`UPDATE rubato_companion_progress SET processed=7`;
    yield* installTimeline(sql);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toHaveLength(0);
    expect(yield* sql`SELECT rebuild FROM rubato_companion_progress`).toEqual([{ rebuild: 1 }]);
    yield* queueBackfill(sql, room.threadId, { overnight: true });
    yield* runTimelineJob(sql, null);
    expect(yield* readEvents(sql, room.threadId, dayKey)).toHaveLength(1);
    yield* queueBackfill(sql, room.threadId, { overnight: true });
    yield* runTimelineJob(sql, { generateText: async () => '{"action":"ignore"}' });
    expect(yield* readEvents(sql, room.threadId, dayKey)).toHaveLength(0);
    expect(yield* sql`SELECT processed,retry FROM rubato_companion_progress`).toEqual([{ processed: 7, retry: 0 }]);
  }).pipe(Effect.provide(db)));
