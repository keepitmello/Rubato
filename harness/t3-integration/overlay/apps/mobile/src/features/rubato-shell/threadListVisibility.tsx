import { useAtomValue } from "@effect/atom-react";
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
import type { MenuAction } from "@react-native-menu/menu";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { View } from "react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAppActive } from "../../lib/appState";
import { useCompanions } from "../companions/companionsStore";
import { phoneLocale } from "../companions/copy";
import { postRubato } from "../companions/rubatoHttp";
import { startRoomPoll } from "../companions/roomPoll";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { projectKey, toggleProjectVisibility, visibleProjects } from "./threadListVisibilityModel";

const NO_PROJECTS: readonly string[] = [];
const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);
const NO_LAUNCHES: ReadonlySet<string> = new Set();
const NO_ROOMS: ReadonlySet<string> = new Set();
type ProjectRef = Parameters<typeof projectKey>[0];

function useVisibilityPreferences() {
  const read = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(read);
  return { preferences: loaded ? read.value : null, save, loaded };
}

export function ThreadListVisibilitySettings() {
  const gt = useGT();
  const { preferences, save, loaded } = useVisibilityPreferences();
  return (
    <SettingsSection title={gt`List display`}>
      <SettingsSwitchRow
        icon="text.bubble"
        label={gt`Show companion-created threads`}
        subtitle={gt`When hidden, you can still open them from a companion chat. Notifications are separate.`}
        value={preferences?.rubatoShowCompanionLeads === true}
        disabled={!loaded}
        onValueChange={(value) => void save({ transform: () => ({ rubatoShowCompanionLeads: value }) })}
      />
      {/* How the companions' leads look at the end of Working (workingAgents.tsx). */}
      <View className="gap-2 px-4 py-3">
        <Text className="text-[15px] text-foreground">{l("컴패니언 표시", "Companion leads")}</Text>
        <SegmentedControl
          variant="card"
          size="compact"
          options={[
            { value: "card" as const, label: l("카드", "Card") },
            { value: "mid" as const, label: l("중간", "Two lines") },
            { value: "slim" as const, label: l("슬림", "Slim") },
          ]}
          selected={preferences?.rubatoCompanionDensity ?? "card"}
          onSelect={(value) => {
            if (loaded) void save({ transform: () => ({ rubatoCompanionDensity: value }) });
          }}
        />
      </View>
    </SettingsSection>
  );
}

