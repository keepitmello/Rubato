import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";

import type { ProviderStatus } from "../../state/rubatoAuth";

export type RubatoAgentRowState = "ready" | "checking" | "signIn" | "off" | "absent";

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
