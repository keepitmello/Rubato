// @effect-diagnostics nodeBuiltinImport:off anyUnknownInErrorContext:off -- the driver declares its requirements as any.
// The Rubato driver on upstream's Pi adapter: the picker's reasoning effort and speed
// reach the bridge's connection as one `rubato_selection` record after
// the model is set (pi-adapter-edits.mjs selectionRecord; the bridge applies it,
// rpc-connection.mjs applySelection). The bridge here is a stub module that records what the
// adapter sends.
import { afterEach, assert, beforeEach, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts";
import { ChatAttachmentId, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeProviderInstanceRegistry } from "../ProviderInstanceRegistry.ts";
import { RubatoPiDriver, rubatoBridgeFor } from "./RubatoPiDriver.ts";

const BRIDGE = `
const model = { provider: "stub", id: "model", name: "Stub", reasoning: true, contextWindow: 100000 };
export function createBridge() {
  const sent = (globalThis.rubatoDriverTestRecords = []);
  return {
    claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(), resumedSessions: new Set(),
    async describeVideoAttachment(_attachment, path) { return "Video metadata: " + path; },
    async catalogue(_cwd, options) {
      (globalThis.rubatoDriverTestFresh ??= []).push(options?.fresh ?? false);
      return { models: [model], model, slashCommands: [{ name: "compact" }, { name: "audit", description: "Run an audit" }],
        skills: [{ name: "ship-it", description: "Ship the change", path: "/skills/ship-it/SKILL.md", enabled: true,
          displayName: "ship-it", shortDescription: "Ship the change" }] };
    },
    async close() {},
    async openRpc() {
      return {
        async request(record) {
          sent.push(record);
          switch (record.type) {
            case "get_state": return { sessionId: "stub-session", sessionFile: "stub-session", model,
              thinkingLevel: "low", isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
            case "get_available_models": return { models: [model] };
            case "set_model": return model;
            case "get_entries": return { leafId: null, entries: [] };
            case "get_messages": return { messages: [] };
            case "get_commands": return { commands: [] };
            default: return {};
          }
        },
        send(record) { sent.push(record); },
        async close() {},
      };
    },
  };
}`;
const records = () => (globalThis as unknown as { rubatoDriverTestRecords: Array<{ type: string; model?: unknown; options?: unknown; message?: string }> })
  .rubatoDriverTestRecords;

let savedBridgeModule: string | undefined;
beforeEach(() => {
  savedBridgeModule = process.env.RUBATO_BRIDGE_MODULE;
  delete process.env.RUBATO_BRIDGE_MODULE;
});
afterEach(() => {
  if (savedBridgeModule === undefined) {
    delete process.env.RUBATO_BRIDGE_MODULE;
  } else {
    process.env.RUBATO_BRIDGE_MODULE = savedBridgeModule;
  }
});

const layer = Layer.mergeAll(NodeServices.layer, IdAllocator.layer, McpProviderSessions.layer,
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer))).pipe(Layer.provideMerge(NodeCrypto.layer));

const instanceFor = () => Effect.gen(function* () {
  const folder = mkdtempSync(join(tmpdir(), "rubato-driver-"));
  const bridgeModule = join(folder, "bridge.mjs");
  writeFileSync(bridgeModule, BRIDGE);
  const instance = yield* RubatoPiDriver.create({ instanceId: ProviderInstanceId.make("rubato-test"), enabled: true,
    environment: [], displayName: "Rubato", config: { bridgeModule, descriptorPath: join(folder, "descriptor.json"), catalogueCwd: folder } });
  return { instance, folder };
});

