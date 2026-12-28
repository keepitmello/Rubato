/**
 * Rubato sessions started elsewhere (the CLI, the scheduler, another window) show as threads,
 * on T3's V2 orchestrator. Every few seconds the engine's session list is compared with the
 * threads: a session no thread shows yet becomes one with its stored history. The project list
 * holds only the projects the person added, so an import never creates one: a session goes to
 * its folder's project, to the project its folder is inside or is a git worktree of, and
 * otherwise to the shared "No project" home, keeping its own working directory (sessionLocation).
 * Its first turn from T3 continues that same session. Which sessions count is the bridge's rule
 * (bridge.mjs inventory: live ones, and ones in existing folders; ordinary temp runs stay out).
 *
 * It never starts a model turn and never owns Pi workers or conversation files. A thread the
 * person deleted or archived is not brought back. An ordinary idle session with no messages gets no thread
 * until it has one: an empty session is nothing to read, and 96 of them sat in the list.
 *
 * A session the engine is running (a lead Segno opened, a scheduled run) is imported as active,
 * not settled, and its run shows as a turn of its thread like any other: thinking, tools and
 * steering included (user items 4c2a0df1, a8508a74). The same goes for a thread T3 let go idle
 * whose session the engine runs again, and for a thread the server archived only for being idle
 * (RubatoThreadAutoArchive.ts reopenAutoArchived). The inventory sends the thread the bridge's
 * `engineRunText`; T3 opens the thread's stream for it as for any turn, and the stream adopts the
 * engine's run instead of prompting (bridge rpc-connection.mjs ENGINE_RUN_TEXT). Segno's own
 * conversation is a chat log and is left out (companion-thread.mjs).
 *
 * A session the engine runs on an Antigravity route (a Neon lead Segno opened, a scheduled run)
 * stays on the Rubato provider, so its turns continue that session, and its thread carries the
 * route the engine runs as its model and the route's effort (bridge engine-route.mjs); the composer
 * names both. A thread imported before it carried them gets them once (engineThreadModelSelection).
 */
import { CommandId, MessageId, ModelSelection, OrchestrationMessageContext, ThreadId, type ProviderInstanceId } from "@t3tools/contracts";
// A sync read of one `.git` per folder level, in a pure helper the tests drive with a fake disk.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { readFileSync, statSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as path from "node:path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectService } from "../project/ProjectService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import { isAbsoluteLocalPath, rubatoBridgeFor, type PiBridge, type PiSummary } from "./Drivers/RubatoPiDriver.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { BUSY_RUN, importedPiThreadId, threadOfPiSession } from "./RubatoPiSessions.ts";
import { RUBATO_ENGINE_RUN_PREFIX, RubatoThreadImporter, type PiSessionThreadInput } from "./RubatoThreadImporter.ts";
import { reopenAutoArchived } from "../RubatoThreadAutoArchive.ts";
import { rubatoListRoles } from "../RubatoListRoles.ts";
import { registerRoom } from "../RubatoCompanionTimeline.ts";
import { tryBridge } from "../RubatoMemory.ts";

// The loop passes every five seconds. A fork wants its new session shown now: it cuts the
// wait short, or, asked during a pass that may have listed sessions before the fork existed,
// lets the next pass start without waiting.
let wake: Deferred.Deferred<void> | undefined;
let wakePending = false;
// Share the inventory pass with the phone's list instead of scanning sessions on every request.
let companionLeadSessions: readonly string[] | null = null;
export const rubatoCompanionLeadSessions = () => companionLeadSessions;
export const syncRubatoInventoryNow = Effect.suspend(() => {
  if (wake) return Effect.asVoid(Deferred.succeed(wake, undefined));
  wakePending = true;
  return Effect.void;
});
const nextPass = Effect.gen(function* () {
  if (wakePending) { wakePending = false; return; }
  const current = yield* Deferred.make<void>();
  wake = current;
  yield* Effect.race(Effect.sleep("5 seconds"), Deferred.await(current)).pipe(
    Effect.ensuring(Effect.sync(() => { if (wake === current) wake = undefined; })),
  );
});

/** Whether the engine is running a session now (its session list row's status). */
export const engineRunning = (entry: Pick<PiSummary, "status">) =>
  entry.status === "running" || entry.status === "starting" || entry.status === "waiting";

