// @effect-diagnostics nodeBuiltinImport:off
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  mcpClientScopes,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer, type HttpServerRequest } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { CheckpointStore } from "./checkpointing/CheckpointStore.ts";
import { ServerConfig } from "./config.ts";
import { DeviceService } from "./device/DeviceService.ts";
import { ServerEnvironment } from "./environment/ServerEnvironment.ts";
import { OrchestratorMcpService } from "./mcp/OrchestratorMcpService.ts";
import { OrchestratorV2 } from "./orchestration-v2/Orchestrator.ts";
import { ProjectStoreV2 } from "./orchestration-v2/ProjectStore.ts";
import { ThreadLaunchService } from "./orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "./orchestration-v2/ThreadManagementService.ts";
import { PeerForwarding } from "./peer/PeerForwarding.ts";
import { RemoteDelegation } from "./peer/RemoteDelegation.ts";
import { ProjectService } from "./project/ProjectService.ts";
import { ProviderInstanceRegistry } from "./provider/ProviderInstanceRegistry.ts";
import { RubatoThreadImporter } from "./provider/RubatoThreadImporter.ts";
import { rubatoBrowserMirrorRouteLayer } from "./RubatoBrowserMirrorRoute.ts";
import { rubatoCacheWarmingRouteLayer } from "./RubatoCacheWarming.ts";
import { rubatoCompanionRouteLayer } from "./RubatoCompanion.ts";
import { rubatoCompanionModelRouteLayer } from "./RubatoCompanionModel.ts";
import { rubatoCompanionRewindRouteLayer } from "./RubatoCompanionRewind.ts";
import { rubatoDeviceRouteLayer, writeLocalBridgeFile } from "./RubatoDeviceRoute.ts";
import { rubatoExternalCompanionRouteLayer } from "./RubatoExternalCompanion.ts";
import { canManageMemory, rubatoMemoryRouteLayer } from "./RubatoMemory.ts";
import { rubatoMessageRewindRouteLayer } from "./RubatoMessageRewind.ts";
import { peerRouteCoreLayer } from "./RubatoPeerRoute.ts";
import { rubatoPushLayer } from "./RubatoPush.ts";
import { rubatoScheduleRouteLayer } from "./RubatoSchedule.ts";
import * as services from "./RubatoServiceRoute.ts";
import { rubatoSessionPromptRouteLayer } from "./RubatoSessionPrompt.ts";
import { rubatoStatusBoardThreadsRouteLayer } from "./RubatoStatusBoardThreads.ts";
import { rubatoStepRewindRouteLayer } from "./RubatoStepRewind.ts";
import { rubatoThreadForkRouteLayer } from "./RubatoThreadFork.ts";
import { rubatoVoiceRouteLayer } from "./RubatoVoice.ts";
import { ServerRuntimeStartup } from "./serverRuntimeStartup.ts";
import { ServerSettingsService } from "./serverSettings.ts";

vi.mock("./RubatoExternalQueue.ts", () => ({ makeExternalQueue: () => Effect.succeed({}) }));
vi.mock("./RubatoExternalLeads.ts", () => ({ makeExternalLeads: () => Effect.succeed({}) }));

it("requires a device manager for both direct and relayed Memory settings access", () => {
  expect(canManageMemory(AuthStandardClientScopes)).toBe(true);
  expect(canManageMemory(mcpClientScopes("full-access"))).toBe(false);
  for (const scope of [AuthAccessWriteScope, AuthSettingsWriteScope, AuthOrchestrationOperateScope]) {
    expect(canManageMemory(AuthStandardClientScopes.filter(value => value !== scope))).toBe(false);
  }
});