const startTurn = (options: ReadonlyArray<{ id: string; value: string | boolean }> | undefined, model = "stub/model",
  staged?: { cwd: string; bridgeModule: string; descriptorPath: string },
  attachments: ReadonlyArray<ChatAttachment> = []) => Effect.gen(function* () {
  const folder = staged?.cwd ?? mkdtempSync(join(tmpdir(), "rubato-driver-"));
  const bridgeModule = staged?.bridgeModule ?? join(folder, "bridge.mjs");
  if (!staged) writeFileSync(bridgeModule, BRIDGE);
  const instanceId = ProviderInstanceId.make("rubato-test");
  const threadId = ThreadId.make("driver-test-thread");
  const instance = yield* RubatoPiDriver.create({ instanceId, enabled: true, environment: [], displayName: "Rubato",
    config: { bridgeModule, descriptorPath: staged?.descriptorPath ?? join(folder, "descriptor.json"), catalogueCwd: folder } });
  const selection = { instanceId, model, ...(options ? { options } : {}) };
  const runtimePolicy = { runtimeMode: "full-access", interactionMode: "default", cwd: folder } as const;
  const runtime = yield* instance.orchestrationAdapter!.openSession({
    providerSessionId: ProviderSessionId.make("driver-test-runtime"), threadId, modelSelection: selection, runtimePolicy });
  const providerThread = yield* runtime.ensureThread({ threadId, modelSelection: selection, runtimePolicy });
  const now = yield* DateTime.now;
  yield* runtime.startTurn({
    appThread: { id: threadId, title: "Driver test", modelSelection: selection, runtimeMode: "full-access",
      interactionMode: "default", createdAt: now, updatedAt: now },
    threadId, runId: RunId.make("driver-test-run"), runOrdinal: 1, providerTurnOrdinal: 1,
    attemptId: RunAttemptId.make("driver-test-attempt"), rootNodeId: NodeId.make("driver-test-node"), providerThread,
    message: { messageId: "driver-test-message", text: "Hello", attachments, createdBy: "user", creationSource: "web" },
    modelSelection: selection, runtimePolicy,
  } as never);
  yield* Effect.yieldNow;
  return records();
});

it.effect("only the host-resolved video description reaches Pi, alongside ordinary files", () => Effect.gen(function* () {
  const host = yield* ProviderHost.ProviderHost;
  const video = { type: "file", id: ChatAttachmentId.make("saved-mov"), name: "../client.mov",
    mimeType: "application/octet-stream", sizeBytes: 65_000_000 } as const;
  const notes = { ...video, id: ChatAttachmentId.make("notes-mod"), name: "go.mod", mimeType: "video/mpeg", sizeBytes: 4 };
  for (const model of ["stub/model", "agy/sub/gemini-4-neon"]) {
    const sent = yield* startTurn(undefined, model, undefined, [video, notes]);
    const prompt = sent.find(({ type }) => type === "prompt");
    assert.strictEqual(prompt?.message,
      `Hello\n\nVideo metadata: ${host.resolveAttachmentPath(video)}\n\n[Attached file "go.mod" is saved at: ${host.resolveAttachmentPath(notes)}]`);
    assert.notProperty(prompt!, "images");
  }
}).pipe(Effect.scoped, Effect.provide(layer)));

// wsl-engine-smoke.mjs owns the isolated profile, model endpoint and engine.
if (process.env.RUBATO_WSL_SMOKE_CWD && process.env.RUBATO_WSL_DESCRIPTOR && process.env.RUBATO_BRIDGE_MODULE) {
  const staged = { cwd: process.env.RUBATO_WSL_SMOKE_CWD, descriptorPath: process.env.RUBATO_WSL_DESCRIPTOR,
    bridgeModule: process.env.RUBATO_BRIDGE_MODULE };
  it.live("runs a build through the packaged WSL adapter", () => Effect.gen(function* () {
    yield* startTurn(undefined, "fixture/local", staged);
    const built = join(staged.cwd, "built");
    for (let n = 0; n < 300 && !existsSync(built); n++) yield* Effect.sleep("100 millis");
    assert.strictEqual(readFileSync(built, "utf8"), staged.cwd);
  }).pipe(Effect.scoped, Effect.provide(layer)), 45_000);
}

it.effect("the picker's reasoning effort and Fast reach the bridge after the model, before the prompt", () => Effect.gen(function* () {
  const options = [{ id: "reasoningEffort", value: "high" }, { id: "fastMode", value: true }];
  const sent = yield* startTurn(options);
  const types = sent.map((record) => record.type);
  const selection = types.indexOf("rubato_selection");
  assert.isTrue(selection > types.indexOf("set_model"), JSON.stringify(types));
  assert.isTrue(selection < types.indexOf("prompt"), JSON.stringify(types));
  assert.deepStrictEqual(sent[selection]!.options, options);
}).pipe(Effect.scoped, Effect.provide(layer)));

