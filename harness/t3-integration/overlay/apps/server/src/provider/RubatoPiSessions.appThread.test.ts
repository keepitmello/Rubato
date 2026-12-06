// Which app thread shows an agent's host session (/rubato/board-threads, the sidebar's Working
// agents): a Pi session through its provider binding, and a team an AGY thread leads, which records
// the app thread's own id as its lead session.
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it } from "vite-plus/test";
import { appThreadOfSession } from "./RubatoPiSessions.ts";

it("finds a Pi session's thread and an AGY lead's own thread, never a deleted one", async () => {
  await Effect.runPromise(Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, deleted_at TEXT, active_provider_thread_id TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id TEXT, thread_id TEXT, driver TEXT, payload_json TEXT, updated_at TEXT)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('pi-thread', NULL, 'pt-1'), ('agy-thread', NULL, 'pt-2'), ('gone', '2026-12-01', NULL)`;
    const native = (id: string) => JSON.stringify({ nativeThreadRef: { nativeId: id } });
    yield* sql`INSERT INTO orchestration_v2_projection_provider_threads VALUES
      ('pt-1', 'pi-thread', 'rubato-pi', ${native("01a24b7e-pi-session")}, '2026-12-06'),
      ('pt-2', 'agy-thread', 'antigravity', ${native("agy-cascade-1")}, '2026-12-06'),
      ('pt-3', 'gone', 'rubato-pi', ${native("01a2-gone-session")}, '2026-12-01')`;

    expect(yield* appThreadOfSession("01a24b7e-pi-session")).toBe("pi-thread");
    // A team an AGY thread leads records the app thread itself as its lead session.
    expect(yield* appThreadOfSession("agy-thread")).toBe("agy-thread");
    expect(yield* appThreadOfSession("agy-cascade-1")).toBe("agy-thread");
    expect(yield* appThreadOfSession("01a2-gone-session")).toBeNull();
    expect(yield* appThreadOfSession("gone")).toBeNull();
    expect(yield* appThreadOfSession("unknown")).toBeNull();
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))));
});
