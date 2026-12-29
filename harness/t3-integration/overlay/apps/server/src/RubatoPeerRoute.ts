// Rubato: local bridge to T3's Linked Environments & Remote Delegation (`/rubato/peer/*`).
// Lets Rubato's deferred tools (tool_search in both Pi and AGY ACP, leads and companions)
// list linked machines, inspect capabilities, delegate tasks with parent wake-up, and
// read/message remote threads without attaching the 50-tool t3-code MCP.
// @effect-diagnostics nodeBuiltinImport:off
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  CommandId,
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  isProviderDriverKind,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "./mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "./mcp/OrchestratorMcpService.ts";
import { OrchestratorToolkit } from "./mcp/toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./mcp/toolkits/project/tools.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "./peer/PeerForwarding.ts";
import * as RemoteDelegation from "./peer/RemoteDelegation.ts";
import * as Project from "./project/ProjectService.ts";
import { appThreadOfSession } from "./provider/RubatoPiSessions.ts";
import { isProjectSelectionError, peerDirectory, peerFailureMessage, projectSummary } from "./RubatoPeerDirectory.ts";
import { authorized, isLocalBridgeAuthorized } from "./RubatoServiceRoute.ts";

export const PEER_BRIDGE_ACTIONS = [
  "links",
  "capabilities",
  "delegate",
  "status",
  "cancel",
  "read_thread",
  "send_thread",
  "projects",
  "local_project_paths",
  "bootstrap_local_project",
  "create_project",
  "work_location",
  "schedule",
  "client_poll",
  "client_reply",
] as const;

export type PeerBridgeAction = (typeof PEER_BRIDGE_ACTIONS)[number];

const ACTION_SET: ReadonlySet<string> = new Set(PEER_BRIDGE_ACTIONS);

export function isPeerBridgeAction(value: string): value is PeerBridgeAction {
  return ACTION_SET.has(value);
}

function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export interface ClientBridgeCommand {
  readonly kind:
    | "schedule"
    | "list_work_locations"
    | "connect_machine"
    | "prefer_work_location"
    | "create_project"
    | "link_work_location"
    | "pause_sync"
    | "resume_sync"
    | "reset_work_location";
  readonly [key: string]: unknown;
}

export interface ClientBridgeRequest {
  readonly id: string;
  readonly command: ClientBridgeCommand;
}

export interface ClientCommandRelay {
  readonly hasActiveClient: (graceMs?: number) => boolean;
  readonly poll: (pollTimeoutMs?: number) => Promise<{ readonly request: ClientBridgeRequest | null }>;
  readonly reply: (input: {
    readonly id: string;
    readonly ok: boolean;
    readonly data?: unknown;
    readonly error?: string | undefined;
  }) => { readonly delivered: boolean };
  readonly dispatch: (command: ClientBridgeCommand, timeoutMs?: number) => Promise<unknown>;
}

