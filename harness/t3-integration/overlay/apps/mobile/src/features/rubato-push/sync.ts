// The phone's side of Rubato push (harness/push-relay). The phone is the only party that knows its
// APNs and VoIP tokens (an iPhone) or FCM token (Android): it registers them at the relay and, for
// each Mac it is paired with, mints a
// grant there and hands it to that Mac. A Mac with no grant from this phone cannot push to it; an
// unpaired Mac's grant is revoked here.
//
//   phone ── tokens ─────────▶ relay   POST/PUT /v1/devices
//   phone ── mint grant ─────▶ relay   POST /v1/devices/:id/grants
//   phone ── grant ──────────▶ Mac     POST /rubato/push/register (the paired bearer session)
//   phone ── revoke ─────────▶ relay   DELETE /v1/devices/:id/grants/:grantId

import * as Schema from "effect/Schema";

export type ApsEnvironment = "sandbox" | "production";

export type PushSoundChoice = "mac" | "default" | "builtin:completion" | "builtin:input";

/** What the phone wants to hear about; each paired Mac sends nothing of a kind turned off. */
export interface PushPreferences {
  readonly threads: boolean;
  readonly companionThreads: boolean;
  readonly companionMessages: boolean;
  readonly companionCalls: boolean;
  /** The lock-screen and Dynamic Island card of each Mac's running threads (liveActivity.ts). */
  readonly liveActivity: boolean;
  readonly threadSound?: PushSoundChoice;
  readonly companionMessageSound?: PushSoundChoice;
}

export const DEFAULT_PREFERENCES: PushPreferences = { threads: true, companionThreads: false, companionMessages: true, companionCalls: true, liveActivity: true };

export interface PushGrant {
  readonly grantId: string;
  readonly httpBaseUrl: string;
  /** The choices this Mac last took. */
  readonly preferences?: PushPreferences;
}

export interface PushState {
  readonly relay: string;
  readonly bundleId: string;
  readonly environment: ApsEnvironment;
  readonly deviceId: string;
  readonly deviceSecret: string;
  readonly apnsToken: string | null;
  readonly voipToken: string | null;
  /** The Android app's FCM token; absent in a state an iPhone saved. */
  readonly fcmToken?: string | null;
  /** By the Mac's environment id. */
  readonly grants: Readonly<Record<string, PushGrant>>;
  readonly preferences?: PushPreferences;
  /** The Live Activity card open for each Mac, by environment id: its ActivityKit id and the token the relay has. */
  readonly activities?: Readonly<Record<string, { readonly id: string; readonly token: string | null }>>;
}

export interface MacConnection {
  readonly environmentId: string;
  readonly httpBaseUrl: string;
  /**
   * The headers that authorize `method url` on this Mac (rubatoHttp.savedMacHeaders);
   * `rejectedAccessToken` names a DPoP token the Mac just turned down.
   */
  readonly authorize: (method: "POST", url: string, rejectedAccessToken?: string) => Promise<Record<string, string>>;
}

/**
 * A POST to a paired Mac with that Mac's credentials. A DPoP token the Mac turns down (401) is renewed
 * and the request sent once more, as T3's own requests do.
 */
export async function macFetch(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
  connection: Pick<MacConnection, "authorize">,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const send = async (rejected?: string) => {
    const headers = await connection.authorize("POST", url, rejected);
    const response = await fetchImpl(url, {
      ...init,
      method: "POST",
      headers: { ...(init.headers as Record<string, string> | undefined), ...headers },
    });
    const dpop = headers.authorization?.startsWith("DPoP ") ? headers.authorization.slice(5) : null;
    return { response, dpop };
  };
  const first = await send();
  if (first.response.status !== 401 || first.dpop === null) return first.response;
  return (await send(first.dpop)).response;
}

export interface PushSyncDeps {
  readonly relay: string;
  readonly bundleId: string;
  readonly environment: ApsEnvironment;
  /** How this phone is named on a Mac's list of paired phones. */
  readonly deviceLabel: string;
  readonly fetch: typeof fetch;
  readonly load: () => Promise<PushState | null>;
  readonly save: (state: PushState | null) => Promise<void>;
  readonly log?: (message: string, detail?: unknown) => void;
}