/** A stored session with no messages yet: the engine's list counts them (pi-server session-metadata.mjs). */
export const emptySession = (entry: Pick<PiSummary, "status" | "messageCount" | "companionLead" | "companion">) =>
  entry.messageCount === 0 && !entry.companion && !entry.companionLead && !engineRunning(entry);

/** A room must exist to repair its model, even before the first reply or the first catalog. */
export function importedThreadModel(entry: Pick<PiSummary, "companion">, model: string | null | undefined) {
  if (entry.companion && (!model?.trim() || model.startsWith("rubato-companion-acp-") || !model.includes("/"))) {
    return "default";
  }
  return model;
}

/**
 * How long a new session may still lack the mark of a lead a companion opened. The engine reads it
 * from the opening handoff (pi-server session-metadata.mjs), written just after the session file;
 * a pass that lists the session in between would take it for an ordinary one. Seen 0.26 s after a
 * Segno lead was created, it was given its folder's deleted project, settled as never to be shown,
 * and stayed invisible until the server restarted (a folder with no project would have got a new one).
 */
export const LEAD_MARK_GRACE_MS = 10_000;

/** A session too new to tell whether a companion opened it: the inventory decides on a later pass. */
export const leadMarkPending = (entry: Pick<PiSummary, "createdAt" | "companionLead" | "companion">, now: number) =>
  entry.companionLead !== true && entry.companion !== true && now - entry.createdAt < LEAD_MARK_GRACE_MS;

const ROUTE_EFFORT_OPTION = "thought_level";
type RouteSelection = { readonly model: string; readonly options: ReadonlyArray<{ readonly id: string; readonly value: string }> };

/**
 * The selection a thread of a routed session should carry, or null when it carries it already or
 * belongs to another provider instance now.
 */
export const engineThreadModelSelection = (
  instanceId: string,
  stored: { readonly instanceId: string; readonly model: string; readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }> } | null | undefined,
  route: RouteSelection,
): ModelSelection | null => {
  if (!stored || stored.instanceId !== instanceId) return null;
  const effort = (options: ReadonlyArray<{ readonly id: string; readonly value: unknown }> | undefined) =>
    options?.find((option) => option.id === ROUTE_EFFORT_OPTION)?.value;
  if (stored.model === route.model && effort(stored.options) === effort(route.options)) return null;
  return { instanceId: instanceId as ProviderInstanceId, model: route.model, ...(route.options.length ? { options: [...route.options] } : {}) };
};

/** What a folder's `.git` is: a repository's own directory, a pointer file (worktree, submodule), or nothing. */
export type GitEntry = { readonly kind: "dir" } | { readonly kind: "file"; readonly text: string } | null;

const readGitEntry = (dir: string): GitEntry => {
  const at = path.join(dir, ".git");
  try {
    if (statSync(at).isDirectory()) return { kind: "dir" };
    return { kind: "file", text: readFileSync(at, "utf8") };
  } catch {
    return null;
  }
};

const comparable = (value: string) => {
  const cleaned = path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
};
const inside = (root: string, target: string) => target === root || target.startsWith(`${root}${path.sep}`);

/**
 * The repository a folder is in, as its main checkout's root and the folder's place there: a git
 * worktree (an agent's checkout, T3's managed worktrees) counts as its main checkout. A pointer
 * file that is not a worktree's (a submodule's names `.git/modules`) makes its folder a repository
 * of its own. Null outside any repository.
 */
const repositoryOf = (cwd: string, gitEntryAt: (dir: string) => GitEntry) => {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const entry = gitEntryAt(dir);
    if (entry?.kind === "dir") return { root: dir, folder: path.resolve(cwd) };
    if (entry?.kind === "file") {
      const gitdir = /^gitdir:\s*(.+)$/m.exec(entry.text)?.[1]?.trim();
      const main = gitdir ? /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/.exec(path.resolve(dir, gitdir))?.[1] : undefined;
      return main ? { root: main, folder: path.join(main, path.relative(dir, cwd)) } : { root: dir, folder: path.resolve(cwd) };
    }
    if (path.dirname(dir) === dir) return null;
  }
};

/**
 * The registered project root a session folder that is not one itself belongs to: a project in
 * the same repository (its root or a folder of it) that holds the folder, the deepest first. A
 * folder only inside a project's folder is not enough: a project at the home folder would take
 * every companion home, scratch folder and unrelated repository under it.
 */
