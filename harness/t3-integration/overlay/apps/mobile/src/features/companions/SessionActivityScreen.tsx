import { useAtomValue } from "@effect/atom-react";
import { leadRunIsActive, leadSaid, type WorkTarget } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { environmentThreadShells } from "../../state/threads";
import { roomWorkThreads } from "./roomLeadsModel";
import { useAppActive } from "../../lib/appState";
import { columnStyle } from "../../lib/rubatoResponsive";
import { useIsFocused, useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import { deriveLatestContextWindowSnapshot, latestProviderTurnTokenUsage } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { hierarchyChildren } from "@t3tools/shared/rubatoAgentTranscript";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, ScrollView, Switch, View, Pressable } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  readMobileThreadCache,
  resolveSessionCacheVisibility,
  rubatoCacheIsCold,
  setMobileSessionAutoCompact,
  setMobileSessionCacheWarming,
  type RubatoCacheSnapshot,
} from "../rubato-cache/coldCacheGuard";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useQuietThreadStructure, useQuietVisibleTurnItems } from "../../state/use-thread-detail";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { startOpeningDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { AgentModelMark } from "./AgentModelMark";
import { hierarchyAgentActive, hierarchyStatus, navigateToHierarchyNode } from "./agentHierarchyMenu";
import { RoomWorkList } from "./RoomLeadsSheet";
import { phoneLocale } from "./copy";
import { useRoomLaunches } from "./roomLaunches";
import { startRoomPoll } from "./roomPoll";
import { agentActivity, agentInProgress, agentReport, readAgentTranscript, useSessionActivity } from "./sessionActivity";
import { navigateToConversation, type SessionActivityParams } from "./sessionActivityNavigation";
import { sessionModelLabel } from "./sessionModelLabel";

const l = (ko: string, en: string) => phoneLocale().startsWith("ko") ? ko : en;
const HOUR_MS = 3_600_000;
const MAX_WARM_HOURS = 12;

function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString(phoneLocale(), { hour: "2-digit", minute: "2-digit" });
}

function formatRemaining(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return l("1분 미만", "under 1m");
  if (minutes < 60) return l(`${minutes}분`, `${minutes}m`);
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0 ? l(`${hours}시간 ${rem}분`, `${hours}h ${rem}m`) : l(`${hours}시간`, `${hours}h`);
}

function warmingHoursLeft(until: number | undefined, now: number): { label: string; base: number } {
  const left = until != null ? until - now : 0;
  if (left <= 0) return { label: "0h", base: 0 };
  if (left < HOUR_MS) return { label: `${Math.max(1, Math.floor(left / 60_000))}m`, base: 1 };
  const hours = Math.max(1, Math.round(left / HOUR_MS));
  return { label: `${hours}h`, base: hours };
}

function ContextLine({ usage }: { usage: SessionActivityParams["contextUsage"] }) {
  const tokens = (value: number) => value.toLocaleString(phoneLocale());
  return (
    <View className="mb-3 border-b-[0.5px] border-border/60 pb-3">
      <Text numberOfLines={1} className="text-[13px] tabular-nums text-foreground-muted">
        {usage
          ? `${l("컨텍스트", "Context")} ${Math.round(usage.percent)}% · ${tokens(usage.usedTokens)} / ${tokens(usage.contextWindow)}`
          : l("컨텍스트 사용량 정보 없음", "No context usage reported")}
      </Text>
    </View>
  );
}

function ThreadContext({ environmentId, threadId }: SessionActivityParams) {
  const ref = useMemo(
    () => ({ environmentId: environmentId as EnvironmentId, threadId: threadId as ThreadId }),
    [environmentId, threadId],
  );
  const projection = useQuietThreadStructure(ref)?.projection;
  const visibleTurnItems = useQuietVisibleTurnItems(ref);
  const provider = projection?.providerThreads.find(({ id }) => id === projection.thread.activeProviderThreadId);
  const usage = deriveLatestContextWindowSnapshot(
    visibleTurnItems, latestProviderTurnTokenUsage(projection?.providerTurns ?? [], projection, provider), provider,
  );
  return <ContextLine usage={usage?.maxTokens && usage.usedTokens !== null ? {
    usedTokens: usage.usedTokens, contextWindow: usage.maxTokens,
    percent: usage.usedPercentage ?? usage.usedTokens / usage.maxTokens * 100,
  } : null} />;
}