for (const tier of ["priority", "ultrafast", "default"]) {
  it.effect(`speed ${tier} goes through the bridge and only the user's message is prompted`, () => Effect.gen(function* () {
    const options = [{ id: "serviceTier", value: tier }];
    const sent = yield* startTurn(options);
    const requests = sent.filter(({ type }) => type === "rubato_selection" || type === "prompt");
    assert.deepStrictEqual(requests.map(({ type }) => type), ["rubato_selection", "prompt"]);
    assert.deepStrictEqual(requests[0]!.options, options);
    assert.strictEqual(requests[1]!.message, "Hello");
  }).pipe(Effect.scoped, Effect.provide(layer)));
}

// A thread on an engine-hosted Antigravity route carries the route's effort as `thought_level`. The
// record names the model it goes with, so the bridge's connection keeps that effort on the route
// instead of failing the turn (rpc-connection.mjs applySelection; 2026-11-30 "Unsupported Pi option").
it.effect("a route thread's effort reaches the bridge with the route model it belongs to", () => Effect.gen(function* () {
  const options = [{ id: "thought_level", value: "medium" }];
  const sent = yield* startTurn(options, "agy/sub/gemini-4-neon");
  const selection = sent.find((record) => record.type === "rubato_selection");
  assert.deepStrictEqual(selection, { type: "rubato_selection", model: "agy/sub/gemini-4-neon", options });
}).pipe(Effect.scoped, Effect.provide(layer)));

it.effect("a selection without options sends no extra record", () => Effect.gen(function* () {
  const sent = yield* startTurn(undefined);
  assert.isFalse(sent.some((record) => record.type === "rubato_selection"));
  assert.isTrue(sent.some((record) => record.type === "prompt"));
}).pipe(Effect.scoped, Effect.provide(layer)));

it.live("the snapshot carries the commands and skills; a workspace probe neither changes nor publishes it", () => Effect.gen(function* () {
  (globalThis as unknown as { rubatoDriverTestFresh: boolean[] }).rubatoDriverTestFresh = [];
  const { instance, folder } = yield* instanceFor();
  const machine = yield* instance.snapshot.getSnapshot;
  const workspace = yield* instance.snapshotForCwd!(folder);
  assert.deepStrictEqual(workspace.slashCommands.map((command) => command.name), ["compact", "audit"]);
  assert.strictEqual(workspace.skills[0]!.name, "ship-it");
  // T3's registry merges workspace lists itself; one carried here would wipe other folders'.
  assert.strictEqual(workspace.workspaceSnapshots, undefined);
  assert.strictEqual(yield* instance.snapshot.getSnapshot, machine);
  // Publishing would make every client reload its config and redraw.
  const published = yield* Stream.runHead(instance.snapshot.streamChanges).pipe(Effect.timeoutOption("100 millis"));
  assert.isTrue(Option.isNone(published));
  // A workspace probe may reuse the catalogue; an explicit refresh asks again.
  yield* instance.refreshModels!();
  const fresh = (globalThis as unknown as { rubatoDriverTestFresh: boolean[] }).rubatoDriverTestFresh;
  assert.deepStrictEqual(fresh.slice(-2), [false, true]);
}).pipe(Effect.scoped, Effect.provide(layer)));

it.live("a slow initial catalogue does not block create() and publishes ready once it resolves", () => Effect.gen(function* () {
  const folder = mkdtempSync(join(tmpdir(), "rubato-driver-slow-"));
  const bridgeModule = join(folder, "bridge.mjs");
  writeFileSync(bridgeModule, `
const model = { provider: "stub", id: "slow-model", name: "Slow Stub", reasoning: false, contextWindow: 100000 };
export function createBridge() {
  return {
    claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(), resumedSessions: new Set(),
    async catalogue() {
      await new Promise((resolve) => setTimeout(resolve, 650));
      return { models: [model], model, slashCommands: [], skills: [] };
    },
    async close() {},
    async openRpc() { throw new Error("unused"); },
  };
}
`);
  const started = yield* Clock.currentTimeMillis;
  const instance = yield* RubatoPiDriver.create({
    instanceId: ProviderInstanceId.make("rubato-slow-test"),
    enabled: true,
    environment: [],
    displayName: "Rubato",
    config: { bridgeModule, descriptorPath: join(folder, "descriptor.json"), catalogueCwd: folder },
  });
  const elapsed = (yield* Clock.currentTimeMillis) - started;
  // Fast-path caps create() at ~400ms instead of blocking for the full 650ms cold probe.
  assert.isBelow(elapsed, 600);
  assert.isTrue(yield* instance.snapshot.isAwaitingFirstCheck!);
  const published = Option.flatten(
    yield* Stream.runHead(instance.snapshot.streamChanges).pipe(Effect.timeoutOption("2 seconds")),
  );
  if (Option.isNone(published)) {
    assert.fail("expected ready snapshot to be published after slow initial catalogue");
  }
  assert.strictEqual(published.value.status, "ready");
  assert.deepStrictEqual(published.value.models.map((m) => m.slug), ["stub/slow-model"]);
  assert.isFalse(yield* instance.snapshot.isAwaitingFirstCheck!);
}).pipe(Effect.scoped, Effect.provide(layer)));

