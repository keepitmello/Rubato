import {
  ProviderDriverKind, ServerProvider, TextGenerationError,
} from "@t3tools/contracts";
import type { OrchestrationV2ProviderCapabilities } from "@t3tools/contracts";
import { videoMimeType } from "@t3tools/shared/video";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
// Imported sessions may use either path syntax, independently of the server OS.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodePath from "node:path";
import { pathToFileURL } from "node:url";
import {
  PI_CAPABILITIES, PiRpcError, makePiAdapter, type PiRpcConnection, type PiRpcRecord,
} from "@t3tools/provider-pi/server";
import { PiSettings } from "@t3tools/provider-pi/settings";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import {
  defaultProviderContinuationIdentity, type ProviderDriver, type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "../Errors.ts";
import * as ServerConfig from "../../config.ts";
import { RUBATO_ENGINE_RUN_PREFIX } from "../RubatoThreadImporter.ts";
import { resolveAgyIdleTimeoutMs } from "../RubatoAgyIdle.ts";

/** Unix, Windows drive-letter, and UNC paths. Host platform must not gate this. */
export const isAbsoluteLocalPath = (value: string): boolean =>
  NodePath.posix.isAbsolute(value) || NodePath.win32.isAbsolute(value);

const kind = ProviderDriverKind.make("rubato-pi");
export const RubatoPiConfig = Schema.Struct({
  bridgeModule: Schema.String,
  descriptorPath: Schema.String,
  catalogueCwd: Schema.String,
  agyBinaryPath: Schema.optionalKey(Schema.String),
});
export type RubatoPiConfig = typeof RubatoPiConfig.Type;
export interface PiSummary {
  readonly sessionId: string;
  readonly serverId: string;
  readonly cwd: string;
  readonly title: string;
  readonly createdAt: number;
  readonly status: string;
  readonly runtimeId: string | null;
  /** The session a side chat was opened from; absent for every other session. */
  readonly sideChatOf?: string;
  /** Segno's own conversation (the engine's session list marks it). */
  readonly companion?: boolean;
  readonly companionId?: string;
  /** The persisted opening handoff came from a companion, not the companion's own chat. */
  readonly companionLead?: boolean;
  /** Messages the session holds; absent from an engine that does not count them. */
  readonly messageCount?: number;
  /** The Antigravity route the engine runs the session on (`agy/main/gemini-4-neon`) and its effort. */
  readonly agyModel?: string;
  readonly agyThinking?: string;
}
/** The prompt a session runs on instead of Rubato's own; never its text. */
export interface PiSessionPromptSummary {
  readonly label?: string;
  readonly source?: string;
  readonly createdAt?: string;
}
/** A message another conversation sent into a Pi session (bridge events.mjs sessionMessageFrom). */
export interface PiSessionMessage {
  readonly id: string;
  readonly role: "user";
  readonly text: string;
  readonly createdAt: string;
  readonly context: unknown;
  /** `steer` when another conversation steered into a running turn live. */
  readonly inputIntent?: "turn_start" | "steer" | "queued_turn";
  /** A backfilled message's run: the run of the message it followed (bridge backfill.mjs). */
  readonly runId?: string | null;
  /** Segno's words (bridge said-echo.mjs reply or say): written in a run of their own, or the person's turn. */
  readonly ownRun?: boolean;
}
/** What another conversation asked the app to do with a session's thread (engine thread-requests.mjs). */
export type PiThreadRequest = {
  readonly id: string;
  readonly sessionId: string;
  readonly action: "archive" | "delete" | "rename";
  readonly title?: string;
} | {
  readonly id: string;
  readonly sessionId: string;
  readonly action: "notify";
  readonly threadId: string;
  readonly runId: string;
  readonly text: string;
  readonly outcome: string;
  readonly summary?: string;
} | {
  readonly id: string;
  readonly sessionId: string;
  readonly action: "cancel-notice";
  readonly targetId: string;
  readonly threadId: string;
  readonly runId: string;
} | {
  readonly id: string;
  readonly sessionId: string;
  readonly threadId?: string;
  readonly action: "send";
  readonly mode?: "steer" | "queue";
  /** When true, only enqueue if the thread currently has an active run; otherwise decline so Pi handles delivery. */
  readonly requireActiveRun?: boolean;
  readonly data?: {
    readonly v?: number;
    readonly messageId?: string;
    readonly kind?: "message" | "create" | "notice" | "wake";
    readonly text: string;
    readonly from?: {
      readonly sessionId?: string;
      readonly title?: string | null;
      readonly cwd?: string | null;
      readonly companion?: boolean;
      readonly companionId?: string;
    } | null;
  };
  readonly text?: string;
  readonly delivery?: "auto" | "steer" | "followUp";
  readonly messageId?: string;
  readonly kind?: "message" | "create" | "notice" | "wake";
  readonly from?: {
    readonly sessionId?: string;
    readonly title?: string | null;
    readonly cwd?: string | null;
    readonly companion?: boolean;
  } | null;
} | {
  readonly id: string;
  readonly sessionId: string;
  readonly threadId?: string;
  readonly action: "stop";
};
/** A rewind that lands after a finished tool step: its row's call id, its turn, and when it finished. */
export interface RubatoRevertStep {
  readonly turnId: string;
  readonly toolCallId: string;
  readonly after: string;
}
export type PiImportedMessage =
  | {readonly id: string; readonly role: "user" | "assistant"; readonly text: string; readonly createdAt: string; readonly context?: undefined}
  | PiSessionMessage;
/** One Pi RPC stream served by the Rubato engine (bridge rpc-connection.mjs). */
export interface PiRpcBridgeConnection {
  request(record: PiRpcRecord): Promise<unknown>;
  send(record: PiRpcRecord): void;
  close(error?: unknown): Promise<void>;
}
export interface PiBridge {
  describeVideoAttachment?(attachment: {name: string; mimeType: string}, path: string): Promise<string | undefined>;
  /** A step rewind: lands the session after the batch of `toolCallId`; that batch's call ids. */
  rewindToStep(input: {threadId: string; sessionId: string; toolCallId: string}): Promise<{batch: ReadonlyArray<string>}>;
  /**
   * The companion room's rewind: the session goes back to just before one of the person's messages
   * in a companion thread, found by its id or its words and time; fails when the engine cannot find it.
   */
  rewindBeforeMessage(input: {threadId: string; sessionId: string; messageId: string; text: string; createdAt: string; failed?: boolean}): Promise<{entryId: string | null}>;
  /**
   * The companion room's model picker: the companion's session takes `model` (provider/modelId)
   * now, so its own runs use it too; fails for any other conversation.
   */
  setCompanionModel(input: {threadId: string; sessionId: string; model: string; instanceId?: string; freshContext?: boolean}): Promise<{model?: string; provider?: string; id?: string}>;
  /** The call ids made together with `toolCallId`; fails when the engine no longer holds that step. */
  stepBatch(input: {threadId: string; sessionId: string; toolCallId: string}): Promise<ReadonlyArray<string>>;
  /** The message a step rewind's continue sends; the engine connection runs on without it. */
  readonly stepContinueText: string;
  /** The continue route sends `stepContinueText` next for this thread: only that one becomes Pi's continue. */
  markStepContinue(threadId: string): void;
  /** T3's thread.fork: a new engine session cut before `beforeEntryId`; its id. */
  forkForThread(input: {source: string; beforeEntryId: string | null}): Promise<string>;
  /** The session a thread already runs in (RubatoPiSessions.ts binds it at startup). */
  /** Puts a session's own name on its thread (RubatoPiSessions.ts binds it at startup). */
  sessionTitle?: (threadId: string, title: string) => Promise<void>;
  /** Archives, deletes or renames the thread showing a session; false when none does (RubatoPiSessions.ts binds it). */
  sessionThread?: (sessionId: string, request: PiThreadRequest) => Promise<boolean>;
  /** Applies what other conversations asked the app to do with threads, through `sessionThread` (bridge.mjs). */
  applyThreadRequests?(): Promise<void>;
  /** Sessions a V2 thread reattached to from before V2; their history is native. */
  readonly resumedSessions?: Set<string>;
  /** Sessions a thread of this server shows; the inventory leaves them to that thread. */
  readonly claimed: Set<string>;
  roomThread?: (sessionId: string) => Promise<string | null>;
  boundSession?: (threadId: string) => Promise<{readonly sessionId: string; readonly serverId: string | null} | null>;
  isPeerDelegation?: (threadId: string) => Promise<boolean>;
  openRpc(options: {threadId: string; cwd: string; onRecord: (record: PiRpcRecord) => void;
    onClosed: (error: unknown) => void}): Promise<PiRpcBridgeConnection>;
  projectedMessages: (threadId: string) => Promise<ReadonlyArray<{id: string; text: string; streaming: boolean}>>;
  /** Writes a message another conversation sent into the thread's session (RubatoPiSessions.ts binds it); answers the run it is in. */
  appendSessionMessage: (threadId: string, message: PiSessionMessage) => Promise<string | null>;
  /** The message that shows a run the engine started as a turn of its thread; it never reaches Pi (bridge rpc-connection.mjs). */
  readonly engineRunText: string;
  /** The inventory sends `engineRunText` next for this thread: only that one shows the engine's run. */
  markEngineRun(threadId: string): void;
  /** The open stream T3 holds on a thread, if any. */
  rpcFor(threadId: string): unknown;
  /** Whether T3 keeps the thread's stream however long it idles (Segno's conversation). */
  keepsStream?(threadId: string): boolean;
  /** Whether the thread's live stream runs on an engine-hosted Antigravity ACP route. */
  isAgyStream?(threadId: string): boolean;
  /** Whether the thread's live Pi runtime has pending background work that will wake it or holds a live watch. */
  hasPendingWork?(threadId: string): Promise<boolean>;
  /** Whether `sessionId` is a companion's conversation. */
  companionSession?(sessionId: string): Promise<boolean>;
  companionIdOf?(sessionId: string): string | null;
  companionLaunches?(): Promise<readonly string[]>;
  threadPlacements?(): import("@t3tools/shared/rubatoCompanionWorkThreads").CompanionThreadPlacements;
  roomCallWindows?(companionId: string): readonly { from: string; to: string }[];
  /** Unloads an idle, unattached engine session (e.g. when a thread is archived or deleted). */
  unloadSession?(sessionId: string, options?: {readonly clearTerminal?: boolean}): Promise<void>;
  /** A typed `/rewind N`: refuses when the thread has fewer than N turns before the running one. */
  checkRewind?: (threadId: string, turns: number) => Promise<void>;
  /** A typed `/rewind N`: once its turn settled, T3 reverts it and the N turns before it (RubatoPiSessions.ts). */
  rewindConversation?: (threadId: string, request: {readonly turns: number}) => Promise<void>;
  /**
   * Runs T3 shows as going that began before the session last moved (`quietSince`, epoch ms) while the
   * engine has it at rest: T3 lost their end. Counts them; with `write`, closes them (RubatoPiSessions.ts).
   */
  settleLostRuns?: (threadId: string, quietSince: number, options: {readonly write: boolean}) => Promise<number>;
  /** When the thread had no stream, from T3's provider-session events ([{ from, to }] ms); bound by RubatoPiSessions.ts. */
  streamGaps?: (threadId: string) => Promise<ReadonlyArray<{ from: number; to: number }>>;
  projectedThread: (threadId: string) => Promise<{
    messages: ReadonlyArray<{id: string; role: string; text: string; turnId: string | null; createdAt: string}>;
    checkpoints: ReadonlyArray<{turnId: string; checkpointTurnCount: number}>;
    activities?: ReadonlyArray<{kind: string; turnId: string | null; createdAt: string}>;
  } | null>;
  inventory(): Promise<ReadonlyArray<PiSummary>>;
  cursor(id: string): {kind: string; serverId: string; sessionId: string};
  transcript(id: string): Promise<{messages: ReadonlyArray<unknown>}>;
  /** The model a running session runs on now ("provider/model-id"), or null. */
  runningModel(sessionId: string): Promise<string | null>;
  /** The thread selection of a session on an engine-hosted Antigravity route, or null (bridge engine-route.mjs). */
  engineModelSelection?(entry: PiSummary): { model: string; options: ReadonlyArray<{ id: string; value: string }> } | null;
  /** A new session from `id`'s completed history, named `title` (pi-server Management fork). */
  forkSession(id: string, title: string, options?: {side?: boolean; at?: string}): Promise<PiSummary | undefined>;
  /** Deletes a side chat's session (pi-server Management discard); refuses any other. */
  discardSession(id: string): Promise<void>;
  /** Every side chat session, which `inventory()` leaves out. */
  sideChats(): Promise<ReadonlyArray<PiSummary>>;
  /** The thread's session opens with this prompt as its whole system prompt; refused once it started. */
  prepareSessionPrompt(threadId: string, choice: {id: string} | {text: string; label?: string}): Promise<PiSessionPromptSummary>;
  /** What the session runs on instead of Rubato's prompt, or null. */
  sessionPrompt(sessionId: string): Promise<PiSessionPromptSummary | null>;
  /** Stops or messages a running Rubato child agent. */
  controlAgent?(threadId: string, taskId: string, action: string, message?: string): Promise<unknown>;
  /** Stateless one-shot text generation (titles, commit messages, PRs, branch names). */
  generateText?(input: {
    readonly model: string;
    readonly prompt: string;
    readonly systemPrompt?: string;
    readonly reasoning?: string;
    readonly operation?: string;
    readonly timeoutMs?: number;
  }): Promise<string>;
  /**
   * `threadId` is the T3 thread the history goes to; a session message's id names it. `companion`:
   * the session is Segno's, whose thread is a chat log of the person's messages and reply/say (bridge said-echo.mjs).
   */
  importedMessages(id: string, messages: ReadonlyArray<unknown>, threadId: string, options?: {companion?: boolean}): ReadonlyArray<PiImportedMessage>;
  /** `fresh` drops every cached catalogue first: an explicit refresh must see a key added a moment ago. */
  catalogue(cwd: string, options?: {fresh?: boolean}): Promise<{models: ReadonlyArray<{provider:string; id:string; name:string; customModel?:boolean; reasoning?:boolean; capabilities?:{optionDescriptors?:ReadonlyArray<unknown>}|null}>; model:{provider:string;id:string}|null; slashCommands?: ReadonlyArray<{name:string; description?:string; input?:{hint:string}}>; skills?: ReadonlyArray<{name:string; description?:string; path:string; scope?:string; enabled:boolean; displayName?:string; shortDescription?:string}>}>;
  startSession(input: unknown): Promise<unknown>;
  sendTurn(input: unknown): Promise<unknown>;
  compact(threadId: string, customInstructions?: string): Promise<void>;
  interruptTurn(threadId: string): Promise<void>;
  respondToRequest(threadId: string, requestId: string, decision: string): Promise<void>;
  respondToUserInput(threadId: string, requestId: string, answers: unknown): Promise<void>;
  stopSession(threadId: string): Promise<void>;
  listSessions(): ReadonlyArray<unknown>;
  hasSession(threadId: string): boolean;
  ownsSession(sessionId: string): boolean;
  readThread(threadId: string): Promise<{threadId: string; turns: ReadonlyArray<{id:string;items:ReadonlyArray<unknown>}>}>;
  /** `step` lands inside a turn, after a finished tool step (bridge stepRewindPlan). */
  rollbackThread(threadId: string, numTurns: number, step?: RubatoRevertStep): Promise<{threadId: string; turns: ReadonlyArray<{id:string;items:ReadonlyArray<unknown>}>}>;
  /** Runs again from a step rewind's tool results with no new message. */
  continueThread(threadId: string): Promise<void>;
  close(): Promise<void>;
}
/** 카탈로그 조회 결과. 기계 스냅샷 조립과 워크스페이스 조회가 같은 모양을 쓴다. */
export type PiCatalogue = Awaited<ReturnType<PiBridge["catalogue"]>>;
/** The bridge module to load: the packaged app's (RUBATO_BRIDGE_MODULE) when it set one, else the configured path. */
export const resolveBridgeModule = (configured: string, env: NodeJS.ProcessEnv = process.env): string => {
  const packaged = env.RUBATO_BRIDGE_MODULE?.trim();
  return packaged ? packaged : configured;
};
// ProviderInstanceRegistry wraps instances in presentation proxies, so key by public identity
// (driverKind + instanceId) and tie cleanup to the driver's own scope finalizer instead of object identity.
const bridges = new Map<string, PiBridge>();
export const rubatoBridgeFor = (instance: ProviderInstance): PiBridge | undefined =>
  instance.driverKind === kind ? bridges.get(instance.instanceId) : undefined;
const detail = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
const decodeSnapshot = Schema.decodeUnknownSync(ServerProvider);

/**
 * What Rubato can do on T3's V2 orchestrator. It starts from upstream Pi's set (same
 * RPC, same event mapping) and takes away what the shared engine does not offer:
 * T3's permission hook and MCP bridge are Pi extensions T3 injects into a process it
 * spawns, and Rubato sessions run in the engine with Rubato's own tool policy. Rollback
 * and fork stay on: the engine rewinds in place (bridge rpc-connection.mjs) and forks
 * through its Management service (bridge forkForThread).
 */
export const RUBATO_CAPABILITIES_V2: OrchestrationV2ProviderCapabilities = {
  ...PI_CAPABILITIES,
  sessions: { ...PI_CAPABILITIES.sessions, supportsRuntimeModeSwitchInSession: true },
  // A stopped run resumes on the engine's continue (resumeRecord below), so T3 offers Resume.
  turns: { ...PI_CAPABILITIES.turns, supportsNativeResume: true },
  tools: { ...PI_CAPABILITIES.tools, supportsMcpTools: false },
  approvals: { ...PI_CAPABILITIES.approvals, supportsCommandApproval: false, supportsFileChangeApproval: false },
  planning: { ...PI_CAPABILITIES.planning, emitsPlanUpdated: true, emitsTodoList: true },
  subagents: { ...PI_CAPABILITIES.subagents, exposesSubagentThreadIds: true, canCloseSubagents: true },
};
const piSettings = Schema.decodeSync(PiSettings);
/**
 * The engine session a Rubato native thread id names (bridge rpc-connection.mjs engineSessionId).
 * The id is the session id; v0.1.70 and v0.1.71 stored it joined to the thread's cwd, and threads
 * that ran then still carry `<cwd>/<id>`. Session ids hold no path separator.
 */
export const rubatoSessionId = (nativeId: string): string => nativeId.split(/[\\/]/).at(-1) || nativeId;
/** Turn items the V1 importer wrote (LegacyV1ThreadImporter IMPORT_EVENT_PREFIX). */
const LEGACY_ITEM = "migration:v1:";
/** A message another conversation sent into the session (bridge events.mjs sessionMessageId): Pi holds it already. */
const SESSION_MESSAGE_ITEM = "rubato-session:";
/**
 * Whether T3's history handoff is already in the model's context. A thread from before V2
 * that reattached to its Rubato session (rpc-connection.mjs), or one written from a session's
 * stored history (a whole-thread fork, the inventory), still gets T3's import handoff,
 * which would replay that history into the same conversation a second time.
 * Anything else (a provider switch, a fork delta, a mix) goes inline as for any provider.
 */
const alreadyNative = (bridge: PiBridge, input: {readonly providerThread: {readonly nativeThreadRef: {readonly nativeId: string | null} | null};
  readonly messages: ReadonlyArray<{readonly itemId: string}>}) => {
  const nativeId = input.providerThread.nativeThreadRef?.nativeId;
  if (nativeId == null || input.messages.length === 0) return false;
  const sessionId = rubatoSessionId(nativeId);
  // History written from this very session (RubatoPiSessions importPiSessionThread).
  const own = `rubato-pi-import:${sessionId}:`;
  if (input.messages.every((message) => String(message.itemId).startsWith(own) || String(message.itemId).startsWith(SESSION_MESSAGE_ITEM)))
    return true;
  return bridge.resumedSessions?.has(sessionId) === true
    && input.messages.every((message) => String(message.itemId).startsWith(LEGACY_ITEM));
};

/** A PiRpcConnection (provider-pi rpc.ts) over the bridge's engine attachment. */
const openRubatoConnection = Effect.fn("RubatoPiDriver.openRubatoConnection")(function* (bridge: PiBridge, input: {readonly threadId: string; readonly cwd: string}) {
  const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
  const exited = yield* Deferred.make<number, PiRpcError>();
  const ended = (error: unknown) => {
    const failure = new PiRpcError({ operation: "transport",
      detail: error === undefined ? "Rubato attachment closed" : detail(error), cause: error });
    Queue.failCauseUnsafe(events, Cause.fail(failure));
    Deferred.doneUnsafe(exited, error === undefined ? Effect.succeed(0) : Effect.fail(failure));
  };
  const connection = yield* Effect.tryPromise({
    try: () => bridge.openRpc({ threadId: input.threadId, cwd: input.cwd,
      onRecord: (record) => { Queue.offerUnsafe(events, record); }, onClosed: ended }),
    catch: (cause) => new PiRpcError({ operation: "attach", detail: detail(cause), cause }),
  });
  yield* Effect.addFinalizer(() => Effect.promise(() => connection.close()));
  const result: PiRpcConnection = {
    send: (record) => Effect.sync(() => connection.send(record)),
    request: (record) => Effect.tryPromise({
      try: () => connection.request(record),
      catch: (cause) => new PiRpcError({ operation: String(record["type"] ?? "request"), detail: detail(cause), cause }),
    }),
    events,
    exited: Deferred.await(exited),
    // Stop-with-restart: drop this attachment; the engine keeps the session.
    terminate: Effect.promise(() => connection.close()),
  };
  return result;
});

export const RubatoPiDriver: ProviderDriver<RubatoPiConfig, any> = {
  driverKind: kind,
  // The one instance is the configured `rubato` (write-gui-settings.mjs); an unconfigured
  // default would only fail on its empty paths.
  metadata: { displayName: "Rubato", supportsMultipleInstances: true, hasDefaultInstance: false },
  configSchema: RubatoPiConfig,
  defaultConfig: () => ({ bridgeModule: "", descriptorPath: "", catalogueCwd: "" }),
  create: Effect.fn("RubatoPiDriver.create")(function* ({ instanceId, displayName, accentColor, environment, enabled, config }) {
    const fail = (cause: unknown) => new ProviderDriverError({ driver: kind, instanceId, detail: detail(cause), cause });
    if (environment.length !== 0) return yield* fail(new Error("Configure credentials in the external Rubato profile, not T3's child-process environment"));
    // A packaged app names its bundled bridge (rubato-pi runtime-paths.mjs RUBATO_BRIDGE_MODULE): the
    // saved path may still be a checkout's from before the person installed the app.
    config = { ...config, bridgeModule: resolveBridgeModule(config.bridgeModule) };
    if (!isAbsoluteLocalPath(config.bridgeModule) && !config.bridgeModule.startsWith("file:///"))
      return yield* fail(new Error("bridgeModule must be an absolute local module path"));
    if (!isAbsoluteLocalPath(config.descriptorPath) || !isAbsoluteLocalPath(config.catalogueCwd))
      return yield* fail(new Error("descriptorPath and catalogueCwd must be absolute paths"));
    // Optional: the registry's requirements stay what upstream declares; without it nothing is saved.
    const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const updates = yield* PubSub.unbounded<ServerProvider>();
    yield* Effect.addFinalizer(() => PubSub.shutdown(updates));
    const bridge = yield* Effect.tryPromise({
      try: async () => {
        const moduleHref = config.bridgeModule.startsWith("file:") ? config.bridgeModule : pathToFileURL(config.bridgeModule).href;
        const module: unknown = await import(/* @vite-ignore */ moduleHref);
        if (!module || typeof module !== "object" || !("createBridge" in module) || typeof module.createBridge !== "function")
          throw new Error("bridgeModule must export createBridge");
        const factory = module.createBridge as (options: {descriptorPath:string; instanceId:string; sessionStateDir:string | null}) => PiBridge;
        // The Agents panel and Speed Index of each thread outlive a GUI restart there (bridge session-state).
        return factory({ descriptorPath: config.descriptorPath, instanceId,
          sessionStateDir: Option.isSome(serverConfig) ? NodePath.join(serverConfig.value.stateDir, "rubato-session-state") : null });
      }, catch: fail,
    });
    const request = <A>(method: string, action: () => Promise<A>) => Effect.tryPromise({
      try: action, catch: (cause) => fail(new Error(`${method}: ${detail(cause)}`)),
    });
    bridges.set(instanceId, bridge);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (bridges.get(instanceId) === bridge) bridges.delete(instanceId);
      }).pipe(
        Effect.andThen(
          request("dispose", () => bridge.close()).pipe(Effect.catch((error) => Effect.logWarning(error.message))),
        ),
      ),
    );
    const continuationIdentity = defaultProviderContinuationIdentity({driverKind:kind, instanceId});
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const orchestrationAdapter = yield* makePiAdapter({
      instanceId, settings: piSettings({ enabled }), environment: {}, continuationRequests,
      driverKind: kind, capabilities: RUBATO_CAPABILITIES_V2,
      openConnection: (input) => openRubatoConnection(bridge, { threadId: input.threadId, cwd: input.cwd }),
      describeFile: (attachment, path) => bridge.describeVideoAttachment && videoMimeType(attachment)
        ? Effect.promise(() => bridge.describeVideoAttachment!(attachment, path))
        : Effect.succeed(undefined),
      // The engine names sessions by id: get_state's sessionFile is that id, kept as the native id.
      nativeSessionId: rubatoSessionId,
      // No `pi` opens an engine session file and the engine does not load T3's Pi extension, so
      // prompt suggestions and background compaction stay off (pi-adapter-edits.mjs sessionCopies).
      sessionCopies: false,
      injectHistory: (input) => Effect.sync(() => alreadyNative(bridge, input)),
      // The picker's reasoning effort and Fast (bridge rpc-connection.mjs applySelection).
      selectionRecord: (selection) => (selection.options?.length ? { type: "rubato_selection", model: selection.model, options: selection.options } : null),
      // Restarting Rubato closes every connection: idle threads just stop, a cut-off reply says so.
      transportClosedMessage: "Rubato restarted or disconnected while writing this reply, so it was cut off. Send your message again to continue.",
      // The connection is the thread's own engine session: a registration that lost its native
      // ref answers with that session, never a replacement (handoff-recovery-edits.mjs).
      keepsNativeSession: true,
      // Segno's conversation keeps its stream however long it idles (bridge keepsStream).
      keepsLoadedWhileIdle: (threadId) => bridge.keepsStream?.(threadId) === true,
      // Ordinary AGY threads running through the unified Pi harness keep the AGY idle timeout
      // (default 30 minutes, RUBATO_AGY_IDLE_TIMEOUT_MS) instead of T3's 2-minute native default.
      idleTimeoutMs: (threadId) => (bridge.isAgyStream?.(threadId) === true ? resolveAgyIdleTimeoutMs() : undefined),
      // Keep the stream attached while Pi has pending background work (browser_agent, computer_use,
      // deep_research, gemini_task, detached eval, background bash/monitors, subagents, teams, goals).
      hasPendingBackgroundWork: (threadId) =>
        bridge.hasPendingWork === undefined
          ? Effect.succeed(false)
          : Effect.tryPromise(() => bridge.hasPendingWork!(threadId)).pipe(
              Effect.orElseSucceed(() => true),
            ),
      // T3's resume (a step rewind's continue, a stopped run resumed) is the engine's continue:
      // the bridge turns this marked prompt into it, so Pi gets no new message (rpc-connection.mjs).
      resumeRecord: (threadId) => {
        bridge.markStepContinue(threadId);
        return { type: "prompt", message: bridge.stepContinueText };
      },
      // The inventory's notice for a run the engine started on its own (RubatoPiInventory.ts
      // showEngineRun) only shows that run, so it must not select a model into it first.
      showsNativeRun: (message) =>
        message.creationSource === "server" && message.messageId.startsWith(RUBATO_ENGINE_RUN_PREFIX),
      forkSession: (input) => Effect.tryPromise({
        try: () => bridge.forkForThread({ source: input.sourceNativeId, beforeEntryId: input.beforeEntryId }),
        catch: (cause) => new PiRpcError({ operation: "fork", detail: detail(cause), cause }),
      }),
      ...(bridge.controlAgent === undefined
        ? {}
        : {
            stopSubagent: ({ threadId, taskId }) =>
              Effect.tryPromise({
                try: () => bridge.controlAgent!(threadId, taskId, "stop").then(() => undefined),
                catch: (cause) => new PiRpcError({ operation: "stopSubagent", detail: detail(cause), cause }),
              }),
          }),
    });
    let current = decodeSnapshot({instanceId, driver:kind, enabled, installed:false, version:null,
      status:enabled ? "warning" : "disabled", auth:{status:"unknown"},
      checkedAt:DateTime.formatIso(yield* DateTime.now), models:[], displayName:displayName ?? "Rubato",
      ...(accentColor ? {accentColor} : {}), continuation:{groupKey:continuationIdentity.continuationKey},
      showInteractionModeToggle:false, supportedRuntimeModes:["full-access"],
      reportsContextWindow:true, supportsConversationRollback:true, supportsTextGeneration:Boolean(bridge.generateText),
      requiresNewThreadForModelChange:false, setup:{canAuthenticate:false,canInstall:false},
      message:"Start the external Rubato server; T3 connects without owning its process.",
    });
    // 카탈로그 한 번 조회. 기계 스냅샷도 발행도 건드리지 않는다.
    const probeCatalogue = Effect.fn("RubatoPiDriver.probeCatalogue")(function* (cwd: string, fresh = false) {
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const result = enabled ? yield* request("catalogue", () => bridge.catalogue(cwd, {fresh})).pipe(Effect.result) : null;
      return {checkedAt, catalogue: result?._tag === "Success" ? result.success : null,
        failure: result?._tag === "Failure" ? result.failure : null};
    });
    const snapshotFrom = (probe: {readonly checkedAt: string; readonly catalogue: PiCatalogue | null;
      readonly failure: {readonly message: string} | null}) => decodeSnapshot({...current,
      checkedAt:probe.checkedAt, installed:probe.catalogue !== null,
      status:!enabled ? "disabled" : probe.catalogue ? "ready" : "error",
      message:probe.failure ? probe.failure.message : "Rubato profile policy; only Full access is supported. Existing extension questions still require a reply.",
      models:probe.catalogue?.models.map((model) => ({slug:`${model.provider}/${model.id}`, name:model.name,
        subProvider:model.provider, isCustom:model.customModel === true, capabilities:model.capabilities ?? null,
        isDefault:probe.catalogue?.model?.provider===model.provider && probe.catalogue?.model?.id===model.id })) ?? [],
      slashCommands:probe.catalogue?.slashCommands ?? [],
      skills:probe.catalogue?.skills ?? [],
    });
    // 기계 스냅샷을 새로 쓰고 알리는 자리는 여기 하나뿐이다. workspaceSnapshots 는
    // T3 registry 가 자기 목록으로 merge 하므로 드라이버가 싣지 않는다. 다시 받으라는
    // 요청이라 bridge 의 재사용 목록을 거치지 않는다.
    let initialRefreshSettled = false;
    const refreshFor = Effect.fn("RubatoPiDriver.refreshFor")(function* (cwd: string) {
      current = snapshotFrom(yield* probeCatalogue(cwd, true));
      initialRefreshSettled = true;
      yield* PubSub.publish(updates, current);
      return current;
    });
    // 워크스페이스 조회는 스냅샷을 돌려주기만 한다. 여기서 발행하면 모든 클라이언트가
    // config 를 새로 받아 화면 전체를 다시 그린다.
    const snapshotForCwd = Effect.fn("RubatoPiDriver.snapshotForCwd")(function* (cwd: string) {
      return snapshotFrom(yield* probeCatalogue(cwd));
    });
    const unsupported = (operation: string) =>
      Effect.fail(new TextGenerationError({operation, detail:"Use another T3 provider for background text generation"}));
    const textGeneration: ProviderInstance["textGeneration"] = bridge.generateText
      ? TextGenerationOperations.fromRunner(
          "rubato-pi",
          TextGenerationOperations.withoutInvestigation("Rubato", (genRequest) => {
            const reasoningOption = genRequest.modelSelection.options?.find(
              (option) => option.id === "reasoningEffort",
            );
            const reasoning =
              reasoningOption && typeof reasoningOption.value === "string"
                ? reasoningOption.value
                : undefined;
            return Effect.tryPromise({
              try: () =>
                bridge.generateText!({
                  model: genRequest.modelSelection.model,
                  prompt: genRequest.prompt,
                  operation: genRequest.operation,
                  ...(reasoning ? { reasoning } : {}),
                }),
              catch: (cause) =>
                new TextGenerationError({
                  operation: genRequest.operation,
                  detail: `Rubato text generation failed: ${detail(cause)}`,
                  cause,
                }),
            }).pipe(
              Effect.flatMap((raw) =>
                TextGenerationOperations.decodeJsonReply(genRequest, "Rubato", raw),
              ),
            );
          }),
        )
      : {
          generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
          generateCommitMessage: () => unsupported("generateCommitMessage"),
          generatePrContent: () => unsupported("generatePrContent"),
          generateBranchName: () => unsupported("generateBranchName"),
          generateThreadTitle: () => unsupported("generateThreadTitle"),
          generateReviewGuide: () => unsupported("generateReviewGuide"),
        };
    const instance: ProviderInstance = {
      instanceId,driverKind:kind,continuationIdentity,displayName,accentColor,enabled,orchestrationAdapter,
      snapshot:{resolveMaintenance:() => Effect.succeed({provider:kind,packageName:null,update:null}),
        getSnapshot:Effect.sync(() => current),refresh:refreshFor(config.catalogueCwd),
        streamChanges:Stream.fromPubSub(updates),applyUsageLimits:() => Effect.void,
        isAwaitingFirstCheck:Effect.sync(() => !initialRefreshSettled)},
      snapshotForCwd,
      refreshModels:() => refreshFor(config.catalogueCwd).pipe(Effect.asVoid),
      textGeneration,
    };
    // Fast-path: when the engine is already warm (or in tests), initial catalogue finishes in a few ms
    // and create() returns populated. On a cold packaged app boot where pi-server is starting in
    // parallel, cap the wait at 400ms so the T3 HTTP server opens immediately while refreshFor
    // finishes in the background and publishes the ready snapshot. If an update/cold boot makes
    // the first probe fail transiently, retry with bounded backoff so the provider never stays stuck
    // in `error` with an empty model list.
    const initialRefresh = yield* refreshFor(config.catalogueCwd).pipe(Effect.forkScoped);
    yield* Effect.gen(function* () {
      let snapshot = yield* Fiber.join(initialRefresh);
      if (!enabled) return snapshot;
      // Keep one scoped probe at a time even if the engine spends minutes
      // rebuilding its index. Scope closure interrupts the sleep or request.
      const backoff = [1_000, 2_000, 4_000, 8_000, 15_000];
      for (let attempt = 0; snapshot.status !== "ready"; attempt++) {
        const waitMs = backoff[attempt] ?? 30_000;
        yield* Effect.sleep(`${waitMs} millis`);
        if (current.status === "ready") return current;
        snapshot = yield* refreshFor(config.catalogueCwd);
      }
      return snapshot;
    }).pipe(Effect.forkScoped);
    yield* Fiber.await(initialRefresh).pipe(Effect.timeoutOption("400 millis"));
    return instance;
  }),
};
