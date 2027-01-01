/**
 * Which Rubato (Pi) session an app thread runs in, and the other way round, on T3's V2
 * orchestrator. Three records can answer, newest first:
 *   1. the thread's V2 provider thread: its native thread id is the engine session id
 *      (bridge rpc-connection.mjs reports it as Pi's `sessionFile`);
 *   2. the V1 binding (`provider_session_runtime.resume_cursor_json`, copied into the V2
 *      database with the rest of the V1 tables), for conversations from before V2 that
 *      have not run since;
 *   3. the thread id itself for a session the inventory imported:
 *      `import:<instance>:<serverId>:<sessionId>`.
 */
import { CommandId, MessageId, OrchestrationMessageContext, ProviderInstanceId, type ProviderSessionId, RunId, ThreadId, TurnItemId,
  type OrchestrationV2Run } from "@t3tools/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createHash } from "node:crypto";
import * as Schema from "effect/Schema";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { ProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import { AgentAwarenessRelay } from "../relay/AgentAwarenessRelay.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { backgroundNoticeCommand, formatRubatoSessionPrompt, rememberRubatoSessionPrompt } from "./RubatoBackgroundNotice.ts";
import { RubatoThreadImportError, RubatoThreadImporter, importFailure, isRubatoRun, nextTurnItemOrdinal, saidRunId,
  sessionMessageRun, type SessionMessage } from "./RubatoThreadImporter.ts";
import { rubatoBridgeFor, rubatoSessionId, type PiBridge, type PiSessionMessage, type PiThreadRequest } from "./Drivers/RubatoPiDriver.ts";

export interface PiSessionRef {
  readonly sessionId: string;
  /** The engine the session lives in, when the record says; V2 provider threads do not. */
  readonly serverId: string | null;
}

/** The Rubato session that sent a session message, from its context record (bridge events.mjs). */
const senderSessionOf = (context: unknown): string | null => {
  const record = (context as { readonly records?: ReadonlyArray<{ readonly payload?: { readonly from?: { readonly sessionId?: unknown } } }> } | null)
    ?.records?.[0];
  const sessionId = record?.payload?.from?.sessionId;
  return typeof sessionId === "string" && sessionId !== "" ? sessionId : null;
};
/** Deterministic T3 message id matching bridge events.mjs `sessionMessageId`. */
const rubatoSessionMessageId = (threadId: string, messageId: string): string =>
  `rubato-session:${createHash("sha256").update(JSON.stringify([threadId, messageId])).digest("hex").slice(0, 24)}`;
export const BUSY_RUN: ReadonlySet<string> = new Set(["preparing", "queued", "starting", "running", "waiting"]);
/** A run that has a turn going in the engine; `waiting` holds for the person or background work and is not one. */
const LOST_RUN: ReadonlySet<string> = new Set(["preparing", "starting", "running"]);
/**
 * When a run that carries Segno's words asks the relay again while its running state failed to
 * publish: the relay's own retry delays (AgentAwarenessRelay RELAY_AGENT_ACTIVITY_RETRY_DELAYS_MS).
 */
export const OWN_RUN_RETRY_DELAYS = ["1 second", "2 seconds", "4 seconds", "8 seconds", "16 seconds"] as const;
const IMPORTED_THREAD = /^import:[^:]+:([^:]+):(.+)$/;
const DRIVER = "rubato-pi";

/** The session an inventory-imported thread's id names. */
export const importedPiSession = (threadId: string): PiSessionRef | null => {
  const match = IMPORTED_THREAD.exec(threadId);
  return match ? { serverId: match[1]!, sessionId: match[2]! } : null;
};

const parse = (json: string | null): unknown => {
  if (json === null) return null;
  try { return JSON.parse(json); } catch { return null; }
};
const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

/**
 * What a thread shows, for the bridge's backfill (bridge backfill.mjs): every message in order with
 * its words and its run, read from the projection the app itself reads.
 */
export const threadMessages = Effect.fn("RubatoPiSessions.threadMessages")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly message_id: string; readonly role: string; readonly run_id: string | null;
    readonly created_at: string; readonly payload_json: string }>`
      SELECT message_id, role, run_id, created_at, payload_json FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} ORDER BY created_at ASC, message_id ASC`;
  return rows.map((row) => ({ id: row.message_id, role: row.role, runId: row.run_id, turnId: row.run_id,
    createdAt: row.created_at, text: text(field(parse(row.payload_json), "text")) ?? "" }));
});

/**
 * When the thread had no stream: from each time T3 stopped its provider session (status `stopped`,
 * an idle stop among them) to the next time one was attached or ready again, or now. These are
 * T3's own provider-session events, the same ones that stopped it (bridge backfill.mjs).
 */
// A thread's events are stored under aggregate_kind 'thread'. Naming it puts the query on the
// (aggregate_kind, stream_id, sequence) index prefix; without it, and with T3 v0.1.11 clearing the
// planner statistics at startup, SQLite scanned the whole event log (~100 s on a 900k-row log)
// while every other statement waited for the one connection.
export const threadStreamGaps = Effect.fn("RubatoPiSessions.threadStreamGaps")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly event_type: string; readonly occurred_at: string; readonly payload_json: string }>`
      SELECT event_type, occurred_at, payload_json FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
        AND event_type IN ('provider-session.updated', 'provider-session.attached')
      ORDER BY sequence ASC`;
  return gapsFromProviderEvents(rows);
});