it.live("rubatoBridgeFor resolves through ProviderInstanceRegistry wrapping, survives rebuild, and cleans up on removal", () => Effect.gen(function* () {
  const folder = mkdtempSync(join(tmpdir(), "rubato-driver-registry-"));
  const bridgeModule = join(folder, "bridge.mjs");
  writeFileSync(bridgeModule, BRIDGE);
  const id = ProviderInstanceId.make("rubato-registry-test");
  const configFor = (overrides: { displayName?: string; descriptorPath?: string } = {}): ProviderInstanceConfigMap => ({
    [id]: {
      driver: ProviderDriverKind.make("rubato-pi"),
      enabled: true,
      displayName: overrides.displayName ?? "Rubato",
      environment: [],
      config: {
        bridgeModule,
        descriptorPath: overrides.descriptorPath ?? join(folder, "descriptor-1.json"),
        catalogueCwd: folder,
      },
    },
  });
  const { registry, mutator } = yield* makeProviderInstanceRegistry({
    drivers: [RubatoPiDriver],
    configMap: configFor(),
  });
  const initial = (yield* registry.listInstances).find((item) => item.instanceId === id);
  assert.isDefined(initial);
  const firstBridge = rubatoBridgeFor(initial!);
  assert.isDefined(firstBridge);
  // Non-Rubato driver with the same instanceId must never resolve this bridge.
  assert.isUndefined(rubatoBridgeFor({ ...initial!, driverKind: ProviderDriverKind.make("pi") }));

  // Presentation-only reconcile keeps the same bridge live.
  yield* mutator.reconcile(configFor({ displayName: "Rubato Renamed" }));
  const renamed = (yield* registry.listInstances).find((item) => item.instanceId === id);
  assert.strictEqual(rubatoBridgeFor(renamed!), firstBridge);

  // Runtime config change rebuilds the instance; old finalizer must not clear the new bridge.
  yield* mutator.reconcile(configFor({ descriptorPath: join(folder, "descriptor-2.json") }));
  const rebuilt = (yield* registry.listInstances).find((item) => item.instanceId === id);
  const secondBridge = rubatoBridgeFor(rebuilt!);
  assert.isDefined(secondBridge);
  assert.notStrictEqual(secondBridge, firstBridge);

  // Removing the instance closes its scope and clears the bridge entry.
  yield* mutator.reconcile({});
  assert.isUndefined(rubatoBridgeFor(rebuilt!));
}).pipe(
  Effect.scoped,
  Effect.provide(Layer.mergeAll(layer, Layer.mock(SecretResolver.SecretResolver)({}))),
));

