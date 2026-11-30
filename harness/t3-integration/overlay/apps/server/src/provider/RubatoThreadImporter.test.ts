// A message another conversation sent into a Rubato session, as the thread stores it: valid V2
// records keyed by its own id (a replay replaces them), authored the way upstream marks a
// message another agent sent, with the sender context and the sending thread when known.
import {
  EventId, OrchestrationMessageContext, OrchestrationV2ConversationMessage, OrchestrationV2Run, OrchestrationV2TurnItem,
  ProjectId, ProviderInstanceId, RunId, ThreadId, TurnItemId, type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { RubatoThreadImporter, SAID_RUN_PREFIX, isRubatoRun, isSaidRun, layer as importerLayer, saidRunId, sessionMessageRecords,
  sessionMessageRun } from "./RubatoThreadImporter.ts";
import { LEAD_MARK_GRACE_MS, companionLeadLocation, emptySession, engineRunning, engineThreadModelSelection,
  leadMarkPending } from "./RubatoPiInventory.ts";
import { gapsFromProviderEvents } from "./RubatoPiSessions.ts";

const context = { version: 1 as const, records: [{
  version: 1 as const, contextId: "rubato-session", kind: "rubato-session", label: "Planner",
  payload: { v: 1, kind: "message", messageId: "m1", from: { sessionId: "sender-session", title: "Planner" } },
}] };

describe("session message records", () => {
  it("decode as V2 records and carry the sender", () => {
    const threadId = ThreadId.make("receiving-thread");
    const { message, turnItem } = sessionMessageRecords(threadId, { role: "session", id: "rubato-session:abc",
      text: "Please check the plan.", createdAt: "2026-10-17T01:02:03.000Z",
      context: context as never, senderThreadId: ThreadId.make("sending-thread") }, 7);
    const decodedMessage = Schema.decodeSync(OrchestrationV2ConversationMessage)(
      Schema.encodeSync(OrchestrationV2ConversationMessage)(message));
    const decodedItem = Schema.decodeSync(OrchestrationV2TurnItem)(Schema.encodeSync(OrchestrationV2TurnItem)(turnItem));
    expect(decodedMessage).toMatchObject({ id: "rubato-session:abc", role: "user", createdBy: "agent",
      creationSource: "provider", senderThreadId: "sending-thread", runId: null, text: "Please check the plan." });
    expect(decodedMessage.context?.records[0]?.label).toBe("Planner");
    expect(decodedItem).toMatchObject({ id: "rubato-session:abc", type: "user_message", messageId: "rubato-session:abc",
      ordinal: 7, runId: null, createdBy: "agent", senderThreadId: "sending-thread" });
  });
  it("write what Segno said with reply as Segno's own words", () => {
    const threadId = ThreadId.make("segno-thread");
    const echo = { version: 1 as const, records: [{ version: 1 as const, contextId: "rubato-said", kind: "rubato-said",
      label: "Segno", payload: { v: 1, toolCallId: "c1" } }] };
    // The live path decodes the context before it gets here (RubatoPiSessions.ts appendSessionMessage).
    expect(Schema.decodeSync(OrchestrationMessageContext)(echo).records[0]?.kind).toBe("rubato-said");
    const { message, turnItem } = sessionMessageRecords(threadId, { role: "session", id: "rubato-session:tg",
      text: "밥은 먹었어?", createdAt: "2026-10-20T03:00:00.000Z", context: echo as never }, 9);
    const decodedMessage = Schema.decodeSync(OrchestrationV2ConversationMessage)(
      Schema.encodeSync(OrchestrationV2ConversationMessage)(message));
    const decodedItem = Schema.decodeSync(OrchestrationV2TurnItem)(Schema.encodeSync(OrchestrationV2TurnItem)(turnItem));
    expect(decodedMessage).toMatchObject({ id: "rubato-session:tg", role: "assistant", createdBy: "agent", text: "밥은 먹었어?" });
    expect(decodedMessage.context).toBeUndefined();
    expect(decodedItem).toMatchObject({ id: "rubato-session:tg", type: "assistant_message", messageId: "rubato-session:tg", ordinal: 9 });
  });
  it("write a turn the engine ran while the thread had no stream in the role it had in the session", () => {
    const threadId = ThreadId.make("lead-thread");
    const record = (role: string) => ({ version: 1 as const, records: [{ version: 1 as const, contextId: "rubato-backfill",
      kind: "rubato-backfill", label: role, payload: { v: 1, role } }] });
    for (const role of ["assistant", "user"] as const) {
      const { message, turnItem } = sessionMessageRecords(threadId, { role: "session", id: `rubato-session:bf-${role}`,
        text: "본 브랜치에 올라갔어.", createdAt: "2026-10-20T13:12:34.000Z", context: record(role) as never }, 12);
      const decodedMessage = Schema.decodeSync(OrchestrationV2ConversationMessage)(
        Schema.encodeSync(OrchestrationV2ConversationMessage)(message));
      const decodedItem = Schema.decodeSync(OrchestrationV2TurnItem)(Schema.encodeSync(OrchestrationV2TurnItem)(turnItem));
      expect(decodedMessage).toMatchObject({ role, createdBy: role === "user" ? "user" : "agent", text: "본 브랜치에 올라갔어." });
      expect(decodedMessage.context).toBeUndefined();
      expect(decodedItem).toMatchObject({ type: role === "user" ? "user_message" : "assistant_message", ordinal: 12 });
    }
  });
  it("place a backfilled message in the run it followed, so T3 orders it there", () => {
    const record = { version: 1 as const, records: [{ version: 1 as const, contextId: "rubato-backfill", kind: "rubato-backfill",
      label: "assistant", payload: { v: 1, role: "assistant" } }] };
    const { message, turnItem } = sessionMessageRecords(ThreadId.make("lead-thread"), { role: "session", id: "rubato-session:bf-run",
      text: "세뇨 포팅이 다 끝났어.", createdAt: "2026-10-20T13:17:17.578Z", context: record as never, runId: RunId.make("run-41") }, 3);
    expect(message.runId).toBe("run-41");
    expect(turnItem.runId).toBe("run-41");
  });
  it("arriving live, show after the turn it arrived in or after, not above every turn", async () => {
    const at = DateTime.makeUnsafe("2026-11-21T12:00:00.000Z");
    const runOf = (ordinal: number, status: OrchestrationV2Run["status"], started: boolean) =>
      ({ id: RunId.make(`run-${ordinal}`), ordinal, status, startedAt: started ? at : null }) as unknown as OrchestrationV2Run;
    const runs = [runOf(1, "completed", true), runOf(2, "running", true), runOf(3, "rolled_back", true), runOf(4, "queued", false)];
    const run = sessionMessageRun(runs);
    expect(run?.id).toBe("run-2");
    expect(sessionMessageRun([runOf(1, "queued", false)])).toBeNull();
    // Where T3 puts it: after the items run 2 already shows (TurnItemPositionStore, as the event sink normalizes).
    const threadId = ThreadId.make("lead-thread");
    const [answer, message, runless] = await Effect.runPromise(Effect.gen(function* () {
      const positions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
      const answer = yield* positions.allocate({ threadId, turnItemId: TurnItemId.make("answer"), runId: run!.id, runOrdinal: run!.ordinal });
      const message = yield* positions.allocate({ threadId, turnItemId: TurnItemId.make("rubato-session:live"), runId: run!.id,
        runOrdinal: run!.ordinal });
      const runless = yield* positions.allocate({ threadId, turnItemId: TurnItemId.make("rubato-session:runless"), runId: null });
      return [answer, message, runless] as const;
    }).pipe(Effect.provide(TurnItemPositionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))));
    expect(message).toBeGreaterThan(answer);
    expect(runless).toBeLessThan(answer);
  });
});

