import {
  AuthStandardClientScopes,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ManagedRelay from "../relay/managedRelay.ts";
import * as RpcHttp from "../rpc/http.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as RemoteEnvironmentAuthorization from "./service.ts";
import * as TokenStore from "./tokenStore.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import { BearerConnectionTarget } from "../connection/model.ts";
import * as ConnectionProfileStore from "../connection/profileStore.ts";
import { PullRequestRoutingPermissions } from "../connection/pullRequestRoutingPermissions.ts";
import * as ConnectionResolver from "../connection/resolver.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-upgrade-test");
const CONNECTION_ID = "conn-legacy-bearer";
const HTTP_BASE_URL = "https://wy-mac.tail4fd4a3.ts.net";
const WS_BASE_URL = "wss://wy-mac.tail4fd4a3.ts.net";
const PROFILE = new BearerConnectionProfile({
  connectionId: CONNECTION_ID,
  environmentId: ENVIRONMENT_ID,
  label: "WY@Mac",
  httpBaseUrl: HTTP_BASE_URL,
  wsBaseUrl: WS_BASE_URL,
});
const ENTRY: ConnectionCatalogEntry = {
  target: new BearerConnectionTarget({
    connectionId: CONNECTION_ID,
    environmentId: ENVIRONMENT_ID,
    label: "WY@Mac",
  }),
  profile: Option.some(PROFILE),
  enabled: true,
};

const makeDescriptor = (accessTokenRenewal: boolean) => ({
  environmentId: ENVIRONMENT_ID,
  label: "WY@Mac",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.1.64",
  orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
  capabilities: {
    repositoryIdentity: true,
    ...(accessTokenRenewal ? { accessTokenRenewal: true } : {}),
  },
});

const websocketTicket = (ticket: string) =>
  Response.json({
    ticket,
    expiresAt: "2027-01-01T00:00:00.000Z",
  });

const accessToken = (token: string) =>
  Response.json({
    access_token: token,
    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
    token_type: "DPoP",
    expires_in: 3_600,
    scope: AuthStandardClientScopes.join(" "),
  });

const authInvalid = () =>
  Response.json(
    {
      _tag: "EnvironmentAuthInvalidError",
      code: "auth_invalid",
      reason: "invalid_credential",
      traceId: "trace-auth-invalid",
    },
    { status: 401 },
  );

function makeLayer(fetchFn: typeof fetch) {
  const credentialMap = new Map<string, ConnectionCredential>([
    [CONNECTION_ID, new BearerConnectionCredential({ token: "legacy-bearer-token" })],
  ]);
  const credentials = Layer.succeed(
    ConnectionCredentialStore.ConnectionCredentialStore,
    ConnectionCredentialStore.make({
      get: (id) => Effect.sync(() => Option.fromNullishOr(credentialMap.get(id))),
      put: (id, credential) => Effect.sync(() => { credentialMap.set(id, credential); }),
      remove: (id) => Effect.sync(() => { credentialMap.delete(id); }),
    }),
  );
  const profiles = Layer.succeed(
    ConnectionProfileStore.ConnectionProfileStore,
    ConnectionProfileStore.make({
      get: (id) => Effect.succeed(id === CONNECTION_ID ? Option.some(PROFILE) : Option.none()),
      put: () => Effect.void,
      remove: () => Effect.void,
    }),
  );
  const base = Layer.mergeAll(
    RpcHttp.layerRemoteHttpClient(fetchFn),
    credentials,
    profiles,
    Layer.succeed(
      PullRequestRoutingPermissions,
      PullRequestRoutingPermissions.of({
        get: () => Effect.succeed("off"),
        changes: Stream.empty,
        set: () => Effect.void,
        forget: () => Effect.void,
      }),
    ),
    Layer.succeed(
      ManagedRelay.ManagedRelayDpopSigner,
      ManagedRelay.ManagedRelayDpopSigner.of({
        thumbprint: Effect.succeed("device-thumbprint-1"),
        createProof: ({ method, url }) => Effect.succeed(`dpop-proof:${method}:${url}`),
      }),
    ),
    Layer.succeed(ManagedRelay.ManagedRelayClient, {
      listEnvironments: () => Effect.die("unused"),
      connectEnvironment: () => Effect.die("unused"),
    } as unknown as ManagedRelay.ManagedRelayClient["Service"]),
    Layer.succeed(
      ClientCapabilities.CloudSession,
      ClientCapabilities.CloudSession.of({
        identity: Effect.succeedNone,
        clerkToken: Effect.die("unused"),
      }),
    ),
    Layer.succeed(
      ClientCapabilities.RelayDeviceIdentity,
      ClientCapabilities.RelayDeviceIdentity.of({
        deviceId: Effect.succeedNone,
      }),
    ),
    Layer.succeed(
      ClientCapabilities.AnalyticsDevice,
      ClientCapabilities.AnalyticsDevice.of({
        id: Effect.succeedNone,
      }),
    ),
    Layer.succeed(
      ClientCapabilities.PrimaryEnvironmentAuth,
      ClientCapabilities.PrimaryEnvironmentAuth.of({
        bearerToken: Effect.succeedNone,
      }),
    ),
    Layer.succeed(
      ClientCapabilities.ClientPresentation,
      ClientCapabilities.ClientPresentation.of({
        metadata: {
          label: "Rubato Mobile",
          deviceType: "mobile",
          os: "iOS",
          surface: "mobile",
          appVersion: "1.0.0",
        },
      }),
    ),
    Layer.succeed(
      ClientCapabilities.SshEnvironmentGateway,
      ClientCapabilities.SshEnvironmentGateway.of({
        provision: () => Effect.die("unused"),
        prepare: () => Effect.die("unused"),
        disconnect: () => Effect.void,
      }),
    ),
    Layer.succeed(
      TokenStore.RemoteDpopAccessTokenStore,
      TokenStore.make({
        get: () => Effect.succeedNone,
        put: () => Effect.void,
        remove: () => Effect.void,
      }),
    ),
  );
  const authorization = RemoteEnvironmentAuthorization.layerWithOptions().pipe(Layer.provideMerge(base));
  return ConnectionResolver.layer.pipe(Layer.provideMerge(authorization));
}

