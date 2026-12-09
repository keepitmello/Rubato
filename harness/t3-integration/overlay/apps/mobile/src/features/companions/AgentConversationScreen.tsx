// Rubato: one agent's whole conversation on the phone, as the person's own thread looks: the
// thread's bar, its feed (ThreadFeed) and its composer (ThreadComposer). The brief reads as the
// person's bubble, thoughts and tool calls fold the same way, answers render the same markdown. The
// rows are the desktop Agents panel's (packages/shared rubatoAgentTranscript.ts), read from
// /rubato/agents (src/agents/service.mjs); a message goes to the agent as the panel's does
// (`send`, left as a note in the lead's conversation without waking it), and Stop stops it.
// It opens from the Working list, a conversation's session activity, and a subagent card.
import { useIsFocused, useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import type { LegendListRef } from "@legendapp/list/react-native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  MessageId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  agentTurnItems,
  agentTurnOpen,
  withWriting,
  type AgentTranscript,
  type AgentTranscriptItem,
} from "@t3tools/shared/rubatoAgentTranscript";
import { useLocale, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSharedValue } from "react-native-reanimated";

import { useComposerBottomInset } from "../../components/ComposerSurface";
import { AppBar } from "../../components/ui/AppBar";
import * as Dialog from "../../components/ui/Dialog";
import { buildThreadFeed, createThreadFeedCache, type ThreadFeedLatestRun } from "../../lib/threadActivity";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import {
  getComposerDraftSnapshot,
  insertComposerDraftText,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { ComposerPopoverHost } from "../threads/ComposerPopoverHost";
import { ThreadComposer } from "../threads/ThreadComposer";
import { ThreadFeed } from "../threads/ThreadFeed";
import type { ThreadContentPresentation } from "../threads/threadContentPresentation";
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
  /** Whether it was at work when opened. */
  readonly live?: boolean;
};

const AGENTS_ROUTE = "/rubato/agents";
/** Asked this often while the agent works, and slower while it waits, so a message that wakes it shows. */
const POLL_MS = { working: 2_500, waiting: 8_000 } as const;
const FEED_END_GAP = 12;
const NO_ITEMS: readonly AgentTranscriptItem[] = [];
/** The Rubato provider, which runs every Rubato agent whatever company its model is from. */
const RUBATO_DRIVER = "rubato-pi";

