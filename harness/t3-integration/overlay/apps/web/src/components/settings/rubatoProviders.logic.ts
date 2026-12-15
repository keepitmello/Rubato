import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";
import type { ProviderAccount, ProviderStatus } from "../../state/rubatoAuth";
import { ANTIGRAVITY_ACP_NAV_ID, displayRank } from "./rubatoProviderNames";

export type ProviderNavItem =
  | { readonly kind: "rubato"; readonly id: string; readonly provider: ProviderStatus; readonly active: boolean }
  | { readonly kind: "antigravity-acp"; readonly id: typeof ANTIGRAVITY_ACP_NAV_ID; readonly active: boolean };

export function isRubatoProviderActive(provider: ProviderStatus): boolean {
  return provider.disabled !== true && (provider.accounts.length > 0 || provider.state !== "absent");
}

export function isAgyProviderActive(accounts: ReadonlyArray<AgyAccount>): boolean {
  return accounts.some((account) => account.state !== "off");
}

export function partitionProviderItems(items: ReadonlyArray<ProviderNavItem>): {
  readonly connected: ReadonlyArray<ProviderNavItem>;
  readonly notConnected: ReadonlyArray<ProviderNavItem>;
} {
  const sorted = items.toSorted((a, b) => displayRank(a.id) - displayRank(b.id));
  const connected: ProviderNavItem[] = [];
  const notConnected: ProviderNavItem[] = [];
  for (const item of sorted) {
    if (item.active) connected.push(item);
    else notConnected.push(item);
  }
  return { connected, notConnected };
}

export function resolveSelectedProviderId(
  currentId: string | null,
  connected: ReadonlyArray<ProviderNavItem>,
  notConnected: ReadonlyArray<ProviderNavItem>,
): string | null {
  const all = [...connected, ...notConnected];
  if (all.length === 0) return null;
  if (currentId && all.some((item) => item.id === currentId)) return currentId;
  return all[0]?.id ?? null;
}

export type AgyWizardStep = "runtime" | "signin" | "done";

export function resolveAgyWizardStep(input: {
  readonly runtimeReady: boolean;
  readonly signedIn: boolean;
}): AgyWizardStep {
  if (input.signedIn) return "done";
  return input.runtimeReady ? "signin" : "runtime";
}

export function agyBinaryPlaceholder(platform: string): string {
  return /win/i.test(platform) ? "C:\\Users\\you\\.local\\bin\\agy.exe" : "/Users/you/.local/bin/agy";
}

export function accountRemoveConfirmMessage(
  providerName: string,
  account: Pick<ProviderAccount, "name" | "source">,
): string {
  if (account.source === "setup-token") {
    return `Remove the ${providerName} setup-token account? Other tools sharing this token file will also be signed out.`;
  }
  return `Remove the ${providerName} account '${account.name}'? You will need to sign in again to use it.`;
}

/** Hide the `[tag]` badge when the account title already carries that tag verbatim. */
export function shouldShowAccountTag(displayName: string, tag: string | null | undefined): boolean {
  const cleanTag = tag?.trim();
  if (!cleanTag) return false;
  const cleanName = displayName.trim();
  if (cleanName.toLowerCase() === cleanTag.toLowerCase()) return false;
  if (cleanName.toLowerCase().includes(`[${cleanTag.toLowerCase()}]`)) return false;
  return true;
}