export function createClientCommandRelay(options?: {
  readonly pollTimeoutMs?: number;
  readonly waitForClientMs?: number;
  readonly activeGraceMs?: number;
  readonly now?: () => number;
}): ClientCommandRelay {
  const defaultPollTimeoutMs = options?.pollTimeoutMs ?? 15_000;
  const waitForClientMs = options?.waitForClientMs ?? 1_500;
  const activeGraceMs = options?.activeGraceMs ?? 20_000;
  const now = options?.now ?? Date.now;

  const queue: ClientBridgeRequest[] = [];
  const pollWaiters: Array<(request: ClientBridgeRequest | null) => void> = [];
  const clientConnectedWaiters: Array<() => void> = [];
  const inflight = new Map<
    string,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (reason: unknown) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();
  let lastPollAt = 0;

  const markClientAlive = () => {
    lastPollAt = now();
    while (clientConnectedWaiters.length > 0) {
      clientConnectedWaiters.shift()?.();
    }
  };

  const hasActiveClient = (graceMs = activeGraceMs): boolean =>
    pollWaiters.length > 0 || (lastPollAt > 0 && now() - lastPollAt <= graceMs);

  const poll = (pollTimeoutMs = defaultPollTimeoutMs): Promise<{ readonly request: ClientBridgeRequest | null }> => {
    markClientAlive();
    const immediate = queue.shift();
    if (immediate) {
      return Promise.resolve({ request: immediate });
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (request: ClientBridgeRequest | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const index = pollWaiters.indexOf(finish);
        if (index !== -1) pollWaiters.splice(index, 1);
        resolve({ request });
      };
      const timer = setTimeout(() => finish(null), pollTimeoutMs);
      timer.unref?.();
      pollWaiters.push(finish);
    });
  };

  const reply = (input: {
    readonly id: string;
    readonly ok: boolean;
    readonly data?: unknown;
    readonly error?: string | undefined;
  }): { readonly delivered: boolean } => {
    markClientAlive();
    const entry = inflight.get(input.id);
    if (!entry) return { delivered: false };
    inflight.delete(input.id);
    clearTimeout(entry.timer);
    if (input.ok) {
      entry.resolve(input.data ?? {});
    } else {
      entry.reject(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: input.error || "Work location command failed.",
        }),
      );
    }
    return { delivered: true };
  };

  const dispatch = async (command: ClientBridgeCommand, timeoutMs = 25_000): Promise<unknown> => {
    if (!hasActiveClient()) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const idx = clientConnectedWaiters.indexOf(done);
          if (idx !== -1) clientConnectedWaiters.splice(idx, 1);
          resolve();
        };
        const timer = setTimeout(done, waitForClientMs);
        timer.unref?.();
        clientConnectedWaiters.push(done);
      });
    }
    if (!hasActiveClient()) {
      throw new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "No open Rubato desktop window is connected to manage work locations. Open the Rubato app window and retry.",
      });
    }
    const id = randomUUID();
    const request: ClientBridgeRequest = { id, command };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        inflight.delete(id);
        const idx = queue.findIndex((item) => item.id === id);
        if (idx !== -1) queue.splice(idx, 1);
        reject(
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Timed out waiting for the Rubato desktop app to complete the work-location command.",
          }),
        );
      }, timeoutMs);
      timer.unref?.();
      inflight.set(id, { resolve, reject, timer });
      const waiter = pollWaiters.shift();
      if (waiter) {
        waiter(request);
      } else {
        queue.push(request);
      }
    });
  };

  return { hasActiveClient, poll, reply, dispatch };
}

function inferProjectTitle(workspaceRoot: string): string {
  const normalized = workspaceRoot.replace(/[\\/]+$/, "");
  const name = path.win32.basename(normalized);
  return name || workspaceRoot;
}

export function buildPeerInvocationScope(input: {
  readonly environmentId: EnvironmentId;
  readonly thread?: McpInvocationContext.McpThreadCaller | undefined;
  readonly now?: number;
}): McpInvocationContext.McpInvocationScope {
  const hasThread = input.thread !== undefined;
  return {
    environmentId: input.environmentId,
    capabilities: new Set(["orchestration"] as const),
    issuedAt: input.now ?? Date.now(),
    requestNamespace: "rubato-peer",
    linkedEnvironments: true,
    thread: input.thread,
    client: hasThread
      ? undefined
      : {
          sessionId: "rubato-local-bridge",
          label: "Rubato Peer Bridge",
          access: "full-access",
        },
  };
}

const missingCaller = (reason: string) => new OrchestratorMcpFailure({
  code: "thread_not_found",
  message: `${reason} Open or resume the original conversation in Rubato desktop and retry there. To run independently, open a conversation on the target machine.`,
});

