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
  readonly stopDesktopWorker: (input: Record<string, unknown>) => Promise<unknown>;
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

// The local bridge can report browser progress; it is not an interactive user.
// Default-deny new desktop lifecycle actions, even if the request also has cookies.
export function browserMirrorAccess(auth: EnvironmentAuth["Service"], request: HttpServerRequest.HttpServerRequest, action: string) {
  return Effect.gen(function* () {
    const permitted = isLocalBridgeAuthorized(request)
      ? action === "session-start" || action === "session-stop" || action === "worker-progress" ||
        ["status", "frame", "input", "record-start", "record-stop"].includes(action)
      : yield* authorized(auth, request);
    return permitted ? undefined : HttpServerResponse.empty({ status: 401 });
  });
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
        const denial = yield* browserMirrorAccess(auth, request, action);
        if (denial) return denial;
        const body = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
          string,
          unknown
        >;

        if (action === "session-stop" && body.killBackend === true && isLocalBridgeAuthorized(request)) {
          return HttpServerResponse.empty({ status: 401 });
        }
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
          switch (action) {
            case "status":
              return service.getStatus();
            case "worker-stop":
              return await service.stopDesktopWorker({ progressPath: body.progressPath });
            case "worker-progress":
              return service.getWorkerProgress ? service.getWorkerProgress(body) : { ok: false, steps: [], done: false };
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
