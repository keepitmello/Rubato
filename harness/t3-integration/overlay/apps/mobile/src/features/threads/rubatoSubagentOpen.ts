// Rubato: a Rubato subagent's card opens that agent's whole conversation (the agent screen,
// companions/AgentConversationScreen.tsx), not the child thread T3 projects for it. That thread
// carries only what the engine pushed into it: the brief and a "Thinking" row for an AGY child.
// The agent screen reads the agent's own conversation file, as the Working list's lines do.
import { createContext, type ReactElement } from "react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OrchestrationV2ProviderRef } from "@t3tools/contracts";

import { useProject, useThreadShell } from "../../state/entities";
import { useThreadWorktreePath } from "../../state/use-thread-detail";
import { resolvePreferredThreadWorktreePath } from "../terminal/terminalLaunchContext";
import { rubatoSubagentTaskId } from "@t3tools/shared/rubatoSubagentTask";

/** Only set inside an agent's own transcript; ordinary thread cards use T3's normal route. */
export const NestedAgentCardContext = createContext<((id: string) => ReactElement | null) | null>(null);

export interface RubatoSubagentCard {
  readonly nativeItemRef: Pick<OrchestrationV2ProviderRef, "nativeId"> | null;
  readonly title: string | null;
  readonly status: string;
  readonly model: string | null;
}

/**
 * Opens a Rubato agent's card on the agent screen; answers false for a card it does not own, which
 * then opens as T3 opens it. `threadId` is the conversation that started the agents, whose folder
 * holds their files.
 */
export function useOpenRubatoSubagent(environmentId: EnvironmentId, threadId: string) {
  const navigation = useNavigation();
  const ref = scopeThreadRef(environmentId, threadId as never);
  const shell = useThreadShell(ref);
  const detailWorktree = useThreadWorktreePath(ref);
  const project = useProject(shell ? scopeProjectRef(environmentId, shell.source.projectId) : null);
  const cwd =
    resolvePreferredThreadWorktreePath({
      threadShellWorktreePath: shell?.source.worktreePath ?? null,
      threadDetailWorktreePath: detailWorktree,
    }) ?? project?.workspaceRoot ?? null;
  return (card: RubatoSubagentCard): boolean => {
    const taskId = rubatoSubagentTaskId(card.nativeItemRef);
    if (taskId === null) return false;
    navigation.dispatch(
      StackActions.push("RubatoAgentConversation", {
        environmentId: String(environmentId),
        threadId,
        taskId,
        ...(cwd ? { cwd } : {}),
        title: card.title ?? taskId,
        model: card.model,
        live: card.status === "pending" || card.status === "running" || card.status === "waiting",
      }),
    );
    return true;
  };
}
