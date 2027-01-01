// @effect-diagnostics nodeBuiltinImport:off
import { randomBytes, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import * as ServerSettings from "./serverSettings.ts";

// One process-local capability, published by writeLocalBridgeFile at server startup.
const bridgeToken = randomBytes(24).toString("hex");
const bridgeHeader = Buffer.from(`Bearer ${bridgeToken}`);

export function rubatoLocalBridgeToken(): string {
  return bridgeToken;
}

export function isLocalBridgeAuthorized(request: HttpServerRequest.HttpServerRequest): boolean {
  const header = request.headers.authorization;
  if (typeof header !== "string" || header.length !== bridgeHeader.length) return false;
  const supplied = Buffer.from(header);
  return supplied.length === bridgeHeader.length && timingSafeEqual(supplied, bridgeHeader);
}

export function bridgeModuleOf(
  settings: { readonly providerInstances?: unknown },
  path: Path.Path,
): string | undefined {
  const instances = settings.providerInstances;
  if (!instances || typeof instances !== "object") return undefined;
  for (const instance of Object.values(instances as Record<string, unknown>)) {
    if (!instance || typeof instance !== "object") continue;
    const { driver, config } = instance as { driver?: unknown; config?: unknown };
    if (driver !== "rubato-pi" || !config || typeof config !== "object") continue;
    const bridge = (config as { bridgeModule?: unknown }).bridgeModule;
    if (typeof bridge === "string" && path.isAbsolute(bridge)) return bridge;
  }
  return undefined;
}

export class RubatoBridgeError extends Schema.TaggedError<RubatoBridgeError>()("RubatoBridgeError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

export const tryBridge = <A>(operation: string, run: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new RubatoBridgeError({ operation, cause }) });

// Settings pages that talk to the Rubato checkout: Providers (`rubato auth`),
// General (version, update check, restart) and Scheduled Tasks (RubatoSchedule.ts), Stats, and
// the Agents panel's conversations (`/rubato/agents`). The work happens in a module found
// next to the bridge module the Rubato provider is wired to: the checkout that
// runs the sessions answers for them. A route only authenticates and hands the
// request over.
export interface ServiceSpec {
  /** Route prefix, e.g. "/rubato/auth". */
  readonly route: `/${string}`;
  /** Module path relative to the bridge module's directory. */
  readonly file: string;
  /** Export that returns the shared service instance. */
  readonly service: string;
  /** Export that answers one web Request. */
  readonly handler: string;
  /** Word for error messages: "auth", "app". */
  readonly name: string;
}

type ServiceModule = Record<string, unknown>;
const modules = new Map<string, Promise<ServiceModule>>();

function loadModule(file: string, spec: ServiceSpec): Promise<ServiceModule> {
  let loaded = modules.get(file);
  if (!loaded) {
    loaded = import(/* @vite-ignore */ pathToFileURL(file).href).then((module: unknown) => {
      if (
        !module ||
        typeof module !== "object" ||
        typeof (module as ServiceModule)[spec.service] !== "function" ||
        typeof (module as ServiceModule)[spec.handler] !== "function"
      )
        throw new Error(`Invalid Rubato ${spec.name} module`);
      return module as ServiceModule;
    });
    loaded.catch(() => modules.delete(file));
    modules.set(file, loaded);
  }
  return loaded;
}

function serviceRouteLayer(spec: ServiceSpec) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const path = yield* Path.Path;
      return HttpRouter.add("*", `${spec.route}/*`, handle(spec, auth, serverSettings, path));
    }),
  );
}

const AUTH_READ_ACTIONS = new Set(["provider-status", "status", "effort", "usage", "login-state", "custom-models"]);

function requiredScopesForService(spec: ServiceSpec, action: string | undefined): ReadonlyArray<AuthEnvironmentScope> {
  if (spec.route === "/rubato/app") {
    if (action === "restart-app" || action === "update-app" || action === "tailscale-install" || action === "tailscale-open") {
      return [AuthEnvironmentMaintainScope];
    }
    if (action === "restart-status" || action === "update-status" || action === "restart-now") {
      return [AuthEnvironmentMaintainScope, AuthOrchestrationOperateScope];
    }
    return [AuthOrchestrationOperateScope];
  }
  if (spec.route === "/rubato/onboarding" && action !== "status" && action !== "progress") {
    return [AuthEnvironmentMaintainScope];
  }
  if (spec.route === "/rubato/auth") {
    if (action === "install-provider") return [AuthEnvironmentMaintainScope];
    if (action && AUTH_READ_ACTIONS.has(action)) {
      return [AuthOrchestrationOperateScope, AuthProvidersManageScope];
    }
    if (action === "set-effort") {
      return [AuthSettingsWriteScope, AuthProvidersManageScope];
    }
    return [AuthProvidersManageScope];
  }
  return [AuthOrchestrationOperateScope];
}