// Exercise actual router mounts and scope checks without a running desktop or
// user checkout. The checkout stubs deliberately return unmasked credentials.
const home = mkdtempSync(path.join(os.tmpdir(), "rubato-http-"));
const routes = Layer.mergeAll(
  services.rubatoAppRouteLayer, services.rubatoAuthRouteLayer, services.rubatoAgentsRouteLayer,
  services.rubatoBrowserAgentRouteLayer, services.rubatoCallRouteLayer, services.rubatoComputerUseRouteLayer,
  services.rubatoModelsRouteLayer, services.rubatoOnboardingRouteLayer, services.rubatoPromptsRouteLayer,
  services.rubatoReportsRouteLayer, services.rubatoSessionStateRouteLayer, services.rubatoSoundsRouteLayer,
  services.rubatoStatsRouteLayer, services.rubatoStatusBoardRouteLayer,
  rubatoMemoryRouteLayer, rubatoCacheWarmingRouteLayer, rubatoVoiceRouteLayer, rubatoCompanionRouteLayer,
  rubatoCompanionModelRouteLayer, rubatoCompanionRewindRouteLayer, rubatoMessageRewindRouteLayer,
  rubatoScheduleRouteLayer, rubatoPushLayer, rubatoExternalCompanionRouteLayer, rubatoSessionPromptRouteLayer,
  rubatoStatusBoardThreadsRouteLayer, rubatoStepRewindRouteLayer, rubatoThreadForkRouteLayer,
  rubatoBrowserMirrorRouteLayer, rubatoDeviceRouteLayer, peerRouteCoreLayer,
);
const dependencies = Layer.mergeAll(
  NodeServices.layer, NodeCrypto.layer,
  Layer.succeed(EnvironmentAuth, {
    issuePairingCredential: ({ label }: { label: string }) =>
      Effect.succeed({ id: label, credential: "one-use", expiresAt: DateTime.makeUnsafe(1_000) }),
    authenticateHttpRequest: (req: HttpServerRequest.HttpServerRequest) => {
      const cookie = req.headers.cookie;
      if (cookie === "desktop") return Effect.succeed({ scopes: AuthStandardClientScopes });
      if (cookie === "restricted") return Effect.succeed({ scopes: [AuthOrchestrationOperateScope] });
      return Effect.fail("no session");
    },
  } as never),
  Layer.succeed(ServerSettingsService, { getSettings: Effect.succeed({ providerInstances: {
    fixture: { driver: "rubato-pi", config: { bridgeModule: path.join(home, "bridge.mjs") } },
  } }) } as never),
  Layer.succeed(ServerConfig, { port: 12345, stateDir: home } as never),
  Layer.succeed(ServerEnvironment, { getDescriptor: Effect.succeed({}), getEnvironmentId: Effect.succeed("test") } as never),
  Layer.succeed(ServerRuntimeStartup, { awaitCommandReady: Effect.never } as never),
  Layer.succeed(HttpServer.HttpServer, { address: { port: 12345 } } as never),
  Layer.succeed(DeviceService, { list: Effect.succeed({ hostStatus: "disabled" }) } as never),
  Layer.succeed(ThreadManagementService, {
    getThreadRecords: () => Effect.succeed({ runs: [], thread: { modelSelection: { instanceId: "rubato-pi" } } }),
    streamDomainEvents: Stream.empty, getShellSnapshot: () => Effect.succeed({ threads: [] }),
  } as never),
  Layer.succeed(ProjectService, { snapshot: Effect.succeed({ projects: [] }) } as never),
  Layer.succeed(ThreadLaunchService, {} as never),
  Layer.succeed(CheckpointStore, {} as never), Layer.succeed(OrchestratorV2, {} as never),
  Layer.succeed(ProjectStoreV2, {} as never), Layer.succeed(SqlClient.SqlClient, {} as never),
  Layer.succeed(ProviderInstanceRegistry, {} as never), Layer.succeed(RubatoThreadImporter, {} as never),
  Layer.succeed(OrchestratorMcpService, {
    delegateTask: (_scope: unknown, input: unknown) => Effect.succeed(input),
  } as never), Layer.succeed(PeerForwarding, {} as never),
  Layer.succeed(RemoteDelegation, {} as never),
);
function createRouter() {
  return HttpRouter.toWebHandler(routes.pipe(Layer.provideMerge(dependencies)), { disableLogger: true });
}
let router: ReturnType<typeof createRouter>;
const checkout = [
  "app", "auth", "agents", "browser-agent", "call", "computer-use", "models", "onboarding",
  "prompts", "reports", "session-state", "sounds", "stats", "status-board", "memory", "companion", "schedule", "push",
];
const reply = `const reply = async request => Response.json({
  forwarded: request.headers.has("authorization"), bot: { token: "private-bot" }, fishKey: "private-fish",
  token: "ticket", job: { token: "job" },
  shortcutToken: "private-shortcut", access_token: "private-access", refreshToken: "private-refresh",
  apiKey: { preview: "masked" }, openaiApiKey: "private-api", pairing: { code: "PAIR" },
  oauth: { access: "private-access", refresh: "private-refresh" }, message: "access_token=private-url"
});`;
let authorization: string;
beforeAll(async () => {
  vi.spyOn(os, "homedir").mockReturnValue(home);
  for (const name of [...checkout, "voice", "browser-mirror", "external-companion"]) mkdirSync(path.join(home, name));
  for (const name of checkout) {
    const stem = name.replace(/(^|-)(.)/g, (_, _prefix, letter: string) => letter.toUpperCase());
    const file = name === "session-state" ? "session-state-service.mjs" : `${name}/service.mjs`;
    writeFileSync(path.join(home, file), `${reply}
      export const ${stem.charAt(0).toLowerCase() + stem.slice(1)}Service = () => ({});
      export const handle${stem}Request = (_, req) => reply(req);`);
  }
  writeFileSync(path.join(home, "bridge.mjs"), `${reply}
    export const handleCacheWarmingRequest = reply, handleAutoCompactRequest = reply;`);
  writeFileSync(path.join(home, "voice/runtime.mjs"), `${reply}
    export const createVoiceRuntime = () => ({ handleSettings: reply, acceptsToken: () => false,
      handle: reply, close() {} });`);
  writeFileSync(path.join(home, "browser-mirror/service.mjs"),
    `export const defaultBrowserMirrorService = { getStatus: () => ({ ok: true }) };`);
  writeFileSync(path.join(home, "external-companion/service.mjs"),
    `export const gateway = () => ({ handle: (request, io, management) =>
      Response.json({ management, tokens: request.method === "POST" ? { mcp: "once" } : undefined }) });`);
  router = createRouter();
  await router.handler(new Request("http://fixture/rubato/auth/status"));
  const discovery = JSON.parse(readFileSync(path.join(home, ".rubato/t3-local-bridge.json"), "utf8"));
  authorization = `Bearer ${discovery.token}`;
});
afterAll(async () => {
  await router?.dispose();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});
