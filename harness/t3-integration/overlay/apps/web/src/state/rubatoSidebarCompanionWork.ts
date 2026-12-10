import type { EnvironmentId } from "@t3tools/contracts";
import {
  type CompanionThreadPlacements,
  type HiddenCompanionWork,
  type WorkingDismissedMap,
  hiddenCompanionWork,
  importedWorkSessionId,
  resolveCompanionThreadState,
  withoutCompanionWorkThreads,
} from "@t3tools/shared/rubatoCompanionWorkThreads";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { translateUiText, useReadyEnvironmentId, useRubatoCompanion } from "./rubatoCompanion";
import { postRubato } from "./rubatoHttp";

interface KnownCompanionChoice {
  readonly id: string;
  readonly title: string;
}

let knownCompanions: readonly KnownCompanionChoice[] = [];

export function getKnownCompanions(): readonly KnownCompanionChoice[] {
  return knownCompanions;
}

export function buildCompanionMoveMenuItems(
  environmentId: EnvironmentId,
  threadId: string,
) {
  const info = getCompanionWorkThreadInfo(environmentId, threadId);
  if (!info.isCompanionWork || !info.sessionId || knownCompanions.length === 0) return [];
  return [
    {
      id: "rubato-move-companion" as const,
      label: translateUiText("Move to companion"),
      children: knownCompanions.map((companion) => ({
        id: `rubato-move-companion:${companion.id}` as const,
        label: companion.title,
      })),
    },
  ];
}

export interface CompanionWorkStoreSnapshot {
  readonly launches: ReadonlyMap<string, ReadonlySet<string>>;
  readonly origins: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly placements: ReadonlyMap<string, CompanionThreadPlacements>;
  readonly workingDismissed: ReadonlyMap<string, WorkingDismissedMap>;
}

let snapshot: CompanionWorkStoreSnapshot = {
  launches: new Map(),
  origins: new Map(),
  placements: new Map(),
  workingDismissed: new Map(),
};
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): CompanionWorkStoreSnapshot {
  return snapshot;
}

function setEnvironmentPlacements(environmentId: string, nextPlacements: CompanionThreadPlacements) {
  const prev = snapshot.placements.get(environmentId);
  if (prev && JSON.stringify(prev) === JSON.stringify(nextPlacements)) return;
  const nextMap = new Map(snapshot.placements);
  nextMap.set(environmentId, nextPlacements);
  snapshot = { ...snapshot, placements: nextMap };
  emit();
}

function setEnvironmentWorkingDismissed(environmentId: string, nextDismissed: WorkingDismissedMap) {
  const prev = snapshot.workingDismissed.get(environmentId);
  if (prev && JSON.stringify(prev) === JSON.stringify(nextDismissed)) return;
  const nextMap = new Map(snapshot.workingDismissed);
  nextMap.set(environmentId, nextDismissed);
  snapshot = { ...snapshot, workingDismissed: nextMap };
  emit();
}

export async function refreshCompanionThreadPlacements(
  environmentId: EnvironmentId,
  signal?: AbortSignal,
): Promise<CompanionThreadPlacements | null> {
  const answer = await postRubato<{
    placements?: CompanionThreadPlacements;
    workingDismissed?: WorkingDismissedMap;
  }>(
    environmentId,
    "/rubato/companion",
    "thread-placements",
    {},
    "companion thread placements",
    signal,
  );
  if (answer.workingDismissed) setEnvironmentWorkingDismissed(environmentId, answer.workingDismissed);
  if (!answer.placements) return null;
  setEnvironmentPlacements(environmentId, answer.placements);
  return answer.placements;
}

