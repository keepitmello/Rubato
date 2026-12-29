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
  OrchestratorMcpFailure,
  ThreadId,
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
import * as sessions from "./provider/RubatoPiSessions.ts";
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
const remoteProject = { id: "windows-home", title: "home", workspaceRoot: "C:\\Users\\me" };
const forward = vi.fn((_scope: unknown, tool: { name: string }, environmentId: string, input: unknown) => {
  if (environmentId !== "linked") return Effect.fail(new OrchestratorMcpFailure({
    code: "invalid_request", message: `This environment is not linked to ${environmentId}. t3_environment_links lists the linked ones.`,
  }));
  switch (tool.name) {
    case "t3_project_list":
      return Effect.succeed({ projects: [remoteProject], nextCursor: null });
    case "orchestrator_capabilities":
      return Effect.succeed({ providers: [
        { providerInstanceId: "disabled", canRunChildTask: false, models: [] },
        { providerInstanceId: "rubato", driverKind: "rubato-pi", canRunChildTask: true,
          models: [{ id: "remote-model", options: ["verbose"] }], omittedModels: 3 },
      ] });
    case "t3_project_create":
      return Effect.succeed({ id: "new-id", ...(input as object) });
    default: throw new Error(`Unexpected call: ${tool.name}`);
  }
});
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
    getThreadRecords: (threadId: string) => Effect.succeed({
      runs: [{ id: `run-${threadId}`, status: "running", ordinal: 1, rootNodeId: "root", providerInstanceId: "active-provider" }],
      thread: { modelSelection: { instanceId: "previous-provider" } },
    }),
    streamDomainEvents: Stream.empty, getShellSnapshot: () => Effect.succeed({ threads: [] }),
  } as never),
  Layer.succeed(ProjectService, {
    snapshot: Effect.succeed({ projects: [] }), listPage: () => Effect.succeed({ projects: [], nextCursor: null }),
  } as never),
  Layer.succeed(ThreadLaunchService, {} as never),
  Layer.succeed(CheckpointStore, {} as never), Layer.succeed(OrchestratorV2, {} as never),
  Layer.succeed(ProjectStoreV2, {} as never), Layer.succeed(SqlClient.SqlClient, {} as never),
  Layer.succeed(ProviderInstanceRegistry, {} as never), Layer.succeed(RubatoThreadImporter, {} as never),
  Layer.succeed(OrchestratorMcpService, {
    delegateTask: (scope: { thread: unknown }, input: { task: string }) =>
      input.task === "unmatched" ? Effect.fail(new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "No project there has this repository (github.com/owner/charts). Pass target.projectId; t3_project_list with this environmentId lists them. To bring the repository there, use t3_project_clone and then t3_project_create with this environmentId.",
      })) : Effect.succeed({ ...input, caller: scope.thread }),
  } as never), Layer.succeed(PeerForwarding, {
    links: () => Effect.succeed({ environmentId: "test", links: [
      { environmentId: "linked", label: "desktop", status: "reachable", access: "full-access", lastError: null },
    ], notListed: "Call t3_environment_link" }),
    call: forward,
  } as never),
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

