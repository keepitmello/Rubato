import { assert, it } from "@effect/vitest";
import {
  CommandId, LEGACY_WATCH_LATER_GROUP, MessageId, OrchestrationV2ShellStreamItem,
  ProjectId, ProviderDriverKind, ProviderInstanceId, ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { migrateWatchLater } from "../RubatoWatchLaterMigration.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { threadShellFromProjection } from "./ProjectionStore.ts";
import { layerFromAdapters } from "./ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("No provider process needed for shelf changes"),
};
const databaseLayer = SqlitePersistence.layerMemory;
const layer = Layer.merge(databaseLayer, ProviderReplayHarness.layerWithRegistry(
  { name: "watch-later" }, layerFromAdapters([adapter]),
  { databaseLayer, runEffectWorker: false, threadGroupsEnabled: true },
));

const create = Effect.fn("create")(function* (name: string, groupName?: string) {
  const server = yield* OrchestratorV2;
  const threadId = ThreadId.make(name);
  yield* server.dispatch({
    type: "thread.create", commandId: CommandId.make(`create-${name}`), threadId,
    projectId: ProjectId.make("project"), title: name,
    modelSelection: { instanceId, model: "test" }, runtimeMode: "full-access",
    interactionMode: "default", branch: null, worktreePath: null,
    createdBy: "user", creationSource: "web",
    ...(groupName ? { group: { id: name, name: groupName } } : {}),
  });
  return threadId;
});

it.effect("upgrades only legacy members once, without losing or duplicating any thread", () =>
  Effect.gen(function* () {
    const server = yield* OrchestratorV2;
    const saved = yield* create("saved", LEGACY_WATCH_LATER_GROUP);
    const other = yield* create("other", "Watch Later 2");
    yield* migrateWatchLater(server);
    const snapshot = yield* server.getShellSnapshot();
    assert.equal(snapshot.threads.length, 2);
    const row = snapshot.threads.find((t) => t.id === saved)!;
    assert.isTrue(row.watchLater);
    assert.isNotOk(row.group);
    assert.equal(snapshot.threads.find((t) => t.id === other)?.group?.name, "Watch Later 2");
    const projection = (yield* server.getThreadSnapshot(saved)).projection;
    assert.isTrue(threadShellFromProjection(projection).watchLater);
    const compact = Schema.encodeSync(OrchestrationV2ShellStreamItem)({
      kind: "thread.updated", thread: row, location: "active", sequence: 1, compactShell: true,
    });
    const decoded = Schema.decodeUnknownSync(OrchestrationV2ShellStreamItem)(compact);
    assert.ok(decoded.kind === "thread.updated" && decoded.thread.watchLater === true);
    yield* server.dispatch({
      type: "thread.metadata.update", commandId: CommandId.make("remove"), threadId: saved, watchLater: false,
    });
    const newGroup = yield* create("new", LEGACY_WATCH_LATER_GROUP);
    yield* migrateWatchLater(server);
    assert.isFalse((yield* server.getThreadSnapshot(saved)).projection.thread.watchLater);
    assert.equal((yield* server.getThreadSnapshot(newGroup)).projection.thread.group?.id, newGroup);
  }).pipe(Effect.provide(layer)));

it.effect("keeps archived members archived, and a move racing the migration wins", () =>
  Effect.gen(function* () {
    const server = yield* OrchestratorV2;
    const threadId = yield* create("archived", LEGACY_WATCH_LATER_GROUP);
    yield* server.dispatch({ type: "thread.archive", commandId: CommandId.make("archive"), threadId });
    const moved = yield* create("moved", "Another group");
    assert.isTrue(yield* Effect.isFailure(server.dispatch({
      type: "thread.metadata.update", commandId: CommandId.make("stale"),
      threadId: moved, migrateWatchLaterGroupId: moved, watchLater: true,
    })));
    yield* migrateWatchLater(server);
    const original = (yield* server.getThreadSnapshot(threadId)).projection.thread;
    assert.isNotNull(original.archivedAt);
    assert.isTrue(original.watchLater);
    assert.isNotOk(original.group);
    assert.equal((yield* server.getThreadSnapshot(moved)).projection.thread.group?.name, "Another group");
    yield* server.dispatch({ type: "thread.unarchive", commandId: CommandId.make("restore"), threadId });
    assert.isTrue((yield* server.getThreadSnapshot(threadId)).projection.thread.watchLater);
    yield* server.dispatch({ type: "thread.archive", commandId: CommandId.make("manual"), threadId });
    assert.isNotNull((yield* server.getThreadSnapshot(threadId)).projection.thread.archivedAt);
  }).pipe(Effect.provide(layer)));

it.effect("manual organization wins over an old idle scan; only user messages restore saved work", () =>
  Effect.gen(function* () {
    const server = yield* OrchestratorV2;
    const threadId = yield* create("message");
    const save = (id: string) => server.dispatch({
      type: "thread.metadata.update", commandId: CommandId.make(id), threadId, watchLater: true,
    });
    const current = server.getThreadSnapshot(threadId).pipe(Effect.map((s) => s.projection.thread));
    yield* save("first");
    assert.isTrue(yield* Effect.isFailure(server.dispatch({
      type: "thread.archive", threadId, commandId: CommandId.make("idle"), onlyIfNotSaved: true,
    })));
    yield* server.dispatch({ type: "thread.pin", threadId, commandId: CommandId.make("pin") });
    assert.isFalse((yield* current).watchLater);
    yield* save("second");
    assert.isNull((yield* current).pinnedAt);
    yield* server.dispatch({ type: "thread.settle", threadId, commandId: CommandId.make("settle") });
    assert.isFalse((yield* current).watchLater);
    yield* save("third");
    for (const createdBy of ["agent", "user"] as const) {
      yield* server.dispatch({
        type: "message.dispatch", threadId, commandId: CommandId.make(`send-${createdBy}`),
        messageId: MessageId.make(createdBy), text: "Resume", attachments: [],
        dispatchMode: { type: "defer_start" }, createdBy, creationSource: createdBy === "user" ? "mobile" : "mcp",
      });
      assert.equal((yield* current).watchLater, createdBy === "agent");
    }
  }).pipe(Effect.provide(layer)));