export async function dismissCompanionWorkingLeads(
  environmentId: EnvironmentId,
  items: ReadonlyArray<{ readonly sessionId: string; readonly activityAt?: number }>,
): Promise<WorkingDismissedMap> {
  const sessionIds = [...new Set(items.map((item) => item.sessionId).filter(Boolean))];
  if (sessionIds.length === 0) return snapshot.workingDismissed.get(environmentId) ?? {};
  const minTimestamp = items.reduce(
    (max, item) => (typeof item.activityAt === "number" && Number.isFinite(item.activityAt) ? Math.max(max, item.activityAt) : max),
    0,
  );
  const mark = Math.max(Date.now(), minTimestamp);
  const current = snapshot.workingDismissed.get(environmentId) ?? {};
  const optimistic: Record<string, number> = { ...current };
  for (const id of sessionIds) optimistic[id] = Math.max(optimistic[id] ?? 0, mark);
  setEnvironmentWorkingDismissed(environmentId, optimistic);
  try {
    const answer = await postRubato<{ workingDismissed?: WorkingDismissedMap }>(
      environmentId,
      "/rubato/companion",
      "dismiss-working-leads",
      { sessionIds, minTimestamp },
      "dismiss companion working leads",
    );
    const next = answer.workingDismissed ?? optimistic;
    setEnvironmentWorkingDismissed(environmentId, next);
    return next;
  } catch (error) {
    setEnvironmentWorkingDismissed(environmentId, current);
    throw error;
  }
}

export async function restoreCompanionWorkingLeads(
  environmentId: EnvironmentId,
  sessionIds: readonly string[],
): Promise<WorkingDismissedMap> {
  const unique = [...new Set(sessionIds.filter(Boolean))];
  if (unique.length === 0) return snapshot.workingDismissed.get(environmentId) ?? {};
  const current = snapshot.workingDismissed.get(environmentId) ?? {};
  const optimistic: Record<string, number> = { ...current };
  for (const id of unique) delete optimistic[id];
  setEnvironmentWorkingDismissed(environmentId, optimistic);
  try {
    const answer = await postRubato<{ workingDismissed?: WorkingDismissedMap }>(
      environmentId,
      "/rubato/companion",
      "restore-working-leads",
      { sessionIds: unique },
      "restore companion working leads",
    );
    const next = answer.workingDismissed ?? optimistic;
    setEnvironmentWorkingDismissed(environmentId, next);
    return next;
  } catch (error) {
    setEnvironmentWorkingDismissed(environmentId, current);
    throw error;
  }
}

export function useWorkingDismissedByEnvironment(): ReadonlyMap<string, WorkingDismissedMap> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).workingDismissed;
}

export async function promoteCompanionThread(
  environmentId: EnvironmentId,
  sessionId: string,
  companionId?: string | null,
): Promise<CompanionThreadPlacements> {
  const current = snapshot.placements.get(environmentId) ?? {};
  const optimistic: CompanionThreadPlacements = {
    ...current,
    [sessionId]: {
      mode: "ordinary",
      companionId: companionId ?? current[sessionId]?.companionId ?? snapshot.origins.get(environmentId)?.get(sessionId) ?? null,
      updatedAt: Date.now(),
    },
  };
  setEnvironmentPlacements(environmentId, optimistic);
  try {
    const answer = await postRubato<{ placements: CompanionThreadPlacements }>(
      environmentId,
      "/rubato/companion",
      "promote-thread",
      { sessionId, ...(companionId ? { companionId } : {}) },
      "promote companion thread",
    );
    setEnvironmentPlacements(environmentId, answer.placements);
    return answer.placements;
  } catch (error) {
    setEnvironmentPlacements(environmentId, current);
    throw error;
  }
}

export async function moveThreadToCompanion(
  environmentId: EnvironmentId,
  sessionId: string,
  companionId: string,
): Promise<CompanionThreadPlacements> {
  const current = snapshot.placements.get(environmentId) ?? {};
  const optimistic: CompanionThreadPlacements = {
    ...current,
    [sessionId]: { mode: "companion", companionId, updatedAt: Date.now() },
  };
  setEnvironmentPlacements(environmentId, optimistic);
  try {
    const answer = await postRubato<{ placements: CompanionThreadPlacements }>(
      environmentId,
      "/rubato/companion",
      "move-thread-to-companion",
      { sessionId, companionId },
      "move thread to companion",
    );
    setEnvironmentPlacements(environmentId, answer.placements);
    return answer.placements;
  } catch (error) {
    setEnvironmentPlacements(environmentId, current);
    throw error;
  }
}