describe("Rubato legacy bearer to DPoP automatic upgrade", () => {
  it.effect("upgrades a direct-pairing bearer credential into a renewable DPoP credential", () => {
    const calls: Array<readonly [string, RequestInit]> = [];
    const fetchFn = ((input, init) => {
      const url = String(input);
      calls.push([url, init ?? {}]);
      if (url.endsWith("/.well-known/t3/environment")) {
        return Promise.resolve(Response.json(makeDescriptor(true)));
      }
      if (url.endsWith("/oauth/token")) {
        return Promise.resolve(accessToken("upgraded-dpop-token"));
      }
      if (url.includes("/api/auth/websocket-ticket")) {
        return Promise.resolve(websocketTicket("ws-ticket-dpop"));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) satisfies typeof fetch;

    return Effect.gen(function* () {
      const resolver = yield* ConnectionResolver.ConnectionResolver;
      const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
      const prepared = yield* resolver.prepare(ENTRY);
      expect(prepared.httpAuthorization?._tag).toBe("Dpop");
      if (prepared.httpAuthorization?._tag === "Dpop") {
        expect(prepared.httpAuthorization.accessToken).toBe("upgraded-dpop-token");
      }
      const stored = yield* credentials.get(CONNECTION_ID);
      expect(Option.isSome(stored)).toBe(true);
      if (Option.isSome(stored)) {
        expect(stored.value._tag).toBe("DpopConnectionCredential");
        if (stored.value._tag === "DpopConnectionCredential") {
          expect(stored.value.accessToken).toBe("upgraded-dpop-token");
        }
      }
      expect(calls.some(([url]) => url.endsWith("/oauth/token"))).toBe(true);
    }).pipe(Effect.provide(makeLayer(fetchFn)));
  });

  it.effect("falls back to the existing bearer token when an older host refuses renewal", () => {
    const fetchFn = ((input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/t3/environment")) {
        return Promise.resolve(Response.json(makeDescriptor(true)));
      }
      if (url.endsWith("/oauth/token")) {
        return Promise.resolve(authInvalid());
      }
      if (url.includes("/api/auth/websocket-ticket")) {
        return Promise.resolve(websocketTicket("ws-ticket-bearer"));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) satisfies typeof fetch;

    return Effect.gen(function* () {
      const resolver = yield* ConnectionResolver.ConnectionResolver;
      const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
      const prepared = yield* resolver.prepare(ENTRY);
      expect(prepared.httpAuthorization).toEqual({
        _tag: "Bearer",
        token: "legacy-bearer-token",
      });
      const stored = yield* credentials.get(CONNECTION_ID);
      expect(Option.isSome(stored)).toBe(true);
      if (Option.isSome(stored)) {
        expect(stored.value._tag).toBe("BearerConnectionCredential");
      }
    }).pipe(Effect.provide(makeLayer(fetchFn)));
  });
});