/** The stream gaps in a thread's provider-session events, oldest first (threadStreamGaps). */
export const gapsFromProviderEvents = (rows: ReadonlyArray<{ readonly event_type: string; readonly occurred_at: string;
  readonly payload_json: string }>): ReadonlyArray<{ from: number; to: number }> => {
  const gaps: Array<{ from: number; to: number }> = [];
  let from: number | null = null;
  for (const row of rows) {
    const at = Date.parse(row.occurred_at);
    const status = field(parse(row.payload_json), "status");
    if (from === null && row.event_type === "provider-session.updated" && status === "stopped") from = at;
    else if (from !== null && (row.event_type === "provider-session.attached" || status === "ready" || status === "running")) {
      gaps.push({ from, to: at });
      from = null;
    }
  }
  if (from !== null) gaps.push({ from, to: Number.MAX_SAFE_INTEGER });
  return gaps;
};

/** The Pi session `threadId` runs in, or null. */
export const piSessionOfThread = Effect.fn("RubatoPiSessions.piSessionOfThread")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  // The active provider thread first: after a provider switch an older Rubato
  // provider thread may remain, and the thread no longer runs in it.
  const providerThreads = yield* sql<{ readonly payload_json: string; readonly active: number }>`
      SELECT pt.payload_json AS payload_json,
        CASE WHEN t.active_provider_thread_id = pt.provider_thread_id THEN 1 ELSE 0 END AS active
      FROM orchestration_v2_projection_provider_threads pt
      LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
      WHERE pt.thread_id = ${threadId} AND pt.driver = ${DRIVER}
      ORDER BY active DESC, pt.updated_at DESC
      LIMIT 1
    `;
  const nativeId = text(field(field(parse(providerThreads[0]?.payload_json ?? null), "nativeThreadRef"), "nativeId"));
  if (nativeId !== null) return { sessionId: rubatoSessionId(nativeId), serverId: null } satisfies PiSessionRef;
  const legacy = yield* sql<{ readonly resume_cursor_json: string | null }>`
      SELECT resume_cursor_json FROM provider_session_runtime
      WHERE thread_id = ${threadId} AND provider_name = ${DRIVER}
      LIMIT 1
    `.pipe(Effect.orElseSucceed(() => []));
  const cursor = parse(legacy[0]?.resume_cursor_json ?? null);
  const sessionId = field(cursor, "kind") === DRIVER ? text(field(cursor, "sessionId")) : null;
  if (sessionId !== null) return { sessionId, serverId: text(field(cursor, "serverId")) } satisfies PiSessionRef;
  return importedPiSession(threadId);
});

/**
 * Puts the session id back as the native id of provider threads that stored it joined to their cwd
 * (`<cwd>/<id>`, v0.1.70 and v0.1.71: upstream's adapter resolved the engine's `sessionFile` against
 * the cwd). The lookups from a session to its thread match the native id exactly, so until then
 * the inventory, Segno and the status board found no thread for those sessions. A thread heals on
 * its next run as well (the adapter writes the id it registers); this covers the ones that do not
 * run again. A row that changed since it was read (a thread that registered meanwhile) is left as
 * its writer left it. Returns how many it repaired.
 */
export const repairCwdJoinedNativeIds = Effect.fn("RubatoPiSessions.repairCwdJoinedNativeIds")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const joined = yield* sql<{ readonly provider_thread_id: string; readonly native_id: string }>`
      SELECT provider_thread_id, json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id
      FROM orchestration_v2_projection_provider_threads
      WHERE driver = ${DRIVER}
        AND (instr(json_extract(payload_json, '$.nativeThreadRef.nativeId'), '/') > 0
          OR instr(json_extract(payload_json, '$.nativeThreadRef.nativeId'), char(92)) > 0)
    `;
  let repaired = 0;
  for (const row of joined) {
    const changed = yield* sql<{ readonly provider_thread_id: string }>`
        UPDATE orchestration_v2_projection_provider_threads
        SET payload_json = json_set(payload_json, '$.nativeThreadRef.nativeId', ${rubatoSessionId(row.native_id)})
        WHERE provider_thread_id = ${row.provider_thread_id}
          AND driver = ${DRIVER}
          AND json_extract(payload_json, '$.nativeThreadRef.nativeId') = ${row.native_id}
        RETURNING provider_thread_id
      `;
    repaired += changed.length;
  }
  return repaired;
});