function send(route: string, headers: Record<string, string>, method = "POST") {
  return router.handler(new Request(`http://fixture/rubato/${route}`, {
    method, headers: { ...headers, "content-type": "application/json" },
    ...(method === "POST" ? { body: "{}" } : {}),
  }));
}

it("passes through empty and non-JSON responses, redacting structured JSON errors", async () => {
  const empty = new Response(null, { status: 204, headers: { "content-type": "application/json" } });
  expect(await services.bridgeSettingsResponse(empty)).toBe(empty);
  const text = new Response("ready");
  expect(await (await services.bridgeSettingsResponse(text)).text()).toBe("ready");
  const problem = Response.json({ accessToken: "private-access" }, {
    status: 400, headers: { "content-type": "application/problem+json; charset=utf-8" },
  });
  const response = await services.bridgeSettingsResponse(problem);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ accessToken: "[redacted]" });
});

it("publishes current bridge discovery despite a stale temporary file from the same pid", () => {
  const file = path.join(home, ".rubato/t3-local-bridge.json");
  const stale = `${file}.${process.pid}.tmp`;
  writeFileSync(stale, "stale");
  writeLocalBridgeFile(43210);
  expect(JSON.parse(readFileSync(file, "utf8")).url).toBe("http://127.0.0.1:43210");
  expect(readFileSync(stale, "utf8")).toBe("stale");
});

