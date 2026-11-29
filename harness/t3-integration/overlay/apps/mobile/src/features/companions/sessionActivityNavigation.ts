import { StackActions } from "@react-navigation/native";

export type SessionActivityParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly companionId?: string;
  readonly cwd?: string;
};

export function openSessionActivity(params: SessionActivityParams) {
  return StackActions.push("RubatoSessionActivity", params);
}

/** Replace only the sheet; the conversation that presented it stays underneath. */
export function openActivityConversation(target: { name: "Thread" | "RubatoAgentConversation"; params: object }) {
  return StackActions.replace(target.name, target.params);
}
