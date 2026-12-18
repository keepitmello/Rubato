// Rubato: local bridge to T3's DeviceService and one-use phone pairing.
// Lets Rubato's deferred tools (tool_search in both Pi and AGY ACP) open iOS Simulators and
// Android Emulators in the right-hand Device panel without attaching the 50-tool t3-code MCP.
// @effect-diagnostics nodeBuiltinImport:off
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DeviceHostId,
  DeviceId,
  type DevicePlatform,
  type DeviceSummary,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import * as ServerConfig from "./config.ts";
import * as DeviceService from "./device/DeviceService.ts";
import { agentDeviceQuickStart, pngDimensions, resolveHostId } from "./mcp/toolkits/device/handlers.ts";
import * as OrchestratorV2 from "./orchestration-v2/Orchestrator.ts";
import { threadWorkspaceRoot } from "./project/threadWorkspaceRoot.ts";
import { authorized, isLocalBridgeAuthorized, rubatoLocalBridgeToken } from "./RubatoServiceRoute.ts";
export { isLocalBridgeAuthorized, rubatoLocalBridgeToken } from "./RubatoServiceRoute.ts";

export function writeLocalBridgeFile(port: number): void {
  try {
    const dir = path.join(os.homedir(), ".rubato");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, "t3-local-bridge.json");
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(
      temp,
      `${JSON.stringify({ url: `http://127.0.0.1:${port}`, token: rubatoLocalBridgeToken(), pid: process.pid })}\n`,
      { mode: 0o600, flag: "wx" },
    );
    renameSync(temp, file);
  } catch {
    // Best-effort local discovery file; never fail server startup.
  }
}

function agentDeviceTargetArgs(device: DeviceSummary): ReadonlyArray<string> {
  return device.platform === "ios"
    ? ["--platform", "ios", "--udid", device.id]
    : ["--platform", "android", "--serial", device.id];
}

const resolveThreadId = Effect.fn("RubatoDeviceRoute.resolveThreadId")(function* (
  requested: string | undefined,
) {
  if (requested && requested.trim().length > 0) {
    return requested.trim() as ThreadId;
  }
  const orchestrator = yield* OrchestratorV2.OrchestratorV2;
  const snapshot = yield* orchestrator.getShellSnapshot({ location: "active" });
  const sorted = [...snapshot.threads].sort((a, b) =>
    String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")),
  );
  return sorted[0]?.id;
});

function pickDevice(
  devices: ReadonlyArray<DeviceSummary>,
  input: {
    readonly deviceId?: string | undefined;
    readonly platform?: DevicePlatform | undefined;
    readonly hostId?: DeviceHostId | undefined;
  },
): { readonly device?: DeviceSummary; readonly error?: string } {
  const candidates = devices.filter(
    (d) =>
      (!input.hostId || d.hostId === input.hostId) &&
      (!input.deviceId || d.id === input.deviceId) &&
      (!input.platform || d.platform === input.platform),
  );
  if (candidates.length === 0) {
    return { error: "No matching simulator or emulator was found. Call device_list first." };
  }
  const platforms = new Set(candidates.map((d) => d.platform));
  if (!input.deviceId && !input.platform && platforms.size > 1) {
    return { error: "Both iOS and Android devices are available; pass platform or deviceId." };
  }
  const chosen = candidates.find((d) => d.booted) ?? candidates[0]!;
  return { device: chosen };
}

