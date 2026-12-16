import { StackActions, type NavigationState, type StackActionType } from "@react-navigation/native";
import type { AgentContextUsage, AgentHierarchy } from "@t3tools/shared/rubatoAgentTranscript";
import type { AgentConversationParams } from "./AgentConversationScreen";

export type SessionActivityParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly companionId?: string;
  readonly cwd?: string;
  readonly taskId?: string;
  readonly title?: string;
  readonly contextUsage?: AgentContextUsage | null;
  readonly hierarchy?: AgentHierarchy | null;
};

export function openSessionActivity(params: SessionActivityParams) {
  return StackActions.push("RubatoSessionActivity", params);
}

export interface ConversationNavigation {
  dispatch: (action: StackActionType) => void;
  getState: () => NavigationState | undefined;
}

type ConversationTarget =
  | { name: "Thread"; params: { environmentId: string; threadId: string } }
  | { name: "CompanionRoom"; params: { environmentId: string; companionId: string; threadId?: string } }
  | { name: "RubatoAgentConversation"; params: AgentConversationParams };

/** Replace only the sheet; the conversation that presented it stays underneath. */
function openActivityConversation(target: ConversationTarget) {
  return StackActions.replace(target.name, target.params);
}

export function navigateToConversation(
  navigation: ConversationNavigation,
  target: ConversationTarget,
  { fromSheet, descending }: { fromSheet: boolean; descending?: boolean },
) {
  const { routes, index } = navigation.getState() ?? { routes: [], index: 0 };
  const existing = routes.slice(0, index).findLastIndex(({ name, params }) => {
    if (name !== target.name || !params || !("environmentId" in params)
      || params.environmentId !== target.params.environmentId) return false;
    if (target.params.threadId !== undefined && (!("threadId" in params) || params.threadId !== target.params.threadId)) return false;
    if (target.name === "CompanionRoom") return "companionId" in params && params.companionId === target.params.companionId;
    if (target.name === "RubatoAgentConversation") return "taskId" in params && params.taskId === target.params.taskId;
    return true;
  });
  if (existing >= 0) {
    // The sheet, if present, is itself the top frame in this stack.
    navigation.dispatch(StackActions.pop(index - existing));
  } else if (fromSheet) {
    navigation.dispatch(openActivityConversation(target));
  } else if (target.name === "RubatoAgentConversation" && routes[index]?.name === target.name && !descending) {
    navigation.dispatch(StackActions.replace(target.name, target.params));
  } else {
    navigation.dispatch(StackActions.push(target.name, target.params));
  }
}
