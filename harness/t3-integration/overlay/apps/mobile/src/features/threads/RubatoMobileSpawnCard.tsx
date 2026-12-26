// AGY tool calls and Pi's native member groups share one inline card.
import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  ThreadId,
} from "@t3tools/contracts";
import { formatDuration, formatLiveDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as Haptics from "expo-haptics";
import { useLocale, useMessages } from "gt-react-native";
import { useMemo } from "react";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useProject, useThreadShell } from "../../state/entities";
import { useTurnItemDetail } from "../../state/queries";
import { useThreadWorktreePath } from "../../state/use-thread-detail";
import { AgentModelMark } from "../companions/AgentModelMark";
import { phoneLocale } from "../companions/copy";
import { resolvePreferredThreadWorktreePath } from "../terminal/terminalLaunchContext";
import {
  resolveRubatoMobileSpawn,
  type RubatoMobileSpawnCardModel,
  type RubatoMobileSpawnStatus,
} from "./rubatoMobileSpawnModel";
import { usePublishedThreadAgents } from "./rubatoThreadAgents";
import { SubagentStatusDot } from "./SubagentStatusDot";
import type { SubagentRowTone } from "./threadAgentsPresentation";
import { useVisibleElapsedClock } from "./use-visible-second-clock";
import { WorkLogBlock, WorkLogIconSlot, WorkLogPressable } from "./work-log-layout";

const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);

function statusLabel(status: RubatoMobileSpawnStatus): string {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return l("작업 중", "Working");
    case "idle":
      return l("대기 중", "Idle");
    case "completed":
      return l("완료", "Completed");
    case "failed":
      return l("실패", "Failed");
    case "cancelled":
    case "interrupted":
      return l("중단됨", "Stopped");
  }
}

function statusTone(status: RubatoMobileSpawnStatus): SubagentRowTone {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return "working";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return "stopped";
  }
}

function SpawnElapsed(props: {
  readonly working: boolean;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}) {
  const startMs = props.startedAt ? Date.parse(props.startedAt) : Number.NaN;
  const validStart = Number.isFinite(startMs) ? startMs : null;
  const nowMs = useVisibleElapsedClock(props.working && validStart !== null ? validStart : null);
  const messages = useMessages();
  const formattingLocale = useFormattingLocale();
  if (validStart === null) return null;
  if (props.working) {
    const elapsed = formatLiveDuration(Math.max(0, nowMs - validStart), messages, formattingLocale);
    return elapsed ? (
      <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{elapsed}</Text>
    ) : null;
  }
  const endMs = props.completedAt ? Date.parse(props.completedAt) : Number.NaN;
  if (!Number.isFinite(endMs) || endMs <= validStart) return null;
  const elapsed = formatDuration(endMs - validStart, messages);
  return elapsed ? (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{elapsed}</Text>
  ) : null;
}

function teamSummaryText(spawn: Extract<RubatoMobileSpawnCardModel, { kind: "team" }>): string {
  const parts: string[] = [l("팀", "Team")];
  if (spawn.workingMemberCount > 0) {
    parts.push(
      phoneLocale().startsWith("ko")
        ? `${spawn.workingMemberCount}명 작업 중`
        : `${spawn.workingMemberCount} working`,
    );
  } else if (spawn.memberCount > 0) {
    parts.push(
      phoneLocale().startsWith("ko") ? `${spawn.memberCount}명` : `${spawn.memberCount} members`,
    );
  }
  return parts.join(" · ");
}