describe("stream gaps", () => {
  it("run from T3 stopping the provider session to it being attached or ready again, or to now", () => {
    const row = (event_type: string, occurred_at: string, status: string) => ({ event_type, occurred_at, payload_json: JSON.stringify({ status }) });
    const gaps = gapsFromProviderEvents([
      row("provider-session.updated", "2026-10-20T12:41:10.809Z", "ready"),
      row("provider-session.updated", "2026-10-20T13:11:10.864Z", "stopped"),
      row("provider-session.attached", "2026-10-20T14:42:09.147Z", "ready"),
      row("provider-session.updated", "2026-10-20T14:42:19.229Z", "running"),
      row("provider-session.updated", "2026-10-20T15:20:00.000Z", "stopped"),
    ]);
    expect(gaps).toEqual([
      { from: Date.parse("2026-10-20T13:11:10.864Z"), to: Date.parse("2026-10-20T14:42:09.147Z") },
      { from: Date.parse("2026-10-20T15:20:00.000Z"), to: Number.MAX_SAFE_INTEGER },
    ]);
  });
});

describe("Segno's own run (reply or say)", () => {
  const said = { version: 1 as const, records: [{ version: 1 as const, contextId: "rubato-said", kind: "rubato-said", label: "Segno",
    payload: { v: 1, toolCallId: "t1" } }] };
  const threadId = ThreadId.make("segno-thread");
  const instance = ProviderInstanceId.make("rubato-pi");
  const run = (writes: Array<{ at: number; events: ReadonlyArray<OrchestrationV2DomainEvent> }>, opened?: OrchestrationV2Run) => {
    let next = 0;
    const sink = Layer.succeed(EventSink.EventSinkV2, { write: ({ events }: { events: ReadonlyArray<OrchestrationV2DomainEvent> }) =>
      Effect.map(Clock.currentTimeMillis, (at) => { writes.push({ at, events }); return []; }) } as never);
    const ids = Layer.succeed(IdAllocator.IdAllocatorV2, { allocate: { event: () => Effect.succeed(EventId.make(`e${next++}`)) } } as never);
    return Effect.runPromise(Effect.gen(function* () {
      const importer = yield* RubatoThreadImporter;
      return yield* importer.appendOwnRun({ threadId, runOrdinal: 4, itemOrdinal: 11, providerInstanceId: instance,
        modelSelection: { instanceId: instance, model: "claude" }, whileRunning: Effect.sleep("40 millis"),
        message: { role: "session", id: "rubato-session:said", text: "좋은 아침! 3시에 회의 있어.", createdAt: "2026-10-21T00:00:00.000Z",
          context: said as never }, ...(opened === undefined ? {} : { opened }) });
    }).pipe(Effect.provide(importerLayer.pipe(Layer.provide(Layer.mergeAll(sink, ids))))));
  };

  it("opens as running, and after the hold writes Segno's words in it and completes it", async () => {
    const writes: Array<{ at: number; events: ReadonlyArray<OrchestrationV2DomainEvent> }> = [];
    const runId = await run(writes);
    expect(runId).toBe(`${SAID_RUN_PREFIX}rubato-session:said`);
    expect(isSaidRun(runId)).toBe(true);
    expect(writes.map((write) => write.events.map((event) => event.type))).toEqual([
      ["run.created"], ["message.updated", "turn-item.updated", "run.updated"]]);
    expect(writes[1]!.at - writes[0]!.at).toBeGreaterThanOrEqual(35);
    const opened = writes[0]!.events[0]!.payload as OrchestrationV2Run;
    const decodedOpen = Schema.decodeSync(OrchestrationV2Run)(Schema.encodeSync(OrchestrationV2Run)(opened));
    expect(decodedOpen).toMatchObject({ id: runId, status: "running", ordinal: 4, userMessageId: "rubato-session:said",
      providerThreadId: null, checkpointId: null, completedAt: null });
    const [message, item, closed] = writes[1]!.events.map((event) => event.payload);
    expect(Schema.decodeSync(OrchestrationV2ConversationMessage)(Schema.encodeSync(OrchestrationV2ConversationMessage)(message as never)))
      .toMatchObject({ id: "rubato-session:said", role: "assistant", runId, text: "좋은 아침! 3시에 회의 있어." });
    expect(item).toMatchObject({ id: "rubato-session:said", type: "assistant_message", runId, ordinal: 11 });
    expect(Schema.decodeSync(OrchestrationV2Run)(Schema.encodeSync(OrchestrationV2Run)(closed as never)))
      .toMatchObject({ id: runId, status: "completed", ordinal: 4 });
  });

  it("completes a run an earlier attempt opened and never finished, without opening another", async () => {
    const first: Array<{ at: number; events: ReadonlyArray<OrchestrationV2DomainEvent> }> = [];
    await run(first);
    const opened = first[0]!.events[0]!.payload as OrchestrationV2Run;
    const writes: Array<{ at: number; events: ReadonlyArray<OrchestrationV2DomainEvent> }> = [];
    await run(writes, { ...opened, ordinal: 7 });
    expect(writes.map((write) => write.events.map((event) => event.type))).toEqual([["message.updated", "turn-item.updated", "run.updated"]]);
    expect(writes[0]!.events[2]!.payload).toMatchObject({ id: saidRunId("rubato-session:said"), status: "completed", ordinal: 7 });
  });
});