function peer(action: string, body: Record<string, unknown> = {}) {
  return router.handler(new Request(`http://fixture/rubato/peer/${action}`, {
    method: "POST", headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

it("passes the explicitly selected remote project to the delegation target", async () => {
  const response = await peer("delegate", { threadId: "local-thread", environmentId: "remote", projectId: "chosen-project", task: "Run the tests" });
  expect(response.status).toBe(200);
  const input = await response.json();
  expect(input).toHaveProperty("target", { environmentId: "remote", projectId: "chosen-project" });
  expect(input).not.toHaveProperty("projectId");
  expect(input).toHaveProperty("mode", "async");
});

it("discovers a runnable provider and project, then delegates with the exact bound parent, not another active thread", async () => {
  const match = vi.spyOn(sessions, "appThreadOfSession").mockImplementation((id) =>
    Effect.succeed(id === "engine" ? ThreadId.make("bound-thread") : null));
  try {
    const directory = await peer("links", { sessionId: "engine", search: "remote" });
    const { links } = await directory.json() as { links: Array<{ environmentId: string; projects: { projectId: string }[];
      providers: { providerInstanceId: string; driverKind: string; models: string[] }[] }> };
    expect(links[0]?.providers).toEqual([{
      providerInstanceId: "rubato", driverKind: "rubato-pi", models: ["remote-model"], omittedModels: 3,
    }]);
    const { environmentId, projects, providers } = links[0]!;
    const { providerInstanceId, driverKind, models } = providers[0]!;
    const target = { environmentId, projectId: projects[0]!.projectId, providerInstanceId, driverKind, model: models[0] };
    const response = await peer("delegate", {
      ...target, task: "윈도우에서 검증해 줘", sessionId: "engine", threadId: "unrelated-thread", background: false,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      task: "윈도우에서 검증해 줘", mode: "wait", target,
      caller: { threadId: "bound-thread", providerInstanceId: "active-provider", providerSessionId: "run-bound-thread" },
    });
    const stale = await peer("delegate", { ...target, task: "do not start", sessionId: "missing", threadId: "unrelated-thread" });
    expect(stale.status).toBe(404);
    expect(await stale.text()).toContain("No local Rubato conversation");
    const outside = await peer("delegate", { ...target, task: "do not start" });
    expect(outside.status).toBe(404);
    expect(await outside.text()).toContain("outside a Rubato conversation");
  } finally { match.mockRestore(); }
});

it("only matches by repository when projectId was omitted, and returns actionable choices on failure", async () => {
  const request = { threadId: "thread", task: "run", environmentId: "linked" };
  expect(await (await peer("delegate", request)).json()).toHaveProperty("target", { environmentId: "linked" });
  expect((await peer("delegate", { ...request, projectId: " " })).status).toBe(400);
  expect((await peer("delegate", { ...request, environmentId: "test" })).status).toBe(400);
  const response = await peer("delegate", { ...request, task: "unmatched" });
  expect(response.status).toBe(400);
  const text = await response.text();
  for (const hint of ["github.com/owner/charts", "peer_projects", "peer_work_location", "targetWorkspaceRoot", remoteProject.id]) {
    expect(text).toContain(hint);
  }
  expect(text).not.toMatch(/t3_|target\.projectId|delegate_task/);
});

it("keeps server IDs when a window has a different saved ID, and registers folders on the linked machine once", async () => {
  const desktopView = {
    environments: [
      { environmentId: "test", label: "Mac", phase: "connected" },
      { environmentId: "saved", label: "desktop", phase: "available" },
      { environmentId: "ssh", label: "WSL", phase: "connected" },
    ],
    projects: [{ environmentId: "saved", projectId: "stale" }, { environmentId: "ssh", projectId: "work" }],
  };
  const poll = peer("client_poll", { timeoutMs: 3000 });
  const result = peer("projects");
  const { request } = await (await poll).json() as { request: { id: string; command: { kind: string } } };
  expect(request.command.kind).toBe("list_work_locations");
  await peer("client_reply", { id: request.id, ok: true, data: desktopView });
  const directory = await (await result).json();
  expect(directory).toMatchObject({
    environments: [
      { environmentId: "test", canDelegate: false, workLocationConnected: true },
      { environmentId: "ssh", canDelegate: false, workLocationConnected: true },
      { environmentId: "linked", canDelegate: true, workLocationConnected: false },
    ],
    projects: [{ environmentId: "ssh", projectId: "work" }, { environmentId: "linked", projectId: remoteProject.id }],
  });
  forward.mockClear();
  const createPoll = peer("client_poll", { timeoutMs: 3000 });
  const createPromise = peer("work_location", {
    operation: "create_project", targetEnvironmentId: "linked", targetWorkspaceRoot: "C:\\Users\\me\\charts",
  });
  const { request: createList } = await (await createPoll).json() as { request: { id: string; command: { kind: string } } };
  expect(createList.command.kind).toBe("list_work_locations");
  await peer("client_reply", { id: createList.id, ok: true, data: desktopView });
  const create = await createPromise;
  expect(await create.json()).toEqual({ created: true, project: {
    projectId: "new-id", environmentId: "linked", title: "charts", workspaceRoot: "C:\\Users\\me\\charts",
  } });
  expect(forward).toHaveBeenCalledTimes(1);
  expect(forward.mock.calls[0]?.[2]).toBe("linked");
  const unlinked = await peer("capabilities", { environmentId: "saved" });
  expect(await unlinked.text()).toMatch(/not linked to saved.*peer_links.*linked.*desktop/);
});

it("forwards file sync preferences and source-only pause/resume to the desktop", async () => {
  const poll = async () => (await (await peer("client_poll", { timeoutMs: 3000 })).json() as {
    request: { id: string; command: { kind: string } };
  }).request;
  for (const operation of ["pause_sync", "resume_sync", "link"]) {
    const first = poll();
    const result = peer("work_location", { operation, sourceProjectId: "local",
      ...(operation === "link" ? { targetEnvironmentId: "ssh", targetProjectId: "work", syncFiles: false } : {}) });
    let request = await first;
    if (operation === "link") {
      expect(request.command.kind).toBe("list_work_locations");
      await peer("client_reply", { id: request.id, ok: true, data: {
        environments: [{ environmentId: "ssh", label: "Linux", phase: "connected" }], projects: [],
      } });
      request = await poll();
      expect(request.command).toMatchObject({ kind: "link_work_location", syncFiles: false, targetProjectId: "work" });
    } else expect(request.command).toEqual({ kind: operation, sourceProjectId: "local" });
    await peer("client_reply", { id: request.id, ok: true, data: { key: "book" } });
    expect((await result).status).toBe(200);
  }
});

it("does not equate a linked peer with a different connected desktop just because their labels match", async () => {
  const view = {
    environments: [{ environmentId: "other", label: "desktop", phase: "connected" }], projects: [],
  };
  for (const [targetEnvironmentId, reason] of [
    ["desktop", "Ambiguous machine label"],
    ["linked", "not connected as a desktop work location"],
  ] as const) {
    const poll = peer("client_poll", { timeoutMs: 3000 });
    const result = peer("work_location", { operation: "link", targetEnvironmentId, sourceProjectId: "local" });
    const { request } = await (await poll).json() as { request: { id: string; command: { kind: string } } };
    expect(request.command.kind).toBe("list_work_locations");
    await peer("client_reply", { id: request.id, ok: true, data: view });
    const response = await result;
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(reason);
  }
});

it("keeps linked projects usable if the desktop or the model query fails", async () => {
  const poll = peer("client_poll", { timeoutMs: 3000 });
  const result = peer("projects");
  const { request } = await (await poll).json() as { request: { id: string } };
  await peer("client_reply", { id: request.id, ok: false, error: "Window closed" });
  expect(await (await result).json()).toMatchObject({
    workLocationsError: "Window closed", projects: [{ projectId: remoteProject.id }],
  });
  const original = forward.getMockImplementation()!;
  forward.mockImplementation((scope, tool, id, args) => tool.name === "orchestrator_capabilities"
    ? Effect.fail(new OrchestratorMcpFailure({ code: "provider_unavailable", message: "Provider offline." }))
    : original(scope, tool, id, args));
  try {
    const partial = await peer("links");
    expect(await partial.json()).toMatchObject({
      links: [{ projects: [{ projectId: remoteProject.id }], modelsError: expect.stringContaining("peer_capabilities") }],
    });
  } finally { forward.mockImplementation(original); }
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