export interface PushSyncInput {
  readonly apnsToken: string | null;
  readonly voipToken: string | null;
  readonly fcmToken?: string | null;
  readonly connections: ReadonlyArray<MacConnection>;
}

class RelayRefused extends Schema.TaggedError<RelayRefused>()("RelayRefused", {
  status: Schema.Number,
  message: Schema.String,
}) {}

const isRelayRefused = Schema.is(RelayRefused);

const trimSlash = (url: string) => url.replace(/\/+$/, "");

async function call<T>(
  deps: PushSyncDeps,
  url: string,
  method: string,
  { bearer, mac, body }: { bearer?: string; mac?: MacConnection; body?: unknown } = {},
): Promise<T> {
  const init = {
    method,
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
  const response = mac ? await macFetch(deps.fetch, mac, url, init) : await deps.fetch(url, init);
  if (!response.ok) throw new RelayRefused({ status: response.status, message: `relay answered ${response.status}` });
  return (await response.json().catch(() => ({}))) as T;
}

async function registerDevice(deps: PushSyncDeps, input: PushSyncInput): Promise<PushState> {
  const created = await call<{ deviceId: string; deviceSecret: string }>(deps, `${deps.relay}/v1/devices`, "POST", {
    body: {
      bundleId: deps.bundleId,
      environment: deps.environment,
      ...(input.apnsToken ? { apnsToken: input.apnsToken } : {}),
      ...(input.voipToken ? { voipToken: input.voipToken } : {}),
      ...(input.fcmToken ? { fcmToken: input.fcmToken } : {}),
    },
  });
  return {
    relay: deps.relay,
    bundleId: deps.bundleId,
    environment: deps.environment,
    deviceId: created.deviceId,
    deviceSecret: created.deviceSecret,
    apnsToken: input.apnsToken,
    voipToken: input.voipToken,
    fcmToken: input.fcmToken ?? null,
    grants: {},
  };
}

/** Brings the relay and every paired Mac in line with this phone's tokens and connections. */
export async function syncRubatoPush(deps: PushSyncDeps, input: PushSyncInput): Promise<PushState | null> {
  const log = deps.log ?? (() => {});
  const fcmToken = input.fcmToken ?? null;
  if (!input.apnsToken && !input.voipToken && !fcmToken) return deps.load();
  let state = await deps.load();
  const relayDevice = (path = "") => `${deps.relay}/v1/devices/${encodeURIComponent(state!.deviceId)}${path}`;

  // A different relay, app or APNs environment is a different registration.
  if (state && (state.relay !== deps.relay || state.bundleId !== deps.bundleId || state.environment !== deps.environment)) {
    const old = state;
    await call(deps, `${old.relay}/v1/devices/${encodeURIComponent(old.deviceId)}`, "DELETE", { bearer: old.deviceSecret }).catch(() => {});
    state = null;
  }
  if (state && (state.apnsToken !== input.apnsToken || state.voipToken !== input.voipToken || (state.fcmToken ?? null) !== fcmToken)) {
    try {
      await call(deps, relayDevice(), "PUT", {
        bearer: state.deviceSecret,
        body: { apnsToken: input.apnsToken, voipToken: input.voipToken, ...(fcmToken || state.fcmToken ? { fcmToken } : {}) },
      });
      state = { ...state, apnsToken: input.apnsToken, voipToken: input.voipToken, fcmToken };
      await deps.save(state);
    } catch (error) {
      // The relay no longer knows this phone: start over, and every Mac gets a fresh grant.
      if (!(isRelayRefused(error) && error.status === 401)) throw error;
      state = null;
    }
  }
  if (!state) {
    state = await registerDevice(deps, input);
    await deps.save(state);
  }

  const wanted = new Map(input.connections.map((connection) => [connection.environmentId, connection]));
  let grants: Record<string, PushGrant> = { ...state.grants };

  // Unpaired Macs lose their grant.
  for (const [environmentId, grant] of Object.entries(grants)) {
    const connection = wanted.get(environmentId);
    if (connection && trimSlash(connection.httpBaseUrl) === grant.httpBaseUrl) continue;
    try {
      await call(deps, relayDevice(`/grants/${encodeURIComponent(grant.grantId)}`), "DELETE", { bearer: state.deviceSecret });
      delete grants[environmentId];
      state = { ...state, grants };
      await deps.save(state);
    } catch (error) {
      log("rubato push: grant not revoked yet", error);
    }
  }

  // Newly paired Macs get one.
  for (const connection of wanted.values()) {
    if (grants[connection.environmentId]) continue;
    const httpBaseUrl = trimSlash(connection.httpBaseUrl);
    let minted: { grantId: string; grant: string } | null = null;
    try {
      minted = await call<{ grantId: string; grant: string }>(deps, relayDevice("/grants"), "POST", {
        bearer: state.deviceSecret,
        body: { label: new URL(httpBaseUrl).host },
      });
      const registered = await call<{ preferences?: PushPreferences }>(deps, `${httpBaseUrl}/rubato/push/register`, "POST", {
        mac: connection,
        body: {
          relay: deps.relay,
          grant: minted.grant,
          grantId: minted.grantId,
          deviceId: state.deviceId,
          label: deps.deviceLabel,
          preferences: pushPreferences(state),
        },
      });
      grants = { ...grants, [connection.environmentId]: { grantId: minted.grantId, httpBaseUrl, preferences: acknowledgedPreferences(pushPreferences(state), registered) } };
      state = { ...state, grants };
      await deps.save(state);
    } catch (error) {
      // The Mac is unreachable or too old for push: leave no grant behind; the next sync tries again.
      if (minted) {
        await call(deps, relayDevice(`/grants/${encodeURIComponent(minted.grantId)}`), "DELETE", { bearer: state.deviceSecret }).catch(() => {});
      }
      log("rubato push: Mac not paired for push yet", { environmentId: connection.environmentId, error });
    }
  }
  return tellPreferences(deps, state, input.connections);
}

const samePreferences = (a: PushPreferences | undefined, b: PushPreferences) =>
  !!a &&
  a.threads === b.threads &&
  a.companionThreads === b.companionThreads &&
  a.companionMessages === b.companionMessages &&
  a.companionCalls === b.companionCalls &&
  a.liveActivity === b.liveActivity &&
  (a.threadSound ?? "mac") === (b.threadSound ?? "mac") &&
  (a.companionMessageSound ?? "mac") === (b.companionMessageSound ?? "mac");

// Older Macs take the switches but do not echo sound choices. Retry those on the next sync.
function acknowledgedPreferences(sent: PushPreferences, result: { preferences?: PushPreferences } | null): PushPreferences {
  const { threadSound: _threadSound, companionMessageSound: _companionMessageSound, ...switches } = sent;
  return { ...switches, ...result?.preferences };
}

/** Apply the same defaults as the Mac to choices saved before a kind existed. */
export function pushPreferences(state: PushState | null): PushPreferences {
  return { ...DEFAULT_PREFERENCES, ...state?.preferences };
}

/** Every paired Mac that has not taken the phone's current choices hears them (POST /rubato/push/preferences). */
async function tellPreferences(deps: PushSyncDeps, start: PushState, connections: ReadonlyArray<MacConnection>): Promise<PushState> {
  let state = start;
  const preferences = pushPreferences(state);
  for (const connection of connections) {
    const grant = state.grants[connection.environmentId];
    if (!grant || samePreferences(grant.preferences, preferences)) continue;
    try {
      const accepted = await call<{ preferences?: PushPreferences }>(deps, `${grant.httpBaseUrl}/rubato/push/preferences`, "POST", {
        mac: connection,
        body: { deviceId: state.deviceId, preferences },
      });
      state = { ...state, grants: { ...state.grants, [connection.environmentId]: { ...grant, preferences: acknowledgedPreferences(preferences, accepted) } } };
      await deps.save(state);
    } catch (error) {
      (deps.log ?? (() => {}))("rubato push: Mac has not taken the new choices yet", error);
    }
  }
  return state;
}

/** The phone's choices: kept here, and told to every paired Mac now or on a later sync. */
export async function setRubatoPushPreferences(
  deps: PushSyncDeps,
  connections: ReadonlyArray<MacConnection>,
  preferences: PushPreferences,
): Promise<PushState | null> {
  const state = await deps.load();
  if (!state) return null;
  const next = { ...state, preferences };
  await deps.save(next);
  return tellPreferences(deps, next, connections);
}


