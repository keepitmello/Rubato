import type { OrchestrationV2StoredEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { OrchestratorV2 } from "./orchestration-v2/Orchestrator.ts";

// Keep acknowledged references as both dedupe keys and the per-companion high-water mark.
// No message bodies, credentials, or polling timestamps are stored here.
export const makeExternalQueue = Effect.fn("external.queue")(function* (enabledIds: () => Promise<string[]>) {
  const sql = yield* SqlClient.SqlClient;
  const orchestra = yield* OrchestratorV2;
  yield* sql.withTransaction(Effect.gen(function* () {
    yield* sql`CREATE TABLE IF NOT EXISTS external_companion_follows (
      companion_id TEXT NOT NULL, lead_id TEXT NOT NULL, created_here INTEGER NOT NULL,
      watching INTEGER NOT NULL, after_sequence INTEGER NOT NULL, PRIMARY KEY(companion_id,lead_id))`;
    yield* sql`CREATE TABLE IF NOT EXISTS external_companion_events (
      companion_id TEXT NOT NULL, seq INTEGER NOT NULL, lead_id TEXT NOT NULL, source_key TEXT NOT NULL,
      kind TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, acked_at TEXT,
      PRIMARY KEY(companion_id,seq), UNIQUE(companion_id,lead_id,source_key))`;
    yield* sql`CREATE INDEX IF NOT EXISTS external_companion_pending ON external_companion_events(companion_id,seq) WHERE acked_at IS NULL`;
  }));
  const enabled = Effect.tryPromise({ try: enabledIds, catch: () => "Registry unavailable" });
  const flags = Effect.fn("external.flags")(function* (id: string) {
    const rows = yield* sql<{ lead_id: string; created_here: number; watching: number }>`SELECT lead_id,created_here,watching FROM external_companion_follows WHERE companion_id=${id}`;
    return rows.map(row => ({ leadId: row.lead_id, owned: !!row.created_here, watching: !!row.watching }));
  });
  // Capture the boundary in the INSERT itself. SQLite serializes this with event commits
  // and consumption; there is no gap between reading the sequence and subscribing.
  const watch = Effect.fn("external.watch")(function* (id: string, lead: string, watching: boolean, createdHere = false) {
    yield* sql`INSERT INTO external_companion_follows VALUES(${id},${lead},${+createdHere},${+watching},
      (SELECT coalesce(max(sequence),0) FROM orchestration_v2_events))
      ON CONFLICT(companion_id,lead_id) DO UPDATE SET watching=excluded.watching, after_sequence=excluded.after_sequence
      WHERE excluded.created_here=0 AND external_companion_follows.watching<>excluded.watching`;
    if (!watching) yield* sql`UPDATE external_companion_events SET acked_at=CURRENT_TIMESTAMP WHERE companion_id=${id} AND lead_id=${lead} AND acked_at IS NULL`;
  }, sql.withTransaction);
  const resume = (id: string) => sql`UPDATE external_companion_follows SET after_sequence=(SELECT coalesce(max(sequence),0) FROM orchestration_v2_events) WHERE companion_id=${id}`;
  const remove = Effect.fn("external.remove")(function* (id: string) {
    yield* sql`DELETE FROM external_companion_follows WHERE companion_id=${id}`;
    yield* sql`DELETE FROM external_companion_events WHERE companion_id=${id}`;
  }, sql.withTransaction);
  const ingest = Effect.fn("external.ingest")(function* ({ event, sequence }: OrchestrationV2StoredEvent) {
    const lead = event.threadId;
    if (event.type === "thread.deleted") {
      yield* sql`UPDATE external_companion_events SET acked_at=CURRENT_TIMESTAMP WHERE lead_id=${lead} AND acked_at IS NULL`;
      yield* sql`DELETE FROM external_companion_follows WHERE lead_id=${lead}`;
      return;
    }
    if (event.type !== "run.updated" && event.type !== "runtime-request.updated") return;
    const rows = yield* sql<{ companion_id: string }>`SELECT companion_id FROM external_companion_follows WHERE lead_id=${lead} AND watching=1 AND after_sequence<${sequence}`;
    if (!rows.length) return;
    const ids = yield* enabled;
    const source = `${event.type === "run.updated" ? "run" : "request"}:${event.payload.id}`;
    let kind: string | null = null;
    if (event.type === "run.updated") {
      const status = event.payload.status;
      if (status === "completed" || status === "failed") kind = status;
      if (status === "interrupted" || status === "cancelled") kind = "stopped";
    } else {
      const request = event.payload;
      if (request.status === "pending" && request.responseCapability.type !== "not_resumable" &&
          request.kind !== "auth_refresh" && request.kind !== "dynamic_tool_call") {
        kind = request.kind === "user_input" ? "question" : "approval";
      } else {
        yield* sql`UPDATE external_companion_events SET acked_at=CURRENT_TIMESTAMP WHERE lead_id=${lead} AND source_key=${source} AND acked_at IS NULL`;
      }
    }
    for (const { companion_id: id } of rows) {
      if (!ids.includes(id)) continue;
      if (kind) yield* sql`INSERT OR IGNORE INTO external_companion_events(companion_id,seq,lead_id,source_key,kind)
        SELECT ${id},coalesce(max(seq),0)+1,${lead},${source},${kind} FROM external_companion_events WHERE companion_id=${id}`;
      yield* sql`UPDATE external_companion_follows SET after_sequence=${sequence} WHERE companion_id=${id} AND lead_id=${lead}`;
    }
  }, sql.withTransaction);
  const consume = Effect.gen(function* () {
    const cursors = yield* sql<{ companion_id: string; cursor: number }>`SELECT companion_id,min(after_sequence) AS cursor FROM external_companion_follows WHERE watching=1 GROUP BY companion_id`;
    const ids = cursors.length ? yield* enabled : [];
    const boundaries = cursors.filter(r => ids.includes(r.companion_id)).map(r => r.cursor);
    const afterSequence = boundaries.length ? Math.min(...boundaries) : 0;
    // On an empty registry use the earliest of a concurrent first watch and the current head.
    const start = boundaries.length ? afterSequence : (yield* sql<{ cursor: number }>`SELECT coalesce(min(after_sequence),(SELECT coalesce(max(sequence),0) FROM orchestration_v2_events)) AS cursor FROM external_companion_follows WHERE watching=1`)[0]!.cursor;
    yield* Stream.runForEach(orchestra.streamStoredEventsFrom({ afterSequence: start }), stored => {
      const type = stored.event.type;
      return type === "run.updated" || type === "runtime-request.updated" || type === "thread.deleted" ? ingest(stored) : Effect.void;
    });
  });
  yield* Effect.forkScoped(consume.pipe(Effect.catchCause(() => Effect.sleep("3 seconds")), Effect.forever));
  // Re-check the projection even if resolution arrived while paused or the consumer is catching up.
  // The signal path is a single read, including when a question is stale.
  const pending = sql`acked_at IS NULL AND (source_key NOT LIKE 'request:%' OR EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runtime_requests r WHERE r.thread_id=lead_id
      AND r.runtime_request_id=substr(source_key,9) AND r.status='pending'
      AND json_extract(r.payload_json,'$.responseCapability.type') <> 'not_resumable'))`;
  const signal = Effect.fn("external.signal")(function* (id: string) {
    const [row] = yield* sql<{ pending: number; seq: number }>`SELECT EXISTS(SELECT 1 FROM external_companion_events WHERE companion_id=${id} AND ${pending}) AS pending,
      coalesce((SELECT max(seq) FROM external_companion_events WHERE companion_id=${id}),0) AS seq`;
    return { hasPending: !!row?.pending, seq: row?.seq ?? 0 };
  });
  const events = Effect.fn("external.events")(function* (id: string, limit: number) {
    const rows = yield* sql<{ seq: number; lead_id: string; kind: string; source_key: string }>`SELECT seq,lead_id,kind,source_key FROM external_companion_events WHERE companion_id=${id} AND ${pending} ORDER BY seq LIMIT ${limit}`;
    return rows.map(({ seq, lead_id: leadId, kind, source_key: key }) => ({ eventId: `${id}:${seq}`, seq, leadId, kind,
      ...(key.startsWith("run:") ? { runId: key.slice(4) } : { requestId: key.slice(8) }), summary: `Lead ${kind}` }));
  });
  const ack = Effect.fn("external.ack")(function* (id: string, eventId: string) {
    const seq = Number(eventId.slice(id.length + 1));
    if (!Number.isSafeInteger(seq) || seq < 1 || eventId !== `${id}:${seq}`) return yield* Effect.fail("Invalid event id");
    yield* sql`UPDATE external_companion_events SET acked_at=CURRENT_TIMESTAMP WHERE companion_id=${id} AND seq=${seq} AND acked_at IS NULL`;
    return { eventId, acknowledged: true };
  });
  return { flags, watch, signal, events, ack, resume, remove };
});
export type ExternalQueue = Effect.Success<ReturnType<typeof makeExternalQueue>>;