describe("runs T3 lost the end of (bridge settleLost)", () => {
  const threadId = ThreadId.make("lead-thread");
  const instance = ProviderInstanceId.make("rubato");
  const at = (minute: number) => DateTime.makeUnsafe(`2026-11-20T02:${String(minute).padStart(2, "0")}:00.000Z`);
  const base = { threadId, providerInstanceId: instance, modelSelection: { instanceId: instance, model: "claude" },
    providerThreadId: null, rootNodeId: null, checkpointId: null, contextHandoffId: null, completedAt: null } as const;
  const lost = { ...base, id: RunId.make("run-1"), ordinal: 1, userMessageId: "engine-run", activeAttemptId: "attempt-1",
    status: "running", queuePosition: null, requestedAt: at(18), startedAt: at(18) } as unknown as OrchestrationV2Run;
  const wake = { ...base, id: RunId.make("run-2"), ordinal: 2, userMessageId: "wake", activeAttemptId: null,
    status: "queued", queuePosition: 1, requestedAt: at(24), startedAt: null } as unknown as OrchestrationV2Run;

  it("complete with their attempt, node, turn and streaming message, and a stale wake is cancelled", async () => {
    const writes: Array<ReadonlyArray<OrchestrationV2DomainEvent>> = [];
    let next = 0;
    const sink = Layer.succeed(EventSink.EventSinkV2, { write: ({ events }: { events: ReadonlyArray<OrchestrationV2DomainEvent> }) =>
      Effect.sync(() => { writes.push(events); return []; }) } as never);
    const ids = Layer.succeed(IdAllocator.IdAllocatorV2, { allocate: { event: () => Effect.succeed(EventId.make(`e${next++}`)) } } as never);
    await Effect.runPromise(Effect.gen(function* () {
      const importer = yield* RubatoThreadImporter;
      yield* importer.settleLostRuns({ threadId, finished: [lost], staleWakes: [wake],
        attempts: [{ id: "attempt-1", runId: lost.id, rootNodeId: "node-1", status: "running" },
          { id: "attempt-0", runId: RunId.make("run-0"), rootNodeId: "node-0", status: "running" }] as never,
        nodes: [{ id: "node-1", runId: lost.id, status: "running" }, { id: "node-x", runId: lost.id, status: "completed" }] as never,
        providerTurns: [{ id: "turn-1", runAttemptId: "attempt-1", nodeId: "node-1", status: "running" }] as never,
        messages: [{ id: "m1", runId: lost.id, streaming: true }, { id: "m2", runId: lost.id, streaming: false }] as never });
    }).pipe(Effect.provide(importerLayer.pipe(Layer.provide(Layer.mergeAll(sink, ids))))));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.map((event) => [event.type, (event.payload as { id: string }).id,
      (event.payload as { status?: string; streaming?: boolean }).status ?? (event.payload as { streaming?: boolean }).streaming]))
      .toEqual([["run.updated", "run-1", "completed"], ["run-attempt.updated", "attempt-1", "completed"],
        ["node.updated", "node-1", "completed"], ["provider-turn.updated", "turn-1", "completed"],
        ["message.updated", "m1", false], ["run.updated", "run-2", "cancelled"]]);
    const closed = writes[0]![0]!.payload as OrchestrationV2Run;
    expect(Schema.decodeSync(OrchestrationV2Run)(Schema.encodeSync(OrchestrationV2Run)(closed)))
      .toMatchObject({ id: "run-1", status: "completed", queuePosition: null });
    expect(closed.completedAt).not.toBeNull();
  });
});