function useCompanionLaunchSessions(visible: boolean) {
  const active = useAppActive();
  const { companions } = useCompanions(visible && active);
  const store = useSyncExternalStore(subscribeWork, getWorkSnapshot, getWorkSnapshot);
  const sources = JSON.stringify(companions.flatMap(({ id, environmentId, sessionId }) => sessionId ? [[environmentId, id, sessionId]] : []));
  useEffect(() => {
    if (!visible || !active) return;
    const entries = JSON.parse(sources) as readonly (readonly [EnvironmentId, string, string])[];
    if (!entries.length) return;
    const revisions = new Map<string, string>();
    return startRoomPoll(15_000, async (signal) => {
      const environmentIds = [...new Set(entries.map(([id]) => id))];
      const durable = await Promise.allSettled(environmentIds.map(async (environmentId) => {
        const answer = await postRubato<{ sessionIds: readonly string[] | null }>(
          environmentId, "/rubato/companion", "lead-sessions", {}, { timeoutMs: 4_000, signal },
        );
        return { environmentId, companionId: null as string | null, ids: answer.sessionIds ?? [] };
      }));
      const placementRes = await Promise.allSettled(environmentIds.map(async (environmentId) => {
        const answer = await postRubato<{
          placements?: CompanionThreadPlacements;
          workingDismissed?: WorkingDismissedMap;
        }>(
          environmentId, "/rubato/companion", "thread-placements", {}, { timeoutMs: 4_000, signal },
        );
        return {
          environmentId,
          placements: answer.placements ?? {},
          workingDismissed: answer.workingDismissed ?? {},
        };
      }));
      if (signal.aborted) return false;
      // Pairing with an older Mac still works: its companion rooms already expose launch records.
      const results = await Promise.allSettled(entries.map(async ([environmentId, companionId]) => {
        const key = JSON.stringify([environmentId, companionId]);
        const answer = await postRubato<{
          revision?: string; unchanged?: true; workSessionIds?: readonly string[];
          spans?: readonly ({ launches?: readonly { sessionId: string | null }[] } | null)[];
        }>(
          environmentId, "/rubato/companion", "inner",
          { companionId, boundaries: [], versioned: true, view: "work-ids", revision: revisions.get(key) },
          { timeoutMs: 4_000, signal },
        );
        if (answer.revision && !signal.aborted) revisions.set(key, answer.revision);
        return {
          environmentId,
          companionId,
          ids: answer.workSessionIds ??
            (answer.spans?.[0]?.launches ?? []).flatMap(({ sessionId }) => sessionId ? [sessionId] : []),
        };
      }));
      if (signal.aborted) return false;
      let nextLaunches: Map<string, ReadonlySet<string>> | undefined;
      let nextOrigins: Map<string, ReadonlyMap<string, string>> | undefined;
      let nextPlacements: Map<string, CompanionThreadPlacements> | undefined;
      let nextDismissed: Map<string, WorkingDismissedMap> | undefined;
      for (const result of [...durable, ...results]) {
        if (result.status !== "fulfilled") continue;
        const { environmentId, companionId, ids } = result.value;
        const existing = (nextLaunches ?? workSnapshot.launches).get(environmentId) ?? NO_LAUNCHES;
        if (ids.some((id) => !existing.has(id))) {
          if (!nextLaunches) nextLaunches = new Map(workSnapshot.launches);
          nextLaunches.set(environmentId, new Set([...existing, ...ids]));
        }
        if (companionId) {
          const currentOrigins = (nextOrigins ?? workSnapshot.origins).get(environmentId);
          for (const id of ids) {
            if (currentOrigins?.get(id) === companionId) continue;
            if (!nextOrigins) nextOrigins = new Map(workSnapshot.origins);
            const envMap = new Map(nextOrigins.get(environmentId) ?? []);
            envMap.set(id, companionId);
            nextOrigins.set(environmentId, envMap);
          }
        }
      }
      for (const result of placementRes) {
        if (result.status !== "fulfilled") continue;
        const { environmentId, placements, workingDismissed } = result.value;
        const prev = (nextPlacements ?? workSnapshot.placements).get(environmentId);
        if (!prev || JSON.stringify(prev) !== JSON.stringify(placements)) {
          if (!nextPlacements) nextPlacements = new Map(workSnapshot.placements);
          nextPlacements.set(environmentId, placements);
        }
        const prevDismissed = (nextDismissed ?? workSnapshot.workingDismissed).get(environmentId);
        if (!prevDismissed || JSON.stringify(prevDismissed) !== JSON.stringify(workingDismissed)) {
          if (!nextDismissed) nextDismissed = new Map(workSnapshot.workingDismissed);
          nextDismissed.set(environmentId, workingDismissed);
        }
      }
      if (nextLaunches || nextOrigins || nextPlacements || nextDismissed) {
        workSnapshot = {
          launches: nextLaunches ?? workSnapshot.launches,
          origins: nextOrigins ?? workSnapshot.origins,
          placements: nextPlacements ?? workSnapshot.placements,
          workingDismissed: nextDismissed ?? workSnapshot.workingDismissed,
        };
        emitWork();
      }
    });
  }, [active, sources, visible]);
  return store;
}

interface MobileCompanionWorkSnapshot {
  readonly launches: ReadonlyMap<string, ReadonlySet<string>>;
  readonly origins: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly placements: ReadonlyMap<string, CompanionThreadPlacements>;
  readonly workingDismissed: ReadonlyMap<string, WorkingDismissedMap>;
}

