// Rubato: one agent's whole conversation on the phone, as the person's own thread looks: the
// thread's bar, its feed (ThreadFeed) and its composer (ThreadComposer). The brief reads as the
// person's bubble, thoughts and tool calls fold the same way, answers render the same markdown. The
// rows are the desktop Agents panel's (packages/shared rubatoAgentTranscript.ts), read from
// /rubato/agents (src/agents/service.mjs); a message goes to the agent as the panel's does
// (`send`, left as a note in its parent's conversation without waking it), and Stop stops it.
// It opens from the Working list, a conversation's session activity, and a subagent card.
import { StackActions, useIsFocused, useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import type { LegendListRef } from "@legendapp/list/react-native";
import { MOBILE_COLUMNS, columnStyle } from "../../lib/rubatoResponsive";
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
  clampAgentEffortForModel,
  hierarchyChildren,
  isAgentControlWorking,
  normalizeAgentModelForRunner,
  withWriting,
  type AgentControlState,
  type AgentLaunch,
  type AgentTranscript,
  type AgentTranscriptItem,
} from "@t3tools/shared/rubatoAgentTranscript";
import { useLocale, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSharedValue } from "react-native-reanimated";

import { useComposerBottomInset } from "../../components/ComposerSurface";
import { formatDuration, formatLiveDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { serverConfigForCwd } from "../../lib/modelOptions";
import { useVisibleElapsedClock } from "../threads/use-visible-second-clock";
import { NestedAgentCardContext } from "../threads/rubatoSubagentOpen";
import { AgentModelMark } from "./AgentModelMark";
import { agentModelConfig, AgentModelSheet } from "./AgentModelSheet";
import { sessionModelLabel } from "./sessionModelLabel";
import { AppBar } from "../../components/ui/AppBar";
import { Toolbar } from "../../components/ui/Toolbar";
import { RubatoContextRingButton, useRubatoContextRingIcon } from "../rubato-cache/RubatoContextRingButton";
import { buildWorkFlowMenu, hierarchyAgentActive, navigateToHierarchyNode } from "./agentHierarchyMenu";
import { agentActivity, readAgentTranscript } from "./sessionActivity";
import { openSessionActivity } from "./sessionActivityNavigation";
import * as Dialog from "../../components/ui/Dialog";
import { buildThreadFeed, createThreadFeedCache, type ThreadFeedLatestRun } from "@t3tools/client-runtime/work-log/thread-feed";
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
import { useAppActive } from "../../lib/appState";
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
  readonly effort?: string;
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

function MemberLaunchCard({ child, parent }: { child: AgentLaunch; parent: AgentConversationParams }) {
  const navigation = useNavigation();
  const theme = useUniwindTheme();
  const resolve = useMessages();
  const formattingLocale = useFormattingLocale();
  const ko = phoneLocale().startsWith("ko");
  const live = child.status === "running";
  const failed = child.status === "failed";
  const now = useVisibleElapsedClock(live ? child.startedAt ?? null : null);
  const elapsed = !child.startedAt ? null : live ? formatLiveDuration(now - child.startedAt, resolve, formattingLocale)
    : child.endedAt ? formatDuration(child.endedAt - child.startedAt, resolve) : null;
  const status = live ? (ko ? "작업 중" : "Working") : failed ? (ko ? "실패" : "Failed")
    : child.status === "completed" ? (ko ? "완료" : "Completed") : child.status === "stopped" ? (ko ? "중지됨" : "Stopped") : null;
  const title = child.task || (ko ? "서브에이전트" : "Subagent");
  const meta = [child.model?.replace(/^[^/]+\//, ""), elapsed].filter(Boolean).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => navigation.dispatch(StackActions.push("RubatoAgentConversation", {
        environmentId: parent.environmentId, threadId: parent.threadId, cwd: parent.cwd,
        title, taskId: child.id, model: child.model, live,
      }))}
      className="my-1 flex-row items-center gap-3 rounded-2xl border-border bg-grouped-card px-3 py-3 active:opacity-70"
      style={{ borderWidth: StyleSheet.hairlineWidth }}
    >
      <AgentModelMark model={child.model} size={20} surfaceColor={theme["--color-grouped-card"]}
        dotColor={theme[failed ? "--color-danger" : live ? "--color-primary" : "--color-foreground-muted"]} />
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text numberOfLines={2} className="min-w-0 flex-1 font-t3-medium text-[15px] text-foreground">{title}</Text>
          {status ? <Text className={failed ? "text-xs text-danger" : live ? "text-xs text-primary" : "text-xs text-foreground-muted"}>{status}</Text> : null}
        </View>
        {child.detail ? <Text numberOfLines={1} className="text-sm text-foreground-muted">{child.detail}</Text> : null}
        {meta ? <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">{meta}</Text> : null}
      </View>
      <SymbolView name="chevron.right" size={12} tintColorClassName="text-foreground-muted" />
    </Pressable>
  );
}