export const projectRootOfFolder = (
  cwd: string,
  roots: readonly string[],
  gitEntryAt: (dir: string) => GitEntry = readGitEntry,
): string | null => {
  const repository = repositoryOf(cwd, gitEntryAt);
  if (repository === null) return null;
  const repoRoot = comparable(repository.root);
  const folder = comparable(repository.folder);
  return roots
    .filter((root) => inside(repoRoot, comparable(root)) && inside(comparable(root), folder))
    .toSorted((a, b) => comparable(b).length - comparable(a).length)[0] ?? null;
};

/**
 * Where an imported session's thread goes. Sessions run in throwaway folders, worktrees and
 * companion homes; giving each its own project filled the person's list with folders they never
 * added. A project the person removed stays removed: an ordinary session in its folder gets no
 * thread (null), as before; a companion's lead still shows, under No project.
 */
export const sessionLocation = Effect.fn("RubatoPiInventory.sessionLocation")(function* (
  cwd: string,
  options: { readonly companionLead: boolean },
  projects: Pick<ProjectService["Service"], "getByWorkspaceRoot" | "listShells">,
  folders: Pick<ManagedProjectFolders["Service"], "ensureScratchProject">,
  gitEntryAt: (dir: string) => GitEntry = readGitEntry,
) {
  const own = yield* projects.getByWorkspaceRoot(cwd);
  if (Option.isSome(own)) return { projectId: own.value.id };
  if (!options.companionLead) {
    const removed = yield* projects.getByWorkspaceRoot(cwd, { includeDeleted: true });
    if (Option.isSome(removed)) return null;
  }
  const shells = yield* projects.listShells();
  const root = projectRootOfFolder(cwd, shells.map((shell) => shell.workspaceRoot), gitEntryAt);
  const holder = root === null ? undefined : shells.find((shell) => shell.workspaceRoot === root);
  if (holder) return { projectId: holder.id, worktreePath: cwd };
  const { projectId } = yield* folders.ensureScratchProject;
  return { projectId, worktreePath: cwd };
});