let workSnapshot: MobileCompanionWorkSnapshot = {
  launches: new Map(),
  origins: new Map(),
  placements: new Map(),
  workingDismissed: new Map(),
};
const workListeners = new Set<() => void>();

function emitWork() {
  for (const listener of workListeners) listener();
}

function subscribeWork(listener: () => void) {
  workListeners.add(listener);
  return () => {
    workListeners.delete(listener);
  };
}

function getWorkSnapshot(): MobileCompanionWorkSnapshot {
  return workSnapshot;
}

function setEnvPlacements(environmentId: string, nextPlacements: CompanionThreadPlacements) {
  const prev = workSnapshot.placements.get(environmentId);
  if (prev && JSON.stringify(prev) === JSON.stringify(nextPlacements)) return;
  const nextMap = new Map(workSnapshot.placements);
  nextMap.set(environmentId, nextPlacements);
  workSnapshot = { ...workSnapshot, placements: nextMap };
  emitWork();
}

function setEnvWorkingDismissed(environmentId: string, nextDismissed: WorkingDismissedMap) {
  const prev = workSnapshot.workingDismissed.get(environmentId);
  if (prev && JSON.stringify(prev) === JSON.stringify(nextDismissed)) return;
  const nextMap = new Map(workSnapshot.workingDismissed);
  nextMap.set(environmentId, nextDismissed);
  workSnapshot = { ...workSnapshot, workingDismissed: nextMap };
  emitWork();
}

export function useMobileWorkingDismissed(): ReadonlyMap<string, WorkingDismissedMap> {
  return useSyncExternalStore(subscribeWork, getWorkSnapshot, getWorkSnapshot).workingDismissed;
}

export async function refreshMobileCompanionPlacements(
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
    { timeoutMs: 4_000, signal },
  );
  if (answer.workingDismissed) setEnvWorkingDismissed(environmentId, answer.workingDismissed);
  if (!answer.placements) return null;
  setEnvPlacements(environmentId, answer.placements);
  return answer.placements;
}

export async function dismissMobileWorkingLeads(
  environmentId: EnvironmentId,
  items: ReadonlyArray<{ readonly sessionId: string; readonly activityAt?: number }>,
): Promise<WorkingDismissedMap> {
  const sessionIds = [...new Set(items.map((item) => item.sessionId).filter(Boolean))];
  if (sessionIds.length === 0) return workSnapshot.workingDismissed.get(environmentId) ?? {};
  const minTimestamp = items.reduce(
    (max, item) => (typeof item.activityAt === "number" && Number.isFinite(item.activityAt) ? Math.max(max, item.activityAt) : max),
    0,
  );
  const mark = Math.max(Date.now(), minTimestamp);
  const current = workSnapshot.workingDismissed.get(environmentId) ?? {};
  const optimistic: Record<string, number> = { ...current };
  for (const id of sessionIds) optimistic[id] = Math.max(optimistic[id] ?? 0, mark);
  setEnvWorkingDismissed(environmentId, optimistic);
  try {
    const answer = await postRubato<{ workingDismissed?: WorkingDismissedMap }>(
      environmentId,
      "/rubato/companion",
      "dismiss-working-leads",
      { sessionIds, minTimestamp },
      { timeoutMs: 4_000 },
    );
    const next = answer.workingDismissed ?? optimistic;
    setEnvWorkingDismissed(environmentId, next);
    return next;
  } catch (error) {
    setEnvWorkingDismissed(environmentId, current);
    throw error;
  }
}

export async function restoreMobileWorkingLeads(
  environmentId: EnvironmentId,
  sessionIds: readonly string[],
): Promise<WorkingDismissedMap> {
  const unique = [...new Set(sessionIds.filter(Boolean))];
  if (unique.length === 0) return workSnapshot.workingDismissed.get(environmentId) ?? {};
  const current = workSnapshot.workingDismissed.get(environmentId) ?? {};
  const optimistic: Record<string, number> = { ...current };
  for (const id of unique) delete optimistic[id];
  setEnvWorkingDismissed(environmentId, optimistic);
  try {
    const answer = await postRubato<{ workingDismissed?: WorkingDismissedMap }>(
      environmentId,
      "/rubato/companion",
      "restore-working-leads",
      { sessionIds: unique },
      { timeoutMs: 4_000 },
    );
    const next = answer.workingDismissed ?? optimistic;
    setEnvWorkingDismissed(environmentId, next);
    return next;
  } catch (error) {
    setEnvWorkingDismissed(environmentId, current);
    throw error;
  }
}

