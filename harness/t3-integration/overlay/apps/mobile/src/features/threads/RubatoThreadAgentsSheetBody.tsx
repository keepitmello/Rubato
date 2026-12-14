// Rubato: live team roster and working subagents inside mobile ThreadAgentsSheet, read from
// /rubato/session-state so teams remain visible until shut down and failed/replaced attempts stay out.
import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useProject, useThreadShell } from "../../state/entities";
import { useThreadWorktreePath } from "../../state/use-thread-detail";
import { phoneLocale } from "../companions/copy";
import { AgentModelMark } from "../companions/AgentModelMark";
import { resolvePreferredThreadWorktreePath } from "../terminal/terminalLaunchContext";
import {
  deriveRubatoMobileThreadAgents,
  useRubatoThreadSessionState,
  type RubatoMobileLiveAgent,
  type RubatoMobileThreadAgents,
} from "./rubatoThreadAgents";

const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);

export function useRubatoThreadAgentsSheetView(target: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const state = useRubatoThreadSessionState(target);
  const derived = deriveRubatoMobileThreadAgents(state);
  return {
    handled: derived.hasAny || derived.hasRubatoHistory,
    derived,
  };
}

export function RubatoThreadAgentsSheetBody(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly derived: RubatoMobileThreadAgents;
}) {
  const navigation = useNavigation();
  const theme = useUniwindTheme();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const shell = useThreadShell(ref);
  const detailWorktree = useThreadWorktreePath(ref);
  const project = useProject(shell ? scopeProjectRef(props.environmentId, shell.source.projectId) : null);
  const cwd =
    resolvePreferredThreadWorktreePath({
      threadShellWorktreePath: shell?.source.worktreePath ?? null,
      threadDetailWorktreePath: detailWorktree,
    }) ?? project?.workspaceRoot ?? null;

  const openAgent = (agent: RubatoMobileLiveAgent) => {
    void Haptics.selectionAsync();
    navigation.dispatch(
      StackActions.replace("RubatoAgentConversation", {
        environmentId: String(props.environmentId),
        threadId: String(props.threadId),
        taskId: agent.taskId,
        ...(cwd ? { cwd } : {}),
        title: agent.name,
        model: agent.model,
        live: agent.working,
      }),
    );
  };

  if (!props.derived.hasAny) {
    return (
      <Text className="pt-6 text-center text-sm text-foreground-muted">
        {l("실행 중인 팀이나 에이전트가 없어.", "No active teams or agents.")}
      </Text>
    );
  }

  const renderRow = (agent: RubatoMobileLiveAgent) => {
    const stateText = agent.working ? l("작업 중", "Working") : l("대기 중", "Waiting");
    const roleText =
      agent.role === "verifier"
        ? l("검증", "Verifier")
        : agent.role === "owner"
          ? l("담당", "Owner")
          : null;
    return (
      <Pressable
        key={agent.taskId}
        accessibilityRole="button"
        accessibilityLabel={`${agent.name}, ${stateText}`}
        onPress={() => openAgent(agent)}
        className="flex-row items-center gap-3 border-b-[0.5px] border-border py-3 active:opacity-60"
      >
        <AgentModelMark
          model={agent.model}
          dotColor={agent.working ? theme["--color-primary"] : theme["--color-foreground-muted"]}
          surfaceColor={theme["--color-sheet"]}
          size={20}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Text numberOfLines={1} className="min-w-0 shrink font-t3-medium text-sm text-foreground">
              {agent.name}
            </Text>
            {roleText ? (
              <Text className="shrink-0 text-xs text-foreground-muted">· {roleText}</Text>
            ) : null}
            <Text
              className={
                agent.working
                  ? "shrink-0 text-xs text-primary"
                  : "shrink-0 text-xs text-foreground-muted"
              }
            >
              · {stateText}
            </Text>
          </View>
          {agent.doing ? (
            <Text numberOfLines={2} className="text-xs text-foreground-muted">
              {agent.doing}
            </Text>
          ) : null}
        </View>
      </Pressable>
    );
  };

  return (
    <View className="gap-4 pt-1">
      {props.derived.teams.map((team) => (
        <View key={team.teamRunId}>
          <Text className="pb-1 text-xs font-t3-medium uppercase tracking-wide text-foreground-muted">
            {l(`팀 ${team.name}`, `Team ${team.name}`)}
          </Text>
          {team.members.map(renderRow)}
        </View>
      ))}
      {props.derived.directAgents.length > 0 ? (
        <View>
          {props.derived.teams.length > 0 ? (
            <Text className="pb-1 text-xs font-t3-medium uppercase tracking-wide text-foreground-muted">
              {l("에이전트", "Agents")}
            </Text>
          ) : null}
          {props.derived.directAgents.map(renderRow)}
        </View>
      ) : null}
    </View>
  );
}