export function AgentConversationScreen(_props: StaticScreenProps<AgentConversationParams>) {
  const { params } = useRoute<RouteProp<Record<string, AgentConversationParams>>>();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const resolve = useMessages();
  const locale = useLocale();
  const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);
  const environmentId = params.environmentId as EnvironmentId;
  const [transcript, setTranscript] = useState<readonly AgentTranscriptItem[] | null>(null);
  const [controllable, setControllable] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  // A message sent from here wakes the agent even when it was idle when opened.
  const [sent, setSent] = useState(0);

  useEffect(() => {
    if (!focused) return;
    let saved: readonly AgentTranscriptItem[] = NO_ITEMS;
    let version: string | undefined;
    return startRoomPoll(POLL_MS.working, async (signal) => {
      try {
        const result = await postRubato<AgentTranscript>(
          environmentId, AGENTS_ROUTE, "transcript",
          { threadId: params.threadId, taskId: params.taskId,
            ...(params.cwd ? { cwd: params.cwd } : {}), ...(version ? { version } : {}), live: true },
          { signal, timeoutMs: 8_000 },
        );
        if (signal.aborted) return false;
        version = result.version;
        if (!result.unchanged) saved = result.items ?? NO_ITEMS;
        const next = withWriting(saved, result.writing);
        setTranscript(next);
        setControllable(result.controllable);
        setFailed(false);
        return agentTurnOpen(next) ? POLL_MS.working : POLL_MS.waiting;
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    });
  }, [focused, environmentId, params.threadId, params.taskId, params.cwd, sent]);

  const items = transcript ?? NO_ITEMS;
  const latestItem = items.at(-1);
  // A teammate or another client can wake an agent after this screen opens.
  const writingNow = latestItem !== undefined && "writing" in latestItem && latestItem.writing === true;
  const live = transcript !== null && (params.live === true || sent > 0 || writingNow) && agentTurnOpen(items);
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

  // The composer belongs to a thread. The agent's is the lead's, under the agent's name and model,
  // so the bar, the model chip and the folder read as the agent's own.
  const runtime = useRemoteEnvironmentRuntime(environmentId);
  const serverConfig = runtime?.serverConfig ?? null;
  const lead = useThreadShell(scopeThreadRef(environmentId, params.threadId as ThreadId));
  const rubatoInstance = serverConfig?.providers.find((provider) => provider.driver === RUBATO_DRIVER)?.instanceId;
  const agentThread: EnvironmentThreadShell | null = lead
    ? {
        ...lead,
        id: `rubato-agent:${params.taskId}` as ThreadId,
        title: params.title,
        modelSelection: {
          instanceId: rubatoInstance ?? lead.modelSelection.instanceId,
          model: params.model ?? lead.modelSelection.model,
        },
        pullRequests: [],
      }
    : null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const draftKey = `rubato-agent:${params.environmentId}:${params.taskId}`;
  const target = { threadId: params.threadId, taskId: params.taskId };
  const failAlert = (title: string, error: unknown) =>
    Dialog.alert(title, error instanceof Error ? error.message : String(error));
  const sendToAgent = async (): Promise<MessageId | null> => {
    const message = getComposerDraftSnapshot(draftKey).text.trim();
    if (!message) return null;
    try {
      await postRubato(environmentId, AGENTS_ROUTE, "send", { ...target, message });
    } catch (error) {
      failAlert(l("에이전트에게 보내지 못했어", "Could not send to the agent"), error);
      return null;
    }
    setComposerDraftText(draftKey, "");
    setSent((count) => count + 1);
    return MessageId.make(`rubato-agent-send:${params.taskId}:${Date.now()}`);
  };
  const stopAgent = () => {
    void postRubato(environmentId, AGENTS_ROUTE, "stop", target).then(
      () => setSent((count) => count + 1),
      (error: unknown) => failAlert(l("에이전트를 멈추지 못했어", "Could not stop the agent"), error),
    );
  };
  const textOnly = async () => {
    Dialog.alert(l("글만 보낼 수 있어", "Text only"), l("에이전트에게는 글만 보낼 수 있어.", "An agent takes text messages only."));
  };

  const listRef = useRef<LegendListRef | null>(null);
  const freeze = useSharedValue(false);
  const composerBottomInset = useComposerBottomInset();
  const [composerHeight, setComposerHeight] = useState(0);
  const contentInsetEndAdjustment = useSharedValue(0);
  const onComposerLayout = (event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    contentInsetEndAdjustment.set(height);
    setComposerHeight(height);
  };
  const popoverHeight = useSharedValue(0);
  const subtitle = live
    ? l("작업 중", "Working")
    : [params.model, serverConfig?.environment.label].filter(Boolean).join(" · ");

  return (
    <View className="flex-1 bg-screen">
      <AppBar title={params.title} subtitle={subtitle} onBack={() => navigation.goBack()} hideBottomBorder />
      <ThreadFeed
        environmentId={environmentId}
        threadId={params.threadId as ThreadId}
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
        keyboardOffset={composerBottomInset}
        contentBottomInset={composerHeight + FEED_END_GAP}
        usesAutomaticContentInsets={NATIVE_LIQUID_GLASS_SUPPORTED}
      />
      {agentThread ? (
        <KeyboardStickyView
          pointerEvents="box-none"
          style={{ position: "absolute", bottom: 0, left: 0, right: 0, top: 0 }}
          offset={{ closed: 0, opened: composerBottomInset }}
        >
          <ComposerPopoverHost hidden={false} popoverHeight={popoverHeight}>
            <View pointerEvents="box-none" style={{ position: "absolute", bottom: 0, left: 0, right: 0 }}>
              <View onLayout={onComposerLayout}>
                <ThreadComposer
                  canOperateThread={canOperate}
                  placeholder={l("에이전트에게 말하기", "Message the agent")}
                  connectionState={runtime?.connectionState ?? "available"}
                  environmentLabel={serverConfig?.environment.label ?? null}
                  selectedThread={agentThread}
                  hasCompactableConversation={false}
                  serverConfig={serverConfig}
                  queueCount={0}
                  activeThreadBusy={false}
                  redirectsApproval={false}
                  canStopThread={live && controllable === true}
                  environmentId={environmentId}
                  projectCwd={params.cwd ?? null}
                  sendBlockedReason={
                    controllable === false
                      ? l("이 에이전트를 띄운 대화가 꺼져 있어 기록만 볼 수 있어", "Its conversation is not running; read only")
                      : null
                  }
                  draftKey={draftKey}
                  followUpBehavior="steer"
                  canSteerActiveTurn={false}
                  hidden={false}
                  bottomInset={composerBottomInset}
                  onChangeDraftMessage={(value) => setComposerDraftText(draftKey, value)}
                  onPickDraftMedia={textOnly}
                  onPickDraftFiles={textOnly}
                  onNativePasteImages={async () => {
                    await textOnly();
                    return true;
                  }}
                  onNativePasteText={async (paste) =>
                    insertComposerDraftText(draftKey, paste.text, { text: paste.value, ...paste.selection })
                  }
                  onRemoveDraftImage={() => undefined}
                  onStopThread={stopAgent}
                  onResumeQueue={null}
                  onSendMessage={sendToAgent}
                  onShowUsageLimits={() => undefined}
                  canSwitchProvider={false}
                  onOpenSettings={() => undefined}
                />
              </View>
            </View>
          </ComposerPopoverHost>
        </KeyboardStickyView>
      ) : null}
    </View>
  );
}