export const makeRubatoPiInventory = Effect.gen(function* () {
  // Optional services: the startup layer's requirements stay what upstream declares.
  const registry = yield* Effect.serviceOption(ProviderInstanceRegistry);
  const projects = yield* Effect.serviceOption(ProjectService);
  const folders = yield* Effect.serviceOption(ManagedProjectFolders);
  const importer = yield* Effect.serviceOption(RubatoThreadImporter);
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const crypto = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  const orchestrator = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  if (Option.isNone(registry) || Option.isNone(projects) || Option.isNone(importer) || Option.isNone(sql) || Option.isNone(crypto))
    return { sync: Effect.void, start: Effect.void };
  const uuid = crypto.value.uuidV4();

  // A thread row under the import id, kept or deleted: either way the session needs no new one.
  const knownThread = (threadId: string) => sql.value<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId} LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

  // Sessions a thread already shows, or that can never get one, are settled for this server's
  // life: a pass over a thousand old sessions then reads nothing for them. Without this every
  // five-second pass asked the database about each one again (the live V2 server spent ~70% CPU).
  const settledSessions = new Set<string>();
  const indexedRooms = new Map<string, string>();
  const importSession = (instance: ProviderInstance, entry: PiSummary) => Effect.gen(function* () {
    // Old sessions without a cwd cannot be assigned an invented project.
    if (!entry.cwd || !isAbsoluteLocalPath(entry.cwd)) { settledSessions.add(entry.sessionId); return; }
    // Not settled: the session is imported once it has a message.
    if (emptySession(entry)) return;
    // Not settled: where it goes depends on a mark that may still be on its way.
    if (leadMarkPending(entry, yield* Clock.currentTimeMillis)) return;
    const bridge = rubatoBridgeFor(instance);
    if (!bridge || bridge.ownsSession(entry.sessionId)) return;
    if ((yield* threadOfPiSession(entry.sessionId)) !== null) { settledSessions.add(entry.sessionId); return; }
    const threadId = importedPiThreadId(instance.instanceId, entry.serverId, entry.sessionId);
    if (yield* knownThread(threadId)) { settledSessions.add(entry.sessionId); return; }
    if (Option.isNone(folders)) return;
    const location = yield* sessionLocation(entry.cwd, { companionLead: entry.companionLead === true }, projects.value, folders.value);
    if (location === null) { settledSessions.add(entry.sessionId); return; }
    const saved = yield* tryBridge("transcript", () => bridge.transcript(entry.sessionId));
    const snapshot = yield* instance.snapshot.getSnapshot;
    const lastModel = "model" in saved && typeof saved.model === "string" ? saved.model : null;
    const preferred = snapshot.models.find((model) => model.isDefault) ?? snapshot.models[0];
    // A running session's thread starts on the model it runs on: the turn that shows its run then
    // selects nothing new, even before the session has replied once.
    const route = bridge.engineModelSelection?.(entry) ?? null;
    const running = route === null && engineRunning(entry) ? yield* Effect.promise(() => bridge.runningModel(entry.sessionId)) : null;
    const engineModel = route?.model ?? running ?? lastModel ?? preferred?.slug;
    const model = importedThreadModel(entry, engineModel);
    if (!model) return;
    const modelSelection: ModelSelection = { instanceId: instance.instanceId as ProviderInstanceId, model,
      ...(route?.options.length ? { options: [...route.options] } : {}) };
    const messages = bridge.importedMessages(entry.sessionId, saved.messages, threadId, { companion: entry.companion === true }).flatMap((message): PiSessionThreadInput["messages"] => {
      if (message.text.trim() === "") return [];
      // A message another conversation sent keeps its sender context (bridge sessionMessageFrom).
      if (message.context !== undefined) {
        const context = Schema.decodeUnknownOption(OrchestrationMessageContext)(message.context);
        return [{ role: "session" as const, id: message.id, text: message.text, createdAt: message.createdAt,
          ...(Option.isSome(context) ? { context: context.value } : {}) }];
      }
      return [{ role: message.role, text: message.text, createdAt: message.createdAt }];
    });
    yield* importer.value.importPiSessionThread({ threadId, ...location, title: entry.title || "Rubato session",
      sessionId: entry.sessionId, modelSelection, runtimeMode: "full-access", interactionMode: "default",
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(entry.createdAt)), messages, settled: !engineRunning(entry) });
    settledSessions.add(entry.sessionId);
  }).pipe(Effect.catch((cause) => Effect.logWarning("Rubato session projection skipped", { sessionId: entry.sessionId, cause })));

  // A routed session's thread imported before it carried its route and effort gets them, once per
  // server life; the engine refuses any other model for it anyway (pi-server hosted-runtime).
  const routedSessions = new Set<string>();
  const syncEngineRoute = (instance: ProviderInstance, entry: PiSummary) => Effect.gen(function* () {
    if (routedSessions.has(entry.sessionId) || Option.isNone(orchestrator)) return;
    const route = rubatoBridgeFor(instance)?.engineModelSelection?.(entry) ?? null;
    if (route === null) { routedSessions.add(entry.sessionId); return; }
    const threadId = (yield* threadOfPiSession(entry.sessionId)) ?? importedPiThreadId(instance.instanceId, entry.serverId, entry.sessionId);
    const rows = yield* sql.value<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId} AND deleted_at IS NULL LIMIT 1
    `;
    // Not imported yet: the import writes the route itself.
    if (rows.length === 0) return;
    const payload = Schema.decodeOption(Schema.fromJsonString(Schema.Struct({ modelSelection: Schema.optional(ModelSelection) })))(rows[0]!.payload_json);
    if (Option.isNone(payload)) return;
    const next = engineThreadModelSelection(instance.instanceId, payload.value.modelSelection, route);
    if (next !== null) yield* orchestrator.value.dispatch({ type: "thread.model-selection.set",
      commandId: CommandId.make(`rubato-engine-route:${yield* uuid}`), threadId: ThreadId.make(threadId), modelSelection: next });
    routedSessions.add(entry.sessionId);
  }).pipe(Effect.catch((cause) => Effect.logWarning("Rubato route selection not applied", { sessionId: entry.sessionId, cause })));

  // A thread the person has not deleted or archived: only such a one shows a running session.
  const openThread = (threadId: string) => sql.value<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE thread_id = ${threadId} AND deleted_at IS NULL AND archived_at IS NULL LIMIT 1
  `.pipe(Effect.map((rows) => rows.length > 0));

  // The thread a running session shows in: the one bound to it, or the one the inventory imported.
  // While T3 holds its stream the adapter shows the run itself (a wake); while the thread runs or
  // queues a turn, that turn has it.
  const showEngineRun = (instance: ProviderInstance, entry: PiSummary) => Effect.gen(function* () {
    const bridge = rubatoBridgeFor(instance);
    if (!bridge || entry.companion === true || Option.isNone(orchestrator)) return;
    const threadId = (yield* threadOfPiSession(entry.sessionId)) ?? importedPiThreadId(instance.instanceId, entry.serverId, entry.sessionId);
    if (bridge.rpcFor(threadId)) return;
    if (!(yield* openThread(threadId))) {
      const orchestration = orchestrator.value;
      const unarchive = Effect.fn("RubatoPiInventory.unarchive")(function* (id: ThreadId) {
        yield* orchestration.dispatch({ type: "thread.unarchive", commandId: CommandId.make(`rubato-reopen:${yield* uuid}`), threadId: id });
      });
      if (!(yield* reopenAutoArchived(threadId, unarchive))) return;
    }
    const { runs } = yield* orchestrator.value.getThreadRecords(ThreadId.make(threadId), ["runs"]);
    if (runs.some((run) => BUSY_RUN.has(run.status))) return;
    const id = `${RUBATO_ENGINE_RUN_PREFIX}${yield* uuid}`;
    bridge.markEngineRun(threadId);
    yield* orchestrator.value.dispatch({ type: "message.dispatch", commandId: CommandId.make(id),
      threadId: ThreadId.make(threadId), messageId: MessageId.make(id), text: bridge.engineRunText,
      notification: { source: { kind: "system" }, outcome: "updated", summary: "Rubato started this turn" },
      attachments: [], dispatchMode: { type: "queue_after_active" }, createdBy: "agent", creationSource: "server" });
  }).pipe(Effect.catch((cause) => Effect.logWarning("Rubato engine run not shown", { sessionId: entry.sessionId, cause })));

  const syncInstance = (instance: ProviderInstance, entries: PiSummary[]) => Effect.gen(function* () {
    const bridge = rubatoBridgeFor(instance);
    if (!bridge || !instance.enabled) return;
    const inventory = yield* tryBridge("inventory", () => bridge.inventory());
    const now = yield* Clock.currentTimeMillis;
    for (const entry of inventory) if (!leadMarkPending(entry, now)) entries.push(entry);
    // A clean directory still has time-sensitive lead marks, route repairs and thread requests.
    // Skip constructing an Effect per settled historical session, not the whole pass.
    for (const entry of inventory) {
      if (!settledSessions.has(entry.sessionId)) yield* importSession(instance, entry);
    }
    for (const entry of inventory) {
      if (entry.companion !== true || indexedRooms.has(entry.sessionId)) continue;
      yield* Effect.gen(function* () {
        const threadId = yield* threadOfPiSession(entry.sessionId);
        if (!threadId) return;
        yield* registerRoom(sql.value, threadId, entry.sessionId, entry.companionId ?? "segno");
        indexedRooms.set(entry.sessionId, threadId);
      }).pipe(Effect.catch(() => Effect.logWarning("Companion timeline registration deferred")));
    }
    for (const entry of inventory) if (entry.agyModel) yield* syncEngineRoute(instance, entry);
    for (const entry of inventory) if (engineRunning(entry)) yield* showEngineRun(instance, entry);
    // After the imports, so a session made a moment ago already has the thread a request names.
    yield* tryBridge("thread requests", () => bridge.applyThreadRequests?.() ?? Promise.resolve()).pipe(
      Effect.catch((cause) => Effect.logWarning("Rubato thread requests not applied", { instanceId: instance.instanceId, cause })));
    return bridge;
  }).pipe(Effect.catch((cause) => Effect.logWarning("Rubato inventory is unavailable", { instanceId: instance.instanceId, cause })));

  const sync = Effect.gen(function* () {
    const entries: PiSummary[] = [];
    let bridge: PiBridge | undefined;
    for (const instance of yield* registry.value.listInstances) {
      bridge = (yield* syncInstance(instance, entries)) || bridge;
    }
    // Never report an unavailable engine as an authoritative empty lead list.
    if (!bridge) {
      rubatoListRoles.clear();
      companionLeadSessions = null;
      return;
    }
    const launches = bridge.companionLaunches
      ? yield* tryBridge("companion launches", () => bridge.companionLaunches!()).pipe(Effect.orElseSucceed(() => null))
      : null;
    rubatoListRoles.publish(entries, indexedRooms, bridge, launches);
    companionLeadSessions = [...new Set(entries.filter((entry) => entry.companionLead).map((entry) => entry.sessionId))];
  }).pipe(Effect.provideService(SqlClient.SqlClient, sql.value));
  return {
    sync,
    // The caller runs this only after the command runtime is active.
    start: Effect.forkScoped(Effect.forever(sync.pipe(Effect.andThen(nextPass)))).pipe(Effect.asVoid),
  };
});
