// @effect-diagnostics nodeBuiltinImport:off
import { pathToFileURL } from "node:url";
import { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { ServerConfig } from "./config.ts";
import { LINK_EXPIRES_AT_HEADER } from "./mcp/McpInvocationContext.ts";
import { PeerLinks } from "./peer/PeerLinks.ts";
import { bridgeModuleOf, isLocalBridgeAuthorized } from "./RubatoServiceRoute.ts";
import { ServerSettingsService } from "./serverSettings.ts";

type Input = Record<string, unknown>;
const workerPath = "/rubato/browser-relay/worker";
const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

export const forwardBrowser = (links: PeerLinks["Service"], input: Input, send = fetch): Effect.Effect<Input, Error> => {
  const call = (id: EnvironmentId, body: Input) => Effect.gen(function* () {
    const { link, url, token } = yield* links.resolve(id);
    if (link.access !== "full-access") return yield* Effect.fail(new Error("Browser relay requires a full-access link."));
    const { data, expiry } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await send(`${url}${workerPath}`, {
          method: "POST", redirect: "error", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(
            body.action === "cancel" ? 85_000 : body.action === "probe" ? 4_000 : 12_000,
          )]),
        });
        const data = await response.json() as Input;
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : `Browser peer returned HTTP ${response.status}.`);
        return { data, expiry: response.headers.get(LINK_EXPIRES_AT_HEADER) };
      },
      catch: (error) => error instanceof Error ? error : new Error("Browser peer unavailable."),
    });
    if (expiry) {
      const renewal = DateTime.make(expiry);
      if (Option.isSome(renewal) && DateTime.isGreaterThan(renewal.value, link.expiresAt)) {
        yield* links.recordExpiry(id, renewal.value);
      }
    }
    return data;
  });
  const { action, environmentId, ...payload } = input;
  if (action === "discover") return Effect.gen(function* () {
    const names = yield* links.names;
    const peers = yield* Effect.forEach(names.filter(item => environmentId == null || item.environmentId === environmentId),
      ({ environmentId: id, label }) => call(id, { action: "probe" }).pipe(
        Effect.map(({ backend, installed }) => ({ environmentId: id, label, backend, installed })),
        Effect.orElseSucceed(() => ({ environmentId: id, label, backend: null })),
      ), { concurrency: 6 });
    return { peers };
  });
  if (typeof environmentId !== "string" || !environmentId.trim() || !["start", "status", "cancel"].includes(String(action))) {
    return Effect.fail(new Error("Expected a linked environment ID and browser action."));
  }
  return call(EnvironmentId.make(environmentId), { action, ...payload });
};

export function canHostBrowser(client: { readonly peerLink: boolean; readonly access: string }) {
  return client.peerLink && client.access === "full-access";
}

export const rubatoBrowserRelayLayer = Layer.unwrap(Effect.gen(function* () {
  const links = yield* PeerLinks;
  const auth = yield* EnvironmentAuth;
  const settings = yield* ServerSettingsService;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  return HttpRouter.add("POST", "/rubato/browser-relay/:side", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const route = Option.getOrUndefined(HttpServerRequest.toURL(request))?.pathname;
    if (links.disabled !== undefined) return json({ error: links.disabled }, 403);
    const local = route === "/rubato/browser-relay/forward";
    let sessionId: string | undefined;
    let expiry: DateTime.Utc | undefined;
    if (local) {
      if (!isLocalBridgeAuthorized(request)) return json({ error: "Local bridge required." }, 403);
    } else {
      if (route !== workerPath) return HttpServerResponse.empty({ status: 404 });
      const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
      if (Option.isNone(client)) return HttpServerResponse.empty({ status: 401 });
      if (!canHostBrowser(client.value)) return json({ error: "Full-access peer required." }, 403);
      sessionId = client.value.sessionId;
      expiry = client.value.linkExpiresAt;
    }
    const input = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "Invalid browser request." }, 400);
    if (local) return yield* forwardBrowser(links, input as Input).pipe(
      Effect.map(data => json(data)), Effect.catch(error => Effect.succeed(json({ error: error.message }, 502))),
    );
    const bridge = bridgeModuleOf(yield* settings.getSettings, path);
    if (!bridge) return json({ error: "Rubato provider not configured." }, 503);
    const file = path.join(path.dirname(bridge), "browser-agent/relay.mjs");
    return yield* Effect.tryPromise(async () => {
      const worker = await import(/* @vite-ignore */ pathToFileURL(file).href);
      const response = json(await worker.runBrowserWorker(config.stateDir, sessionId, input));
      return expiry ? HttpServerResponse.setHeader(response, LINK_EXPIRES_AT_HEADER, DateTime.formatIso(expiry)) : response;
    }).pipe(Effect.catch(error => Effect.succeed(json({
      error: error.cause instanceof Error ? error.cause.message : "Browser worker failed.",
    }, 400))));
  }));
}));
