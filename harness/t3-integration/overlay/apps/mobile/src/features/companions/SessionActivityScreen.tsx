import { useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import { deriveLatestContextWindowSnapshot, latestProviderTurnTokenUsage } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect, useRef, useState } from "react";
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
import { useEnvironmentThread } from "../../state/threads";
import type { MobileThemeVariables } from "../../lib/mobileTheme";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { startOpeningDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { AgentModelMark } from "./AgentModelMark";
import { RoomWorkList } from "./RoomLeadsSheet";
import { phoneLocale } from "./copy";
import { useRoomLaunches } from "./roomLaunches";
import { agentInProgress, agentReport, useSessionActivity, type SessionAgent } from "./sessionActivity";
import { openActivityConversation, type SessionActivityParams } from "./sessionActivityNavigation";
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

const stateText: Record<SessionAgent["status"], readonly [string, string]> = {
  running: ["작업 중", "Working"], waiting: ["대기 중", "Waiting"], idle: ["멈춰 있음", "Idle"],
  completed: ["완료", "Completed"], failed: ["실패", "Failed"], stopped: ["중단", "Stopped"],
};

/** Under way reads in the accent, a failure in danger, the rest quiet — as the room's lead rows. */
function agentDotColor(agent: SessionAgent, theme: MobileThemeVariables): string {
  if (agent.status === "failed") return theme["--color-danger"];
  return agentInProgress(agent) ? theme["--color-primary"] : theme["--color-foreground-muted"];
}

function ContextSummary({ environmentId, threadId, companionId }: SessionActivityParams) {
  const projection = Option.getOrNull(useEnvironmentThread(environmentId as EnvironmentId, threadId as ThreadId).data);
  const provider = projection?.providerThreads.find(({ id }) => id === projection.thread.activeProviderThreadId);
  const usage = deriveLatestContextWindowSnapshot(
    projection?.visibleTurnItems ?? [], latestProviderTurnTokenUsage(projection?.providerTurns ?? [], projection, provider), provider,
  );
  const percent = usage?.maxTokens && usage.usedTokens !== null ? Math.round(usage.usedTokens / usage.maxTokens * 100) : null;
  const tokens = (value: number) => value.toLocaleString(phoneLocale());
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
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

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
  const autoCompactDescription = visibility.hasCacheLifetime || visibility.warmingSupported
    ? l("임계점 근처나 캐시 식기 전에 정리 후 전환", "Wraps up near threshold or before cache expires")
    : l("임계점 근처에 도달하면 정리 후 새 창으로 전환", "Wraps up near threshold and starts a new window");

  const cacheStatusText = cold
    ? l("식음", "Cold")
    : cache?.state === "warm" && cache.expiresAt != null
      ? l(
          `따뜻함 · ${formatRemaining(cache.expiresAt - now)} 남음 (${formatClock(cache.expiresAt)} 만료)`,
          `Warm · ${formatRemaining(cache.expiresAt - now)} left (expires ${formatClock(cache.expiresAt)})`,
        )
      : l("수명 정보 없음", "Lifetime not published");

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
      .catch((cause: unknown) => setCacheError(cause instanceof Error ? cause.message : String(cause)))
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
          setCacheError(cause instanceof Error ? cause.message : String(cause));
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
        setCacheError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setSavingAutoCompact(false));
  };

  return (
    <View
      className="mb-4 gap-2 overflow-hidden border-continuous bg-grouped-card p-4"
      style={{ borderRadius: Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios }}
    >
      <View className="flex-row justify-between gap-2">
        <Text className="font-semibold text-foreground">{l("컨텍스트", "Context")}{percent !== null ? ` ${percent}%` : ""}</Text>
        <Text className="text-foreground-muted">{usage?.usedTokens != null
          ? `${tokens(usage.usedTokens)}${usage.maxTokens ? ` / ${tokens(usage.maxTokens)}` : ""} ${l("토큰", "tokens")}`
          : l("사용량 정보 없음", "No usage reported")}</Text>
      </View>
      {percent !== null ? <View className="h-1 overflow-hidden rounded-full bg-border">
        <View
          className={cold ? "h-full rounded-full bg-danger-foreground" : "h-full rounded-full bg-primary"}
          style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
        />
      </View> : null}
      {cache && (visibility.showCacheSection || visibility.showAutoCompact) ? (
        <View className="mt-2 gap-2.5 border-t-[0.5px] border-border/60 pt-2.5">
          {visibility.showCacheSection ? (
            <>
              <View className="flex-row items-center justify-between gap-2">
                <Text className="font-medium text-foreground">{l("프롬프트 캐시", "Prompt Cache")}</Text>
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
                <Text className="font-medium text-foreground">{l("자동 압축", "Auto-compact")}</Text>
                <Text className="text-foreground-muted text-xs">
                  {autoCompactDescription}
                </Text>
              </View>
              <Switch value={autoCompact} disabled={savingAutoCompact} onValueChange={toggleAutoCompact} />
            </View>
          ) : null}
          {cacheError ? <Text className="text-danger-foreground text-xs">{cacheError}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function CompanionWork({ params }: { params: SessionActivityParams & { companionId: string } }) {
  const navigation = useNavigation();
  const { ids, launches } = useRoomLaunches(params.environmentId as EnvironmentId, params.companionId, params.threadId, true, true, undefined, true);
  return <RoomWorkList environmentId={params.environmentId as EnvironmentId} sessions={ids}
    launches={launches}
    companionId={params.companionId}
    header={<ContextSummary {...params} />}
    onOpen={(threadId) => {
      const detail = { name: "Thread" as const, params: { environmentId: params.environmentId, threadId } };
      startOpeningDetail(detail);
      navigation.dispatch(openActivityConversation(detail));
    }} />;
}

function AgentWork({ params }: { params: SessionActivityParams }) {
  const snapshot = useSessionActivity(params.environmentId, params.threadId);
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const theme = useUniwindTheme();
  const newest = [...(snapshot?.agents ?? [])].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const groups = [
    { title: l("지금 작업 중", "In progress"), agents: newest.filter(agentInProgress) },
    { title: l("최근 내역", "Recent"), agents: newest.filter((agent) => !agentInProgress(agent)) },
  ];
  return (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-4 pt-2"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      <ContextSummary {...params} />
      {snapshot?.failed || !newest.length ? <Text className="py-3 text-foreground-muted">
        {snapshot?.failed ? l("세션 활동을 불러오지 못했어.", "Could not load session activity.")
          : snapshot === null ? l("불러오는 중…", "Loading…") : l("이 대화에서 실행한 에이전트가 없어.", "No agents in this conversation.")}
      </Text> : null}
      {groups.map(({ title, agents }) => agents.length ? <View key={title} className="mb-4">
        <Text accessibilityRole="header" className="mb-1 text-sm font-semibold text-foreground-muted">{title}</Text>
        {agents.map((agent) => {
          const name = agent.label || agent.title || agent.memberName || l("에이전트", "Agent");
          const model = sessionModelLabel(agent.model || agent.modelLabel, agent.effort);
          const report = agentReport(agent);
          return <Pressable key={agent.taskId} accessibilityRole="button"
            onPress={() => navigation.dispatch(openActivityConversation({
              name: "RubatoAgentConversation",
              params: {
                ...params, taskId: agent.taskId, title: name, model: agent.model || agent.modelLabel || null,
                effort: agent.effort, live: agentInProgress(agent),
              },
            }))} className="min-h-14 gap-1 border-b-[0.5px] border-border py-2.5 active:opacity-70">
            <View className="flex-row items-start gap-3">
              <View className="pt-0.5">
                <AgentModelMark
                  model={agent.model}
                  dotColor={agentDotColor(agent, theme)}
                  surfaceColor={theme["--color-sheet-solid"]}
                />
              </View>
              <View className="flex-1 gap-1">
                <View className="flex-row items-center gap-2">
                  <Text numberOfLines={1} className="flex-1 font-semibold text-foreground">{name}</Text>
                  <Text className="text-xs text-foreground-muted">{l(...stateText[agent.status])}　›</Text>
                </View>
                {report ? <Text numberOfLines={2} className="text-sm text-foreground-muted">{report}</Text> : null}
                {model ? <Text numberOfLines={1} className="text-xs text-foreground-muted">{model}</Text> : null}
              </View>
            </View>
          </Pressable>;
        })}
      </View> : null)}
    </ScrollView>
  );
}

export function SessionActivityScreen(_props: StaticScreenProps<SessionActivityParams>) {
  const { params } = useRoute<RouteProp<Record<string, SessionActivityParams>>>();
  const navigation = useNavigation();
  return <View collapsable={false} className="flex-1 bg-sheet">
    <SheetHeader title={l("세션 활동", "Session activity")} onClose={() => navigation.goBack()} />
    <ScreenContent>
      {params.companionId ? <CompanionWork params={{ ...params, companionId: params.companionId }} /> : <AgentWork params={params} />}
    </ScreenContent>
  </View>;
}