export function AgentConversationScreen(_props: StaticScreenProps<AgentConversationParams>) {
  const { params } = useRoute<RouteProp<Record<string, AgentConversationParams>>>();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const active = useAppActive();
  const resolve = useMessages();
  const locale = useLocale();
  const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);
  const environmentId = params.environmentId as EnvironmentId;
  const [transcript, setTranscript] = useState<readonly AgentTranscriptItem[] | null>(null);
  const [{ contextUsage, hierarchy }, setActivity] = useState(() => agentActivity());
  const [authority, setAuthority] = useState<Pick<AgentTranscript, "controllable" | "control"> | null>(null);
  const control = authority?.control;
  const controllable = authority?.controllable ?? null;
  const controlRevision = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [failed, setFailed] = useState(false);
  // A message sent from here wakes the agent even when it was idle when opened.
  const [sent, setSent] = useState(0);

  useEffect(() => {
    if (!focused || !active) return;
    let saved: readonly AgentTranscriptItem[] = NO_ITEMS;
    let version: string | undefined;
    return startRoomPoll(POLL_MS.working, async (signal) => {
      const revision = controlRevision.current;
      let result: AgentTranscript;
      try {
        result = await readAgentTranscript(params, version, signal);
      } catch {
        if (!signal.aborted) setFailed(true);
        return;
      }
      if (signal.aborted) return false;
      version = result.version;
      setActivity((previous) => agentActivity(previous, result));
      if (!result.unchanged) saved = result.items ?? NO_ITEMS;
      const next = withWriting(saved, result.writing);
      setTranscript(next);
      // An older poll can finish after a control request. Keep its transcript, not its settings.
      if (revision === controlRevision.current) {
        setAuthority({ controllable: result.controllable, ...(result.control ? { control: result.control } : {}) });
        if (!result.controllable || !result.control?.canSetModel) setSettingsOpen(false);
      }
      setFailed(false);
      return (isAgentControlWorking(result.control) ?? agentTurnOpen(next)) ? POLL_MS.working : POLL_MS.waiting;
    });
  }, [focused, active, params, sent]);

  const items = transcript ?? NO_ITEMS;
  const live = isAgentControlWorking(control)
    ?? (transcript !== null && (params.live === true || sent > 0) && agentTurnOpen(items));
  const { visibleTurnItems, runs, launches } = useMemo(
    () => agentTurnItems(items, { taskId: params.taskId, threadId: params.threadId }),
    [items, params.taskId, params.threadId],
  );
  const renderLaunch = useMemo(() => (id: string) => {
    const child = launches.get(id);
    return child ? <MemberLaunchCard key={id} child={child} parent={params} /> : null;
  }, [launches, params]);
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
        ? { kind: "unavailable", title: l("대화를 불러올 수 없습니다.", "Could not load the conversation."), detail: "" }
        : { kind: "loading" };

  // The composer belongs to a thread. The agent's is the lead's, under the agent's name and model,
  // so the bar, the model chip and the folder read as the agent's own.
  const runtime = useRemoteEnvironmentRuntime(environmentId);
  const workspace = serverConfigForCwd(runtime?.serverConfig ?? null, params.cwd ?? null);
  const lead = useThreadShell(scopeThreadRef(environmentId, params.threadId as ThreadId));
  const rubatoInstance = workspace?.providers.find((provider) =>
    provider.driver === RUBATO_DRIVER && provider.instanceId === lead?.modelSelection.instanceId,
  )?.instanceId ?? workspace?.providers.find((provider) => provider.driver === RUBATO_DRIVER)?.instanceId;
  const serverConfig = useMemo(
    () => agentModelConfig(workspace, rubatoInstance, control?.runner),
    [workspace, rubatoInstance, control?.runner],
  );
  const model = control ? normalizeAgentModelForRunner(control.model, control.runner) ?? control.model : params.model;
  const effort = control ? control.effort : params.effort;
  const agentThread: EnvironmentThreadShell | null = lead
    ? {
        ...lead,
        id: `rubato-agent:${params.taskId}` as ThreadId,
        title: params.title,
        modelSelection: {
          instanceId: rubatoInstance ?? lead.modelSelection.instanceId,
          model: model ?? lead.modelSelection.model,
          ...(effort ? { options: [{ id: "reasoningEffort", value: effort }] } : {}),
        },
        pullRequests: [],
      }
    : null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canSetModel = canOperate && controllable === true && control?.canSetModel === true && !!rubatoInstance;
  const draftKey = `rubato-agent:${params.environmentId}:${params.taskId}`;
  const target = { threadId: params.threadId, cwd: params.cwd, taskId: params.taskId };
  const failAlert = (title: string, error: unknown) =>
    {
      console.warn("[AgentConversationScreen]", title, error);
      Dialog.alert(title, l("연결을 확인하고 다시 시도하세요.", "Check your connection and try again."));
    };
  const applyControl = (next: AgentControlState | undefined) => {
    if (!next) return;
    controlRevision.current++;
    setAuthority({ controllable: next.controllable, control: next });
    if (!next.controllable || !next.canSetModel) setSettingsOpen(false);
  };
  const switchModel = async (choice: string, requestedEffort?: string, allowedEfforts?: readonly string[]) => {
    if (!control || !canSetModel || switching) return;
    const model = normalizeAgentModelForRunner(choice, control.runner);
    if (!model) return;
    const effort = clampAgentEffortForModel(model, requestedEffort, allowedEfforts);
    setSwitching(true);
    try {
      const result = await postRubato<{
        model: string; effort?: string; pending?: boolean; control?: AgentControlState;
      }>(environmentId, AGENTS_ROUTE, "setModel", { ...target, model, effort });
      const { runner, status, controllable, canSetModel } = control;
      applyControl(result.control ?? (result.pending
        ? { ...control, pendingModel: result.model, ...(result.effort ? { pendingEffort: result.effort } : {}) }
        : { runner, status, controllable, canSetModel, model: result.model, ...(result.effort ? { effort: result.effort } : {}) }));
      if (result.pending) {
        Dialog.alert(l("모델 변경 대기 중", "Model change pending"), sessionModelLabel(result.model, result.effort));
      }
    } catch (error) {
      failAlert(l("모델을 변경할 수 없습니다", "Could not change model"), error);
    } finally {
      setSwitching(false);
    }
  };
  const sendToAgent = async (): Promise<MessageId | null> => {
    const draftAtSend = getComposerDraftSnapshot(draftKey).text;
    const message = draftAtSend.trim();
    if (!message) return null;
    try {
      const result = await postRubato<{ control?: AgentControlState }>(environmentId, AGENTS_ROUTE, "send", { ...target, message });
      applyControl(result.control);
    } catch (error) {
      failAlert(l("에이전트에게 보낼 수 없습니다", "Could not send to the agent"), error);
      return null;
    }
    if (getComposerDraftSnapshot(draftKey).text === draftAtSend) setComposerDraftText(draftKey, "");
    setSent((count) => count + 1);
    return MessageId.make(`rubato-agent-send:${params.taskId}:${Date.now()}`);
  };
  const stopAgent = () => {
    void postRubato<{ control?: AgentControlState }>(environmentId, AGENTS_ROUTE, "stop", target).then(
      (result) => {
        applyControl(result.control);
        setSent((count) => count + 1);
      },
      (error: unknown) => failAlert(l("에이전트를 중지할 수 없습니다", "Could not stop the agent"), error),
    );
  };
  const textOnly = async () => {
    Dialog.alert(l("텍스트만 보낼 수 있습니다", "Text only"), l("에이전트에게는 텍스트만 보낼 수 있습니다.", "An agent takes text messages only."));
  };

  const listRef = useRef<LegendListRef | null>(null);
  const freeze = useSharedValue(false);
  const composerBottomInset = useComposerBottomInset();
  const bottom = controllable === false ? "notice" : controllable && agentThread ? "composer" : null;
  const [measurement, setMeasurement] = useState<{ kind: typeof bottom; height: number } | null>(null);
  const bottomChromeHeight = measurement?.kind === bottom ? measurement.height : 0;
  const onBottomLayout = (event: LayoutChangeEvent) => {
    setMeasurement({ kind: bottom, height: event.nativeEvent.layout.height });
  };
  // The placeholder uses a React prop; the scrolling list reads the same inset on the UI thread.
  const effectiveBottomInset = Math.max(bottomChromeHeight, composerBottomInset) + FEED_END_GAP;
  const contentInsetEndAdjustment = useSharedValue(Math.max(composerBottomInset, 0) + FEED_END_GAP);
  useEffect(() => {
    if (measurement && measurement.kind !== bottom) setMeasurement(null);
    contentInsetEndAdjustment.set(effectiveBottomInset);
  }, [bottom, measurement, contentInsetEndAdjustment, effectiveBottomInset]);
  const popoverHeight = useSharedValue(0);
  const subtitle = [
    sessionModelLabel(model, effort), serverConfig?.environment.label, live ? l("작업 중", "Working") : null,
  ].filter(Boolean).join(" · ");
  const source = { environmentId, rootThreadId: params.threadId, cwd: params.cwd, hierarchy };
  const workFlowMenu = buildWorkFlowMenu({
    ...source,
    onJump: (node) => navigateToHierarchyNode(navigation, { ...source, node }),
  });
  const count = hierarchyChildren(hierarchy, `agent:${params.taskId}`).filter(hierarchyAgentActive).length;
  const label = l("활동", "Activity");
  const ring = {
    environmentId, threadId: params.threadId, usage: contextUsage, activeCount: count,
    accessibilityLabel: count > 0 ? `${label}, ${count}` : label,
  };
  const contextRingNative = useRubatoContextRingIcon(ring);
  const openActivity = () => {
    Keyboard.dismiss();
    navigation.dispatch(openSessionActivity({
      environmentId, threadId: params.threadId, ...(params.cwd ? { cwd: params.cwd } : {}),
      taskId: params.taskId, title: params.title, contextUsage, hierarchy,
    }));
  };
  const contextRingTrailing = Platform.OS === "ios" ? (
    <Toolbar.Button icon={contextRingNative.icon} accessibilityLabel={contextRingNative.accessibilityLabel} onPress={openActivity} />
  ) : (
    <RubatoContextRingButton {...ring} onPress={openActivity} />
  );

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={params.title}
        subtitle={subtitle}
        menus={workFlowMenu ? [workFlowMenu] : undefined}
        trailing={contextRingTrailing}
        onBack={() => navigation.goBack()}
        hideBottomBorder
      />
      <NestedAgentCardContext.Provider value={renderLaunch}>
        <ThreadFeed
          contentMaxWidth={MOBILE_COLUMNS.coding.maxWidth}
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
          contentBottomInset={effectiveBottomInset}
          usesAutomaticContentInsets={NATIVE_LIQUID_GLASS_SUPPORTED}
        />
      </NestedAgentCardContext.Provider>
      {bottom === "notice" ? (
        <View
          onLayout={onBottomLayout}
          className="absolute bottom-0 border-border bg-screen"
          style={{
            ...columnStyle("coding"),
            borderTopWidth: StyleSheet.hairlineWidth,
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(composerBottomInset, 12),
          }}
        >
          <Text className="text-[13px] leading-[17px] text-foreground-muted">
            {l("이 에이전트를 시작한 대화가 종료되어 읽기 전용입니다.", "The conversation that started this agent has ended; read only.")}
          </Text>
        </View>
      ) : bottom === "composer" && agentThread ? (
        <KeyboardStickyView
          pointerEvents="box-none"
          style={{ position: "absolute", bottom: 0, left: 0, right: 0, top: 0 }}
          offset={{ closed: 0, opened: composerBottomInset }}
        >
          <ComposerPopoverHost hidden={false} popoverHeight={popoverHeight}>
            <View pointerEvents="box-none" style={{ position: "absolute", bottom: 0, left: 0, right: 0 }}>
              <View onLayout={onBottomLayout}>
                <ThreadComposer
                  contentMaxWidth={MOBILE_COLUMNS.coding.maxWidth}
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
                  canStopThread={live}
                  environmentId={environmentId}
                  projectCwd={params.cwd ?? null}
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
                  onNativePasteText={async (paste) => {
                    insertComposerDraftText(draftKey, paste.text, { text: paste.value, ...paste.selection });
                    return true;
                  }}
                  onRemoveDraftImage={() => undefined}
                  onStopThread={stopAgent}
                  onResumeQueue={null}
                  onSendMessage={sendToAgent}
                  onShowUsageLimits={() => undefined}
                  canSwitchProvider={false}
                  onOpenSettings={canSetModel ? () => {
                    Keyboard.dismiss();
                    setSettingsOpen(true);
                  } : null}
                />
              </View>
            </View>
          </ComposerPopoverHost>
        </KeyboardStickyView>
      ) : null}
      {settingsOpen && canSetModel && control && agentThread ? (
        <AgentModelSheet
          config={serverConfig}
          projectId={agentThread.projectId}
          selection={agentThread.modelSelection}
          control={control}
          busy={switching}
          onClose={() => setSettingsOpen(false)}
          onPick={switchModel}
        />
      ) : null}
    </View>
  );
}