export async function promoteCompanionThread(
  environmentId: EnvironmentId,
  sessionId: string,
  companionId?: string | null,
): Promise<CompanionThreadPlacements> {
  const current = workSnapshot.placements.get(environmentId) ?? {};
  const optimistic: CompanionThreadPlacements = {
    ...current,
    [sessionId]: {
      mode: "ordinary",
      companionId:
        companionId ??
        current[sessionId]?.companionId ??
        workSnapshot.origins.get(environmentId)?.get(sessionId) ??
        null,
      updatedAt: Date.now(),
    },
  };
  setEnvPlacements(environmentId, optimistic);
  try {
    const answer = await postRubato<{ placements: CompanionThreadPlacements }>(
      environmentId,
      "/rubato/companion",
      "promote-thread",
      { sessionId, ...(companionId ? { companionId } : {}) },
      { timeoutMs: 4_000 },
    );
    setEnvPlacements(environmentId, answer.placements);
    return answer.placements;
  } catch (error) {
    setEnvPlacements(environmentId, current);
    throw error;
  }
}

export async function moveThreadToCompanion(
  environmentId: EnvironmentId,
  sessionId: string,
  companionId: string,
): Promise<CompanionThreadPlacements> {
  const current = workSnapshot.placements.get(environmentId) ?? {};
  const optimistic: CompanionThreadPlacements = {
    ...current,
    [sessionId]: { mode: "companion", companionId, updatedAt: Date.now() },
  };
  setEnvPlacements(environmentId, optimistic);
  try {
    const answer = await postRubato<{ placements: CompanionThreadPlacements }>(
      environmentId,
      "/rubato/companion",
      "move-thread-to-companion",
      { sessionId, companionId },
      { timeoutMs: 4_000 },
    );
    setEnvPlacements(environmentId, answer.placements);
    return answer.placements;
  } catch (error) {
    setEnvPlacements(environmentId, current);
    throw error;
  }
}

export function useCompanionThreadPlacements(environmentId: EnvironmentId | null | undefined): CompanionThreadPlacements {
  const store = useSyncExternalStore(subscribeWork, getWorkSnapshot, getWorkSnapshot);
  useEffect(() => {
    if (!environmentId) return;
    return startRoomPoll(15_000, async (signal) => {
      await refreshMobileCompanionPlacements(environmentId, signal).catch(() => null);
    });
  }, [environmentId]);
  return (environmentId ? store.placements.get(environmentId) : undefined) ?? {};
}

