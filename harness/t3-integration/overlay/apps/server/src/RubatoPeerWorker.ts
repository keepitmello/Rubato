// @effect-diagnostics nodeBuiltinImport:off
import { pathToFileURL } from "node:url";
import { EnvironmentId } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "./auth/EnvironmentAuth.ts";
import { deriveAuthClientMetadata } from "./auth/utils.ts";
import { ServerConfig } from "./config.ts";
import { LINK_EXPIRES_AT_HEADER } from "./mcp/McpInvocationContext.ts";
import { PeerLinks } from "./peer/PeerLinks.ts";
import { bridgeModuleOf, isLocalBridgeAuthorized } from "./RubatoServiceRoute.ts";
import { ServerSettingsService } from "./serverSettings.ts";

type Input = Record<string, unknown>;
const workerPath = "/rubato/peer-worker/worker";
const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

export const forwardWorker = (links: PeerLinks["Service"], input: Input, send = fetch): Effect.Effect<Input, Error> => {
  const call = (id: EnvironmentId, body: Input) => Effect.gen(function* () {
    const { link, url, token } = yield* links.resolve(id);
    if (link.access !== "full-access") return yield* Effect.fail(new Error("Worker execution requires a full-access link."));
    const { data, expiry } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await send(`${url}${workerPath}`, {
          method: "POST", redirect: "error", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(
            body.action === "cancel" ? 85_000 : body.action === "probe" ? 4_000 : 12_000,
          )]),
        });
        const data = await response.json() as Input;
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : `Worker host returned HTTP ${response.status}.`);
        return { data, expiry: response.headers.get(LINK_EXPIRES_AT_HEADER) };
      },
      catch: (error) => error instanceof Error ? error : new Error("Worker host unavailable."),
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
    const peers = yield* Effect.forEach(names,
      ({ environmentId: id, label }) => call(id, { action: "probe" }).pipe(
        Effect.map(({ capabilities }) => ({ environmentId: id, label, capabilities })),
        Effect.orElseSucceed(() => ({ environmentId: id, label, capabilities: null })),
      ), { concurrency: 6 });
    return { peers };
  });
  if (typeof environmentId !== "string" || !environmentId.trim() || !["start", "status", "cancel"].includes(String(action))) {
    return Effect.fail(new Error("Expected a linked environment ID and worker action."));
  }
  return call(EnvironmentId.make(environmentId), { action, ...payload });
};

export function canHostWorker(client: { readonly peerLink: boolean; readonly access: string }) {
  return client.peerLink && client.access === "full-access";
}

export const rubatoPeerWorkerLayer = Layer.unwrap(Effect.gen(function* () {
  const links = yield* PeerLinks;
  const auth = yield* EnvironmentAuth;
  const settings = yield* ServerSettingsService;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  return HttpRouter.add("POST", "/rubato/peer-worker/:side", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const route = Option.getOrUndefined(HttpServerRequest.toURL(request))?.pathname;
    if (links.disabled !== undefined) return json({ error: links.disabled }, 403);
    const local = route === "/rubato/peer-worker/forward";
    let sessionId: string | undefined;
    let expiry: DateTime.Utc | undefined;
    if (local) {
      const { ipAddress } = deriveAuthClientMetadata({ request });
      if ((ipAddress !== "127.0.0.1" && ipAddress !== "::1") || !isLocalBridgeAuthorized(request)) {
        return json({ error: "Local bridge required." }, 403);
      }
    } else {
      if (route !== workerPath) return HttpServerResponse.empty({ status: 404 });
      const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
      if (Option.isNone(client) || !client.value.sessionId) return HttpServerResponse.empty({ status: 401 });
      if (!canHostWorker(client.value)) return json({ error: "Full-access peer required." }, 403);
      sessionId = client.value.sessionId;
      expiry = client.value.linkExpiresAt;
    }
    const input = yield* request.json.pipe(
      // 8 MiB of file data plus base64 expansion and the bounded task envelope.
      Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(12 * 1024 * 1024)),
      Effect.orElseSucceed(() => null),
    );
    if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "Invalid worker request." }, 400);
    if (local) return yield* forwardWorker(links, input as Input).pipe(
      Effect.map(data => json(data)), Effect.catch(error => Effect.succeed(json({ error: error.message }, 502))),
    );
    const bridge = bridgeModuleOf(yield* settings.getSettings, path);
    if (!bridge) return json({ error: "Rubato provider not configured." }, 503);
    const file = path.join(path.dirname(bridge), "peer-worker.mjs");
    return yield* Effect.tryPromise(async () => {
      const worker = await import(/* @vite-ignore */ pathToFileURL(file).href);
      const response = json(await worker.runPeerWorker(config.stateDir, sessionId, input));
      return expiry ? HttpServerResponse.setHeader(response, LINK_EXPIRES_AT_HEADER, DateTime.formatIso(expiry)) : response;
    }).pipe(Effect.catch(error => Effect.succeed(json({
      error: error.cause instanceof Error ? error.cause.message : "Worker failed.",
    }, 400))));
  }));
}));