/** The live (not deleted) thread that runs in `sessionId`, or null. */
export const threadOfPiSession = Effect.fn("RubatoPiSessions.threadOfPiSession")(function* (sessionId: string) {
  const sql = yield* SqlClient.SqlClient;
  const live = (rows: ReadonlyArray<{ readonly thread_id: string }>) =>
    rows[0] === undefined ? null : ThreadId.make(rows[0].thread_id);
  const fromProviderThread = live(yield* sql<{ readonly thread_id: string }>`
      SELECT t.thread_id AS thread_id
      FROM orchestration_v2_projection_provider_threads pt
      JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
      WHERE pt.driver = ${DRIVER} AND t.deleted_at IS NULL
        AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') = ${sessionId}
      ORDER BY pt.updated_at DESC
      LIMIT 1
    `);
  if (fromProviderThread !== null) return fromProviderThread;
  const fromLegacy = live(yield* sql<{ readonly thread_id: string }>`
      SELECT t.thread_id AS thread_id
      FROM provider_session_runtime b
      JOIN orchestration_v2_projection_threads t ON t.thread_id = b.thread_id
      WHERE b.provider_name = ${DRIVER} AND t.deleted_at IS NULL
        AND json_extract(b.resume_cursor_json, '$.sessionId') = ${sessionId}
      LIMIT 1
    `.pipe(Effect.orElseSucceed(() => [])));
  if (fromLegacy !== null) return fromLegacy;
  return live(yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND thread_id LIKE ${"import:%:" + sessionId}
      LIMIT 1
    `);
});

/** Any live app thread matching a Pi session id, a V2 thread id, or a provider native thread id (e.g. AGY ACP). */
export const appThreadOfSession = Effect.fn("RubatoPiSessions.appThreadOfSession")(function* (sessionId: string) {
  const piThread = yield* threadOfPiSession(sessionId);
  if (piThread !== null) return piThread;
  const sql = yield* SqlClient.SqlClient;
  const direct = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE thread_id = ${sessionId} AND deleted_at IS NULL
      LIMIT 1
    `;
  if (direct[0] !== undefined) return ThreadId.make(direct[0].thread_id);
  const byNative = yield* sql<{ readonly thread_id: string }>`
      SELECT t.thread_id AS thread_id
      FROM orchestration_v2_projection_provider_threads pt
      JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
      WHERE t.deleted_at IS NULL
        AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') = ${sessionId}
      ORDER BY CASE WHEN t.active_provider_thread_id = pt.provider_thread_id THEN 1 ELSE 0 END DESC,
               pt.updated_at DESC
      LIMIT 1
    `;
  return byNative[0] === undefined ? null : ThreadId.make(byNative[0].thread_id);
});

/** The bridge of a Rubato provider instance: the named one, or the first enabled. */
export const rubatoBridge = Effect.fn("RubatoPiSessions.rubatoBridge")(function* (instanceId?: string) {
  const registry = yield* Effect.serviceOption(ProviderInstanceRegistry);
  if (Option.isNone(registry)) return null;
  if (instanceId !== undefined) {
    const instance = yield* registry.value.getInstance(ProviderInstanceId.make(instanceId));
    return instance === undefined ? null : rubatoBridgeFor(instance) ?? null;
  }
  for (const instance of yield* registry.value.listInstances) {
    if (instance.driverKind !== DRIVER || !instance.enabled) continue;
    const bridge = rubatoBridgeFor(instance);
    if (bridge) return bridge;
  }
  return null;
});

/**
 * Lets every Rubato bridge find the session a thread already runs in, so its first
 * turn on V2 continues that conversation instead of starting a new one. Bound again
 * whenever the registry rebuilds an instance.
 */
export const bindRubatoSessionLookup = Effect.gen(function* () {
  // Optional services: the startup layer's requirements stay what upstream declares.
  const registry = yield* Effect.serviceOption(ProviderInstanceRegistry);
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const orchestrator = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  if (Option.isNone(registry) || Option.isNone(sql)) return;
  // Before anything looks a thread up by its session (the inventory, recovery's resumes).
  const repaired = yield* repairCwdJoinedNativeIds().pipe(Effect.provideService(SqlClient.SqlClient, sql.value),
    Effect.catchCause((cause) => Effect.logWarning("could not repair Rubato native ids", { cause }).pipe(Effect.as(0))));
  if (repaired > 0) yield* Effect.logInfo("repaired Rubato native ids joined to their cwd", { repaired });
  // The session's own name becomes the thread's title (rpc-connection.mjs mirrorTitle).
  const retitle = Effect.fn("RubatoPiSessions.retitle")(function* (threadId: string, title: string) {
    if (Option.isNone(orchestrator)) return;
    const shell = yield* orchestrator.value.getThreadShell(ThreadId.make(threadId));
    if (shell === null || shell.title === title) return;
    yield* orchestrator.value.dispatch({ type: "thread.metadata.update",
      commandId: CommandId.make(`rubato-title:${threadId}:${yield* Clock.currentTimeMillis}`), threadId: ThreadId.make(threadId), title });
  });
  // The companion's session_rename and session_delete (bridge.mjs applyThreadRequests): the app's own
  // rename, Archive or Delete of the thread showing `sessionId`. False when no thread shows it yet.
  const sessionThread = Effect.fn("RubatoPiSessions.sessionThread")(function* (sessionId: string, request: PiThreadRequest) {
    if (Option.isNone(orchestrator)) return false;
    if (request.action === "notify") {
      if (Option.isNone(threads)) return false;
      const shell = yield* orchestrator.value.getThreadShell(ThreadId.make(request.threadId));
      // An app thread is created before its first prompt. Missing here means it is gone.
      if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) return true;
      yield* threads.value.dispatch(backgroundNoticeCommand(request));
      return true;
    }
    if (request.action === "cancel-notice") {
      if (Option.isNone(threads)) return false;
      const threadId = ThreadId.make(request.threadId);
      const shell = yield* orchestrator.value.getThreadShell(threadId);
      if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) return true;
      const records = yield* orchestrator.value.getThreadRecords(threadId, ["runs"]);
      const targetMessageId = MessageId.make(request.targetId);
      const queuedRun = records.runs.find(
        (run) => run.status === "queued" && run.userMessageId === targetMessageId,
      );
      if (!queuedRun) return true;
      yield* threads.value.dispatch({
        type: "queued-run.cancel",
        commandId: CommandId.make(request.id),
        threadId,
        runId: queuedRun.id,
      }).pipe(
        Effect.catchIf(
          (error) => typeof error === "object" && error !== null && "cause" in error
            && typeof (error as { cause?: unknown }).cause === "string"
            && (error as { cause: string }).cause.includes("is not queued"),
          () => Effect.void,
        ),
      );
      return true;
    }
    const threadId = yield* appThreadOfSession(sessionId).pipe(Effect.provideService(SqlClient.SqlClient, sql.value));
    if (threadId === null) return false;
    const shell = yield* orchestrator.value.getThreadShell(threadId);
    if (shell === null || shell.deletedAt !== null) return false;
    if (request.action === "stop") {
      if (Option.isNone(threads)) return false;
      const beforeStop = yield* orchestrator.value.getThreadRecords(threadId, ["runs", "messages"]);
      const queuedRuns = beforeStop.runs
        .filter((run) => run.status === "queued")
        .toSorted((left, right) => left.ordinal - right.ordinal);
      const unread: Array<string> = [];
      for (const queuedRun of queuedRuns) {
        const queuedMsg = beforeStop.messages.find((msg) => msg.id === queuedRun.userMessageId);
        if (typeof queuedMsg?.text === "string" && queuedMsg.text.trim()) unread.push(queuedMsg.text);
        yield* threads.value.dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`rubato-stop-queue:${request.id}:${queuedRun.id}`),
          threadId,
          runId: queuedRun.id,
        }).pipe(Effect.ignore);
      }
      const stopped = yield* threads.value.interruptThread({
        projectId: shell.projectId,
        commandId: CommandId.make(`rubato-stop:${request.id}`),
        threadId,
        reason: "Stopped by another Rubato conversation",
      });
      return ({
        applied: true,
        result: { stopped: stopped.type === "interrupt_requested" || queuedRuns.length > 0, unread },
      }) as unknown as boolean;
    }
    if (request.action === "send") {
      if (Option.isNone(threads)) return false;
      const bodyText = request.data?.text ?? request.text ?? "";
      const incomingMessageId = request.data?.messageId ?? request.messageId;
      const incomingKind = request.data?.kind ?? request.kind ?? "message";
      const incomingFrom = request.data?.from ?? request.from ?? null;
      const queueOnly = request.mode === "queue" || request.delivery === "followUp";
      const msgId = MessageId.make(
        typeof incomingMessageId === "string" && incomingMessageId.length > 0
          ? rubatoSessionMessageId(threadId, incomingMessageId)
          : `rubato-send:${request.id}`,
      );
      const records = yield* orchestrator.value.getThreadRecords(threadId, ["runs", "providerTurns"]);
      const activeRun = records.runs.some((run) => BUSY_RUN.has(run.status));
      if (request.requireActiveRun === true && !activeRun) {
        return ({
          applied: false,
          error: "No active run on thread",
          code: "no_active_run",
        }) as unknown as boolean;
      }
      if (typeof incomingMessageId === "string" && incomingMessageId.length > 0) {
        const existing = yield* sql.value<{ readonly message_id: string }>`
          SELECT message_id FROM orchestration_v2_projection_messages
          WHERE thread_id = ${threadId}
            AND (message_id = ${msgId} OR json_extract(payload_json, '$.context.records[0].payload.messageId') = ${incomingMessageId})
          LIMIT 1
        `;
        if (existing.length > 0) {
          return ({
            applied: true,
            result: { duplicate: true, state: activeRun ? "queued" : "written", delivery: null },
          }) as unknown as boolean;
        }
      }
      if (shell.archivedAt !== null) {
        yield* threads.value.dispatch({
          type: "thread.unarchive",
          commandId: CommandId.make(`rubato-unarchive:${request.id}`),
          threadId,
        }).pipe(Effect.ignore);
      }
      const steerableRun = records.runs
        .filter(
          (run) =>
            run.status === "running" &&
            run.activeAttemptId !== null &&
            records.providerTurns.some(
              (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
            ),
        )
        .toSorted((left, right) => right.ordinal - left.ordinal)[0];
      let dispatchMode:
        | { readonly type: "steer_active"; readonly targetRunId: RunId }
        | { readonly type: "queue_after_active" }
        | { readonly type: "start_immediately" } = queueOnly
        ? (activeRun ? { type: "queue_after_active" as const } : { type: "start_immediately" as const })
        : steerableRun !== undefined
          ? { type: "steer_active" as const, targetRunId: steerableRun.id }
          : activeRun
            ? { type: "queue_after_active" as const }
            : { type: "start_immediately" as const };
      const fromTitle = typeof incomingFrom?.title === "string" && incomingFrom.title.trim()
        ? incomingFrom.title.trim()
        : "another conversation";
      // @effect-diagnostics-next-line schemaSyncInEffect:off -- local literal structure validated synchronously.
      const context = Schema.decodeUnknownSync(OrchestrationMessageContext)({
        version: 1,
        records: [{
          version: 1,
          contextId: "rubato-session",
          kind: "rubato-session",
          label: fromTitle,
          payload: {
            v: 1,
            kind: incomingKind,
            ...(typeof incomingMessageId === "string" && incomingMessageId ? { messageId: incomingMessageId } : {}),
            ...(incomingFrom ? { from: incomingFrom } : {}),
          },
        }],
      });
      const senderThread = typeof incomingFrom?.sessionId === "string" && incomingFrom.sessionId
        ? yield* appThreadOfSession(incomingFrom.sessionId).pipe(Effect.provideService(SqlClient.SqlClient, sql.value))
        : null;
      const isPiThread =
        (yield* piSessionOfThread(threadId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql.value),
          Effect.orElseSucceed(() => null),
        )) !== null;
      if (!isPiThread) {
        rememberRubatoSessionPrompt(bodyText, formatRubatoSessionPrompt({
          text: bodyText,
          kind: incomingKind,
          from: incomingFrom,
        }));
      }
      const sendDispatch = (
        chosenMode: typeof dispatchMode,
        suffix = "",
      ) =>
        threads.value.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`rubato-send:${request.id}${suffix}`),
          threadId,
          messageId: msgId,
          ...(senderThread !== null ? { senderThreadId: senderThread } : {}),
          text: bodyText,
          context,
          attachments: [],
          dispatchMode: chosenMode,
          ...(!queueOnly && chosenMode.type !== "queue_after_active" ? { deliveryIntent: "auto" as const } : {}),
          createdBy: "agent",
          creationSource: "mcp",
        });
      if (dispatchMode.type === "steer_active") {
        const steeredOk = yield* sendDispatch(dispatchMode).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!steeredOk) {
          dispatchMode = { type: "queue_after_active" as const };
          yield* sendDispatch(dispatchMode, ":queue-fallback");
        }
      } else {
        yield* sendDispatch(dispatchMode);
      }
      const reportedDelivery = dispatchMode.type === "steer_active"
        ? "steered"
        : dispatchMode.type === "queue_after_active"
          ? "queued"
          : "started";
      const reportedState = dispatchMode.type === "queue_after_active" ? "queued" : "written";
      return ({
        applied: true,
        result: { duplicate: false, state: reportedState, delivery: reportedDelivery },
      }) as unknown as boolean;
    }
    const commandId = CommandId.make(`rubato-${request.action}:${threadId}:${yield* Clock.currentTimeMillis}`);
    if (request.action === "rename" && typeof request.title === "string" && request.title !== shell.title)
      yield* orchestrator.value.dispatch({ type: "thread.metadata.update", commandId, threadId, title: request.title });
    if (request.action === "archive" && shell.archivedAt === null)
      yield* orchestrator.value.dispatch({ type: "thread.archive", commandId, threadId });
    if (request.action === "delete") yield* orchestrator.value.dispatch({ type: "thread.delete", commandId, threadId });
    return true;
  });
  // A typed `/rewind N` (bridge rpc-connection.mjs control): T3 reverts the /rewind turn and the
  // N before it the way the timeline's revert does, which rewinds the engine through the
  // adapter's rollback. Files stay, as the command says.
  const liveRuns = Effect.fn("RubatoPiSessions.liveRuns")(function* (threadId: string) {
    if (Option.isNone(orchestrator)) return yield* new RubatoThreadImportError({ detail: "The conversation is not available" });
    const records = yield* orchestrator.value.getThreadRecords(ThreadId.make(threadId), ["runs", "checkpoints"]);
    // A run this overlay wrote (Segno's words, a turn the engine ran unwatched) is no turn T3 can rewind.
    return { runs: records.runs.filter((run) => run.status !== "rolled_back" && !isRubatoRun(run.id)).sort((left, right) => left.ordinal - right.ordinal),
      checkpoints: records.checkpoints };
  });
  const checkRewind = Effect.fn("RubatoPiSessions.checkRewind")(function* (threadId: string, turns: number) {
    const settled = (yield* liveRuns(threadId)).runs.filter((run) => !BUSY_RUN.has(run.status)).length;
    if (turns > settled) return yield* new RubatoThreadImportError({ detail: settled === 0
      ? "There is nothing to rewind yet" : `This conversation has only ${settled} turn${settled === 1 ? "" : "s"} to rewind` });
  });
  const rewindConversation = Effect.fn("RubatoPiSessions.rewindConversation")(function* (threadId: string, turns: number) {
    for (let attempt = 0; ; attempt++) {
      const { runs, checkpoints } = yield* liveRuns(threadId);
      if (runs.some((run) => BUSY_RUN.has(run.status))) {
        if (attempt >= 150) return yield* new RubatoThreadImportError({ detail: "The /rewind turn did not settle" });
        yield* Effect.sleep("200 millis");
        continue;
      }
      // The last run is the /rewind turn itself; it goes with the N before it.
      const keep = runs.length - 1 - turns;
      if (keep < 0) return yield* new RubatoThreadImportError({ detail: "Fewer turns than /rewind asked for" });
      const target = keep === 0
        ? checkpoints.findLast((checkpoint) => checkpoint.ordinalWithinScope === 0 && checkpoint.appRunOrdinal === null)
        : checkpoints.find((checkpoint) => checkpoint.id === runs[keep - 1]!.checkpointId);
      if (!target || target.status !== "ready") return yield* new RubatoThreadImportError({ detail: "That turn has no checkpoint to rewind to" });
      if (Option.isNone(orchestrator)) return;
      yield* orchestrator.value.dispatch({ type: "checkpoint.rollback",
        commandId: CommandId.make(`rubato-rewind:${threadId}:${yield* Clock.currentTimeMillis}`), threadId: ThreadId.make(threadId),
        scopeId: target.scopeId, checkpointId: target.id, restoreFiles: false });
      return;
    }
  });
  // A message another conversation sent while the thread was open (bridge rpc-connection.mjs):
  // written once, as an agent's message with its sender context and, when the sender is a
  // thread here, a link to it.
  const importer = yield* Effect.serviceOption(RubatoThreadImporter);
  // One own run at a time, so two of Segno's messages never take the same run ordinal.
  const ownRuns = yield* Semaphore.make(1);
  // The phone hears of a thread only from the states the relay publishes, and it publishes from a
  // worker that reads the thread when it gets to it: a run that finishes before the relay got its
  // running state out is read only as finished, the same as the last state, and nothing goes out.
  // So the own run stays running until the relay has published it: publishThread works the queue
  // through to this thread, and while that publish failed and waits on a retry (publishPending,
  // apply.mjs edit), the run asks again on the relay's own schedule, then gives up.
  const relay = yield* Effect.serviceOption(AgentAwarenessRelay);
  const ownRunShown = (thread: ThreadId) => Option.isNone(relay) ? Effect.sleep("1 second") : Effect.gen(function* () {
    for (const delay of [...OWN_RUN_RETRY_DELAYS, null]) {
      yield* relay.value.publishThread(thread);
      if (!(yield* relay.value.publishPending(thread)) || delay === null) return;
      yield* Effect.sleep(delay);
    }
  });
  /**
   * What Segno said with reply or say, in a run of its own so the phone hears of it
   * (RubatoThreadImporter appendOwnRun). While the thread has a run going — the person's turn, which
   * the bridge holds open until Segno replies (rpc-connection.mjs) — the words go into that run
   * instead: its ending notifies, and a second running run would take the messages the person sends
   * meanwhile. Answers `true` when written, or the run to write the words into. A message the person
   * queued while the own run showed as running starts once it completes, as after any run.
   */
  const appendOwnRun = (thread: ThreadId, message: SessionMessage, ordinal: () => Effect.Effect<number, RubatoThreadImportError>) =>
    ownRuns.withPermits(1)(Effect.gen(function* () {
      if (Option.isNone(orchestrator) || Option.isNone(importer)) return null as RunId | null;
      const records = yield* orchestrator.value.getThreadRecords(thread, ["runs"]).pipe(
        Effect.mapError(importFailure("Could not read the thread's runs")));
      // The same words delivered twice (the live stream and an attach's snapshot) are written once. A
      // run an attempt opened and never completed (the server went down during the hold) is
      // completed with the words now; the caller found no message for them.
      const opened = records.runs.find((run) => run.id === saidRunId(message.id));
      if (opened?.status === "completed") return true as const;
      const going = records.runs.filter((run) => BUSY_RUN.has(run.status)).sort((left, right) => right.ordinal - left.ordinal)[0];
      if (opened === undefined && going !== undefined) return going.id;
      const shell = yield* orchestrator.value.getThreadShell(thread).pipe(Effect.mapError(importFailure("Could not read the thread")));
      if (shell === null) return null;
      yield* importer.value.appendOwnRun({ threadId: thread, message, itemOrdinal: yield* ordinal(),
        runOrdinal: opened?.ordinal ?? Math.max(0, ...records.runs.map((run) => run.ordinal)) + 1,
        providerInstanceId: shell.modelSelection.instanceId, modelSelection: shell.modelSelection, whileRunning: ownRunShown(thread),
        ...(opened === undefined ? {} : { opened }) });
      yield* orchestrator.value.resumeQueuedRuns.pipe(Effect.ignore);
      return true as const;
    }));
  const appendSessionMessage = Effect.fn("RubatoPiSessions.appendSessionMessage")(function* (threadId: string, item: PiSessionMessage) {
    if (Option.isNone(orchestrator) || Option.isNone(importer)) {
      return yield* new RubatoThreadImportError({ detail: "The thread writer is not running" });
    }
    const thread = ThreadId.make(threadId);
    // Answers the run the message is in, so a backfill writes the rest of a turn after it (bridge backfill.mjs).
    const written = yield* orchestrator.value.getTurnItem({ threadId: thread, itemId: TurnItemId.make(item.id) });
    if (written !== null) return written.runId ?? null;
    const context = Schema.decodeUnknownOption(OrchestrationMessageContext)(item.context);
    const senderSession = senderSessionOf(item.context);
    const senderThreadId = senderSession === null ? null
      : yield* appThreadOfSession(senderSession).pipe(Effect.provideService(SqlClient.SqlClient, sql.value), Effect.orElseSucceed(() => null));
    const ordinal = () => nextTurnItemOrdinal(thread).pipe(Effect.provideService(SqlClient.SqlClient, sql.value));
    const message: SessionMessage = {
      role: "session", id: item.id, text: item.text, createdAt: item.createdAt,
      ...(item.inputIntent === undefined ? {} : { inputIntent: item.inputIntent }),
      // A backfilled message stays in the run it followed (bridge backfill.mjs), where T3 orders it.
      ...(typeof item.runId === "string" && item.runId !== "" && item.ownRun !== true ? { runId: RunId.make(item.runId) } : {}),
      ...(Option.isSome(context) ? { context: context.value } : {}),
      ...(senderThreadId === null ? {} : { senderThreadId: ThreadId.make(senderThreadId) }),
    };
    const placed = item.ownRun === true ? yield* appendOwnRun(thread, message, ordinal) : null;
    if (placed === true) return saidRunId(message.id);
    // A live message goes into the run it arrived in or after, so it shows where it arrived
    // (sessionMessageRun); with no run it would sit above every turn.
    const runId = placed ?? message.runId ?? (item.ownRun === true ? null : sessionMessageRun(
      (yield* orchestrator.value.getThreadRecords(thread, ["runs"]).pipe(
        Effect.mapError(importFailure("Could not read the thread's runs")))).runs)?.id ?? null);
    yield* importer.value.appendSessionMessage({ threadId: thread, ordinal: yield* ordinal(),
      message: runId === null ? message : { ...message, runId } });
    return runId;
  });
  /**
   * The engine says the thread's session is at rest and last moved at `quietSince` (epoch ms), yet T3
   * still shows a run of it going: T3 lost that turn's end, and the phone shows the thread working
   * for good (bridge settleLost). Runs that began before the session last moved are those turns; a
   * run asked for after that is a new turn on its way and stays. With `write`, they complete, a queued
   * run holding only the provider's own wake for them is cancelled, and the person's queued runs
   * start. Answers how many runs were (or would be) closed.
   */
  const settleLostRuns = Effect.fn("RubatoPiSessions.settleLostRuns")(function* (threadId: string, quietSince: number, write: boolean) {
    if (Option.isNone(orchestrator) || Option.isNone(importer)) return 0;
    const thread = ThreadId.make(threadId);
    const began = (run: { readonly startedAt: DateTime.Utc | null; readonly requestedAt: DateTime.Utc }) =>
      DateTime.toEpochMillis(run.startedAt ?? run.requestedAt);
    const lost = (runs: ReadonlyArray<OrchestrationV2Run>) =>
      runs.filter((run) => LOST_RUN.has(run.status) && !isRubatoRun(run.id) && began(run) < quietSince);
    const { runs } = yield* orchestrator.value.getThreadRecords(thread, ["runs"]).pipe(
      Effect.mapError(importFailure("Could not read the thread's runs")));
    if (lost(runs).length === 0 || !write) return lost(runs).length;
    const records = yield* orchestrator.value.getThreadRecords(thread,
      ["runs", "attempts", "nodes", "providerTurns", "messages"]).pipe(
      Effect.mapError(importFailure("Could not read the thread's runs")));
    const finished = lost(records.runs);
    const wakes = new Set(records.messages
      .filter((message) => message.role === "user" && message.creationSource === "provider").map((message) => message.id));
    const staleWakes = records.runs.filter((run) =>
      run.status === "queued" && wakes.has(run.userMessageId) && DateTime.toEpochMillis(run.requestedAt) < quietSince);
    yield* importer.value.settleLostRuns({ threadId: thread, finished, staleWakes, attempts: records.attempts,
      nodes: records.nodes, providerTurns: records.providerTurns, messages: records.messages });
    yield* orchestrator.value.resumeQueuedRuns.pipe(Effect.ignore);
    return finished.length;
  });
  const bind = Effect.gen(function* () {
    // The bridge calls back with promises; they run with this layer's services.
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    for (const instance of yield* registry.value.listInstances) {
      const bridge: PiBridge | undefined = rubatoBridgeFor(instance);
      if (!bridge) continue;
      bridge.roomThread = (sessionId) =>
        runPromise(appThreadOfSession(sessionId).pipe(Effect.provideService(SqlClient.SqlClient, sql.value)));
      bridge.boundSession = (threadId: string) =>
        runPromise(piSessionOfThread(threadId).pipe(Effect.provideService(SqlClient.SqlClient, sql.value)));
      if (Option.isSome(orchestrator)) {
        const service = orchestrator.value;
        bridge.isPeerDelegation = (threadId) => runPromise(service.getThreadShell(ThreadId.make(threadId))
          .pipe(Effect.map((thread) => thread?.delegatedFrom != null)));
      }
      bridge.sessionTitle = (threadId: string, title: string) => runPromise(retitle(threadId, title));
      bridge.sessionThread = (sessionId: string, request: PiThreadRequest) => runPromise(sessionThread(sessionId, request));
      bridge.checkRewind = (threadId: string, turns: number) => runPromise(checkRewind(threadId, turns));
      bridge.appendSessionMessage = (threadId: string, item: PiSessionMessage) => runPromise(appendSessionMessage(threadId, item));
      // What a thread shows and when it had no stream: the bridge's backfill compares these with the session.
      bridge.projectedThread = (threadId: string) =>
        runPromise(threadMessages(threadId).pipe(Effect.provideService(SqlClient.SqlClient, sql.value),
          Effect.map((messages) => ({ messages, checkpoints: [] }))));
      bridge.streamGaps = (threadId: string) =>
        runPromise(threadStreamGaps(threadId).pipe(Effect.provideService(SqlClient.SqlClient, sql.value)));
      bridge.rewindConversation = (threadId: string, request: {readonly turns: number}) =>
        runPromise(rewindConversation(threadId, request.turns));
      bridge.settleLostRuns = (threadId: string, quietSince: number, options: {readonly write: boolean}) =>
        runPromise(settleLostRuns(threadId, quietSince, options.write));
    }
  });
  yield* bind;
  const changes = yield* registry.value.subscribeChanges;
  yield* Effect.forkScoped(Effect.forever(PubSub.take(changes).pipe(Effect.andThen(bind))));
  const providerSessions = yield* Effect.serviceOption(ProviderSessionManager.ProviderSessionManagerV2);
  if (Option.isSome(orchestrator)) {
    const orch = orchestrator.value;
    const psm = Option.getOrUndefined(providerSessions);
    const watchCleanup = Effect.gen(function* () {
      const [head] = yield* sql.value<{ readonly cursor: number }>`
        SELECT coalesce(max(sequence), 0) AS cursor FROM orchestration_v2_events`;
      yield* Stream.runForEach(
        orch.streamStoredEventsFrom({ afterSequence: head?.cursor ?? 0 }),
        (stored) => {
          const type = stored.event.type;
          if (type !== "thread.archived" && type !== "thread.deleted") return Effect.void;
          return cleanupArchivedOrDeletedThread({
            threadId: stored.event.threadId,
            reason: type,
            orchestrator: orch,
            providerSessions: psm,
            registry: registry.value,
            sql: sql.value,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("rubato thread cleanup after archive/delete failed", {
                threadId: stored.event.threadId,
                eventType: type,
                cause,
              }),
            ),
          );
        },
      );
    });
    yield* Effect.forkScoped(
      watchCleanup.pipe(
        Effect.catchCause(() => Effect.sleep("3 seconds")),
        Effect.forever,
      ),
    );
  }
});

