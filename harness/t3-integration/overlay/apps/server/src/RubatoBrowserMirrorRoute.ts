// Rubato: HTTP route for Browser Agent live mirroring, interactive takeover, and recording.
// Accepts both web auth (GUI panel) and local bridge Bearer token (browser_agent workers).
// @effect-diagnostics nodeBuiltinImport:off
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { isLocalBridgeAuthorized } from "./RubatoDeviceRoute.ts";
import { bridgeModuleOf, tryBridge } from "./RubatoMemory.ts";
import { authorized } from "./RubatoServiceRoute.ts";
import * as ServerSettings from "./serverSettings.ts";

interface BrowserMirrorServiceLike {
  readonly sessionStart: (input?: Record<string, unknown>) => unknown;
  readonly sessionStop: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly getStatus: () => unknown;
  readonly desktopAction: (action: string, input: Record<string, unknown>) => Promise<unknown>;
  readonly registerWorker?: (input: Record<string, unknown>) => unknown;
  readonly activeWorkers?: (interactive: boolean) => unknown;
  readonly workerDecision: (input: Record<string, unknown>) => unknown;
  readonly stopDesktopWorker?: (input: Record<string, unknown>) => unknown;
  readonly getWorkerProgress?: (input?: Record<string, unknown>) => unknown;
  readonly captureFrame: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly sendInput: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly startRecording: (input?: Record<string, unknown>) => Promise<unknown>;
  readonly stopRecording: () => Promise<unknown>;
}

const loadedServices = new Map<string, Promise<BrowserMirrorServiceLike>>();

function loadMirrorService(file: string): Promise<BrowserMirrorServiceLike> {
  let pending = loadedServices.get(file);
  if (!pending) {
    pending = import(/* @vite-ignore */ pathToFileURL(file).href).then((mod: unknown) => {
      const svc = (mod as { defaultBrowserMirrorService?: BrowserMirrorServiceLike })
        ?.defaultBrowserMirrorService;
      if (!svc || typeof svc.getStatus !== "function") {
        throw new Error("Invalid Rubato browser-mirror module");
      }
      return svc;
    });
    pending.catch(() => loadedServices.delete(file));
    loadedServices.set(file, pending);
  }
  return pending;
}

const interactiveActions = new Set([
  "worker-active", "worker-approve", "worker-reject", "worker-reconcile", "worker-confirm-complete", "worker-end",
]);

export function workerAccess(auth: EnvironmentAuth["Service"], request: HttpServerRequest.HttpServerRequest, action: string) {
  return Effect.gen(function* () {
    const interactive = yield* authorized(auth, request);
    return { interactive, allowed: interactive || (!interactiveActions.has(action) && isLocalBridgeAuthorized(request)) };
  });
}

export function handleWorkerAction(service: BrowserMirrorServiceLike, action: string, body: Record<string, unknown>, interactive: boolean) {
  if (action === "worker-register") return service.registerWorker?.(body) ?? { ok: false };
  if (action === "worker-active") return interactive ? service.activeWorkers?.(true) : { ok: false };
  if (action === "worker-progress") return service.getWorkerProgress?.({ progressPath: body.progressPath, interactive }) ?? { ok: false };
  if (action === "worker-decision") return service.workerDecision(body);
  if ("progressPath" in body) return { ok: false };
  const { jobId, token, sessionKey, generation, approvalId } = body;
  const input = { jobId, token, sessionKey, generation, approvalId };
  if (action === "worker-stop") return service.stopDesktopWorker?.(input) ?? { ok: false };
  if (!interactive || !interactiveActions.has(action)) return { ok: false };
  return service.desktopAction(action, input);
}

export const rubatoBrowserMirrorRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const pathSvc = yield* Path.Path;
    const settings = yield* ServerSettings.ServerSettingsService;

    return HttpRouter.add(
      "POST",
      "/rubato/browser-mirror/:action",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = Option.getOrUndefined(HttpServerRequest.toURL(request));
        const action = url?.pathname.split("/").filter(Boolean).at(-1) ?? "";
        const access = yield* workerAccess(auth, request, action);
        if (!access.allowed) return HttpServerResponse.empty({ status: 401 });
        const body = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
          string,
          unknown
        >;

        const currentSettings = yield* settings.getSettings.pipe(Effect.option);
        const bridgeModule = Option.isSome(currentSettings)
          ? bridgeModuleOf(currentSettings.value, pathSvc)
          : undefined;
        const serviceFile = bridgeModule
          ? pathSvc.join(pathSvc.dirname(bridgeModule), "browser-mirror/service.mjs")
          : null;
        if (!serviceFile) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: "Rubato browser-mirror module is unavailable." },
            { status: 503 },
          );
        }

        const result = yield* tryBridge("browser-mirror", async () => {
          const service = await loadMirrorService(serviceFile);
          if (action.startsWith("worker-")) return handleWorkerAction(service, action, body, access.interactive);
          switch (action) {
            case "status":
              return service.getStatus();
            case "frame":
              return await service.captureFrame(body);
            case "input":
              return await service.sendInput(body);
            case "session-start":
              return service.sessionStart(body);
            case "session-stop":
              return await service.sessionStop(body);
            case "record-start":
              return await service.startRecording(body);
            case "record-stop":
              return await service.stopRecording();
            default:
              return { ok: false, error: `Unknown browser-mirror action: ${action}` };
          }
        }).pipe(Effect.option);

        if (Option.isNone(result)) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: "Browser mirror service failed to execute." },
            { status: 500 },
          );
        }

        const payload = result.value as Record<string, unknown>;
        return HttpServerResponse.jsonUnsafe(payload, { status: 200 });
      }),
    );
  }),
);
