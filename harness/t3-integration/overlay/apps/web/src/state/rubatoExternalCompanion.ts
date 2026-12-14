// External Companion MCP management store & API client (intent external-companion-mcp).
// Talks to the T3 server's /rubato/external-companions management routes (AuthEnvironmentMaintainScope).
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { isCompanionThread, translateUiText, useReadyEnvironmentId } from "./rubatoCompanion";
import { RubatoRequestError, rubatoHttpAccess } from "./rubatoHttp";
import { readPreparedConnection } from "./session";

const EXTERNAL_COMPANIONS_ROUTE = "/rubato/external-companions";
export const EXTERNAL_FOLLOW_MENU_PREFIX = "rubato-external-follow:";

export type ExternalCompanionPreset = "muse" | "generic";

export interface ExternalCompanionFollowedLead {
  readonly leadId: string;
  readonly title: string;
  readonly workspaceId: string;
}

export interface ExternalCompanion {
  readonly id: string;
  readonly title: string;
  readonly preset: ExternalCompanionPreset;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly lastSignalAt: string | null;
  readonly lastMcpAt: string | null;
  readonly followedLeads: readonly ExternalCompanionFollowedLead[];
}

export interface ExternalCompanionTokens {
  readonly mcpToken: string;
  readonly signalToken: string;
}

export interface ExternalCompanionMutationResult {
  readonly ok: true;
  readonly id: string;
  readonly tokens?: ExternalCompanionTokens;
}

export interface ExternalCompanionSetup {
  readonly ready: boolean;
  readonly reason: string | null;
  readonly mcpUrl: string | null;
  readonly signalUrl: string | null;
  readonly prompt: string | null;
}

function requestError(code: string, message: string) {
  return new RubatoRequestError({ code, message });
}

async function externalCompanionFetch<T>(
  environmentId: EnvironmentId | null,
  method: "GET" | "POST",
  pathSuffix: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const prepared = environmentId === null ? null : readPreparedConnection(environmentId);
  if (!prepared) throw requestError("unavailable", "This Mac is not connected.");
  const access = await rubatoHttpAccess(prepared);
  if (!access) {
    throw requestError("unavailable", "External companion settings are not available on this connection.");
  }
  const response = await fetch(`${access.baseUrl}${EXTERNAL_COMPANIONS_ROUTE}${pathSuffix}`, {
    method,
    ...(signal ? { signal } : {}),
    credentials: access.credentials,
    headers:
      method === "POST"
        ? { ...access.headers, "content-type": "application/json" }
        : { ...access.headers },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
  }).catch((cause: unknown) => {
    throw requestError(
      "network",
      cause instanceof Error ? `Could not reach this Mac: ${cause.message}` : "Could not reach this Mac.",
    );
  });

  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: undefined })
    | { error?: string | { code?: string; message?: string } }
    | null;

  const rawError =
    payload !== null && typeof payload === "object" && "error" in payload ? payload.error : undefined;

  if (!response.ok || payload === null || rawError !== undefined) {
    if (response.status === 401 || response.status === 403) {
      throw requestError("unauthorized", "This connection is not allowed to change external companions.");
    }
    const message =
      typeof rawError === "string"
        ? rawError
        : typeof rawError === "object" && rawError !== null && typeof rawError.message === "string"
          ? rawError.message
          : `Request failed (HTTP ${response.status}).`;
    const code =
      typeof rawError === "object" && rawError !== null && typeof rawError.code === "string"
        ? rawError.code
        : `http-${response.status}`;
    throw requestError(code, message);
  }
  return payload as T;
}

export const rubatoExternalCompanion = {
  list: (env: EnvironmentId | null, signal?: AbortSignal) =>
    externalCompanionFetch<{ companions: ExternalCompanion[] }>(env, "GET", "", undefined, signal),
  setup: (env: EnvironmentId | null, id: string, signal?: AbortSignal) =>
    externalCompanionFetch<ExternalCompanionSetup>(
      env,
      "GET",
      `/${encodeURIComponent(id)}/setup`,
      undefined,
      signal,
    ),
  create: (
    env: EnvironmentId | null,
    input: { readonly title: string; readonly preset: ExternalCompanionPreset },
  ) =>
    externalCompanionFetch<ExternalCompanionMutationResult>(env, "POST", "", {
      action: "create",
      title: input.title,
      preset: input.preset,
    }),
  update: (
    env: EnvironmentId | null,
    input: { readonly id: string; readonly title?: string; readonly enabled?: boolean },
  ) =>
    externalCompanionFetch<ExternalCompanionMutationResult>(env, "POST", "", {
      action: "update",
      id: input.id,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    }),
  rotate: (env: EnvironmentId | null, id: string) =>
    externalCompanionFetch<ExternalCompanionMutationResult>(env, "POST", "", {
      action: "rotate",
      id,
    }),
  remove: (env: EnvironmentId | null, id: string) =>
    externalCompanionFetch<ExternalCompanionMutationResult>(env, "POST", "", {
      action: "delete",
      id,
    }),
  follow: (env: EnvironmentId | null, id: string, leadId: string, watching: boolean) =>
    externalCompanionFetch<ExternalCompanionMutationResult>(env, "POST", "", {
      action: "follow",
      id,
      leadId,
      watching,
    }),
};

