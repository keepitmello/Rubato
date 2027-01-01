// @effect-diagnostics nodeBuiltinImport:off
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { CommandId, ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { OrchestratorV2 } from "./orchestration-v2/Orchestrator.ts";
import { appThreadOfSession, piSessionOfThread, rubatoBridge, threadOfPiSession } from "./provider/RubatoPiSessions.ts";
import type { ProviderInstanceRegistry } from "./provider/ProviderInstanceRegistry.ts";
import type { PiBridge } from "./provider/Drivers/RubatoPiDriver.ts";
import { companionAppsRoute } from "./RubatoCompanionApps.ts";
import { installTimeline, readTimeline, registerRoom } from "./RubatoCompanionTimeline.ts";
import { queueBackfill, runTimelineJob } from "./RubatoCompanionTimelineWorker.ts";
import { rubatoCompanionLeadSessions } from "./provider/RubatoPiInventory.ts";
import { answerFromService, authorized, type ServiceSpec } from "./RubatoServiceRoute.ts";
import * as ServerSettings from "./serverSettings.ts";

// Settings > Companion and the rail's Segno button. The companion's settings,
// prompt pieces and conversation live in the Rubato checkout's harness/companion
// (src/companion/service.mjs answers for them). Some actions are answered here
// instead, from this server's own records: which T3 thread shows the companion's
// session, since only this server knows which thread runs in which Pi session
// (companionThread below), what Segno said in a run that just ended (segnoSaid),
// and the timeline of visible messages across that thread's entire history.
const spec: ServiceSpec = {
  route: "/rubato/companion",
  file: "companion/service.mjs",
  service: "companionService",
  handler: "handleCompanionRequest",
  name: "companion",
};

// SQL triggers schedule fixed windows an hour ahead. Explicit backfills can
// become due immediately; keep one signal even if the worker is still busy.
export const timelineIdleMs = (sql: SqlClient.SqlClient) =>
  sql<{ seconds: number | null }>`
    SELECT MIN(p.due) - unixepoch() AS seconds FROM rubato_companion_progress p
    JOIN rubato_companion_rooms r ON p.thread_id=r.thread_id WHERE p.due IS NOT NULL
  `.pipe(Effect.map(([row]) => Math.max(500, Math.min(30, row?.seconds ?? 30) * 1000)));

const roomRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const orchestrator = yield* OrchestratorV2;
    const crypto = yield* SecureRandom.SecureRandom;
    const services = yield* Effect.context<SqlClient.SqlClient | ProviderInstanceRegistry>();
    const timelineReady =
      typeof sql.withTransaction === "function"
        ? yield* installTimeline(sql).pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("Companion timeline unavailable", { cause }).pipe(Effect.as(false)),
            ),
          )
        : false;
    const wake = yield* Queue.dropping<void>(1);
    if (timelineReady) {
      const work = Effect.gen(function* () {
        const bridge = yield* rubatoBridge();
        const busy = yield* runTimelineJob(sql, bridge);
        if (busy) yield* Effect.sleep("500 millis");
        else yield* Queue.take(wake).pipe(Effect.timeoutOption(yield* timelineIdleMs(sql)));
      });
      yield* Effect.forkScoped(Effect.forever(work.pipe(
        Effect.catchCause((cause) => Effect.logWarning("Companion timeline retry", { cause }).pipe(
          Effect.andThen(Effect.sleep("30 seconds")))),
      )));
    }
    const archived = (threadId: string) =>
      sql<{ readonly archived_at: string | null }>`
        SELECT archived_at FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
      `.pipe(Effect.map((rows) => rows[0]?.archived_at != null));
    const unarchive = Effect.fn("RubatoCompanion.unarchive")(function* (threadId: string) {
      const commandId = CommandId.make(yield* crypto.uuidV4());
      yield* orchestrator.dispatch({ type: "thread.unarchive", commandId, threadId: ThreadId.make(threadId) });
    });
    return HttpRouter.add(
      "*",
      `${spec.route}/*`,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (!(yield* authorized(auth, request))) return HttpServerResponse.empty({ status: 401 });
        const action = new URL(request.url, "http://local").pathname
          .replace(/\/+$/, "")
          .split("/")
          .at(-1);
        if (action === "thread") return yield* companionThread(request, sql, { archived, unarchive });
        if (action === "lead-sessions") return HttpServerResponse.jsonUnsafe({ sessionIds: rubatoCompanionLeadSessions() });
        if (action === "said") return yield* segnoSaid(request, sql);
        if (action === "timeline" || action === "timeline-backfill") {
          if (!timelineReady) return HttpServerResponse.empty({ status: 503 });
          return yield* timelineRequest(request, action, sql, yield* rubatoBridge().pipe(Effect.provide(services)), wake)
            .pipe(Effect.provide(services));
        }
        return yield* answerFromService(spec, serverSettings, path, request);
      }),
    );
  }),
);