export function getCompanionWorkThreadInfo(environmentId: string | null | undefined, threadId: string | null | undefined) {
  if (!environmentId || !threadId) {
    return { sessionId: null, isCompanionWork: false, promoted: false, companionId: null };
  }
  const sessionId = importedWorkSessionId(threadId);
  if (!sessionId) {
    return { sessionId: null, isCompanionWork: false, promoted: false, companionId: null };
  }
  const origin = snapshot.origins.get(environmentId)?.get(sessionId) ?? (snapshot.launches.get(environmentId)?.has(sessionId) ? "segno" : null);
  const state = resolveCompanionThreadState(sessionId, origin, snapshot.placements.get(environmentId));
  return { sessionId, ...state };
}

export function useCompanionThreadPlacements(environmentId: EnvironmentId | null | undefined): CompanionThreadPlacements {
  const store = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    if (!environmentId) return;
    return startRoomPoll(15_000, async (signal) => {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
      await refreshCompanionThreadPlacements(environmentId, requestSignal).catch(() => null);
    });
  }, [environmentId]);
  return (environmentId ? store.placements.get(environmentId) : undefined) ?? {};
}

export function useCompanionWorkThreadInfo(
  environmentId: EnvironmentId | null | undefined,
  threadId: string | null | undefined,
) {
  const store = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => {
    if (!environmentId || !threadId) {
      return { sessionId: null, isCompanionWork: false, promoted: false, companionId: null };
    }
    const sessionId = importedWorkSessionId(threadId);
    if (!sessionId) {
      return { sessionId: null, isCompanionWork: false, promoted: false, companionId: null };
    }
    const origin =
      store.origins.get(environmentId)?.get(sessionId) ??
      (store.launches.get(environmentId)?.has(sessionId) ? "segno" : null);
    const state = resolveCompanionThreadState(sessionId, origin, store.placements.get(environmentId));
    return { sessionId, ...state };
  }, [environmentId, threadId, store]);
}

