// Rubato: local bridge to T3's Linked Environments & Remote Delegation (`/rubato/peer/*`).
// Lets Rubato's deferred tools (tool_search in both Pi and AGY ACP, leads and companions)
// list linked machines, inspect capabilities, delegate tasks with parent wake-up, and
// read/message remote threads without attaching the 50-tool t3-code MCP.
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
import * as OrchestratorV2 from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "./peer/PeerForwarding.ts";
import * as RemoteDelegation from "./peer/RemoteDelegation.ts";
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
] as const;

export type PeerBridgeAction = (typeof PEER_BRIDGE_ACTIONS)[number];

const ACTION_SET: ReadonlySet<string> = new Set(PEER_BRIDGE_ACTIONS);

export function isPeerBridgeAction(value: string): value is PeerBridgeAction {
  return ACTION_SET.has(value);
}

function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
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