function handle(
  spec: ServiceSpec,
  auth: EnvironmentAuth["Service"],
  serverSettings: ServerSettings.ServerSettingsService["Service"],
  path: Path.Path,
) {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const action = Option.getOrUndefined(HttpServerRequest.toURL(request))?.pathname.split("/").filter(Boolean).at(-1);
    const scopes = requiredScopesForService(spec, action);
    if (!(yield* authorized(auth, request, scopes))) return HttpServerResponse.empty({ status: 401 });
    return yield* answerFromService(spec, serverSettings, path, request);
  });
}

/** The local capability is independent of T3 sessions; never widen their scopes. */
export function authorized(
  auth: EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
  scopes: ReadonlyArray<AuthEnvironmentScope> = [AuthOrchestrationOperateScope],
) {
  if (isLocalBridgeAuthorized(request)) return Effect.succeed(true);
  return auth.authenticateHttpRequest(request).pipe(
    Effect.option,
    Effect.map((session) => Option.isSome(session) &&
      scopes.some((scope) => session.value.scopes.includes(scope))),
  );
}

/** Keep the bridge bearer out of checkout modules, including their error reports. */
export function serviceRequest(request: HttpServerRequest.HttpServerRequest) {
  return HttpServerRequest.toWeb(request).pipe(Effect.map((web) => {
    const headers = new Headers(web.headers);
    headers.delete("x-rubato-local-bridge");
    if (!isLocalBridgeAuthorized(request)) {
      return web.headers.has("x-rubato-local-bridge") ? new Request(web, { headers }) : web;
    }
    headers.delete("authorization");
    headers.delete("cookie");
    headers.set("x-rubato-local-bridge", "1");
    return new Request(web, { headers });
  }));
}

// Telegram and Voice expose copyable credentials to Settings. Agent reads and
// write acknowledgements need presence only. Preserve nulls, masked preview
// objects and pairing codes. Job IDs and single-use call tickets aren't secrets
// from the settings stores, so leave those protocols alone.
const credential = /(?:api[_-]?key|fishKey|token|secret|password|authorization|cookie|private[_-]?key|^access|^refresh)$/i;