/**
 * Releases a thread's live T3 provider session and unloads its idle Rubato engine runtime
 * (clearing persisted terminal manifests so archived/deleted background jobs do not linger or
 * trigger fake restart notices later). Companions and threads with active turns are left alone.
 */
export const cleanupArchivedOrDeletedThread = Effect.fn("RubatoPiSessions.cleanupArchivedOrDeletedThread")(function* (input: {
  readonly threadId: ThreadId;
  readonly reason: "thread.archived" | "thread.deleted";
  readonly orchestrator: {
    readonly getThreadRecords: (
      threadId: ThreadId,
      kinds: ReadonlyArray<"runs" | "providerSessions">,
    ) => Effect.Effect<{
      readonly thread: { readonly modelSelection: { readonly instanceId: string } };
      readonly runs: ReadonlyArray<{ readonly status: string }>;
      readonly providerSessions: ReadonlyArray<{ readonly id: ProviderSessionId }>;
    }, unknown>;
  };
  readonly providerSessions?: {
    readonly isLive: (id: ProviderSessionId) => Effect.Effect<boolean, unknown>;
    readonly release: (args: {
      readonly providerSessionId: ProviderSessionId;
      readonly reason: "manual_shutdown";
      readonly detail?: string;
    }) => Effect.Effect<void, unknown>;
  } | undefined;
  readonly registry: {
    readonly listInstances: Effect.Effect<ReadonlyArray<{ readonly instanceId: string; readonly enabled: boolean }>, unknown>;
  };
  readonly sql: SqlClient.SqlClient;
  readonly bridgeFor?: (instance: unknown) => PiBridge | undefined;
}) {
  const records = yield* input.orchestrator
    .getThreadRecords(input.threadId, ["runs", "providerSessions"])
    .pipe(Effect.option);
  if (Option.isNone(records)) return false;
  if (input.reason === "thread.archived" && records.value.runs.some((run) => BUSY_RUN.has(run.status))) {
    return false;
  }
  const session = yield* piSessionOfThread(input.threadId).pipe(
    Effect.provideService(SqlClient.SqlClient, input.sql),
    Effect.orElseSucceed(() => null),
  );
  const instances = yield* input.registry.listInstances.pipe(Effect.orElseSucceed(() => []));
  const resolveBridge = input.bridgeFor ?? ((instance: unknown) => rubatoBridgeFor(instance as never));
  const instance =
    instances.find((entry) => entry.instanceId === records.value.thread.modelSelection.instanceId) ??
    instances.find((entry) => entry.enabled && resolveBridge(entry) !== undefined);
  const bridge = instance ? resolveBridge(instance) : undefined;
  if (session && bridge?.companionSession) {
    const isCompanion = yield* Effect.tryPromise(() => bridge.companionSession!(session.sessionId)).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (isCompanion) return false;
  }
  if (input.providerSessions) {
    for (const ps of records.value.providerSessions) {
      const live = yield* input.providerSessions.isLive(ps.id).pipe(Effect.orElseSucceed(() => false));
      if (!live) continue;
      yield* input.providerSessions
        .release({
          providerSessionId: ps.id,
          reason: "manual_shutdown",
          detail: input.reason,
        })
        .pipe(Effect.catchCause(() => Effect.void));
    }
  }
  if (session && bridge?.unloadSession) {
    yield* Effect.tryPromise(() => bridge.unloadSession!(session.sessionId, { clearTerminal: true })).pipe(
      Effect.catchCause(() => Effect.void),
    );
  }
  return true;
});

