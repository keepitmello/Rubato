import type { EnvironmentId } from "@t3tools/contracts";
import type { RubatoCacheSnapshot } from "./rubatoSessionState";

import { rubatoHttpAccess } from "./rubatoHttp";
import { readPreparedConnection } from "./session";

/** The route Rubato adds to the T3 server for the context ring's warmer switch. */
const CACHE_WARMING_ROUTE = "/rubato/cache-warming";
const AUTO_COMPACT_ROUTE = "/rubato/auto-compact";

export interface RubatoAutoCompactSettings {
  readonly enabled: boolean;
  readonly nudgePercent: number;
  readonly preExpiryMinTokens: number;
}

export async function setSessionAutoCompact(
  environmentId: EnvironmentId,
  sessionId: string,
  enabled: boolean,
): Promise<{ readonly enabled: boolean }> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) throw new Error("This Mac is not connected.");
  const access = await rubatoHttpAccess(prepared);
  if (!access) throw new Error("Auto-compact is not available on this connection.");
  const response = await fetch(`${access.baseUrl}${AUTO_COMPACT_ROUTE}`, {
    method: "POST",
    credentials: access.credentials,
    headers: { ...access.headers, "content-type": "application/json" },
    body: JSON.stringify({ sessionId, enabled }),
  });
  const payload = (await response.json().catch(() => null)) as
    | { autoCompact?: { readonly enabled: boolean }; error?: { message?: string } }
    | null;
  if (!response.ok || !payload?.autoCompact) {
    throw new Error(payload?.error?.message ?? `HTTP ${response.status}`);
  }
  return payload.autoCompact;
}

export async function getAutoCompactSettings(
  environmentId: EnvironmentId,
): Promise<RubatoAutoCompactSettings> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) throw new Error("This Mac is not connected.");
  const access = await rubatoHttpAccess(prepared);
  if (!access) throw new Error("Auto-compact settings are not available on this connection.");
  const response = await fetch(`${access.baseUrl}${AUTO_COMPACT_ROUTE}`, {
    credentials: access.credentials,
    headers: access.headers,
  });
  const payload = (await response.json().catch(() => null)) as
    | { settings?: RubatoAutoCompactSettings; error?: { message?: string } }
    | null;
  if (!response.ok || !payload?.settings) {
    throw new Error(payload?.error?.message ?? `HTTP ${response.status}`);
  }
  return payload.settings;
}

export async function setAutoCompactSettings(
  environmentId: EnvironmentId,
  change: Partial<RubatoAutoCompactSettings>,
): Promise<RubatoAutoCompactSettings> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) throw new Error("This Mac is not connected.");
  const access = await rubatoHttpAccess(prepared);
  if (!access) throw new Error("Auto-compact settings are not available on this connection.");
  const response = await fetch(`${access.baseUrl}${AUTO_COMPACT_ROUTE}`, {
    method: "POST",
    credentials: access.credentials,
    headers: { ...access.headers, "content-type": "application/json" },
    body: JSON.stringify(change),
  });
  const payload = (await response.json().catch(() => null)) as
    | { settings?: RubatoAutoCompactSettings; error?: { message?: string } }
    | null;
  if (!response.ok || !payload?.settings) {
    throw new Error(payload?.error?.message ?? `HTTP ${response.status}`);
  }
  return payload.settings;
}

/** Sets one session's warmer (on/off, hours from now); answers with that session's cache after it. */
export async function setSessionCacheWarming(
  environmentId: EnvironmentId,
  sessionId: string,
  change: { readonly enabled?: boolean; readonly hours?: number },
): Promise<RubatoCacheSnapshot> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) throw new Error("This Mac is not connected.");
  const access = await rubatoHttpAccess(prepared);
  if (!access) throw new Error("Cache warming is not available on this connection.");
  const response = await fetch(`${access.baseUrl}${CACHE_WARMING_ROUTE}`, {
    method: "POST",
    credentials: access.credentials,
    headers: { ...access.headers, "content-type": "application/json" },
    body: JSON.stringify({ sessionId, ...change }),
  });
  const payload = (await response.json().catch(() => null)) as
    | { cache?: RubatoCacheSnapshot; error?: { message?: string } }
    | null;
  if (!response.ok || !payload?.cache) throw new Error(payload?.error?.message ?? `HTTP ${response.status}`);
  void refreshCachedThreads(environmentId).catch(() => undefined);
  return payload.cache;
}

