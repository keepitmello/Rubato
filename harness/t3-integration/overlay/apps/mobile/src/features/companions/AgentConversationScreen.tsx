import { useIsFocused, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { FlatList, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { phoneLocale } from "./copy";
import { startRoomPoll } from "./roomPoll";
import { postRubato } from "./rubatoHttp";

export type AgentConversationParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly cwd?: string;
  readonly taskId: string;
  readonly title: string;
  readonly model: string;
  readonly live?: boolean;
};
type Item = {
  readonly kind: "user" | "assistant" | "thinking" | "tool" | "compaction" | "error";
  readonly text?: string;
  readonly title?: string;
  readonly name?: string;
  readonly input?: string;
  readonly output?: string;
};
type Transcript = {
  readonly found: boolean;
  readonly version: string;
  readonly items?: readonly Item[];
  readonly unchanged?: boolean;
  readonly writing?: readonly Item[];
};

export function AgentConversationScreen(_props: StaticScreenProps<AgentConversationParams>) {
  const { params } = useRoute<RouteProp<Record<string, AgentConversationParams>>>();
  const focused = useIsFocused();
  const [transcript, setTranscript] = useState<readonly Item[]>();
  const [failed, setFailed] = useState(false);
  const l = (ko: string, en: string) => phoneLocale().startsWith("ko") ? ko : en;
  useEffect(() => {
    if (!focused) return;
    let saved: readonly Item[] = [];
    let version: string | undefined;
    return startRoomPoll(3_000, async (signal) => {
      try {
        const result = await postRubato<Transcript>(
          params.environmentId as EnvironmentId, "/rubato/agents", "transcript",
          { threadId: params.threadId, taskId: params.taskId,
            ...(params.cwd ? { cwd: params.cwd } : {}), ...(version ? { version } : {}),
            ...(params.live ? { live: true } : {}) }, { signal, timeoutMs: 8_000 },
        );
        if (signal.aborted) return false;
        version = result.version;
        if (!result.unchanged) saved = result.items ?? [];
        setTranscript(result.writing?.length ? [...saved, ...result.writing] : saved);
        setFailed(false);
        return params.live ? undefined : false;
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    });
  }, [focused, params]);
  return <View className="flex-1 bg-screen">
    <NativeStackScreenOptions options={{ title: params.title }} optionsVersion={[params.title]} />
    <FlatList data={transcript} keyExtractor={(_item, index) => String(index)}
      contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-2 px-4 pb-8 pt-2"
      ListHeaderComponent={params.model || failed ? <View className="gap-1 pb-2">
        {params.model ? <Text className="text-foreground-muted">{params.model}</Text> : null}
        {failed ? <Text className="text-foreground-muted">{l("대화를 불러오지 못했어.", "Could not load the conversation.")}</Text> : null}
      </View> : undefined}
      ListEmptyComponent={!failed ? <Text className="text-foreground-muted">
        {transcript ? l("아직 대화 기록이 없어.", "No conversation recorded yet.") : l("불러오는 중…", "Loading…")}
      </Text> : undefined}
      renderItem={({ item }) => <View className={`gap-1 rounded-2xl p-3 ${item.kind === "user" ? "bg-primary/10" : "bg-grouped-card"}`}>
        <Text className="text-xs font-semibold text-foreground-muted">
          {item.kind === "user" ? l("요청", "Request") : item.kind === "assistant" ? l("에이전트", "Agent") :
            item.kind === "tool" ? l("도구", "Tool") : item.kind === "thinking" ? l("추론", "Reasoning") :
            item.kind === "compaction" ? l("컨텍스트 압축", "Compaction") : l("오류", "Error")}
        </Text>
        <Text selectable className="text-foreground">{item.text ?? item.title ?? item.name}</Text>
        {item.output || item.input ? <Text selectable className="text-sm text-foreground-muted">{item.output || item.input}</Text> : null}
      </View>}
    />
  </View>;
}