const TimelineBody = Schema.Struct({
  threadId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  dayKey: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  force: Schema.optional(Schema.Boolean),
  overnight: Schema.optional(Schema.Boolean),
});

/** Both UI devices and the local CLI use the authenticated companion route. A requested thread
 * is not proof of room membership: only the engine inventory can establish that. */
export const timelineRequest = Effect.fn("RubatoCompanion.timeline")(function* (
  request: HttpServerRequest.HttpServerRequest, action: "timeline" | "timeline-backfill",
  sql: SqlClient.SqlClient, bridge: Pick<PiBridge, "companionSession" | "companionIdOf" | "roomCallWindows"> | null,
  wake?: Queue.Enqueue<void>,
) {
  const error = (status: number, message: string) => HttpServerResponse.jsonUnsafe({ error: { message } }, { status });
  if (request.method !== "POST") return error(405, "Use POST.");
  const json = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  const body = Schema.decodeUnknownOption(TimelineBody)(json);
  if (body._tag === "None") return error(400, "Invalid timeline request.");
  const input = body.value;
  if (Boolean(input.threadId?.trim()) === Boolean(input.sessionId?.trim()) ||
    (input.dayKey !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.dayKey)))
    return error(400, "Supply a threadId or sessionId, and optionally a YYYY-MM-DD dayKey.");
  const threadId = input.sessionId ? yield* threadOfPiSession(input.sessionId) : input.threadId;
  if (!threadId) return error(404, "Companion room not found.");
  const [live] = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND deleted_at IS NULL`;
  if (!live) return error(404, "Companion room not found.");
  const session = yield* piSessionOfThread(threadId);
  if (!session || (input.sessionId && session.sessionId !== input.sessionId)) return error(404, "Companion room not found.");
  const [known] = yield* sql<{ companionId: string }>`
    SELECT companion_id AS companionId FROM rubato_companion_rooms
    WHERE thread_id=${threadId} AND session_id=${session.sessionId}`;
  if (!known) {
    const marked = yield* Effect.tryPromise(async () => await bridge?.companionSession?.(session.sessionId))
      .pipe(Effect.orElseSucceed(() => false));
    if (!marked) return error(404, "Companion room not found.");
    yield* registerRoom(sql, threadId, session.sessionId, bridge?.companionIdOf?.(session.sessionId) ?? "segno");
  }
  if (action === "timeline-backfill") {
    const queued = yield* queueBackfill(sql, threadId, input);
    if (wake) Queue.offerUnsafe(wake, undefined);
    return HttpServerResponse.jsonUnsafe({ queued: true, days: queued.length, threadId });
  }
  const companion = known?.companionId ?? bridge?.companionIdOf?.(session.sessionId) ?? "segno";
  const timeline = yield* readTimeline(sql, { threadId, windows: bridge?.roomCallWindows?.(companion) ?? [] }, input);
  return HttpServerResponse.jsonUnsafe(timeline, { headers: { "cache-control": "no-store" } });
}, Effect.orElseSucceed(() =>
  HttpServerResponse.jsonUnsafe({ error: { message: "Could not read the companion timeline." } }, { status: 500 })));

/**
 * The companion's room for its current conversation: the thread, taken out of the archive when it
 * was archived. The room cannot open an archived thread (the client's thread list leaves it out,
 * the thread route reads it as missing and goes home), so a room thread must not stay there. On
 * 2026-11-09 Roo's thread was archived while two engines fought over its home, and from then the
 * rail's Roo button led home.
 */
export interface CompanionRoomIo<E, U, R> {
  readonly archived: (threadId: string) => Effect.Effect<boolean, E, R>;
  readonly unarchive: (threadId: string) => Effect.Effect<void, U, R>;
}

export const companionRoom = Effect.fn("RubatoCompanion.companionRoom")(function* <E, U, R>(threadId: string | null, io: CompanionRoomIo<E, U, R>) {
  if (threadId === null) return null;
  if (yield* io.archived(threadId)) {
    // A failed unarchive still answers the thread; the next refresh tries again.
    yield* io.unarchive(threadId).pipe(
      Effect.catch((cause) => Effect.logWarning("companion room: unarchive failed", { threadId, cause })),
    );
  }
  return threadId;
});

// A peer handle belongs to the initiating engine, not the peer's provider inventory.
// Read the durable binding written by pi-server/remote-leads.mjs, including after restart.
export async function peerThread(sessionId: string, env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  const dir = env.RUBATO_PI_CODING_AGENT_DIR || env.SENPI_CODING_AGENT_DIR || env.PI_CODING_AGENT_DIR || env.RUBATO_PI_AGENT_DIR || "~/.rubato-pi/agent";
  const root = dir === "~" ? home : /^~[\\/]/.test(dir) ? join(home, dir.slice(2)) : dir;
  const records = JSON.parse(await readFile(join(root, "server", "remote-leads.json"), "utf8"));
  const record = records?.[sessionId];
  if (record?.sessionId !== sessionId || typeof record.environmentId !== "string" || !record.environmentId ||
      typeof record.remoteThreadId !== "string" || !record.remoteThreadId) return null;
  return { environmentId: record.environmentId, threadId: record.remoteThreadId };
}

/**
 * The `thread` action: which T3 thread shows a companion's Pi session (`{ sessionId }`), or null
 * while the app has not picked the session up yet. `current: true` marks the conversation the
 * companion runs in now, whose thread is its room (companionRoom); an earlier conversation's
 * thread is only looked up.
 */
const companionThread = Effect.fn("RubatoCompanion.companionThread")(function* <E, U, R>(request: HttpServerRequest.HttpServerRequest, sql: SqlClient.SqlClient, io: CompanionRoomIo<E, U, R>) {
  const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  const { sessionId, current } = (body ?? {}) as { sessionId?: unknown; current?: unknown };
  if (typeof sessionId !== "string" || sessionId.length === 0)
    return HttpServerResponse.jsonUnsafe(
      { error: { code: "invalid", message: "sessionId is missing." } },
      { status: 400 },
    );
  if (sessionId.startsWith("peer:")) {
    const peer = yield* Effect.tryPromise(() => peerThread(sessionId)).pipe(Effect.orElseSucceed(() => null));
    // Older clients must never interpret a remote id as a local room.
    return HttpServerResponse.jsonUnsafe({ threadId: null, peer });
  }
  const found = yield* appThreadOfSession(sessionId).pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const threadId = current === true ? yield* companionRoom(found, io) : found;
  return HttpServerResponse.jsonUnsafe({ threadId });
}, Effect.orElseSucceed(() =>
    HttpServerResponse.jsonUnsafe(
      { error: { code: "thread-lookup-failed", message: "Could not look up the session's thread." } },
      { status: 500 },
    ),
  ));

/**
 * Segno's newest finished message in a run of its thread. The thread holds only the person's
 * messages and what Segno sent with reply or say, so that message is a reply: its own run, or the
 * run the person's message opened. `text` is null when the run carried no reply, and no
 * notification is raised then.
 */
const segnoSaid = Effect.fn("RubatoCompanion.segnoSaid")(function* (request: HttpServerRequest.HttpServerRequest, sql: SqlClient.SqlClient) {
  const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  const { threadId, runId } = (body ?? {}) as { threadId?: unknown; runId?: unknown };
  if (typeof threadId !== "string" || threadId === "" || typeof runId !== "string" || runId === "")
    return HttpServerResponse.jsonUnsafe(
      { error: { code: "invalid", message: "threadId and runId are needed." } },
      { status: 400 },
    );
  const rows = yield* sql<{ readonly text: string | null; readonly urgency: string | null }>`
      SELECT json_extract(m.payload_json, '$.text') AS text,
        json_extract(m.payload_json, '$.context.records[0].payload.urgency') AS urgency
      FROM orchestration_v2_projection_messages m
      WHERE m.thread_id = ${threadId} AND m.run_id = ${runId} AND m.role = 'assistant' AND m.streaming = 0
      ORDER BY m.created_at DESC, m.message_id DESC
      LIMIT 1
    `;
  return HttpServerResponse.jsonUnsafe({ text: rows[0]?.text ?? null, ...(rows[0]?.urgency && { urgency: rows[0].urgency }) });
}, Effect.orElseSucceed(() =>
    HttpServerResponse.jsonUnsafe(
      { error: { code: "said-lookup-failed", message: "Could not read what Segno said." } },
      { status: 500 },
    ),
  ));

export const rubatoCompanionRouteLayer = Layer.merge(roomRoute, companionAppsRoute);