describe("a turn the engine runs while T3 holds no stream (RubatoPiInventory.ts)", () => {
  it("keeps runs an earlier overlay wrote for such a turn out of the turns T3 rewinds", () => {
    expect(isRubatoRun("rubato-engine:01a15a0a:1760976028137")).toBe(true);
    expect(isRubatoRun("run-1")).toBe(false);
  });
  it("counts a session as running from the engine's own list status", () => {
    expect(engineRunning({ status: "running" })).toBe(true);
    expect(engineRunning({ status: "starting" })).toBe(true);
    expect(engineRunning({ status: "waiting" })).toBe(true);
    for (const status of ["stored", "idle", "unloading"]) expect(engineRunning({ status })).toBe(false);
  });
});

describe("a lead opened by a companion", () => {
  const cwd = "/work/unregistered";
  const scratchId = ProjectId.make("no-project");
  const registeredId = ProjectId.make("registered");

  it("imports under No project with the original working directory and the same session binding", async () => {
    const threads: OrchestrationV2DomainEvent[] = [];
    const sink = Layer.succeed(EventSink.EventSinkV2, { write: ({ events }: { events: ReadonlyArray<OrchestrationV2DomainEvent> }) =>
      Effect.sync(() => { threads.push(...events); return []; }) } as never);
    const ids = Layer.succeed(IdAllocator.IdAllocatorV2, { derive: { providerThread: () => "native-lead" } } as never);
    await Effect.runPromise(Effect.gen(function* () {
      const importer = yield* RubatoThreadImporter;
      const location = yield* companionLeadLocation(cwd, { getByWorkspaceRoot: (root, options) => {
        expect(root).toBe(cwd);
        expect(options?.includeDeleted).not.toBe(true);
        return Effect.succeedNone;
      } }, { ensureScratchProject: Effect.succeed({ projectId: scratchId }) });
      yield* importer.importPiSessionThread({ ...location, threadId: ThreadId.make("lead"),
        title: "Lead", sessionId: "existing-pi-session",
        modelSelection: { instanceId: ProviderInstanceId.make("rubato-pi"), model: "claude" },
        runtimeMode: "full-access", interactionMode: "default", createdAt: "2026-10-20T00:00:00.000Z",
        messages: [], settled: true });
    }).pipe(Effect.provide(importerLayer.pipe(Layer.provide(Layer.mergeAll(sink, ids))))));
    expect(threads.map((event) => event.payload)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "lead", projectId: scratchId, worktreePath: cwd, activeProviderThreadId: "native-lead" }),
      expect.objectContaining({ id: "native-lead", nativeThreadRef: expect.objectContaining({ nativeId: "existing-pi-session" }) }),
    ]));
  });

  it("uses a registered project without allocating a projectless home", async () => {
    const location = await Effect.runPromise(companionLeadLocation(cwd,
      { getByWorkspaceRoot: () => Effect.succeedSome({ id: registeredId } as never) },
      { ensureScratchProject: Effect.die("unexpected projectless home") }));
    expect(location).toEqual({ projectId: registeredId });
  });

  it("treats the opening handoff as history even before Pi counts a normal message", () => {
    expect(emptySession({ status: "stored", messageCount: 0, companionLead: true })).toBe(false);
    expect(emptySession({ status: "stored", messageCount: 0 })).toBe(true);
  });

  it("waits for the lead mark on a session listed right after it was created", () => {
    const createdAt = 1_000_000;
    // Listed before the opening handoff was folded in: not yet decided, so not settled elsewhere.
    expect(leadMarkPending({ createdAt }, createdAt + 260)).toBe(true);
    expect(leadMarkPending({ createdAt, companionLead: true }, createdAt + 260)).toBe(false);
    expect(leadMarkPending({ createdAt, companion: true }, createdAt + 260)).toBe(false);
    // An ordinary session past the window takes its folder's project as before.
    expect(leadMarkPending({ createdAt }, createdAt + LEAD_MARK_GRACE_MS)).toBe(false);
  });
});

