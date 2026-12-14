import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { RunId, DEFAULT_SERVER_SETTINGS, type OrchestrationV2StoredEvent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { OrchestratorV2 } from "./orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "./orchestration-v2/ThreadManagementService.ts";
import { ThreadLaunchService } from "./orchestration-v2/ThreadLaunchService.ts";
import { ProjectService } from "./project/ProjectService.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { layerMemory } from "./persistence/Sqlite.ts";
import { makeExternalQueue } from "./RubatoExternalQueue.ts";
import { makeExternalLeads } from "./RubatoExternalLeads.ts";

it.effect("replays one ordered stream; scopes, retires and acknowledges exact events", () => Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const bus = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
  let enabled = ["a", "b"];
  const cursors: number[] = [];
  const queue = yield* makeExternalQueue(async () => enabled).pipe(Effect.provideService(OrchestratorV2, {
    streamStoredEventsFrom: ({ afterSequence }: { afterSequence: number }) => {
      cursors.push(afterSequence);
      return Stream.fromQueue(bus);
    },
  } as unknown as OrchestratorV2["Service"]));
  const publish = Effect.fn("test.publish")(function* (sequence: number, status: string, kind?: string, key = `run-${sequence}`) {
    const type = kind ? "runtime-request.updated" : "run.updated";
    yield* sql`INSERT INTO orchestration_v2_events(sequence,event_id,thread_id,event_type,occurred_at,payload_json) VALUES(${sequence},${key + sequence},'lead',${type},'now','{}')`;
    if (kind) yield* sql`INSERT OR REPLACE INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json)
      VALUES(${key},'lead','node',${kind},${status},'now','{"responseCapability":{"type":"live"}}')`;
    yield* Queue.offer(bus, { sequence, event: { type, threadId: "lead", payload: { id: key, status, kind, responseCapability: { type: "live" } } } } as unknown as OrchestrationV2StoredEvent);
  });
  const caughtUp = Effect.fn("test.caughtUp")(function* (seq: number) {
    for (let i = 0; i < 100; i++) {
      const rows = yield* sql<{ n: number }>`SELECT after_sequence AS n FROM external_companion_follows WHERE companion_id='a'`;
      if (rows[0]?.n === seq) return;
      yield* Effect.yieldNow;
    }
    assert.fail(`consumer did not reach ${seq}`);
  });
  yield* queue.watch("a", "lead", true, true);
  yield* publish(1, "completed");
  yield* queue.watch("a", "lead", true);
  yield* queue.watch("b", "lead", true);
  yield* publish(2, "failed");
  yield* publish(3, "interrupted");
  yield* publish(4, "cancelled");
  yield* publish(5, "rolled_back");
  yield* publish(6, "pending", "auth_refresh");
  yield* publish(7, "pending", "user_input", "q1");
  yield* publish(8, "pending", "permission", "q2");
  yield* caughtUp(8);
  assert.deepStrictEqual(cursors, [0]);
  assert.deepStrictEqual((yield* queue.events("a", 20)).map(e => e.kind), ["completed", "failed", "stopped", "stopped", "question", "approval"]);
  assert.equal((yield* queue.events("b", 20)).length, 5);
  yield* publish(9, "resolved", "user_input", "q1");
  yield* publish(10, "expired", "permission", "q2");
  yield* caughtUp(10);
  yield* Effect.all([queue.ack("a", "a:2"), queue.ack("a", "a:2")], { concurrency: "unbounded" });
  assert.deepStrictEqual((yield* queue.events("a", 20)).map(e => e.seq), [1, 3, 4]);
  assert.ok(yield* Effect.isFailure(queue.ack("b", "a:1")));
  enabled = ["b"];
  yield* publish(11, "completed");
  yield* queue.resume("a");
  enabled = ["a", "b"];
  yield* publish(12, "completed");
  yield* caughtUp(12);
  assert.deepStrictEqual((yield* queue.events("a", 20)).map(e => e.seq), [1, 3, 4, 7]);
  yield* queue.watch("a", "lead", false);
  yield* queue.watch("a", "lead", true, true);
  assert.deepStrictEqual(yield* queue.flags("a"), [{ leadId: "lead", owned: true, watching: false }]);
  const writes = sql`SELECT total_changes() AS n`;
  const before = yield* writes;
  for (let i = 0; i < 3; i++) assert.deepStrictEqual(yield* queue.signal("a"), { hasPending: false, seq: 7 });
  assert.deepStrictEqual(yield* writes, before);
  yield* queue.remove("b");
  assert.deepStrictEqual(yield* queue.signal("b"), { hasPending: false, seq: 0 });
}).pipe(Effect.provide(layerMemory)));

