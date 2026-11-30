import { useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import { deriveLatestContextWindowSnapshot, latestProviderTurnTokenUsage } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect, useState } from "react";
import { ScrollView, Switch, View, Pressable } from "react-native";
import {
  readMobileThreadCache,
  setMobileSessionAutoCompact,
} from "../rubato-cache/coldCacheGuard";

import { AppText as Text } from "../../components/ui/AppText";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useEnvironmentThread } from "../../state/threads";
import { startOpeningDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { RoomWorkList } from "./RoomLeadsSheet";
import { phoneLocale } from "./copy";
import { useRoomLaunches } from "./roomLaunches";
import { agentInProgress, agentReport, useSessionActivity, type SessionAgent } from "./sessionActivity";
import { openActivityConversation, type SessionActivityParams } from "./sessionActivityNavigation";
import { sessionModelLabel } from "./sessionModelLabel";

const l = (ko: string, en: string) => phoneLocale().startsWith("ko") ? ko : en;
const stateText: Record<SessionAgent["status"], readonly [string, string]> = {
  running: ["작업 중", "Working"], waiting: ["대기 중", "Waiting"], idle: ["멈춰 있음", "Idle"],
  completed: ["완료", "Completed"], failed: ["실패", "Failed"], stopped: ["중단", "Stopped"],
};

function ContextSummary({ environmentId, threadId }: SessionActivityParams) {
  const projection = Option.getOrNull(useEnvironmentThread(environmentId as EnvironmentId, threadId as ThreadId).data);
  const provider = projection?.providerThreads.find(({ id }) => id === projection.thread.activeProviderThreadId);
  const usage = deriveLatestContextWindowSnapshot(
    projection?.visibleTurnItems ?? [], latestProviderTurnTokenUsage(projection?.providerTurns ?? [], projection, provider), provider,
  );
  const percent = usage?.maxTokens && usage.usedTokens !== null ? Math.round(usage.usedTokens / usage.maxTokens * 100) : null;
  const tokens = (value: number) => value.toLocaleString(phoneLocale());
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [autoCompact, setAutoCompact] = useState(false);
  const [savingAutoCompact, setSavingAutoCompact] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void readMobileThreadCache(environmentId as EnvironmentId, threadId as ThreadId).then((cache) => {
      if (cancelled || !cache) return;
      setSessionId(cache.sessionId ?? null);
      setAutoCompact(Boolean(cache.autoCompact?.enabled));
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, threadId]);

  const toggleAutoCompact = (next: boolean) => {
    if (!sessionId || savingAutoCompact) return;
    setAutoCompact(next);
    setSavingAutoCompact(true);
    void setMobileSessionAutoCompact(environmentId as EnvironmentId, sessionId, next)
      .then((res) => setAutoCompact(res.enabled))
      .catch(() => setAutoCompact(!next))
      .finally(() => setSavingAutoCompact(false));
  };

  return (
    <View className="mb-4 gap-2 rounded-2xl bg-grouped-card p-4">
      <View className="flex-row justify-between gap-2">
        <Text className="font-semibold text-foreground">{l("컨텍스트", "Context")}{percent !== null ? ` ${percent}%` : ""}</Text>
        <Text className="text-foreground-muted">{usage?.usedTokens != null
          ? `${tokens(usage.usedTokens)}${usage.maxTokens ? ` / ${tokens(usage.maxTokens)}` : ""} ${l("토큰", "tokens")}`
          : l("사용량 정보 없음", "No usage reported")}</Text>
      </View>
      {percent !== null ? <View className="h-1 overflow-hidden rounded-full bg-border">
        <View className="h-full rounded-full bg-primary" style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
      </View> : null}
      {sessionId ? (
        <View className="mt-2 flex-row items-center justify-between gap-3 border-t border-border/60 pt-2.5">
          <View className="flex-1">
            <Text className="font-medium text-foreground">{l("자동 압축", "Auto-compact")}</Text>
            <Text className="text-foreground-muted text-xs">
              {l("임계점 근처나 캐시 식기 전에 정리 후 압축", "Wraps up near threshold or before cache expires")}
            </Text>
          </View>
          <Switch value={autoCompact} disabled={savingAutoCompact} onValueChange={toggleAutoCompact} />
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
  const newest = [...(snapshot?.agents ?? [])].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const groups = [
    { title: l("지금 작업 중", "In progress"), agents: newest.filter(agentInProgress) },
    { title: l("최근 내역", "Recent"), agents: newest.filter((agent) => !agentInProgress(agent)) },
  ];
  return (
    <ScrollView contentContainerClassName="px-4 pb-8 pt-2" contentInsetAdjustmentBehavior="automatic">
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
              params: { ...params, taskId: agent.taskId, title: name, model, live: agentInProgress(agent) },
            }))} className="min-h-14 gap-1 border-b border-border py-2.5 active:opacity-70">
            <View className="flex-row items-center gap-2">
              <Text numberOfLines={1} className="flex-1 font-semibold text-foreground">{name}</Text>
              <Text className="text-xs text-foreground-muted">{l(...stateText[agent.status])}　›</Text>
            </View>
            {model ? <Text className="text-sm text-primary">{model}</Text> : null}
            {report ? <Text numberOfLines={2} className="text-sm text-foreground-muted">{report}</Text> : null}
          </Pressable>;
        })}
      </View> : null)}
    </ScrollView>
  );
}

export function SessionActivityScreen(_props: StaticScreenProps<SessionActivityParams>) {
  const { params } = useRoute<RouteProp<Record<string, SessionActivityParams>>>();
  const navigation = useNavigation();
  return <View collapsable={false} className="flex-1 bg-screen">
    <SheetHeader title={l("세션 활동", "Session activity")} presentation="inline" onClose={() => navigation.goBack()} />
    {params.companionId ? <CompanionWork params={{ ...params, companionId: params.companionId }} /> : <AgentWork params={params} />}
  </View>;
}
