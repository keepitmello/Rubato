import type { ProviderInstallState } from "@t3tools/contracts";
import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";
import type { CustomModelEntry, ProviderAccount, ProviderStatus } from "../../state/rubatoAuth";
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
  readonly forceRuntime?: boolean;
}): AgyWizardStep {
  if (input.forceRuntime) return "runtime";
  if (input.signedIn) return "done";
  return input.runtimeReady ? "signin" : "runtime";
}

export function agyBinaryPlaceholder(platform: string): string {
  return /win/i.test(platform)
    ? "C:\\Users\\you\\AppData\\Local\\agy\\bin\\agy.exe"
    : "/Users/you/.local/bin/agy";
}

export type AgyInstallPhaseView =
  | { readonly kind: "idle" }
  | { readonly kind: "active" }
  | { readonly kind: "installed"; readonly version: string }
  | { readonly kind: "failed"; readonly message: string; readonly canRetry: boolean };

export function classifyAgyInstallPhase(
  installation:
    | Pick<ProviderInstallState, "phase" | "installedVersion" | "message">
    | null
    | undefined,
): AgyInstallPhaseView {
  if (!installation) return { kind: "idle" };
  const phase = installation.phase;
  if (phase === "downloading" || phase === "extracting" || phase === "verifying") {
    return { kind: "active" };
  }
  if (phase === "failed") {
    return {
      kind: "failed",
      message:
        installation.message?.trim() ||
        "Automatic installation failed. Try again or specify an existing binary path.",
      canRetry: true,
    };
  }
  if (phase === "cancelled") {
    return {
      kind: "failed",
      message:
        installation.message?.trim() ||
        "Installation was cancelled. Try again or specify an existing binary path.",
      canRetry: true,
    };
  }
  if (phase === "succeeded" || (phase === "idle" && Boolean(installation.installedVersion?.trim()))) {
    return {
      kind: "installed",
      version: installation.installedVersion?.trim() || "",
    };
  }
  return { kind: "idle" };
}

/** Extracts a human-readable message from an Effect Exit.Failure, Error, or unknown command error. */
export function formatCommandFailure(result: unknown, fallback: string): string {
  const seen = new Set<unknown>();
  const extract = (value: unknown): string | null => {
    if (value == null || seen.has(value)) return null;
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (value instanceof Error) {
      const detail = (value as { readonly detail?: unknown }).detail;
      if (typeof detail === "string" && detail.trim()) return detail.trim();
      return value.message?.trim() || null;
    }
    if (typeof value !== "object") return null;
    seen.add(value);
    const record = value as Record<string, unknown>;
    for (const key of ["detail", "message", "error", "defect", "cause"]) {
      if (key in record) {
        const found = extract(record[key]);
        if (found) return found;
      }
    }
    if (Array.isArray(record.reasons)) {
      for (const reason of record.reasons) {
        const found = extract(reason);
        if (found) return found;
      }
    }
    return null;
  };
  return extract(result) ?? fallback;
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

const UNSUPPORTED_CUSTOM_MODEL_PROVIDERS = new Set(["agy", "b-ai"]);
const ACCOUNT_LANE_SUFFIX = /-(?:sub|sub2)$/;

export function canAddCustomModel(providerId: string): boolean {
  return providerId.length > 0 && !UNSUPPORTED_CUSTOM_MODEL_PROVIDERS.has(providerId);
}

export function modelIdFromSlug(providerId: string, slug: string): string {
  const prefix = `${providerId}/`;
  return slug.startsWith(prefix) ? slug.slice(prefix.length) : slug;
}

export interface BaseModelCandidate {
  readonly id: string;
  readonly name: string;
}

/** Pick official, non-account-lane models from this provider as base templates for cloning. */
export function baseModelCandidates(
  providerId: string,
  models: ReadonlyArray<{ readonly slug: string; readonly name: string; readonly isCustom?: boolean }>,
  customEntries: ReadonlyArray<CustomModelEntry>,
): ReadonlyArray<BaseModelCandidate> {
  const customIds = new Set(customEntries.map((entry) => entry.id));
  const hasAuthoritativeFlag = models.some((model) => typeof model.isCustom === "boolean");
  const seen = new Set<string>();
  const out: BaseModelCandidate[] = [];
  for (const model of models) {
    const id = modelIdFromSlug(providerId, model.slug);
    const isCustom = hasAuthoritativeFlag ? model.isCustom === true : customIds.has(id);
    if (!id || seen.has(id) || ACCOUNT_LANE_SUFFIX.test(id) || isCustom) continue;
    seen.add(id);
    out.push({ id, name: model.name });
  }
  return out;
}

/** Custom entries not yet present in the live catalogue snapshot (e.g. before refresh or on an older engine). */
export function pendingCustomModelEntries(
  providerId: string,
  models: ReadonlyArray<{ readonly slug: string }>,
  customEntries: ReadonlyArray<CustomModelEntry>,
): ReadonlyArray<CustomModelEntry> {
  const liveIds = new Set(models.map((model) => modelIdFromSlug(providerId, model.slug)));
  return customEntries.filter((entry) => !liveIds.has(entry.id));
}