export async function bridgeSettingsResponse(response: Response, ticket?: "call" | "app"): Promise<Response> {
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!response.body || (type !== "application/json" && !type?.endsWith("+json"))) return response;
  const data: unknown = await response.json();
  const app = ticket === "app" ? data as { job?: unknown; result?: unknown } | null : null;
  const body = JSON.stringify(data, function (key, value: unknown) {
    if (typeof value !== "string") return value;
    const issue = ticket && key === "token" && (this === data || this === app?.job || this === app?.result);
    if (!issue && credential.test(key) && value) return "[redacted]";
    return value
      .replaceAll(bridgeToken, "[redacted]")
      .replace(/Bearer\s+[\w.~+/=-]+|\b\d{5,}:[\w-]{20,}|\bsk-[\w-]{12,}|\bya29\.[\w.-]+/gi, "[redacted]")
      .replace(/((?:api[_-]?key|(?:access|refresh|bot|setup)[_-]?token|fishKey|password|client[_-]?secret)["']?\s*[:=]\s*["']?)[^\s,"'&}]+/gi, "$1[redacted]")
      .replace(/(https?:\/\/)[^/\s@]+@/g, "$1[redacted]@");
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("cache-control", "no-store");
  return new Response(body, { status: response.status, headers });
}

/** Hands an authenticated request to the spec's module in the Rubato checkout. */
export function answerFromService(
  spec: ServiceSpec,
  serverSettings: ServerSettings.ServerSettingsService["Service"],
  path: Path.Path,
  request: HttpServerRequest.HttpServerRequest,
) {
  return Effect.gen(function* () {
    const settings = yield* serverSettings.getSettings.pipe(Effect.option);
    const bridgeModule = Option.isSome(settings) ? bridgeModuleOf(settings.value, path) : undefined;
    if (!bridgeModule)
      return HttpServerResponse.jsonUnsafe(
        {
          error: {
            code: `${spec.name}-not-configured`,
            message: "The Rubato provider is not configured on this Mac.",
          },
        },
        { status: 503 },
      );
    const webRequest = yield* serviceRequest(request);
    const response = yield* tryBridge(spec.file, async () => {
      const module = await loadModule(path.join(path.dirname(bridgeModule), spec.file), spec);
      const service = (module[spec.service] as () => unknown)();
      const result = await (module[spec.handler] as (service: unknown, request: Request) => Promise<Response>)(
        service,
        webRequest,
      );
      if (!isLocalBridgeAuthorized(request)) return result;
      const action = new URL(webRequest.url).pathname.split("/").filter(Boolean).at(-1);
      const ticket = spec.route === "/rubato/app" ? "app" :
        spec.route === "/rubato/call" && (action === "dial" || action === "answer") ? "call" : undefined;
      return bridgeSettingsResponse(result, ticket);
    }).pipe(
      Effect.orElseSucceed(() =>
        Response.json(
          {
            error: {
              code: `${spec.name}-failed`,
              message: `The Rubato ${spec.name} service failed to load.`,
            },
          },
          { status: 500 },
        ),
      ),
    );
    return HttpServerResponse.fromWeb(response);
  });
}

export const rubatoAuthRouteLayer = serviceRouteLayer({
  route: "/rubato/auth",
  file: "auth/service.mjs",
  service: "authService",
  handler: "handleAuthRequest",
  name: "auth",
});

export const rubatoAppRouteLayer = serviceRouteLayer({
  route: "/rubato/app",
  file: "app/service.mjs",
  service: "appService",
  handler: "handleAppRequest",
  name: "app",
});

// The Agents panel's rows, the composer's Speed Index and the context ring's cache, per
// thread (session-state.mjs): upstream's V2 contract has no place for them.
export const rubatoSessionStateRouteLayer = serviceRouteLayer({
  route: "/rubato/session-state",
  file: "session-state-service.mjs",
  service: "sessionStateService",
  handler: "handleSessionStateRequest",
  name: "session-state",
});

// The Agents panel: one agent's conversation, and stopping or messaging it.
export const rubatoAgentsRouteLayer = serviceRouteLayer({
  route: "/rubato/agents",
  file: "agents/service.mjs",
  service: "agentsService",
  handler: "handleAgentsRequest",
  name: "agents",
});

// Settings > General > Behavior: the Mac's alert sounds a notification can play (sound-edits.mjs).
export const rubatoSoundsRouteLayer = serviceRouteLayer({
  route: "/rubato/sounds",
  file: "sounds/service.mjs",
  service: "soundsService",
  handler: "handleSoundsRequest",
  name: "sounds",
});

// Error reports (reports-edits.mjs): the provider status banner's error and its "Send logs".
export const rubatoReportsRouteLayer = serviceRouteLayer({
  route: "/rubato/reports",
  file: "reports/service.mjs",
  service: "reportsService",
  handler: "handleReportsRequest",
  name: "reports",
});

// The Stats page (stats-edits.mjs): what the local session logs say, read off the event loop.
export const rubatoStatsRouteLayer = serviceRouteLayer({
  route: "/rubato/stats",
  file: "stats/service.mjs",
  service: "statsService",
  handler: "handleStatsRequest",
  name: "stats",
});

// Settings > Prompts: user-level ~/.rubato/AGENTS.md and lead system prompt override (prompts-edits.mjs).
export const rubatoPromptsRouteLayer = serviceRouteLayer({
  route: "/rubato/prompts",
  file: "prompts/service.mjs",
  service: "promptsService",
  handler: "handlePromptsRequest",
  name: "prompts",
});

// Voice calls with companions: the person dials, answers, declines and hangs up; the call service
// in harness/companion/call-agent owns the calls (src/call/service.mjs, call-edits.mjs).
export const rubatoCallRouteLayer = serviceRouteLayer({
  route: "/rubato/call",
  file: "call/service.mjs",
  service: "callService",
  handler: "handleCallRequest",
  name: "call",
});

// Settings > General > Browser agent: ego (lite) by default, Aside on request.
export const rubatoBrowserAgentRouteLayer = serviceRouteLayer({
  route: "/rubato/browser-agent",
  file: "browser-agent/service.mjs",
  service: "browserAgentService",
  handler: "handleBrowserAgentRequest",
  name: "browser-agent",
});

// Settings > Models > Computer use: per-tier model and effort config for macOS Cua Driver worker.
export const rubatoComputerUseRouteLayer = serviceRouteLayer({
  route: "/rubato/computer-use",
  file: "computer-use/service.mjs",
  service: "computerUseService",
  handler: "handleComputerUseRequest",
  name: "computer-use",
});

// Shared setup and migration actions for the onboarding conversation and manual controls.
export const rubatoOnboardingRouteLayer = serviceRouteLayer({
  route: "/rubato/onboarding",
  file: "onboarding/service.mjs",
  service: "onboardingService",
  handler: "handleOnboardingRequest",
  name: "onboarding",
});

// Settings > Models: unified role-based model assignments.
export const rubatoModelsRouteLayer = serviceRouteLayer({
  route: "/rubato/models",
  file: "models/service.mjs",
  service: "modelsService",
  handler: "handleModelsRequest",
  name: "models",
});

// The status board (status-board-edits.mjs): every team and subagent in the app's projects,
// read off disk with each member's last activity (src/status-board/scan.mjs).
export const rubatoStatusBoardRouteLayer = serviceRouteLayer({
  route: "/rubato/status-board",
  file: "status-board/service.mjs",
  service: "statusBoardService",
  handler: "handleStatusBoardRequest",
  name: "status-board",
});