// ── Shared reactive store ─────────────────────────────────────────────────────────────────────

export interface ExternalCompanionsSnapshot {
  readonly companions: readonly ExternalCompanion[];
  readonly selectedId: string | null;
  readonly loaded: boolean;
  readonly error: string | null;
}

const EMPTY_SNAPSHOT: ExternalCompanionsSnapshot = {
  companions: [],
  selectedId: null,
  loaded: false,
  error: null,
};

let storeSnapshot: ExternalCompanionsSnapshot = EMPTY_SNAPSHOT;
let loadedForEnv: EnvironmentId | null = null;
let inflightRefresh: Promise<readonly ExternalCompanion[]> | null = null;
const storeListeners = new Set<() => void>();

function emitStore() {
  for (const listener of storeListeners) listener();
}

function subscribeStore(listener: () => void) {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function getStoreSnapshot(): ExternalCompanionsSnapshot {
  return storeSnapshot;
}

function setStoreSnapshot(patch: Partial<ExternalCompanionsSnapshot>) {
  storeSnapshot = { ...storeSnapshot, ...patch };
  emitStore();
}

export function selectExternalCompanion(id: string | null) {
  if (storeSnapshot.selectedId === id) return;
  setStoreSnapshot({ selectedId: id });
}

export async function refreshExternalCompanions(
  environmentId: EnvironmentId | null,
  signal?: AbortSignal,
): Promise<readonly ExternalCompanion[]> {
  if (environmentId === null) {
    loadedForEnv = null;
    setStoreSnapshot({ companions: [], loaded: false, error: null });
    return [];
  }
  const run = rubatoExternalCompanion
    .list(environmentId, signal)
    .then((result) => {
      const companions = Array.isArray(result.companions) ? result.companions : [];
      loadedForEnv = environmentId;
      const selectedStillExists =
        storeSnapshot.selectedId !== null &&
        companions.some((item) => item.id === storeSnapshot.selectedId);
      setStoreSnapshot({
        companions,
        selectedId: selectedStillExists ? storeSnapshot.selectedId : null,
        loaded: true,
        error: null,
      });
      return companions;
    })
    .catch((cause: unknown) => {
      if (signal?.aborted) return storeSnapshot.companions;
      setStoreSnapshot({
        loaded: true,
        error: cause instanceof Error ? cause.message : String(cause),
      });
      return storeSnapshot.companions;
    })
    .finally(() => {
      if (inflightRefresh === run) inflightRefresh = null;
    });
  inflightRefresh = run;
  return run;
}

export async function createExternalCompanion(
  environmentId: EnvironmentId,
  input: { readonly title: string; readonly preset: ExternalCompanionPreset },
): Promise<ExternalCompanionMutationResult> {
  const result = await rubatoExternalCompanion.create(environmentId, input);
  await refreshExternalCompanions(environmentId);
  selectExternalCompanion(result.id);
  return result;
}

export async function updateExternalCompanion(
  environmentId: EnvironmentId,
  input: { readonly id: string; readonly title?: string; readonly enabled?: boolean },
): Promise<ExternalCompanionMutationResult> {
  const result = await rubatoExternalCompanion.update(environmentId, input);
  await refreshExternalCompanions(environmentId);
  return result;
}

export async function rotateExternalCompanionTokens(
  environmentId: EnvironmentId,
  id: string,
): Promise<ExternalCompanionMutationResult> {
  const result = await rubatoExternalCompanion.rotate(environmentId, id);
  await refreshExternalCompanions(environmentId);
  return result;
}

export async function deleteExternalCompanion(
  environmentId: EnvironmentId,
  id: string,
): Promise<ExternalCompanionMutationResult> {
  const result = await rubatoExternalCompanion.remove(environmentId, id);
  if (storeSnapshot.selectedId === id) {
    selectExternalCompanion(null);
  }
  await refreshExternalCompanions(environmentId);
  return result;
}

export async function setExternalCompanionFollow(
  environmentId: EnvironmentId,
  id: string,
  leadId: string,
  watching: boolean,
): Promise<ExternalCompanionMutationResult> {
  const result = await rubatoExternalCompanion.follow(environmentId, id, leadId, watching);
  await refreshExternalCompanions(environmentId);
  return result;
}

/** Reactive external companion list + selection for the sidebar rail, lead menu, and Settings. */
export function useRubatoExternalCompanions(): ExternalCompanionsSnapshot {
  const environmentId = useReadyEnvironmentId();
  const snapshot = useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);
  useEffect(() => {
    if (environmentId === null) return;
    if (loadedForEnv === environmentId && storeSnapshot.loaded) return;
    if (inflightRefresh !== null && loadedForEnv === environmentId) return;
    const controller = new AbortController();
    void refreshExternalCompanions(environmentId, controller.signal);
    return () => controller.abort();
  }, [environmentId]);
  return snapshot;
}