export function useSidebarCompanionWork<T extends {
  readonly id: string;
  readonly environmentId: EnvironmentId;
}>(
  allThreads: readonly T[],
): readonly T[] {
  const store = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const primary = useReadyEnvironmentId();
  const { companions } = useRubatoCompanion();
  knownCompanions = companions.map((c) => ({ id: c.id, title: c.title ?? c.id }));
  // Current and past companion rooms belong to the rail, regardless of the work-thread switch.
  const threadIds = useMemo(() => new Set(companions.flatMap(({ threadId, conversationThreadIds }) =>
    [threadId, ...(conversationThreadIds ?? [])])), [companions]);
  const threads = useMemo(() => {
    const list = allThreads.filter(({ id }) => !threadIds.has(id));
    return list.length === allThreads.length ? allThreads : list;
  }, [allThreads, threadIds]);
  const show = useClientSettings((settings) => settings.rubatoShowCompanionLeads);
  const environments = useMemo(
    () => JSON.stringify([...new Set(
      threads.filter(({ id }) => importedWorkSessionId(id) !== null).map(({ environmentId }) => environmentId),
    )].sort()),
    [threads],
  );
  const roomIds = JSON.stringify(companions.filter(({ sessionId }) => sessionId).map(({ id }) => id).sort());
  useEffect(() => {
    const ids = JSON.parse(environments) as EnvironmentId[];
    if (!ids.length) return;
    const roomEnvironment = primary && ids.includes(primary) ? primary : null;
    const rooms = JSON.parse(roomIds) as string[];
    const revisions = new Map<string, string>();
    return startRoomPoll(15_000, async (signal) => {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
      const [launchResults, placementResults] = await Promise.all([
        Promise.allSettled([
        ...ids.map(async (id) => {
          const answer = await postRubato<{ sessionIds: readonly string[] | null }>(
            id, "/rubato/companion", "lead-sessions", {}, "companion work threads", requestSignal,
          );
          return { envId: id, companionId: null as string | null, sessionIds: answer.sessionIds ?? [] };
        }),
        // The room also knows about work forks and older launches without an inventory marker.
        ...(roomEnvironment === null ? [] : rooms.map(async (companionId) => {
          const answer = await postRubato<{ revision?: string; workSessionIds?: readonly string[] }>(
            roomEnvironment, "/rubato/companion", "inner",
            { companionId, boundaries: [], versioned: true, view: "work-ids", revision: revisions.get(companionId) },
            "companion work threads", requestSignal,
          );
          if (answer.revision) revisions.set(companionId, answer.revision);
          return { envId: roomEnvironment, companionId, sessionIds: answer.workSessionIds ?? [] };
        })),
        ]),
        Promise.allSettled(
          ids.map(async (id) => {
            const answer = await postRubato<{
              placements?: CompanionThreadPlacements;
              workingDismissed?: WorkingDismissedMap;
            }>(
              id, "/rubato/companion", "thread-placements", {}, "companion thread placements", requestSignal,
            );
            return { envId: id, placements: answer.placements ?? {}, workingDismissed: answer.workingDismissed ?? {} };
          }),
        ),
      ]);
      if (signal.aborted) return false;
      let nextLaunches: Map<string, ReadonlySet<string>> | undefined;
      let nextOrigins: Map<string, ReadonlyMap<string, string>> | undefined;
      let nextPlacements: Map<string, CompanionThreadPlacements> | undefined;
      let nextDismissed: Map<string, WorkingDismissedMap> | undefined;
      for (const result of launchResults) {
        if (result.status !== "fulfilled") continue;
        const { envId, companionId, sessionIds } = result.value;
        const known = (nextLaunches ?? snapshot.launches).get(envId);
        if (sessionIds.some((sessionId) => !known?.has(sessionId))) {
          (nextLaunches ??= new Map(snapshot.launches)).set(envId, new Set([...(known ?? []), ...sessionIds]));
        }
        if (companionId) {
          const currentOrigins = (nextOrigins ?? snapshot.origins).get(envId);
          for (const sessionId of sessionIds) {
            if (currentOrigins?.get(sessionId) === companionId) continue;
            if (!nextOrigins) nextOrigins = new Map(snapshot.origins);
            const envMap = new Map(nextOrigins.get(envId) ?? []);
            envMap.set(sessionId, companionId);
            nextOrigins.set(envId, envMap);
          }
        }
      }
      for (const result of placementResults) {
        if (result.status !== "fulfilled") continue;
        const { envId, placements, workingDismissed } = result.value;
        const prev = (nextPlacements ?? snapshot.placements).get(envId);
        if (!prev || JSON.stringify(prev) !== JSON.stringify(placements)) {
          (nextPlacements ??= new Map(snapshot.placements)).set(envId, placements);
        }
        const prevDismissed = (nextDismissed ?? snapshot.workingDismissed).get(envId);
        if (!prevDismissed || JSON.stringify(prevDismissed) !== JSON.stringify(workingDismissed)) {
          (nextDismissed ??= new Map(snapshot.workingDismissed)).set(envId, workingDismissed);
        }
      }
      if (nextLaunches || nextOrigins || nextPlacements || nextDismissed) {
        snapshot = {
          launches: nextLaunches ?? snapshot.launches,
          origins: nextOrigins ?? snapshot.origins,
          placements: nextPlacements ?? snapshot.placements,
          workingDismissed: nextDismissed ?? snapshot.workingDismissed,
        };
        emit();
      }
    });
  }, [environments, primary, roomIds]);
  return useMemo(
    () => withoutCompanionWorkThreads(threads, store.launches, show, store.placements),
    [threads, store.launches, show, store.placements],
  );
}

/** The companion work the list leaves out, read from the store useSidebarCompanionWork keeps fresh. */
export function useHiddenCompanionWork<T extends { readonly id: string; readonly environmentId: EnvironmentId }>(
  allThreads: readonly T[],
): HiddenCompanionWork<T>[] {
  const store = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const { companions } = useRubatoCompanion();
  const show = useClientSettings((settings) => settings.rubatoShowCompanionLeads);
  const roomThreadIds = useMemo(
    () => new Set(companions.flatMap(({ threadId, conversationThreadIds }) => [threadId, ...(conversationThreadIds ?? [])])),
    [companions],
  );
  return useMemo(
    () => hiddenCompanionWork(allThreads, store, show, roomThreadIds as ReadonlySet<string>),
    [allThreads, store, show, roomThreadIds],
  );
}

/** Tests: the launches, origins and placements the server answered. */
export function __setCompanionWorkForTests(next: Partial<CompanionWorkStoreSnapshot>) {
  snapshot = { ...snapshot, ...next };
  emit();
}