function CacheControls({ environmentId, threadId, companionId, visible }: SessionActivityParams & { visible: boolean }) {
  const [cache, setCache] = useState<RubatoCacheSnapshot | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [savingWarming, setSavingWarming] = useState(false);
  const [draftHours, setDraftHours] = useState<number | null>(null);
  const [autoCompactOverride, setAutoCompactOverride] = useState<boolean | null>(null);
  const [savingAutoCompact, setSavingAutoCompact] = useState(false);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const saveHoursTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readMobileThreadCache(environmentId as EnvironmentId, threadId as ThreadId).then((loaded) => {
      if (cancelled) return;
      setCache(loaded);
      setAutoCompactOverride(null);
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, threadId]);

  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [visible]);

  useEffect(() => () => {
    if (saveHoursTimer.current) clearTimeout(saveHoursTimer.current);
  }, []);

  const sessionId = cache?.sessionId ?? null;
  const visibility = resolveSessionCacheVisibility(cache, { companionId });
  const cold = rubatoCacheIsCold(cache, now);
  const globalWarmingOff = cache?.warming?.mode === "off";
  const warmingOn = visibility.showWarmingControls && !globalWarmingOff && Boolean(cache?.warming?.enabled);
  const left = warmingHoursLeft(cache?.warming?.until, now);
  const hours = draftHours ?? left.base;
  const until = draftHours != null ? now + draftHours * HOUR_MS : cache?.warming?.until;
  const autoCompact = autoCompactOverride ?? Boolean(cache?.autoCompact?.enabled);
  const autoCompactDescription = l(
    "컨텍스트가 차면 자동으로 요약하고, 만료 후 돌아오면 저장된 노트로 이어서 엽니다.",
    "Auto-summarizes when context fills up, and reopens with saved notes after idle expiry.",
  );

  const cacheStatusText = cold
    ? l("식음", "Cold")
    : cache?.state === "warm" && cache.expiresAt != null
      ? l(
          `따뜻함 · ${formatRemaining(cache.expiresAt - now)} 남음 (${formatClock(cache.expiresAt)} 만료)`,
          `Warm · ${formatRemaining(cache.expiresAt - now)} left (expires ${formatClock(cache.expiresAt)})`,
        )
      : l("만료 정보 없음", "Expiry unknown");

  const endNote = globalWarmingOff
    ? l("설정에서 꺼짐", "Off in settings")
    : until == null
      ? null
      : until <= now
        ? l(`${formatClock(until)} 종료`, `ended ${formatClock(until)}`)
        : l(`${formatClock(until)}까지`, `until ${formatClock(until)}`);

  const toggleWarming = (enabled: boolean) => {
    if (!sessionId || !visibility.showWarmingControls || savingWarming || globalWarmingOff) return;
    setCacheError(null);
    setSavingWarming(true);
    void setMobileSessionCacheWarming(environmentId as EnvironmentId, sessionId, { enabled })
      .then((updated) => setCache(updated))
      .catch((cause: unknown) => {
        console.warn("[SessionActivityScreen] cache warming update failed:", cause);
        setCacheError(l("캐시 설정을 저장할 수 없습니다. 다시 시도하세요.", "Could not save cache settings. Try again."));
      })
      .finally(() => setSavingWarming(false));
  };

  const stepHours = (delta: number) => {
    if (!sessionId || !visibility.showWarmingControls || globalWarmingOff) return;
    const next = Math.min(MAX_WARM_HOURS, Math.max(1, hours + delta));
    if (next === hours) return;
    setDraftHours(next);
    setCacheError(null);
    if (saveHoursTimer.current) clearTimeout(saveHoursTimer.current);
    saveHoursTimer.current = setTimeout(() => {
      saveHoursTimer.current = null;
      void setMobileSessionCacheWarming(environmentId as EnvironmentId, sessionId, { hours: next })
        .then((updated) => {
          setCache(updated);
          setDraftHours(null);
        })
        .catch((cause: unknown) => {
          setDraftHours(null);
          console.warn("[SessionActivityScreen] cache warming duration failed:", cause);
          setCacheError(l("캐시 설정을 저장할 수 없습니다. 다시 시도하세요.", "Could not save cache settings. Try again."));
        });
    }, 500);
  };

  const toggleAutoCompact = (next: boolean) => {
    if (!sessionId || !visibility.showAutoCompact || savingAutoCompact) return;
    setCacheError(null);
    setAutoCompactOverride(next);
    setSavingAutoCompact(true);
    void setMobileSessionAutoCompact(environmentId as EnvironmentId, sessionId, next)
      .then((res) => {
        setAutoCompactOverride(res.enabled);
        setCache((prev) => (prev ? { ...prev, autoCompact: { ...prev.autoCompact, enabled: res.enabled } } : prev));
      })
      .catch((cause: unknown) => {
        setAutoCompactOverride(!next);
        console.warn("[SessionActivityScreen] auto-summarize update failed:", cause);
        setCacheError(l("자동 요약 설정을 저장할 수 없습니다. 다시 시도하세요.", "Could not save auto-summarize setting. Try again."));
      })
      .finally(() => setSavingAutoCompact(false));
  };

  if (!cache || !(visibility.showCacheSection || visibility.showAutoCompact)) return null;
  return (
    <View
      className="mb-4 gap-2.5 overflow-hidden border-continuous bg-grouped-card p-4"
      style={{ borderRadius: Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios }}
    >
      {visibility.showCacheSection ? (
        <>
          <View className="flex-row items-center justify-between gap-2">
            <Text className="font-medium text-foreground">{l("세션 캐시", "Session cache")}</Text>
            <Text className={cold ? "font-medium text-danger-foreground text-xs" : "text-foreground-muted text-xs"}>
              {cacheStatusText}
            </Text>
          </View>
          {cache.hitPercent != null ? (
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-foreground-muted text-xs">{l("히트율", "Hit rate")}</Text>
              <Text className="font-medium text-foreground text-xs">{cache.hitPercent}%</Text>
            </View>
          ) : null}
          {visibility.showCompanionWarmingStatus ? (
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-foreground-muted text-xs">{l("캐시 유지", "Keep warm")}</Text>
              <Text className="font-medium text-foreground text-xs">
                {globalWarmingOff ? l("설정에서 꺼짐", "Off in settings") : l("상시 유지", "Always on")}
              </Text>
            </View>
          ) : null}
          {visibility.showWarmingControls ? (
            <>
              <View className="flex-row items-center justify-between gap-3">
                <View className="flex-1">
                  <Text className="font-medium text-foreground">{l("캐시 유지", "Keep warm")}</Text>
                  {globalWarmingOff && endNote ? (
                    <Text className="text-foreground-muted text-xs">{endNote}</Text>
                  ) : null}
                </View>
                <Switch
                  value={warmingOn}
                  disabled={savingWarming || globalWarmingOff}
                  onValueChange={toggleWarming}
                />
              </View>
              {warmingOn && !cache.warming?.indefinite ? (
                <View className="flex-row items-center justify-between gap-2 pl-2">
                  <Text className="text-foreground-muted text-xs">{l("유지 시간", "Duration")}</Text>
                  <View className="flex-row items-center gap-2">
                    <View className="flex-row items-center rounded-lg bg-screen">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={l("1시간 줄이기", "One hour less")}
                        disabled={hours <= 1}
                        onPress={() => stepHours(-1)}
                        className="px-2.5 py-1 active:opacity-60"
                      >
                        <Text className="font-semibold text-foreground">−</Text>
                      </Pressable>
                      <Text className="min-w-8 text-center font-medium text-foreground text-xs">
                        {draftHours != null ? `${draftHours}h` : left.label}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={l("1시간 늘리기", "One hour more")}
                        disabled={hours >= MAX_WARM_HOURS}
                        onPress={() => stepHours(1)}
                        className="px-2.5 py-1 active:opacity-60"
                      >
                        <Text className="font-semibold text-foreground">+</Text>
                      </Pressable>
                    </View>
                    {endNote ? <Text className="text-foreground-muted text-xs">{endNote}</Text> : null}
                  </View>
                </View>
              ) : null}
              {warmingOn && cold ? (
                <Text className="pl-2 text-foreground-muted text-xs">
                  {l("다음 메시지부터 다시 따뜻하게 유지됩니다.", "Warms again after your next message.")}
                </Text>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
      {visibility.showAutoCompact ? (
        <View className="flex-row items-center justify-between gap-3">
          <View className="flex-1">
            <Text className="font-medium text-foreground">{l("자동 요약", "Auto-summarize")}</Text>
            <Text className="text-foreground-muted text-xs">
              {autoCompactDescription}
            </Text>
          </View>
          <Switch value={autoCompact} disabled={savingAutoCompact} onValueChange={toggleAutoCompact} />
        </View>
      ) : null}
      {cacheError ? <Text className="text-danger-foreground text-xs">{cacheError}</Text> : null}
    </View>
  );
}

function useOpenWorkThread() {
  const navigation = useNavigation();
  return (params: WorkTarget) => {
    const detail = { name: "Thread" as const, params };
    startOpeningDetail(detail);
    navigateToConversation(navigation, detail, { fromSheet: true });
  };
}

function CompanionWork({ params, visible }: { params: SessionActivityParams & { companionId: string }; visible: boolean }) {
  const open = useOpenWorkThread();
  const { ids, launches } = useRoomLaunches(params.environmentId as EnvironmentId, params.companionId, params.threadId, visible, true, undefined, true);
  return <RoomWorkList visible={visible} environmentId={params.environmentId as EnvironmentId} sessions={ids}
    launches={launches} roomThreadId={params.threadId}
    companionId={params.companionId}
    header={<><ThreadContext {...params} /><CacheControls {...params} visible={visible} /></>}
    onOpen={open} />;
}

function AgentWork({ params, visible }: { params: SessionActivityParams; visible: boolean }) {
  const snapshot = useSessionActivity(params.environmentId, params.threadId, params.cwd);
  const navigation = useNavigation();
  const open = useOpenWorkThread();
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const delegated = roomWorkThreads(shells, params.environmentId, new Set(), () => 0, params.threadId);
  const newest = [...(snapshot?.agents ?? [])].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const rows: WorkRow[] = newest.map((agent) => {
    const name = agent.label || agent.title || agent.memberName || l("에이전트", "Agent");
    const active = agentInProgress(agent);
    const model = agent.model || agent.modelLabel;
    return {
      id: agent.taskId, name, active, model, effort: agent.effort, status: agent.status, report: agentReport(agent),
      open: () => navigateToConversation(navigation, {
        name: "RubatoAgentConversation",
        params: { ...params, taskId: agent.taskId, title: name, model: model ?? null,
          ...(agent.effort ? { effort: agent.effort } : {}), live: active },
      }, { fromSheet: true }),
    };
  });
  for (const thread of delegated) {
    const { id: threadId, environmentId } = thread;
    const active = leadRunIsActive(thread);
    rows.push({
      id: JSON.stringify([environmentId, threadId]), name: thread.title, active,
      model: thread.modelSelection.model, effort: undefined, report: leadSaid(thread) ?? undefined,
      status: active ? "running" : thread.latestRun?.status,
      open: () => open({ environmentId, threadId }),
    });
  }
  return <AgentWorkList rows={rows} loading={!snapshot} failed={snapshot?.failed === true}
    context={<ThreadContext {...params} />} controls={<CacheControls {...params} visible={visible} />} />;
}

function AgentSubWork({ params, visible }: { params: SessionActivityParams & { taskId: string }; visible: boolean }) {
  const navigation = useNavigation();
  const [{ contextUsage, hierarchy }, setActivity] = useState(() => agentActivity(params));
  const [loading, setLoading] = useState(!params.hierarchy);
  const [failed, setFailed] = useState(false);
  const { environmentId, threadId, taskId, cwd } = params;
  useEffect(() => {
    if (!visible) return;
    let version: string | undefined;
    return startRoomPoll(3_000, async (signal) => {
      try {
        const result = await readAgentTranscript({ environmentId, threadId, taskId, ...(cwd ? { cwd } : {}) }, version, signal);
        if (signal.aborted) return false;
        version = result.version;
        setActivity((previous) => agentActivity(previous, result));
        setFailed(false);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
      if (!signal.aborted) setLoading(false);
    });
  }, [visible, environmentId, threadId, taskId, cwd]);

  const rows = hierarchyChildren(hierarchy, `agent:${taskId}`)
    .filter((node) => node.kind === "agent" && node.taskId)
    .map((node) => ({
      id: node.id, name: node.label, active: hierarchyAgentActive(node), status: node.status,
      model: node.model, effort: node.effort, report: node.team,
      open: () => navigateToHierarchyNode(navigation, { node, environmentId, rootThreadId: threadId, cwd, fromSheet: true }),
    }));
  return <AgentWorkList rows={rows} loading={loading} failed={failed} context={<ContextLine usage={contextUsage} />} />;
}

interface WorkRow {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly status: string | undefined;
  readonly model: string | undefined;
  readonly effort: string | undefined;
  readonly report: string | undefined;
  readonly open: () => void;
}

function AgentWorkList({ rows, context, controls, loading, failed }: {
  rows: readonly WorkRow[]; context: ReactNode; controls?: ReactNode; loading: boolean; failed: boolean;
}) {
  const insets = useSafeAreaInsets();
  const theme = useUniwindTheme();
  const groups = [
    { title: l("지금 작업 중", "In progress"), agents: rows.filter((row) => row.active) },
    { title: l("최근 내역", "Recent"), agents: rows.filter((row) => !row.active) },
  ];
  return (
    <ScrollView
      style={columnStyle("activity")}
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-4 pt-2"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {context}
      {failed || !rows.length ? <Text className="py-3 text-foreground-muted">
        {failed ? l("세션 활동을 불러올 수 없습니다.", "Could not load session activity.")
          : loading ? l("불러오는 중…", "Loading…") : l("이 대화에서 실행한 에이전트가 없습니다.", "No agents in this conversation.")}
      </Text> : null}
      {groups.map(({ title, agents }) => agents.length ? <View key={title} className="mb-4">
        <Text accessibilityRole="header" className="mb-1 text-sm font-semibold text-foreground-muted">{title}</Text>
        {agents.map(({ id, name, active, status, model, effort, report, open }) => {
          const modelLabel = sessionModelLabel(model, effort);
          const failure = status === "failed" || status === "error";
          return <Pressable key={id} accessibilityRole="button" onPress={open}
            className="min-h-14 gap-1 border-b-[0.5px] border-border py-2.5 active:opacity-70">
            <View className="flex-row items-start gap-3">
              <View className="pt-0.5">
                <AgentModelMark
                  model={model}
                  dotColor={theme[failure ? "--color-danger" : active ? "--color-primary" : "--color-foreground-muted"]}
                  surfaceColor={theme["--color-sheet-solid"]}
                />
              </View>
              <View className="flex-1 gap-1">
                <View className="flex-row items-center gap-2">
                  <Text numberOfLines={1} className="flex-1 font-semibold text-foreground">{name}</Text>
                  <Text className="text-xs text-foreground-muted">{hierarchyStatus(status)}　›</Text>
                </View>
                {report ? <Text numberOfLines={2} className="text-sm text-foreground-muted">{report}</Text> : null}
                {modelLabel ? <Text numberOfLines={1} className="text-xs text-foreground-muted">{modelLabel}</Text> : null}
              </View>
            </View>
          </Pressable>;
        })}
      </View> : null)}
      {controls}
    </ScrollView>
  );
}

export function SessionActivityScreen(_props: StaticScreenProps<SessionActivityParams>) {
  const { params } = useRoute<RouteProp<Record<string, SessionActivityParams>>>();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const active = useAppActive();
  const visible = focused && active;
  return <View collapsable={false} className="flex-1 bg-sheet">
    <SheetHeader title={l("세션 활동", "Session activity")} onClose={() => navigation.goBack()} />
    <ScreenContent>
      {params.taskId ? <AgentSubWork key={params.taskId} visible={visible} params={{ ...params, taskId: params.taskId }} />
        : params.companionId ? <CompanionWork visible={visible} params={{ ...params, companionId: params.companionId }} />
        : <AgentWork visible={visible} params={params} />}
    </ScreenContent>
  </View>;
}