export const rubatoDeviceRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const config = yield* ServerConfig.ServerConfig;
    const devices = yield* DeviceService.DeviceService;
    const orchestrator = yield* OrchestratorV2.OrchestratorV2;
    writeLocalBridgeFile(config.port);

    return HttpRouter.add(
      "POST",
      "/rubato/device/:action",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const ok = yield* authorized(auth, request);
        if (!ok) return HttpServerResponse.empty({ status: 401 });

        const url = Option.getOrUndefined(HttpServerRequest.toURL(request));
        const action = url?.pathname.split("/").filter(Boolean).at(-1) ?? "";
        const body = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
          string,
          unknown
        >;
        // Pairing a real phone is independent of simulator support. A normal
        // orchestration session cannot mint a grant through the device bridge.
        if (action === "pair") {
          if (!isLocalBridgeAuthorized(request)) return HttpServerResponse.empty({ status: 403 });
          const label = typeof body?.label === "string" ? body.label.trim() : "";
          if (!label) return HttpServerResponse.empty({ status: 400 });
          return yield* auth.issuePairingCredential({ label }).pipe(
            Effect.map(({ id, credential, expiresAt }) => HttpServerResponse.jsonUnsafe(
              { id, credential, expiresAt: DateTime.formatIso(expiresAt) },
              { headers: { "cache-control": "no-store" } },
            )),
            Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 403 })),
          );
        }
        const hostIdInput = typeof body.hostId === "string" ? body.hostId : undefined;
        const deviceIdInput = typeof body.deviceId === "string" ? body.deviceId : undefined;
        const platformInput =
          body.platform === "ios" || body.platform === "android"
            ? (body.platform as DevicePlatform)
            : undefined;
        const threadIdInput = typeof body.threadId === "string" ? body.threadId : undefined;

        const run = Effect.gen(function* () {
          const state = yield* devices.list;
          if (state.hostStatus === "disabled") {
            return {
              status: 400,
              payload: {
                error:
                  "Device support is off. Enable it in the right-hand Device panel first.",
              },
            };
          }
          const hostId = yield* resolveHostId(state.hosts, hostIdInput);
          const threadId = yield* resolveThreadId(threadIdInput);

          if (action === "list") {
            const open = threadId
              ? state.sessions
                  .filter((s) => s.threadId === threadId)
                  .map((s) => ({ hostId: s.hostId, deviceId: s.deviceId }))
              : state.sessions.map((s) => ({
                  threadId: s.threadId,
                  hostId: s.hostId,
                  deviceId: s.deviceId,
                }));
            return {
              status: 200,
              payload: {
                hostStatuses: Object.fromEntries(
                  Object.entries(state.hostStatuses).filter(([id]) => !hostId || id === hostId),
                ),
                hosts: hostId ? state.hosts.filter((h) => h.id === hostId) : state.hosts,
                devices: hostId ? state.devices.filter((d) => d.hostId === hostId) : state.devices,
                open,
              },
            };
          }

          if (!threadId) {
            return { status: 400, payload: { error: "No active thread found for Device panel." } };
          }

          if (action === "open") {
            const picked = pickDevice(state.devices, {
              deviceId: deviceIdInput,
              platform: platformInput,
              hostId,
            });
            if (!picked.device) {
              return { status: 400, payload: { error: picked.error } };
            }
            const target = picked.device;
            const workspaceRoot = yield* threadWorkspaceRoot(threadId).pipe(
              Effect.orElseSucceed(() => undefined),
            );
            const session = yield* devices.open(
              {
                threadId,
                hostId: target.hostId,
                deviceId: target.id,
                platform: target.platform,
              },
              { workspaceRoot },
            );
            const after = yield* devices.state;
            const device =
              after.devices.find(
                (candidate) =>
                  candidate.hostId === session.hostId && candidate.id === session.deviceId,
              ) ?? target;
            const opened = {
              threadId,
              hostId: session.hostId,
              deviceId: session.deviceId,
            };
            const agent = yield* devices.agentTarget(opened);
            const hostKind = after.hosts.find((host) => host.id === device.hostId)?.kind;
            const targetArgs = [
              ...(agent.agentDeviceId === null
                ? []
                : agentDeviceTargetArgs({ ...device, id: agent.agentDeviceId })),
              ...agent.args,
            ];
            const launcher = yield* devices.agentLauncher({ ...opened, targetArgs });
            const command = Option.isSome(launcher) ? launcher.value : "agent-device";
            return {
              status: 200,
              payload: {
                device,
                threadId,
                agentDevice: { command, targetArgs, session: agent.session },
                quickStart: agentDeviceQuickStart(
                  device,
                  Option.isSome(launcher) ? [] : targetArgs,
                  command,
                  hostKind === "simlock"
                    ? {
                        kind: "simlock",
                        ...(agent.installDirectory ? { installDirectory: agent.installDirectory } : {}),
                      }
                    : hostKind === "eas"
                      ? { kind: "eas" }
                      : undefined,
                  process.platform,
                ),
              },
            };
          }

          if (action === "screenshot") {
            const openSession =
              state.sessions.find(
                (s) =>
                  s.threadId === threadId &&
                  (!hostId || s.hostId === hostId) &&
                  (!deviceIdInput || s.deviceId === deviceIdInput),
              ) ?? state.sessions.find((s) => s.threadId === threadId);
            const targetHostId = openSession?.hostId ?? hostId;
            const targetDeviceId =
              openSession?.deviceId ?? (deviceIdInput ? DeviceId.make(deviceIdInput) : undefined);
            if (!targetHostId || !targetDeviceId) {
              return {
                status: 400,
                payload: { error: "No open device in this thread. Call device_open first." },
              };
            }
            const shot = yield* devices.screenshot({
              hostId: targetHostId,
              deviceId: targetDeviceId,
            });
            const now = yield* Clock.currentTimeMillis;
            const outPath = path.join(os.tmpdir(), `rubato-device-${now}.png`);
            writeFileSync(outPath, shot.png);
            return {
              status: 200,
              payload: { path: outPath, ...pngDimensions(shot.png) },
            };
          }

          if (action === "close") {
            const openSession =
              state.sessions.find(
                (s) =>
                  s.threadId === threadId &&
                  (!hostId || s.hostId === hostId) &&
                  (!deviceIdInput || s.deviceId === deviceIdInput),
              ) ?? state.sessions.find((s) => s.threadId === threadId);
            const targetHostId =
              openSession?.hostId ?? hostId ?? (hostIdInput ? DeviceHostId.make(hostIdInput) : undefined);
            const targetDeviceId =
              openSession?.deviceId ?? (deviceIdInput ? DeviceId.make(deviceIdInput) : undefined);
            if (!targetHostId || !targetDeviceId) {
              return { status: 200, payload: { closed: false, reason: "No open device session." } };
            }
            yield* devices.close({
              threadId,
              hostId: targetHostId,
              deviceId: targetDeviceId,
              ...(body.shutdown === true ? { shutdown: true } : {}),
            });
            return {
              status: 200,
              payload: {
                closed: true,
                hostId: targetHostId,
                deviceId: targetDeviceId,
                shutdown: body.shutdown === true,
              },
            };
          }

          return { status: 404, payload: { error: `Unknown device action: ${action}` } };
        }).pipe(
          Effect.provideService(OrchestratorV2.OrchestratorV2, orchestrator),
          Effect.provideService(DeviceService.DeviceService, devices),
          Effect.catch((error) =>
            Effect.succeed({
              status: 400,
              payload: {
                error:
                  typeof error === "object" && error !== null && "reason" in error
                    ? String((error as { reason?: unknown }).reason)
                    : error instanceof Error
                      ? error.message
                      : String(error),
              },
            }),
          ),
        );

        const result = yield* run;
        return HttpServerResponse.jsonUnsafe(result.payload, { status: result.status });
      }),
    );
  }),
);
