// Rubato: one agent's whole conversation on the phone, drawn by the thread's own feed (ThreadFeed),
// so it reads like the lead's thread: the brief as the person's bubble, thoughts and tool calls
// folded the same way, answers in the same markdown. The rows are the desktop Agents panel's
// (packages/shared rubatoAgentTranscript.ts), read from /rubato/agents (src/agents/service.mjs).
// It opens from the Working list, from a conversation's session activity, and from a subagent card.
import { useIsFocused, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import type { LegendListRef } from "@legendapp/list/react-native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  agentTurnItems,
  agentTurnOpen,
  withWriting,
  type AgentTranscript,
  type AgentTranscriptItem,
} from "@t3tools/shared/rubatoAgentTranscript";
import { useLocale, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { buildThreadFeed, createThreadFeedCache, type ThreadFeedLatestRun } from "../../lib/threadActivity";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { ThreadFeed } from "../threads/ThreadFeed";
import type { ThreadContentPresentation } from "../threads/threadContentPresentation";
import { AgentModelMark } from "./AgentModelMark";
import { phoneLocale } from "./copy";
import { startRoomPoll } from "./roomPoll";
import { postRubato } from "./rubatoHttp";

export type AgentConversationParams = {
  readonly environmentId: string;
  /** The thread whose conversation started the agent. */
  readonly threadId: string;
  /** That thread's folder, where the agent's conversation file lives. */
  readonly cwd?: string;
  readonly taskId: string;
  readonly title: string;
  readonly model: string | null;
  readonly live?: boolean;
};

const POLL_MS = 3_000;
const NO_ITEMS: readonly AgentTranscriptItem[] = [];

export function AgentConversationScreen(_props: StaticScreenProps<AgentConversationParams>) {
  const { params } = useRoute<RouteProp<Record<string, AgentConversationParams>>>();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const theme = useUniwindTheme();
  const resolve = useMessages();
  const locale = useLocale();
  const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);
  const [transcript, setTranscript] = useState<readonly AgentTranscriptItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!focused) return;
    let saved: readonly AgentTranscriptItem[] = NO_ITEMS;
    let version: string | undefined;
    return startRoomPoll(POLL_MS, async (signal) => {
      try {
        const result = await postRubato<AgentTranscript>(
          params.environmentId as EnvironmentId, "/rubato/agents", "transcript",
          { threadId: params.threadId, taskId: params.taskId,
            ...(params.cwd ? { cwd: params.cwd } : {}), ...(version ? { version } : {}),
            ...(params.live ? { live: true } : {}) }, { signal, timeoutMs: 8_000 },
        );
        if (signal.aborted) return false;
        version = result.version;
        if (!result.unchanged) saved = result.items ?? NO_ITEMS;
        const next = withWriting(saved, result.writing);
        setTranscript(next);
        setFailed(false);
        // A finished agent's file does not change; a working one is asked again.
        return params.live && agentTurnOpen(next) ? undefined : false;
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    });
  }, [focused, params]);

  const items = transcript ?? NO_ITEMS;
  const live = params.live === true && transcript !== null && agentTurnOpen(items);
  const { visibleTurnItems, runs } = useMemo(
    () => agentTurnItems(items, { taskId: params.taskId, threadId: params.threadId }),
    [items, params.taskId, params.threadId],
  );
  const [feedCache] = useState(createThreadFeedCache);
  const feed = useMemo(
    () => buildThreadFeed(visibleTurnItems, { cache: feedCache, resolve, locale }),
    [visibleTurnItems, feedCache, resolve, locale],
  );
  const last = runs.at(-1);
  const latestRun: ThreadFeedLatestRun | null = last
    ? { runId: last.id, status: live ? "running" : "completed", startedAt: last.startedAt, completedAt: live ? null : last.lastAt }
    : null;
  const contentPresentation: ThreadContentPresentation =
    transcript !== null
      ? { kind: "ready" }
      : failed
        ? { kind: "unavailable", title: l("대화를 불러오지 못했어.", "Could not load the conversation."), detail: "" }
        : { kind: "loading" };

  const listRef = useRef<LegendListRef | null>(null);
  const freeze = useSharedValue(false);
  const contentInsetEndAdjustment = useSharedValue(0);
  const threadId = params.threadId as ThreadId;

  return (
    <View className="flex-1 bg-screen">
      <NativeStackScreenOptions options={{ title: params.title }} optionsVersion={[params.title]} />
      <View className="flex-1">
        <ThreadFeed
          environmentId={params.environmentId as EnvironmentId}
          threadId={threadId}
          detailRef={null}
          threadTitle={params.title}
          workspaceRoot={params.cwd ?? null}
          feed={feed}
          contentPresentation={contentPresentation}
          latestRun={latestRun}
          activeWorkStartedAt={live ? (last?.startedAt ?? null) : null}
          queuedMessages={[]}
          dispatchingMessageId={null}
          onEditPendingMessage={null}
          listRef={listRef}
          freeze={freeze}
          anchorMessageId={null}
          contentInsetEndAdjustment={contentInsetEndAdjustment}
          keyboardOffset={0}
          contentBottomInset={16}
          usesAutomaticContentInsets={NATIVE_LIQUID_GLASS_SUPPORTED}
        />
      </View>
      {/* Who this is, as a subagent's own thread shows it under its feed. */}
      <View className="px-4 pt-2" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="flex-row items-center gap-3 rounded-[20px] border-[0.5px] border-border-subtle bg-card-alt px-4 py-2.5">
          <AgentModelMark
            model={params.model}
            dotColor={live ? theme["--color-primary"] : theme["--color-foreground-muted"]}
            surfaceColor={theme["--color-card-alt"]}
            size={18}
          />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text numberOfLines={1} className="font-t3-bold text-sm text-foreground">
              {params.model ?? l("에이전트", "Agent")}
            </Text>
            <Text numberOfLines={1} className="font-sans text-xs text-foreground-secondary">
              {transcript === null
                ? failed ? l("대화를 불러오지 못했어", "Could not load the conversation") : l("불러오는 중…", "Loading…")
                : live ? l("작업 중", "Working") : l("쉬는 중", "Idle")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