it.effect("forwards the text generation operation name to bridge.generateText", () => Effect.gen(function* () {
  const folder = mkdtempSync(join(tmpdir(), "rubato-driver-textgen-"));
  const bridgeModule = join(folder, "bridge.mjs");
  writeFileSync(bridgeModule, `
const model = { provider: "stub", id: "model", name: "Stub", reasoning: true, contextWindow: 100000 };
export function createBridge() {
  const calls = (globalThis.rubatoDriverTextGenCalls = []);
  return {
    claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(), resumedSessions: new Set(),
    async catalogue() { return { models: [model], model, slashCommands: [], skills: [] }; },
    async generateText(input) {
      calls.push(input);
      return JSON.stringify({ title: "ACP 자동 리네임", needsRefinement: false });
    },
    async close() {},
  };
}
`);
  const instance = yield* RubatoPiDriver.create({
    instanceId: ProviderInstanceId.make("rubato-textgen-test"),
    displayName: "Rubato",
    enabled: true,
    environment: [],
    config: { bridgeModule, descriptorPath: join(folder, "descriptor.json"), catalogueCwd: folder },
  });
  const result = yield* instance.textGeneration.generateThreadTitle({
    cwd: folder,
    message: "acp로 열린 세션은 자동 리네임이 안돌아감",
    modelSelection: {
      instanceId: ProviderInstanceId.make("rubato-textgen-test"),
      model: "b-ai/deepseek-v4.1-flash",
    },
  });
  assert.strictEqual(result.title, "ACP 자동 리네임");
  const calls = (globalThis as unknown as { rubatoDriverTextGenCalls: Array<{ model: string; operation?: string }> })
    .rubatoDriverTextGenCalls;
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0]?.model, "b-ai/deepseek-v4.1-flash");
  assert.strictEqual(calls[0]?.operation, "generateThreadTitle");
}).pipe(Effect.scoped, Effect.provide(layer)));

it.effect("recovers even when the engine fails all six startup attempts", () => Effect.gen(function* () {
  const folder = mkdtempSync(join(tmpdir(), "rubato-driver-recover-"));
  const bridgeModule = join(folder, "bridge.mjs");
  writeFileSync(bridgeModule, `
const model = { provider: "stub", id: "recovered-model", name: "Recovered", reasoning: true, contextWindow: 100000 };
export function createBridge() {
  let attempts = 0;
  return {
    claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(), resumedSessions: new Set(),
    async catalogue() {
      attempts += 1;
      if (attempts <= 6) throw new Error("The Rubato app's engine did not come up");
      return { models: [model], model, slashCommands: [], skills: [] };
    },
    async close() {},
  };
}
`);
  const instance = yield* RubatoPiDriver.create({
    instanceId: ProviderInstanceId.make("rubato-recover-test"),
    displayName: "Rubato",
    enabled: true,
    environment: [],
    config: { bridgeModule, descriptorPath: join(folder, "descriptor.json"), catalogueCwd: folder },
  });
  yield* TestClock.adjust("31 seconds");
  assert.strictEqual((yield* instance.snapshot.getSnapshot).status, "error");
  yield* TestClock.adjust("30 seconds");
  const snapshot = yield* instance.snapshot.getSnapshot;
  assert.strictEqual(snapshot.status, "ready");
  assert.strictEqual(snapshot.models.some((m) => m.slug === "stub/recovered-model"), true);
}).pipe(Effect.scoped, Effect.provide(layer)));

it.effect("maps customModel onto ServerProviderModel.isCustom", () => Effect.gen(function* () {
  const folder = mkdtempSync(join(tmpdir(), "rubato-driver-custom-"));
  const bridgeModule = join(folder, "bridge.mjs");
  writeFileSync(bridgeModule, `
const builtin = { provider: "opengateway", id: "deepseek/deepseek-v4.1-flash-eco", name: "v4.1 Flash Eco", reasoning: true, contextWindow: 1000000 };
const custom = { provider: "opengateway", id: "deepseek/deepseek-v4.1-flash-custom", name: "Custom Flash", customModel: true, reasoning: true, contextWindow: 1000000 };
export function createBridge() {
  return {
    claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(), resumedSessions: new Set(),
    async catalogue() { return { models: [builtin, custom], model: builtin, slashCommands: [], skills: [] }; },
    async close() {},
  };
}
`);
  const instance = yield* RubatoPiDriver.create({
    instanceId: ProviderInstanceId.make("rubato-custom-test"),
    displayName: "Rubato",
    enabled: true,
    environment: [],
    config: { bridgeModule, descriptorPath: join(folder, "descriptor.json"), catalogueCwd: folder },
  });
  const snapshot = yield* instance.snapshot.getSnapshot;
  const builtinRow = snapshot.models.find((m) => m.slug === "opengateway/deepseek/deepseek-v4.1-flash-eco");
  const customRow = snapshot.models.find((m) => m.slug === "opengateway/deepseek/deepseek-v4.1-flash-custom");
  assert.strictEqual(builtinRow?.isCustom, false);
  assert.strictEqual(customRow?.isCustom, true);
}).pipe(Effect.scoped, Effect.provide(layer)));