// Engine sessions are not shell snapshot entries. Use the same binding as
// session messaging, never the most recently active conversation on this host.
const resolveCallerThread = Effect.fn("RubatoPeerRoute.resolveCallerThread")(function* (
  body: Record<string, unknown>,
  action: PeerBridgeAction,
) {
  const sessionId = optionalNonEmptyString(body.sessionId);
  const requested = optionalNonEmptyString(body.threadId);
  const threadId = sessionId
    ? yield* appThreadOfSession(sessionId).pipe(
        Effect.mapError((error) => missingCaller(`Could not read the calling session binding: ${error.message}`)),
      )
    : requested ? ThreadId.make(requested) : null;
  if (!threadId) {
    if (sessionId || body.sessionFile !== undefined) {
      return yield* missingCaller("No local Rubato conversation is bound to this session.");
    }
    if (action === "delegate" || action === "status" || action === "cancel") {
      return yield* missingCaller("This client is outside a Rubato conversation. A task needs a local parent.");
    }
    return undefined;
  }
  const threads = yield* ThreadManagement.ThreadManagementService;
  const records = yield* threads.getThreadRecords(threadId, ["runs"]).pipe(
    Effect.mapError((error) => missingCaller(`Cannot load the calling conversation ${threadId}: ${error.message}`)),
  );
  const activeRun = records.runs.filter(ThreadManagement.isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
  return {
    threadId,
    providerInstanceId: activeRun?.providerInstanceId ?? records.thread.modelSelection.instanceId,
    providerSessionId: activeRun?.id ?? threadId,
  } satisfies McpInvocationContext.McpThreadCaller;
});

function formatFailure(error: unknown): { readonly status: number; readonly error: string; readonly code?: string } {
  if (error instanceof OrchestratorMcpFailure) {
    const status =
      error.code === "invalid_request"
        ? 400
        : error.code === "capability_denied"
          ? 403
          : error.code === "thread_not_found" || error.code === "task_not_found"
            ? 404
            : 500;
    return { status, error: error.message, code: error.code };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { status: 500, error: message };
}

export const peerRouteCoreLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    const peerForwarding = yield* PeerForwarding.PeerForwarding;
    const remoteDelegation = yield* RemoteDelegation.RemoteDelegation;
    const orchestratorMcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const sql = yield* SqlClient.SqlClient;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projects = yield* Project.ProjectService;
    const clientRelay = createClientCommandRelay();
    const dispatchRelay = (command: ClientBridgeCommand) =>
      Effect.tryPromise({
        try: () => clientRelay.dispatch(command, command.kind === "schedule" ? 120_000 : command.kind === "list_work_locations" ? 3_000 :
          command.operation === "sync" || command.operation === "move" ? 300_000 : undefined),
        catch: (error) =>
          error instanceof OrchestratorMcpFailure
            ? error
            : new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: error instanceof Error ? error.message : String(error),
              }),
      });

    return HttpRouter.add(
      "POST",
      "/rubato/peer/:action",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const ok = yield* authorized(auth, request);
        if (!ok) return HttpServerResponse.empty({ status: 401 });

        const url = Option.getOrUndefined(HttpServerRequest.toURL(request));
        const action = url?.pathname.split("/").filter(Boolean).at(-1) ?? "";
        if (!isPeerBridgeAction(action)) {
          return yield* HttpServerResponse.json(
            { error: `Unknown peer bridge action: ${action}` },
            { status: 404 },
          );
        }
        const localProject = action === "schedule" || action === "local_project_paths" || action === "bootstrap_local_project";
        if (localProject && !isLocalBridgeAuthorized(request)) return HttpServerResponse.empty({ status: 403 });

        const body = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
          string,
          unknown
        >;

        if (action === "client_poll") {
          const pollTimeoutMs =
            typeof body.timeoutMs === "number" && body.timeoutMs >= 100 && body.timeoutMs <= 25_000
              ? body.timeoutMs
              : undefined;
          const polled = yield* Effect.tryPromise(() => clientRelay.poll(pollTimeoutMs));
          return yield* HttpServerResponse.json(polled);
        }

        if (action === "client_reply") {
          const id = optionalNonEmptyString(body.id);
          if (!id) {
            return yield* HttpServerResponse.json({ error: "Missing reply id." }, { status: 400 });
          }
          const delivered = clientRelay.reply({
            id,
            ok: body.ok === true,
            data: body.data,
            error: optionalNonEmptyString(body.error),
          });
          return yield* HttpServerResponse.json(delivered);
        }

        const environmentId = yield* serverEnvironment.getEnvironmentId;
        const caller = localProject ? undefined : yield* resolveCallerThread(body, action).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(ThreadManagement.ThreadManagementService, threads),
          Effect.catch((error) => Effect.succeed(error)),
        );
        if (caller instanceof OrchestratorMcpFailure) {
          return yield* HttpServerResponse.json({ error: caller.message, code: caller.code }, { status: 404 });
        }
        const scope = buildPeerInvocationScope({ environmentId, thread: caller });
        const directory = peerDirectory(scope, peerForwarding, () =>
          clientRelay.hasActiveClient() && (action !== "projects" || body.includeWorkLocations !== false)
            ? dispatchRelay({ kind: "list_work_locations" })
            : Effect.succeed(undefined),
        );
        const runAction = (): Effect.Effect<unknown, unknown> => {
          switch (action) {
            case "schedule": return dispatchRelay({ kind: "schedule", body });
            case "links":
              return directory.links(optionalNonEmptyString(body.search));

            case "capabilities": {
              const targetEnvRaw = optionalNonEmptyString(body.environmentId);
              const targetEnvId = targetEnvRaw ? EnvironmentId.make(targetEnvRaw) : undefined;
              const remoteEnvId = PeerForwarding.remoteTarget(scope, targetEnvId);
              const search = optionalNonEmptyString(body.search);
              const params = {
                ...(search ? { search } : {}),
                ...(targetEnvId ? { environmentId: targetEnvId } : {}),
              };
              if (remoteEnvId !== undefined) {
                return peerForwarding.call(
                  scope,
                  OrchestratorToolkit.tools.orchestrator_capabilities,
                  remoteEnvId,
                  params as never,
                );
              }
              return orchestratorMcp.capabilities(scope, params as never);
            }

            case "delegate": {
              const task = optionalNonEmptyString(body.task);
              if (!task) {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Missing required `task` prompt for peer delegation.",
                  }),
                );
              }
              const targetEnvRaw = optionalNonEmptyString(body.environmentId);
              const providerInstanceId = optionalNonEmptyString(body.providerInstanceId);
              const driverKind = optionalNonEmptyString(body.driverKind);
              const model = optionalNonEmptyString(body.model);
              const projectId = optionalNonEmptyString(body.projectId);
              if (!targetEnvRaw || targetEnvRaw === environmentId) {
                return Effect.fail(new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "peer_delegate needs a different machine's environmentId from peer_links. Use session_create for a local conversation.",
                }));
              }
              if (body.projectId !== undefined && !projectId) {
                return Effect.fail(new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Blank or invalid projectId. Choose a projectId from peer_links or omit it to match the calling repository.",
                }));
              }
              if ((providerInstanceId !== undefined && !Schema.is(ProviderInstanceId)(providerInstanceId)) ||
                  (driverKind !== undefined && !isProviderDriverKind(driverKind))) {
                return Effect.fail(new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Invalid providerInstanceId or driverKind. Use a providerInstanceId and model from peer_links.",
                }));
              }
              const title = optionalNonEmptyString(body.title);
              return orchestratorMcp.delegateTask(scope, {
                task,
                ...(title ? { title } : {}),
                mode: body.background === false ? "wait" : "async",
                target: {
                  environmentId: EnvironmentId.make(targetEnvRaw),
                  ...(providerInstanceId ? { providerInstanceId } : {}),
                  ...(driverKind ? { driverKind } : {}),
                  ...(model ? { model } : {}),
                  ...(projectId ? { projectId: ProjectId.make(projectId) } : {}),
                },
              });
            }

            case "status": {
              const taskId = optionalNonEmptyString(body.taskId);
              if (!taskId) {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Missing required `taskId`.",
                  }),
                );
              }
              return orchestratorMcp.taskStatus(scope, taskId as never);
            }

            case "cancel": {
              const taskId = optionalNonEmptyString(body.taskId);
              if (!taskId) {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Missing required `taskId`.",
                  }),
                );
              }
              const reason = optionalNonEmptyString(body.reason);
              return orchestratorMcp.cancelTask(scope, {
                taskId,
                ...(reason ? { reason } : {}),
              } as never);
            }

            case "read_thread": {
              const remoteThreadId = optionalNonEmptyString(body.remoteThreadId ?? body.targetThreadId);
              if (!remoteThreadId) {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Missing required `remoteThreadId`.",
                  }),
                );
              }
              const targetEnvRaw = optionalNonEmptyString(body.environmentId);
              const targetEnvId = targetEnvRaw ? EnvironmentId.make(targetEnvRaw) : undefined;
              const remoteEnvId = PeerForwarding.remoteTarget(scope, targetEnvId);
              const input = {
                threadId: remoteThreadId,
                ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
                ...(targetEnvId ? { environmentId: targetEnvId } : {}),
              };
              if (remoteEnvId !== undefined) {
                return peerForwarding.readThread(scope, remoteEnvId, input as never);
              }
              return orchestratorMcp.readThread(scope, input as never);
            }

            case "send_thread": {
              const remoteThreadId = optionalNonEmptyString(body.remoteThreadId ?? body.targetThreadId);
              const message = optionalNonEmptyString(body.message);
              if (!remoteThreadId || !message) {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Missing required `remoteThreadId` or `message`.",
                  }),
                );
              }
              const targetEnvRaw = optionalNonEmptyString(body.environmentId);
              const targetEnvId = targetEnvRaw ? EnvironmentId.make(targetEnvRaw) : undefined;
              const remoteEnvId = PeerForwarding.remoteTarget(scope, targetEnvId);
              const input = {
                threadId: remoteThreadId,
                message,
                ...(targetEnvId ? { environmentId: targetEnvId } : {}),
              };
              if (remoteEnvId !== undefined) {
                return peerForwarding
                  .call(scope, OrchestratorToolkit.tools.t3_thread_send, remoteEnvId, input as never)
                  .pipe(
                    Effect.flatMap((sent) =>
                      remoteDelegation.followUp(scope, remoteEnvId, input as never, sent as never),
                    ),
                  );
              }
              return orchestratorMcp.sendToThread(scope, input as never);
            }

            // Onboarding targets this desktop only, never a linked environment or a
            // renderer-selected work location. ProjectService publishes the shell update.
            case "local_project_paths":
              return projects.listShells().pipe(
                Effect.map((shells) => ({ paths: shells.map((shell) => shell.workspaceRoot) })),
              );
            case "bootstrap_local_project": {
              const workspaceRoot = optionalNonEmptyString(body.workspaceRoot);
              if (!workspaceRoot || workspaceRoot !== body.workspaceRoot || !path.isAbsolute(workspaceRoot)) {
                return Effect.fail(new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Expected an absolute project directory.",
                }));
              }
              const id = randomUUID();
              return projects.bootstrap({
                commandId: CommandId.make(`onboarding:${id}`),
                projectId: ProjectId.make(id),
                title: path.basename(workspaceRoot).trim() || workspaceRoot,
                workspaceRoot,
                createWorkspaceRootIfMissing: false,
              }).pipe(
                Effect.map(({ created }) => ({ created })),
                // A competing create can win between bootstrap's lookup and commit.
                Effect.catchTags({ ProjectConflictError: () => Effect.succeed({ created: false }) }),
              );
            }

            case "projects": {
              const selector = optionalNonEmptyString(body.environmentId);
              const limit = typeof body.limit === "number" && body.limit >= 1 && body.limit <= 100
                ? Math.floor(body.limit) : 100;
              const cursor = typeof body.cursor === "number" && body.cursor >= 0 ? Math.floor(body.cursor) : 0;
              const local = projects.listPage({ cursor, limit }).pipe(
                Effect.map((page) => ({
                  environmentId,
                  projects: page.projects.map((project) => projectSummary(environmentId, project)),
                  nextCursor: page.nextCursor,
                })),
              );
              if (!selector) return directory.projects(local.pipe(Effect.map((page) => page.projects)));
              if (selector === environmentId) return local;
              return Effect.gen(function* () {
                const target = yield* directory.select(selector);
                if (target.linked) return yield* directory.listProjects(target.environmentId, cursor, limit);
                return {
                  environmentId: target.environmentId,
                  projects: target.view?.projects.filter((project) => project.environmentId === target.environmentId),
                  nextCursor: null,
                };
              });
            }

            case "create_project":
            case "work_location": {
              const operation = action === "create_project" ? action : optionalNonEmptyString(body.operation) ?? "link";
              const selector = optionalNonEmptyString(body.targetEnvironmentId ?? body.environmentId);
              const workspaceRoot = optionalNonEmptyString(body.targetWorkspaceRoot ?? body.workspaceRoot);
              const targetTitle = optionalNonEmptyString(body.targetTitle ?? body.title);
              const createWorkspaceRootIfMissing = body.createWorkspaceRootIfMissing === true;
              if (["connect", "prefer", "link", "sync", "pause_sync", "resume_sync", "move", "reset"].includes(operation) && !isLocalBridgeAuthorized(request)) {
                return Effect.fail(new OrchestratorMcpFailure({
                  code: "capability_denied", message: "Run this operation from the local Rubato desktop.",
                }));
              }
              if (operation === "connect") {
                if (!selector) return Effect.fail(new OrchestratorMcpFailure({
                  code: "invalid_request", message: "Pass targetEnvironmentId from peer_links.",
                }));
                return directory.select(selector).pipe(Effect.flatMap(target => target.linked ?
                  dispatchRelay({ kind: "connect_machine", targetEnvironmentId: target.environmentId }) :
                  Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message: "Expected a linked machine." }))));
              }
              if (operation === "prefer") {
                const targetProjectId = optionalNonEmptyString(body.targetProjectId);
                if (!selector || !targetProjectId) return Effect.fail(new OrchestratorMcpFailure({
                  code: "invalid_request", message: "Pass targetEnvironmentId and targetProjectId from peer_projects.",
                }));
                return dispatchRelay({ kind: "prefer_work_location", targetEnvironmentId: selector, targetProjectId });
              }
              if (operation === "create_project") {
                if (!workspaceRoot) {
                  return Effect.fail(new OrchestratorMcpFailure({
                    code: "invalid_request", message: "Missing targetWorkspaceRoot: supply an absolute path on the target machine.",
                  }));
                }
                const title = targetTitle ?? inferProjectTitle(workspaceRoot);
                return Effect.gen(function* () {
                  const target = !selector || selector === environmentId
                    ? { environmentId, linked: false }
                    : yield* directory.select(selector, false, true);
                  if ("view" in target && target.view?.environments.some((env) => env.environmentId === target.environmentId)) {
                    return yield* dispatchRelay({
                      kind: "create_project", environmentId: target.environmentId, title, workspaceRoot, createWorkspaceRootIfMissing,
                    });
                  }
                  if (target.linked) {
                    // A desktop window may be open without a connection to this peer.
                    // A failed write is never retried through another connection.
                    const project = yield* peerForwarding.call(scope, ProjectToolkit.tools.t3_project_create,
                      target.environmentId, { title, workspaceRoot, createWorkspaceRootIfMissing });
                    return { created: true, project: projectSummary(target.environmentId, project) };
                  }
                  return yield* dispatchRelay({
                    kind: "create_project", environmentId: target.environmentId, title, workspaceRoot, createWorkspaceRootIfMissing,
                  });
                });
              }
              const source = {
                sourceEnvironmentId: optionalNonEmptyString(body.sourceEnvironmentId),
                sourceProjectId: optionalNonEmptyString(body.sourceProjectId),
                sourceWorkspaceRoot: optionalNonEmptyString(body.sourceWorkspaceRoot),
              };
              if (operation === "pause_sync" || operation === "resume_sync") return dispatchRelay({ kind: operation, ...source });
              if (operation === "reset") return dispatchRelay({ kind: "reset_work_location", ...source });
              if (!["link", "sync", "move"].includes(operation) || !selector) {
                return Effect.fail(new OrchestratorMcpFailure({
                  code: "invalid_request", message: !selector
                    ? "Pass targetEnvironmentId from a workLocationConnected entry in peer_projects."
                    : 'Expected operation "connect", "link", "prefer", "sync", "pause_sync", "resume_sync", "move", "create_project", or "reset".',
                }));
              }
              return directory.select(selector, true).pipe(Effect.flatMap((target) => dispatchRelay({
                kind: "link_work_location",
                operation,
                ...source,
                targetEnvironmentId: target.environmentId,
                targetProjectId: optionalNonEmptyString(body.targetProjectId),
                targetWorkspaceRoot: workspaceRoot,
                targetTitle,
                createWorkspaceRootIfMissing,
                ...(operation === "link" && typeof body.syncFiles === "boolean" ? { syncFiles: body.syncFiles } : {}),
                setAsDefault: operation === "move" || (operation === "link" && body.setAsDefault !== false),
              })));
            }
          }
        };

        return yield* runAction().pipe(
          Effect.flatMap((data) => HttpServerResponse.json(data)),
          Effect.catch((error) => Effect.gen(function* () {
            const formatted = formatFailure(error);
            const target = optionalNonEmptyString(body.targetEnvironmentId ?? body.environmentId);
            const message = localProject ? formatted.error : peerFailureMessage(formatted.error, target, formatted.code);
            const choices = action === "delegate" && target && isProjectSelectionError(formatted.error)
              ? yield* directory.listProjects(EnvironmentId.make(target), 0, 8).pipe(
                  Effect.map(({ projects, nextCursor }) => ` Projects: ${JSON.stringify(projects)}${nextCursor === null ? "" : `; next cursor: ${nextCursor}`}`),
                  Effect.orElseSucceed(() => ""),
                )
              : formatted.error.includes("This environment is not linked")
              ? yield* peerForwarding.links(scope).pipe(
                  Effect.map(({ links }) => ` Linked machines: ${JSON.stringify(links.map(({ environmentId, label, status }) => ({ environmentId, label, status })))}`),
                  Effect.orElseSucceed(() => ""),
                )
              : "";
            return yield* HttpServerResponse.json(
              { error: message + choices, ...(formatted.code ? { code: formatted.code } : {}) },
              { status: formatted.status },
            );
          })),
        );
      }),
    );
  }),
);

export const rubatoPeerRouteLayer = peerRouteCoreLayer.pipe(
  Layer.provide(OrchestratorMcpService.layer),
  Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
  Layer.provide(ProjectionStoreV2.layer),
);
