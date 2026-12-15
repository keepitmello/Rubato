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
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { bridgeModuleOf, tryBridge } from "./RubatoMemory.ts";
import * as ServerSettings from "./serverSettings.ts";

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

const AUTH_READ_ACTIONS = new Set(["status", "effort", "usage", "login-state", "custom-models"]);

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
  if (spec.route === "/rubato/auth") {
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

/** Whether the request carries a session allowed to operate this environment. */
export function authorized(
  auth: EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
  scopes: ReadonlyArray<AuthEnvironmentScope> = [AuthOrchestrationOperateScope],
) {
  return auth.authenticateHttpRequest(request).pipe(
    Effect.option,
    Effect.map((session) => Option.isSome(session) &&
      scopes.some((scope) => session.value.scopes.includes(scope))),
  );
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
    const webRequest = yield* HttpServerRequest.toWeb(request);
    const response = yield* tryBridge(spec.file, async () => {
      const module = await loadModule(path.join(path.dirname(bridgeModule), spec.file), spec);
      const service = (module[spec.service] as () => unknown)();
      return (module[spec.handler] as (service: unknown, request: Request) => Promise<Response>)(
        service,
        webRequest,
      );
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

// Settings > General > Browser agent: choose between Aside (macOS) and ego (lite) (macOS + Windows).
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

// Settings > Onboarding ("시작하기"): 5-item checklist status and one-click setup actions.
export const rubatoOnboardingRouteLayer = serviceRouteLayer({
  route: "/rubato/onboarding",
  file: "onboarding/service.mjs",
  service: "onboardingService",
  handler: "handleOnboardingRequest",
  name: "onboarding",
});

// Settings > Models: unified role-based model assignments (Rubato Guide model config).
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