export function RubatoMobileSpawnCard(props: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly continuesWorkLog?: boolean | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onOpenAgents?: (() => void) | undefined;
}) {
  const locale = useLocale();
  const navigation = useNavigation();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const shell = useThreadShell(ref);
  const detailWorktree = useThreadWorktreePath(ref);
  const project = useProject(
    shell ? scopeProjectRef(props.environmentId, shell.source.projectId) : null,
  );
  const cwd =
    resolvePreferredThreadWorktreePath({
      threadShellWorktreePath: shell?.source.worktreePath ?? null,
      threadDetailWorktreePath: detailWorktree,
    }) ??
    project?.workspaceRoot ??
    null;

  const needsDetail = turnItemNeedsDetailFetch(props.projectedItem.item);
  const fetchedDetail = useTurnItemDetail(
    needsDetail ? { environmentId: props.environmentId, row: props.projectedItem } : null,
  );
  const fetchedItem = fetchedDetail.data?.item;
  const item =
    fetchedItem?.type === props.projectedItem.item.type ? fetchedItem : props.projectedItem.item;

  const sessionState = usePublishedThreadAgents({
    environmentId: props.environmentId,
    threadId: props.threadId,
  });
  const spawn = useMemo(
    () => resolveRubatoMobileSpawn(sessionState, item, locale),
    [sessionState, item, locale],
  );
  if (!spawn) return null;

  const canOpen =
    (spawn.kind === "agent" && spawn.taskId !== null) || props.onOpenAgents !== undefined;

  const handlePress = () => {
    if (spawn.kind === "agent" && spawn.taskId !== null) {
      navigation.dispatch(
        StackActions.push("RubatoAgentConversation", {
          environmentId: String(props.environmentId),
          threadId: String(props.threadId),
          taskId: spawn.taskId,
          ...(cwd ? { cwd } : {}),
          title: spawn.title,
          model: spawn.model,
          live: spawn.working,
        }),
      );
      return;
    }
    props.onOpenAgents?.();
  };

  return (
    <WorkLogBlock continues={props.continuesWorkLog}>
      <RubatoMobileSpawnRow spawn={spawn} onOpen={canOpen ? handlePress : undefined} />
    </WorkLogBlock>
  );
}

export function RubatoMobileSpawnRow({ spawn, onOpen }: {
  readonly spawn: RubatoMobileSpawnCardModel;
  readonly onOpen?: (() => void) | undefined;
}) {
  const theme = useUniwindTheme();
  const tone = statusTone(spawn.status);
  const label = statusLabel(spawn.status);
  const dotColor = spawn.failed
    ? theme["--color-danger"]
    : spawn.working
      ? theme["--color-primary"]
      : theme["--color-foreground-muted"];
  const subtitle = spawn.kind === "team" ? teamSummaryText(spawn) : spawn.doing;
  return (
    <WorkLogPressable
      accessible
      accessibilityRole={onOpen ? "button" : undefined}
      accessibilityLabel={`${spawn.title}, ${label}`}
      disabled={!onOpen}
      onPress={() => {
        void Haptics.selectionAsync();
        onOpen?.();
      }}
    >
      {spawn.kind === "agent" ? (
        <WorkLogIconSlot>
          <AgentModelMark
            model={spawn.model}
            dotColor={dotColor}
            surfaceColor={theme["--color-card"]}
            size={16}
          />
        </WorkLogIconSlot>
      ) : (
        <View className="min-w-6 max-w-[76px] shrink-0 flex-row flex-wrap items-center justify-center gap-1">
          {spawn.memberModels.map((model, index) => (
            <ProviderIcon key={index} provider="rubato-pi" model={model} size={16} />
          ))}
        </View>
      )}
      <View className="min-w-0 flex-1">
        <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
          {spawn.title}
        </Text>
        {subtitle ? (
          <Text
            numberOfLines={1}
            className={
              spawn.failed ? "text-xs text-danger" : "text-xs text-foreground-muted"
            }
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      <SpawnElapsed
        working={spawn.working}
        startedAt={spawn.startedAt}
        completedAt={spawn.completedAt}
      />
      <Text className={spawn.failed ? "text-xs text-danger" : "text-xs text-foreground-muted"}>
        {label}
      </Text>
      <SubagentStatusDot tone={tone} placement="sheet" />
    </WorkLogPressable>
  );
}
