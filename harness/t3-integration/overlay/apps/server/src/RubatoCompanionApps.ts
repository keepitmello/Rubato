// @effect-diagnostics nodeBuiltinImport:off
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { proxyWebSocket } from "./device/DeviceHubProxy.ts";
import { bridgeModuleOf, tryBridge } from "./RubatoServiceRoute.ts";
import * as ServerSettings from "./serverSettings.ts";

type Gateway = (request: Request) => Promise<Response | {
  socket: string;
  headers: Record<string, string>;
  release: () => void;
}>;

// Management (including issuing a one-use launch ticket) uses the normal authenticated
// companion route. The iframe/WebView and its sockets carry only that app's capability.
export const appTraffic = (serve: Gateway) => Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const web = yield* HttpServerRequest.toWeb(request);
  const response = yield* tryBridge("app traffic", () => serve(web));
  if (!("socket" in response)) return HttpServerResponse.fromWeb(response);
  const protocols = request.headers["sec-websocket-protocol"]?.split(",").map(p => p.trim()).filter(Boolean) ?? [];
  return yield* proxyWebSocket(request, response.socket, protocols, response.headers).pipe(
    Effect.ensuring(Effect.sync(response.release)),
  );
}).pipe(Effect.catch((error) => {
  const cause = error && typeof error === "object" && "cause" in error ? error.cause : error;
  const detail = cause instanceof Error ? cause.message : String(cause || "Companion app proxy error");
  return Effect.succeed(HttpServerResponse.text(detail, { status: 502 }));
}));

export const companionAppsRoute = Layer.unwrap(Effect.gen(function* () {
  const server = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;
  return HttpRouter.add("*", "/rubato/companion-apps/*", Effect.gen(function* () {
    const bridge = bridgeModuleOf(yield* server.getSettings, path);
    if (!bridge) return HttpServerResponse.empty({ status: 503 });
    const file = pathToFileURL(path.join(path.dirname(bridge), "companion/apps.mjs")).href;
    return yield* appTraffic(async request => {
      const module = await import(/* @vite-ignore */ file) as { serveApp: Gateway };
      return module.serveApp(request);
    });
  }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))));
}));
