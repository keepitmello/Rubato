// Rubato: local bridge to T3's Linked Environments & Remote Delegation (`/rubato/peer/*`).
// Lets Rubato's deferred tools (tool_search in both Pi and AGY ACP, leads and companions)
// list linked machines, inspect capabilities, delegate tasks with parent wake-up, and
// read/message remote threads without attaching the 50-tool t3-code MCP.
// @effect-diagnostics nodeBuiltinImport:off
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "./mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "./mcp/OrchestratorMcpService.ts";
import { OrchestratorToolkit } from "./mcp/toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./mcp/toolkits/project/tools.ts";
import * as OrchestratorV2 from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "./peer/PeerForwarding.ts";
import * as RemoteDelegation from "./peer/RemoteDelegation.ts";
import * as Project from "./project/ProjectService.ts";
import { isLocalBridgeAuthorized } from "./RubatoDeviceRoute.ts";
import { authorized } from "./RubatoServiceRoute.ts";

export const PEER_BRIDGE_ACTIONS = [
  "links",
  "capabilities",
  "delegate",
  "status",
  "cancel",
  "read_thread",
  "send_thread",
  "projects",
  "create_project",
  "work_location",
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
    | "list_work_locations"
    | "create_project"
    | "link_work_location"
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
  const name = path.basename(normalized);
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

const resolveCallerThread = Effect.fn("RubatoPeerRoute.resolveCallerThread")(function* (
  requestedThreadId: string | undefined,
  requestedSessionFile: string | undefined,
) {
  const orchestrator = yield* OrchestratorV2.OrchestratorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;

  const loadThreadCaller = (threadId: ThreadId) =>
    threads.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.map((records) => {
        const activeRun = records.runs
          .filter(ThreadManagement.isActiveRun)
          .toSorted((left, right) => right.ordinal - left.ordinal)[0];
        const providerInstanceId: ProviderInstanceId =
          activeRun?.providerInstanceId ?? records.thread.modelSelection.instanceId;
        return {
          caller: {
            threadId,
            providerInstanceId,
            providerSessionId: activeRun?.id ?? threadId,
          } satisfies McpInvocationContext.McpThreadCaller,
          hasActiveRun: activeRun !== undefined && activeRun.rootNodeId !== null,
        };
      }),
      Effect.orElseSucceed(() => null),
    );

  if (requestedThreadId) {
    const found = yield* loadThreadCaller(requestedThreadId as ThreadId);
    return found?.caller;
  }

  const snapshot = yield* orchestrator
    .getShellSnapshot({ location: "active" })
    .pipe(Effect.orElseSucceed(() => ({ threads: [] as const })));
  const sorted = [...snapshot.threads].sort((a, b) =>
    String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")),
  );

  if (requestedSessionFile) {
    const match = sorted.find((t) => {
      const candidate = t as Record<string, unknown>;
      return (
        candidate.nativeSessionId === requestedSessionFile ||
        candidate.providerSessionId === requestedSessionFile ||
        candidate.id === requestedSessionFile
      );
    });
    if (match) {
      const found = yield* loadThreadCaller(match.id);
      if (found) return found.caller;
    }
  }

  let fallback: McpInvocationContext.McpThreadCaller | undefined;
  for (const thread of sorted.slice(0, 12)) {
    const found = yield* loadThreadCaller(thread.id);
    if (!found) continue;
    if (found.hasActiveRun) return found.caller;
    if (!fallback) fallback = found.caller;
  }
  return fallback;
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

const peerRouteCoreLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    const peerForwarding = yield* PeerForwarding.PeerForwarding;
    const remoteDelegation = yield* RemoteDelegation.RemoteDelegation;
    const orchestratorMcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const orchestrator = yield* OrchestratorV2.OrchestratorV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projects = yield* Project.ProjectService;
    const clientRelay = createClientCommandRelay();
    const dispatchRelay = (command: ClientBridgeCommand) =>
      Effect.tryPromise({
        try: () => clientRelay.dispatch(command),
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
        const ok = isLocalBridgeAuthorized(request) || (yield* authorized(auth, request));
        if (!ok) return HttpServerResponse.empty({ status: 401 });

        const url = Option.getOrUndefined(HttpServerRequest.toURL(request));
        const action = url?.pathname.split("/").filter(Boolean).at(-1) ?? "";
        if (!isPeerBridgeAction(action)) {
          return yield* HttpServerResponse.json(
            { error: `Unknown peer bridge action: ${action}` },
            { status: 404 },
          );
        }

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
        const callerThread = yield* resolveCallerThread(
          optionalNonEmptyString(body.threadId),
          optionalNonEmptyString(body.sessionFile),
        ).pipe(
          Effect.provideService(OrchestratorV2.OrchestratorV2, orchestrator),
          Effect.provideService(ThreadManagement.ThreadManagementService, threads),
        );
        const scope = buildPeerInvocationScope({ environmentId, thread: callerThread });

        const runAction = (): Effect.Effect<unknown, unknown> => {
          switch (action) {
            case "links":
              return peerForwarding.links(scope);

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
              const target =
                targetEnvRaw || providerInstanceId || driverKind || model
                  ? {
                      ...(targetEnvRaw ? { environmentId: EnvironmentId.make(targetEnvRaw) } : {}),
                      ...(providerInstanceId ? { providerInstanceId } : {}),
                      ...(driverKind ? { driverKind } : {}),
                      ...(model ? { model } : {}),
                    }
                  : undefined;
              const title = optionalNonEmptyString(body.title);
              const projectId = optionalNonEmptyString(body.projectId);
              const input = {
                task,
                ...(title ? { title } : {}),
                ...(typeof body.background === "boolean" ? { background: body.background } : {}),
                ...(projectId ? { projectId } : {}),
                ...(target ? { target } : {}),
              };
              return orchestratorMcp.delegateTask(scope, input as never);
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

            case "projects": {
              const targetEnvRaw = optionalNonEmptyString(body.environmentId);
              const targetEnvId = targetEnvRaw ? EnvironmentId.make(targetEnvRaw) : undefined;
              const remoteEnvId = PeerForwarding.remoteTarget(scope, targetEnvId);
              const includeWorkLocations = body.includeWorkLocations !== false;
              const limit =
                typeof body.limit === "number" && body.limit >= 1 && body.limit <= 100
                  ? Math.floor(body.limit)
                  : undefined;
              const cursor =
                typeof body.cursor === "number" && body.cursor >= 0
                  ? Math.floor(body.cursor)
                  : undefined;

              if (targetEnvId === undefined && includeWorkLocations && clientRelay.hasActiveClient()) {
                return dispatchRelay({ kind: "list_work_locations" });
              }
              if (remoteEnvId !== undefined) {
                return peerForwarding
                  .call(scope, ProjectToolkit.tools.t3_project_list, remoteEnvId, {
                    environmentId: targetEnvId,
                    ...(limit !== undefined ? { limit } : {}),
                    ...(cursor !== undefined ? { cursor } : {}),
                  } as never)
                  .pipe(
                    Effect.catch((error) => {
                      if (clientRelay.hasActiveClient()) {
                        return dispatchRelay({
                          kind: "list_work_locations",
                          environmentId: targetEnvRaw,
                        });
                      }
                      return Effect.fail(error);
                    }),
                  ) as Effect.Effect<unknown, unknown>;
              }
              return projects.listPage({ cursor: cursor ?? 0, limit: limit ?? 100 }).pipe(
                Effect.map((page) => ({
                  environmentId,
                  projects: page.projects
                    .map((project) => ({
                      environmentId,
                      projectId: project.id,
                      title: project.title,
                      workspaceRoot: project.workspaceRoot,
                    })),
                })),
              );
            }

            case "create_project": {
              const workspaceRoot = optionalNonEmptyString(body.workspaceRoot);
              if (!workspaceRoot) {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Missing required `workspaceRoot` path.",
                  }),
                );
              }
              const title = optionalNonEmptyString(body.title) ?? inferProjectTitle(workspaceRoot);
              const createWorkspaceRootIfMissing = body.createWorkspaceRootIfMissing === true;
              const targetEnvRaw = optionalNonEmptyString(body.environmentId);
              const targetEnvId = targetEnvRaw ? EnvironmentId.make(targetEnvRaw) : undefined;
              const remoteEnvId = PeerForwarding.remoteTarget(scope, targetEnvId);
              if (remoteEnvId !== undefined) {
                return peerForwarding
                  .call(scope, ProjectToolkit.tools.t3_project_create, remoteEnvId, {
                    environmentId: targetEnvId,
                    title,
                    workspaceRoot,
                    createWorkspaceRootIfMissing,
                  } as never)
                  .pipe(
                    Effect.catch((error) => {
                      if (clientRelay.hasActiveClient()) {
                        return dispatchRelay({
                          kind: "create_project",
                          environmentId: targetEnvRaw,
                          title,
                          workspaceRoot,
                          createWorkspaceRootIfMissing,
                        });
                      }
                      return Effect.fail(error);
                    }),
                  ) as Effect.Effect<unknown, unknown>;
              }
              return dispatchRelay({
                kind: "create_project",
                environmentId: targetEnvRaw ?? environmentId,
                title,
                workspaceRoot,
                createWorkspaceRootIfMissing,
              });
            }

            case "work_location": {
              const operation = optionalNonEmptyString(body.operation) ?? "link";
              if (operation === "create_project") {
                const workspaceRoot = optionalNonEmptyString(body.targetWorkspaceRoot ?? body.workspaceRoot);
                if (!workspaceRoot) {
                  return Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: "Missing required `targetWorkspaceRoot` path.",
                    }),
                  );
                }
                const title =
                  optionalNonEmptyString(body.targetTitle ?? body.title) ?? inferProjectTitle(workspaceRoot);
                const createWorkspaceRootIfMissing = body.createWorkspaceRootIfMissing === true;
                const targetEnvRaw = optionalNonEmptyString(body.targetEnvironmentId ?? body.environmentId);
                const targetEnvId = targetEnvRaw ? EnvironmentId.make(targetEnvRaw) : undefined;
                const remoteEnvId = PeerForwarding.remoteTarget(scope, targetEnvId);
                if (remoteEnvId !== undefined && !clientRelay.hasActiveClient()) {
                  return peerForwarding.call(scope, ProjectToolkit.tools.t3_project_create, remoteEnvId, {
                    environmentId: targetEnvId,
                    title,
                    workspaceRoot,
                    createWorkspaceRootIfMissing,
                  } as never) as Effect.Effect<unknown, unknown>;
                }
                return dispatchRelay({
                  kind: "create_project",
                  environmentId: targetEnvRaw ?? environmentId,
                  title,
                  workspaceRoot,
                  createWorkspaceRootIfMissing,
                });
              }
              if (operation === "reset") {
                return dispatchRelay({
                  kind: "reset_work_location",
                  sourceEnvironmentId: optionalNonEmptyString(body.sourceEnvironmentId),
                  sourceProjectId: optionalNonEmptyString(body.sourceProjectId),
                  sourceWorkspaceRoot: optionalNonEmptyString(body.sourceWorkspaceRoot),
                });
              }
              if (operation !== "link") {
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: `Unsupported work_location operation: ${operation}. Expected "link", "create_project", or "reset".`,
                  }),
                );
              }
              return dispatchRelay({
                kind: "link_work_location",
                sourceEnvironmentId: optionalNonEmptyString(body.sourceEnvironmentId),
                sourceProjectId: optionalNonEmptyString(body.sourceProjectId),
                sourceWorkspaceRoot: optionalNonEmptyString(body.sourceWorkspaceRoot),
                targetEnvironmentId: optionalNonEmptyString(body.targetEnvironmentId ?? body.environmentId),
                targetProjectId: optionalNonEmptyString(body.targetProjectId),
                targetWorkspaceRoot: optionalNonEmptyString(body.targetWorkspaceRoot ?? body.workspaceRoot),
                targetTitle: optionalNonEmptyString(body.targetTitle ?? body.title),
                createWorkspaceRootIfMissing: body.createWorkspaceRootIfMissing === true,
                setAsDefault: body.setAsDefault !== false,
              });
            }
          }
        };

        return yield* runAction().pipe(
          Effect.flatMap((data) => HttpServerResponse.json(data)),
          Effect.catch((error) => {
            const formatted = formatFailure(error);
            return HttpServerResponse.json(
              { error: formatted.error, ...(formatted.code ? { code: formatted.code } : {}) },
              { status: formatted.status },
            );
          }),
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