it.effect("ordinary leads share T3 routing; queued human input cannot be interrupted or silently steered", () => Effect.gen(function* () {
  const actions: Array<Record<string, unknown>> = [];
  const routes = ["native", "agy", "import:pi:abc", "room", "agy-room", "child", "side", "deleted"];
  const rows = routes.map(id => ({ id, title: id, projectId: "project", status: "queued", archivedAt: null,
    updatedAt: DateTime.makeUnsafe(0), modelSelection: { model: id }, deletedAt: id === "deleted" ? "deleted" : null,
    lineage: { relationshipToParent: id === "child" ? "subagent" : null, sideChat: id === "side" } }));
  const threads = {
    getShellSnapshot: ({ location }: { location: string }) => Effect.succeed({ threads: location === "active" ? rows : [] }),
    getThreadRecords: () => Effect.succeed({ runs: [{ id: "active", status: "running", ordinal: 1 }, { id: "human", status: "queued", ordinal: 2 }], messages: [{ role: "assistant", text: "report" }], runtimeRequests: [], turnItems: [] }),
    interruptThread: (args: Record<string, unknown>) => { actions.push(args); return Effect.succeed({ type: "interrupt_requested" }); },
    sendToThread: (args: Record<string, unknown>) => { actions.push(args); return Effect.succeed({ run: { id: "later" }, delivery: "queued" }); },
  };
  const queue = { flags: () => Effect.succeed([]), watch: (...args: unknown[]) => Effect.sync(() => { actions.push({ watch: args }); }) };
  const leads = yield* makeExternalLeads(queue as unknown as Parameters<typeof makeExternalLeads>[0], async () => ["room", "agy-room"], async () => "hits").pipe(
    Effect.provideService(ThreadManagementService, threads as unknown as ThreadManagementService["Service"]),
    Effect.provideService(ThreadLaunchService, { launch: (args: Record<string, unknown>) => {
      actions.push(args); return Effect.succeed({ threadId: args.threadId, projection: { thread: { providerInstanceId: "native" }, runs: [] } });
    } } as unknown as ThreadLaunchService["Service"]),
    Effect.provideService(ProjectService, { snapshot: Effect.succeed({ projects: [{ id: "project", title: "Test", workspaceRoot: "/tmp/workspace", defaultModelSelection: { instanceId: "native", model: "test" } }] }) } as unknown as ProjectService["Service"]),
    Effect.provideService(ServerSettingsService, { getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, providerInstances: { native: { driver: "rubato-pi", enabled: true, config: {} } } }) } as unknown as ServerSettingsService["Service"]),
  );
  for (const leadId of routes.slice(3)) assert.ok(yield* Effect.isFailure(leads.call("a", "read_lead", { leadId })));
  for (const leadId of routes.slice(0, 3)) {
    const args = { leadId, requestId: leadId };
    assert.ok(yield* Effect.isFailure(leads.call("a", "stop_lead", { ...args, runId: "human" })));
    assert.deepStrictEqual(yield* leads.call("a", "stop_lead", { ...args, runId: "old" }), { status: "stale" });
    assert.deepStrictEqual(yield* leads.call("a", "stop_lead", { ...args, runId: "active" }), { status: "requested" });
    assert.equal(actions.at(-1)?.runId, "active");
    assert.equal(actions.at(-1)?.followRestart, undefined);
    assert.deepStrictEqual(yield* leads.call("a", "send_to_lead", { ...args, text: "hi" }), { runId: RunId.make("later"), disposition: "queued" });
    assert.equal(actions.at(-1)?.mode, "queue");
    assert.ok(yield* Effect.isFailure(leads.call("a", "send_to_lead", { ...args, mode: "steer", targetRunId: "old" })));
  }
  assert.equal(actions.length, 6);
  yield* leads.call("a", "create_lead", { workspaceId: "project", brief: "go", requestId: "once" });
  assert.deepStrictEqual(actions[6]?.watch, ["a", actions[7]?.threadId, true, true]);
  assert.equal(actions[7]?.createdBy, "agent");
  assert.equal(actions[7]?.creationSource, "mcp");
}).pipe(Effect.provide(NodeCrypto.layer)));