// ── Single Lead-Thread Follow Action (Sidebar thread menu) ────────────────────────────────────

export interface ExternalFollowMenuItem {
  readonly id: string;
  readonly label: string;
  readonly children?: readonly { readonly id: string; readonly label: string }[];
}

/**
 * Builds the single lightweight Follow / Unfollow menu item for an ordinary lead thread when
 * at least one enabled External Companion exists. Never shown on companion rooms.
 */
export function buildExternalCompanionFollowMenuItems(
  threadId: string,
  environmentId?: EnvironmentId | null,
): readonly ExternalFollowMenuItem[] {
  if (typeof isCompanionThread === "function" && isCompanionThread(threadId)) return [];
  if (environmentId !== undefined && (loadedForEnv === null || environmentId !== loadedForEnv)) {
    return [];
  }
  const enabled = storeSnapshot.companions.filter((item) => item.enabled);
  if (enabled.length === 0) return [];
  const translate =
    typeof translateUiText === "function" ? translateUiText : (text: string) => text;
  if (enabled.length === 1) {
    const companion = enabled[0]!;
    const watching = companion.followedLeads.some((lead) => lead.leadId === threadId);
    return [
      {
        id: `${EXTERNAL_FOLLOW_MENU_PREFIX}${companion.id}:${watching ? "0" : "1"}`,
        label: watching
          ? translate(`Unfollow ${companion.title}`)
          : translate(`Follow with ${companion.title}`),
      },
    ];
  }
  return [
    {
      id: "rubato-external-follow",
      label: translate("Follow with external companion"),
      children: enabled.map((companion) => {
        const watching = companion.followedLeads.some((lead) => lead.leadId === threadId);
        return {
          id: `${EXTERNAL_FOLLOW_MENU_PREFIX}${companion.id}:${watching ? "0" : "1"}`,
          label: watching ? `✓ ${companion.title}` : companion.title,
        };
      }),
    },
  ];
}

export function parseExternalCompanionFollowAction(
  value: string,
): { readonly companionId: string; readonly watching: boolean } | null {
  if (!value.startsWith(EXTERNAL_FOLLOW_MENU_PREFIX)) return null;
  const rest = value.slice(EXTERNAL_FOLLOW_MENU_PREFIX.length);
  const sep = rest.lastIndexOf(":");
  if (sep <= 0) return null;
  const companionId = rest.slice(0, sep);
  const flag = rest.slice(sep + 1);
  if (flag !== "0" && flag !== "1") return null;
  return { companionId, watching: flag === "1" };
}

export async function handleExternalCompanionFollowAction(
  environmentId: EnvironmentId,
  threadId: string,
  actionValue: string,
): Promise<boolean> {
  const parsed = parseExternalCompanionFollowAction(actionValue);
  if (!parsed) return false;
  await setExternalCompanionFollow(environmentId, parsed.companionId, threadId, parsed.watching);
  return true;
}

/** Test-only helper to seed or reset module state cleanly between unit tests. */
export function resetExternalCompanionStoreForTest(
  companions: readonly ExternalCompanion[] = [],
  selectedId: string | null = null,
  environmentId: EnvironmentId | null = null,
) {
  loadedForEnv = environmentId;
  inflightRefresh = null;
  storeSnapshot = {
    companions,
    selectedId,
    loaded: companions.length > 0,
    error: null,
  };
  emitStore();
}