/** The thread that shows a Pi session nothing is bound to (the inventory's id scheme). */
export const importedPiThreadId = (instanceId: string, serverId: string, sessionId: string) =>
  ThreadId.make(`import:${instanceId}:${serverId}:${sessionId}`);

/**
 * The sidebar's "Fork thread": a new Rubato session holding `threadId`'s whole completed
 * history (the engine counts a final failed or interrupted reply as completed), shown as its
 * own thread in the same project with the same model and modes. Works for threads from
 * before V2 too: the source session comes from any of piSessionOfThread's records.
 */
export const forkWholeThread = Effect.fn("RubatoPiSessions.forkWholeThread")(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const source = (yield* orchestrator.getThreadRecords(threadId, []).pipe(
    Effect.mapError(importFailure("Could not read the thread to fork")))).thread;
  const session = yield* piSessionOfThread(threadId).pipe(Effect.mapError(importFailure("Could not find the thread's Rubato session")));
  if (session === null) return yield* new RubatoThreadImportError({ detail: "This thread has no Rubato session to fork" });
  const bridge = yield* rubatoBridge(source.modelSelection.instanceId);
  if (bridge === null) return yield* new RubatoThreadImportError({ detail: "The Rubato provider is not running" });
  const title = `${source.title} (fork)`;
  const forked = yield* Effect.tryPromise({
    try: () => bridge.forkSession(session.sessionId, title),
    catch: importFailure("The engine could not fork the conversation"),
  });
  if (!forked?.sessionId) return yield* new RubatoThreadImportError({ detail: "The engine did not create the fork" });
  bridge.claimed.add(forked.sessionId);
  const transcript = yield* Effect.tryPromise({
    try: () => bridge.transcript(forked.sessionId),
    catch: importFailure("Could not read the forked conversation"),
  });
  const target = importedPiThreadId(source.modelSelection.instanceId, forked.serverId, forked.sessionId);
  const messages = bridge.importedMessages(forked.sessionId, transcript.messages, target)
    // A reply that only called tools has no text; the timeline shows text, not calls.
    .flatMap((message) => message.context === undefined && (message.role === "user" || message.role === "assistant")
      && message.text.trim() !== "" ? [{ role: message.role, text: message.text, createdAt: message.createdAt }] : []);
  const importer = yield* RubatoThreadImporter;
  return yield* importer.importPiSessionThread({
    threadId: target, projectId: source.projectId, title, sessionId: forked.sessionId,
    modelSelection: source.modelSelection, runtimeMode: source.runtimeMode, interactionMode: source.interactionMode,
    createdAt: DateTime.formatIso(yield* DateTime.now), messages,
  });
});