it("passes the explicitly selected remote project to the delegation target", async () => {
  const response = await router.handler(new Request("http://fixture/rubato/peer/delegate", {
    method: "POST", headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ threadId: "local-thread", environmentId: "remote", projectId: "chosen-project", task: "Run the tests" }),
  }));
  expect(response.status).toBe(200);
  const input = await response.json();
  expect(input).toHaveProperty("target", { environmentId: "remote", projectId: "chosen-project" });
  expect(input).not.toHaveProperty("projectId");
});

it("issues one-use phone links only to the bridge even when simulator support is disabled", async () => {
  expect((await send("device/pair", {})).status).toBe(401);
  expect((await send("device/pair", { cookie: "restricted" })).status).toBe(403);
  expect((await send("device/pair", { authorization })).status).toBe(400);
  const result = await router.handler(new Request("http://fixture/rubato/device/pair", {
    method: "POST", headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ label: "Phone" }),
  }));
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.json()).toEqual({ id: "Phone", credential: "one-use", expiresAt: new Date(1_000).toISOString() });
});

it.each([
  ...checkout.map(name => `${name}/status`), "cache-warming", "auto-compact", "voice/settings/status",
  "voice/status", "board-threads", "browser-mirror/status", "external-companions", "external-companions/test/setup",
])("accepts only authenticated requests for %s", async route => {
  expect((await send(route, {})).status).toBe(401);
  expect((await send(route, { authorization: "Bearer wrong" })).status).toBe(401);
  const response = await send(route, { authorization });
  expect(response.status).toBe(200);
  expect(await response.json()).not.toMatchObject({ forwarded: true });
});

it.each(["thread-fork", "session-prompts/thread", "companion-room/model", "companion-room/rewind",
  "message-rewind/target", "step-rewind", "step-rewind/batch", "step-rewind/continue", "device/list", "peer/unknown"
])("reaches input validation but never mutates state for %s", async route => {
  expect((await send(route, {})).status).toBe(401);
  expect((await send(route, { authorization })).status).toBe(route === "peer/unknown" ? 404 : 400);
});

it.each(["auth/status", "companion/telegram", "companion/telegram-set-token", "voice/settings/status",
  "voice/settings/save", "memory/search-config", "onboarding/status"])("redacts credentials, not metadata, on %s", async route => {
  const response = await send(route, { authorization, cookie: "desktop" });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({ apiKey: { preview: "masked" }, pairing: { code: "PAIR" }, forwarded: false });
  expect(JSON.stringify(body).includes("private-")).toBe(false);
});

it("preserves T3 scope checks, desktop copy and one-time external creation", async () => {
  expect((await send("memory/status", { cookie: "restricted" })).status).toBe(403);
  for (const route of ["app/restart-app", "auth/login", "external-companions"]) {
    expect((await send(route, { cookie: "restricted" })).status).toBe(401);
    expect((await send(route, { authorization })).status).toBe(200);
  }
  expect(await (await send("voice/settings/status", { cookie: "desktop" })).json()).toMatchObject({ shortcutToken: "private-shortcut" });
  expect(await (await send("external-companions", { authorization })).json()).toMatchObject({ management: true, tokens: { mcp: "once" } });
  expect(await (await send("external-companions", { authorization }, "GET")).json()).toEqual({ management: true });
});

it("preserves restart tracking and one-time call tickets without exposing stored credentials", async () => {
  for (const route of ["app/restart-status", "call/dial", "call/answer", "call/live"]) {
    const body = await (await send(route, { authorization })).json();
    expect(body).toMatchObject({
      token: route === "call/live" ? "[redacted]" : "ticket",
      job: { token: route === "app/restart-status" ? "job" : "[redacted]" },
    });
    expect(JSON.stringify(body).includes("private-")).toBe(false);
  }
});