export function useCompanionWorkThreadInfo(
  environmentId: EnvironmentId | null | undefined,
  threadId: string | null | undefined,
) {
  const store = useSyncExternalStore(subscribeWork, getWorkSnapshot, getWorkSnapshot);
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

export function useCompanionMoveMenuItems(thread: { readonly environmentId: EnvironmentId; readonly id: string }): MenuAction[] {
  const gt = useGT();
  const { companions } = useCompanions(true);
  const info = useCompanionWorkThreadInfo(thread.environmentId, thread.id);
  return useMemo(() => {
    if (!info.isCompanionWork || !info.sessionId) return [];
    const choices = companions.filter((c) => c.environmentId === thread.environmentId);
    if (choices.length === 0) return [];
    return [
      {
        id: "rubato-move-companion",
        title: gt`Move to companion`,
        image: "arrow.uturn.backward",
        subactions: choices.map((companion) => ({
          id: `rubato-move-companion:${companion.id}`,
          title: companion.title ?? companion.id,
          state: companion.id === info.companionId ? ("on" as const) : ("off" as const),
        })),
      },
    ];
  }, [companions, gt, info.companionId, info.isCompanionWork, info.sessionId, thread.environmentId]);
}

export function useThreadListVisibility(visible: boolean) {
  const { preferences, save, loaded } = useVisibilityPreferences();
  const showLeads = preferences?.rubatoShowCompanionLeads === true;
  const work = useCompanionLaunchSessions(visible);
  const keys = preferences?.rubatoHiddenProjectKeys ?? NO_PROJECTS;
  const hidden = useMemo(() => new Set(keys), [keys]);
  return {
    hidden,
    toggle(keys: readonly string[]) {
      if (loaded) void save({ transform: (current) => ({
        rubatoHiddenProjectKeys: toggleProjectVisibility(current.rubatoHiddenProjectKeys ?? NO_PROJECTS, keys),
      }) });
    },
    reset() {
      if (loaded) void save({ transform: () => ({ rubatoHiddenProjectKeys: NO_PROJECTS }) });
    },
    filterProjects<T extends ProjectRef>(items: readonly T[]) {
      return visibleProjects(items, hidden);
    },
    filterThreads<T extends ProjectRef & { readonly id: string }>(items: readonly T[]) {
      return withoutCompanionWorkThreads(visibleProjects(items, hidden), work.launches, showLeads, work.placements);
    },
    /**
     * The companion work filterThreads leaves out, each with its companion, for the end of Working
     * (workingAgents.tsx); nothing while companion work is listed. Rooms are already gone from the
     * threads the lists read (companionThreads.ts).
     */
    hiddenCompanionWork<T extends { readonly id: string; readonly environmentId: string }>(items: readonly T[]): HiddenCompanionWork<T>[] {
      return hiddenCompanionWork(items, work, showLeads, NO_ROOMS);
    },
  };
}

export function useProjectVisibilityMenu<T extends { key: string; title: string; projectRefs: readonly ProjectRef[] }>(
  scopes: readonly T[], visibility: ReturnType<typeof useThreadListVisibility>, selectProject: (key: string | null) => void,
) {
  const gt = useGT();
  const active = scopes.some((scope) => scope.projectRefs.some((ref) => visibility.hidden.has(projectKey(ref))));
  const visibleScopes = scopes.filter((scope) => scope.projectRefs.some((ref) => !visibility.hidden.has(projectKey(ref))));
  const visibleKeys = new Set(visibleScopes.map((scope) => scope.key));
  const items: AppBarMenuItem[] = scopes.length === 0 ? [] : [{
    id: "rubato-project-visibility",
    title: gt`Projects shown in list`,
    items: [
      ...scopes.map((scope) => ({
        id: `rubato-project-visibility:${scope.key}`,
        title: scope.title,
        selected: visibleKeys.has(scope.key),
        onPress: () => {
          visibility.toggle(scope.projectRefs.map(projectKey));
          if (visibleKeys.has(scope.key)) selectProject(null);
        },
      })),
      ...(active ? [{ id: "rubato-project-visibility:reset", title: gt`Show all projects`, onPress: visibility.reset }] : []),
    ],
  }];
  return { items, active, visibleScopes, visibleKeys };
}

export function ProjectVisibilityPill({ items, active }: { items: readonly AppBarMenuItem[]; active: boolean }) {
  const gt = useGT();
  const group = items[0];
  if (!group || !("items" in group)) return null;
  const actions = group.items.flatMap((item) => "onPress" in item ? [{
    id: item.id, title: item.title, ...(item.selected === undefined ? {} : { state: item.selected ? "on" as const : "off" as const }),
  }] : []);
  return (
    <ListFilterMenu label={gt`Projects shown`} accessibilityLabel={gt`Projects shown in list`} active={active}
      actions={actions} onSelect={(id) => {
        const item = group.items.find((candidate) => candidate.id === id);
        if (item && "onPress" in item) item.onPress();
      }} />
  );
}