/**
 * A thread whose prompt cache is still warm, as the sidebar draws it. Times are epoch ms.
 * `expiresAt` is when the cache goes cold, counting the refreshes a scheduled warmer will
 * still send; `from` is the latest input, where that lifetime started. `until` is when the
 * engine stops warming it. `warmer` is what the warmer does for it: `on` holds the cache until `until`, `ended` means it has let go
 * and the cache runs out on its own, `off` (this thread or the setting) and `idle` mean it
 * is not warming.
 */
export interface CachedThread {
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly from?: number;
  readonly warmer: "on" | "ended" | "off" | "idle";
  readonly until?: number;
}

type CacheMap = Readonly<Record<string, CachedThread>>;
const EMPTY: CacheMap = {};
const POLL_MS = 60_000;

/**
 * One poll per environment for every sidebar row. It re-reads each minute (which also
 * moves the capsules along) and when the window regains focus; with no row watching it stops.
 */
const stores = new Map<
  EnvironmentId,
  { threads: CacheMap; lastJson: string; listeners: Set<() => void>; stop: (() => void) | null }
>();

function storeOf(environmentId: EnvironmentId) {
  let store = stores.get(environmentId);
  if (!store) {
    store = { threads: EMPTY, lastJson: "{}", listeners: new Set(), stop: null };
    stores.set(environmentId, store);
  }
  return store;
}

export async function refreshCachedThreads(environmentId: EnvironmentId): Promise<void> {
  const store = storeOf(environmentId);
  const prepared = readPreparedConnection(environmentId);
  const access = prepared ? await rubatoHttpAccess(prepared).catch(() => null) : null;
  let threads: CacheMap = EMPTY;
  if (access) {
    const response = await fetch(`${access.baseUrl}${CACHE_WARMING_ROUTE}`, {
      credentials: access.credentials,
      headers: access.headers,
    }).catch(() => null);
    const payload = response?.ok
      ? ((await response.json().catch(() => null)) as { threads?: CacheMap } | null)
      : null;
    threads = payload?.threads ?? EMPTY;
  }
  const serialized = JSON.stringify(threads);
  if (serialized === store.lastJson) return;
  store.lastJson = serialized;
  store.threads = threads;
  for (const listener of store.listeners) listener();
}

export function subscribeCachedThreads(environmentId: EnvironmentId, listener: () => void): () => void {
  const store = storeOf(environmentId);
  store.listeners.add(listener);
  if (store.stop === null) {
    const refresh = () => void refreshCachedThreads(environmentId).catch(() => undefined);
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    if (typeof window !== "undefined") window.addEventListener("focus", refresh);
    store.stop = () => {
      clearInterval(timer);
      if (typeof window !== "undefined") window.removeEventListener("focus", refresh);
    };
  }
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size === 0) {
      store.stop?.();
      store.stop = null;
    }
  };
}

export function readCachedThread(environmentId: EnvironmentId, threadId: string): CachedThread | null {
  return stores.get(environmentId)?.threads[threadId] ?? null;
}

/**
 * Whether one thread's cache has run out, for its hover card. The answer also refreshes the
 * warm list, so a thread the server just asked the engine about shows its warm line.
 */
export async function readCacheExpired(environmentId: EnvironmentId, threadId: string): Promise<boolean> {
  const prepared = readPreparedConnection(environmentId);
  const access = prepared ? await rubatoHttpAccess(prepared).catch(() => null) : null;
  if (!access) return false;
  const response = await fetch(`${access.baseUrl}${CACHE_WARMING_ROUTE}?threadId=${encodeURIComponent(threadId)}`, {
    credentials: access.credentials,
    headers: access.headers,
  }).catch(() => null);
  const payload = response?.ok
    ? ((await response.json().catch(() => null)) as { threads?: CacheMap; expired?: boolean } | null)
    : null;
  if (!payload) return false;
  if (payload.threads) {
    const store = storeOf(environmentId);
    store.threads = payload.threads;
    for (const listener of store.listeners) listener();
  }
  return payload.expired === true;
}
