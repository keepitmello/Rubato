import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";

import type { ProviderStatus, ProviderToolStatus } from "../../state/rubatoAuth";

export type RubatoAgentRowState = "ready" | "checking" | "signIn" | "off" | "absent";

/** The three every first run shows; other providers join them once they have a sign-in. */
export const PRIMARY_AGENT_IDS = ["anthropic", "openai-codex", "antigravity-acp"] as const;

/** A `rubato auth` provider's row: signed in and on, switched off, or needing a sign-in. */
export function rubatoAgentState(provider: ProviderStatus | null, loading: boolean): RubatoAgentRowState {
  if (!provider) return loading ? "checking" : "absent";
  if (provider.state === "absent") return "absent";
  if (provider.disabled === true) return "off";
  return provider.state === "connected" ? "ready" : "signIn";
}

/** The Antigravity row: ready once any Google login is, else what the logins need. */
export function rubatoAgyRowState(accounts: ReadonlyArray<Pick<AgyAccount, "state">>): RubatoAgentRowState {
  if (accounts.some((account) => account.state === "connected")) return "ready";
  if (accounts.some((account) => account.state === "checking")) return "checking";
  if (accounts.length === 0) return "absent";
  return accounts.every((account) => account.state === "off") ? "off" : "signIn";
}

/**
 * Splits the providers into the list and "More providers": the three primary ones and any other
 * with a sign-in (even one switched off) stay in the list; the rest wait under the disclosure.
 */
export function splitWelcomeAgents<A extends { readonly id: string; readonly state: RubatoAgentRowState }>(
  agents: ReadonlyArray<A>,
): { readonly shown: ReadonlyArray<A>; readonly more: ReadonlyArray<A> } {
  const primary = new Set<string>(PRIMARY_AGENT_IDS);
  const shown = agents.filter((agent) => primary.has(agent.id) || agent.state !== "absent");
  return { shown, more: agents.filter((agent) => !shown.includes(agent)) };
}

/** A failed release check is not proof that a working CLI is outdated. */
export function welcomeToolAction(tool: ProviderToolStatus | undefined) {
  if (!tool?.supported || tool.state === "current") return null;
  if (tool.state === "unknown") return "check";
  return tool.state === "outdated" ? "update" : "install";
}