describe("a thread of a session on an engine-hosted Antigravity route (RubatoPiInventory.ts)", () => {
  const route = { model: "agy/sub/gemini-4-neon", options: [{ id: "thought_level", value: "medium" }] };
  it("gets the route's effort when it was imported without one", () => {
    expect(engineThreadModelSelection("rubato", { instanceId: "rubato", model: "agy/sub/gemini-4-neon" }, route))
      .toEqual({ instanceId: "rubato", model: "agy/sub/gemini-4-neon", options: [{ id: "thought_level", value: "medium" }] });
  });
  it("gets the route's own effort when it shows another one, never keeping the stale one", () => {
    for (const [stored, engine] of [["medium", "high"], ["max", "low"], ["off", "xhigh"], ["minimal", "off"]] as const) {
      expect(engineThreadModelSelection("rubato", { instanceId: "rubato", model: route.model, options: [{ id: "thought_level", value: stored }] },
        { model: route.model, options: [{ id: "thought_level", value: engine }] })?.options).toEqual([{ id: "thought_level", value: engine }]);
    }
  });
  it("gets the route back when it shows another model", () => {
    expect(engineThreadModelSelection("rubato", { instanceId: "rubato", model: "anthropic/claude-opus-5-5",
      options: [{ id: "reasoningEffort", value: "high" }] }, route)?.model).toBe("agy/sub/gemini-4-neon");
  });
  it("is left alone when it carries the route already, or belongs to another instance", () => {
    expect(engineThreadModelSelection("rubato", { instanceId: "rubato", model: route.model, options: route.options }, route)).toBeNull();
    expect(engineThreadModelSelection("rubato", { instanceId: "agy-main", model: "gemini-4-neon" }, route)).toBeNull();
    expect(engineThreadModelSelection("rubato", null, route)).toBeNull();
  });
});
