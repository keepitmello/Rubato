// Pure logic for mobile Settings > Providers: provider naming/sorting,
// connected vs not-connected partitioning, mobile headless OAuth auto-selection
// (Codex device_code, Anthropic copy_code), login job view state transitions,
// custom model helpers, and Antigravity instance builders.
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";

import type {
  ConnectionState,
  CustomModelEntry,
  LoginJob,
  LoginMethod,
  LoginPrompt,
  LoginPromptOption,
  ProviderAccount,
  ProviderStatus,
} from "./rubatoAuthClient";

export const RUBATO_DRIVER = "rubato-pi";
export const ANTIGRAVITY_DRIVER = "antigravity";
export const ANTIGRAVITY_ACP_NAV_ID = "antigravity-acp";
export const LOCAL_AGY_AGENT_ENV = "RUBATO_LOCAL_AGY_AGENT";
export const LOCAL_AGY_ISOLATED_ENV = "RUBATO_LOCAL_AGY_ISOLATED";

export const CLAUDE_SETUP_TOKEN_PREFIX = "sk-ant-oat";

export const DISPLAY_NAME: Readonly<Record<string, string>> = {
  anthropic: "Claude",
  "openai-codex": "Codex",
  [ANTIGRAVITY_ACP_NAV_ID]: "Antigravity",
  xai: "Grok",
  cursor: "Cursor",
  "b-ai": "b.ai",
  opengateway: "OpenGateway",
  nanogpt: "NanoGPT",
  "google-vertex": "Vertex AI",
  kiro: "Kiro",
  "google-antigravity": "Antigravity",
  opencode: "OpenCode",
};

export const DISPLAY_ORDER: readonly string[] = [
  "anthropic",
  "openai-codex",
  ANTIGRAVITY_ACP_NAV_ID,
  "xai",
  "cursor",
  "b-ai",
  "opengateway",
  "nanogpt",
  "google-vertex",
  "kiro",
  "opencode",
];

export function displayRank(id: string): number {
  const index = DISPLAY_ORDER.indexOf(id);
  return index < 0 ? DISPLAY_ORDER.length : index;
}

export function providerDisplayName(provider: Pick<ProviderStatus, "id" | "label">): string {
  return DISPLAY_NAME[provider.id] ?? provider.label;
}

/** Display the model-to-account mapping returned by Rubato, never infer it from `default`. */
export function rubatoAccountLabel(modelSuffix: string | null | undefined): string | null {
  if (modelSuffix === "") return "Main account";
  if (modelSuffix === "-sub") return "Sub account";
  if (modelSuffix === "-sub2") return "Sub account 2";
  return null;
}

export function rubatoAccountOrder(modelSuffix: string | null | undefined): number {
  return modelSuffix === "" ? 0 : modelSuffix === "-sub" ? 1 : modelSuffix === "-sub2" ? 2 : 3;
}

export function sortProviderAccounts(accounts: ReadonlyArray<ProviderAccount>): readonly ProviderAccount[] {
  return [...accounts].sort((a, b) => rubatoAccountOrder(a.modelSuffix) - rubatoAccountOrder(b.modelSuffix));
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
  const sorted = [...items].sort((a, b) => displayRank(a.id) - displayRank(b.id));
  const connected: ProviderNavItem[] = [];
  const notConnected: ProviderNavItem[] = [];
  for (const item of sorted) {
    if (item.active) connected.push(item);
    else notConnected.push(item);
  }
  return { connected, notConnected };
}

export type ProviderStatusTone = "success" | "warning" | "neutral";

export type ProviderRowBadge =
  | { readonly kind: "none" }
  | { readonly kind: "off" }
  | { readonly kind: "accounts"; readonly count: number; readonly tone: ProviderStatusTone }
  | { readonly kind: "state"; readonly state: ConnectionState | "signin" | "checking"; readonly tone: ProviderStatusTone };

export function summarizeProviderRow(
  item: ProviderNavItem,
  agyList: ReadonlyArray<AgyAccount>,
): ProviderRowBadge {
  if (item.kind === "antigravity-acp") {
    if (agyList.length === 0) return { kind: "none" };
    const activeCount = agyList.filter((account) => account.state !== "off").length;
    const connectedCount = agyList.filter((account) => account.state === "connected").length;
    const needsSignIn = agyList.some((account) => account.state === "signin" || account.state === "absent");
    if (activeCount === 0) return { kind: "off" };
    if (needsSignIn) return { kind: "state", state: "signin", tone: "warning" };
    if (connectedCount > 0) return { kind: "accounts", count: activeCount, tone: "success" };
    return { kind: "state", state: "checking", tone: "neutral" };
  }
  const { provider } = item;
  if (provider.disabled) return { kind: "off" };
  if (provider.accounts.length > 0) {
    if (provider.state === "blocked" || provider.state === "stale") {
      return { kind: "state", state: provider.state, tone: "warning" };
    }
    return {
      kind: "accounts",
      count: provider.accounts.length,
      tone: provider.state === "connected" ? "success" : "neutral",
    };
  }
  if (provider.state !== "absent") {
    return {
      kind: "state",
      state: provider.state,
      tone: provider.state === "connected" ? "success" : "warning",
    };
  }
  return { kind: "none" };
}

// ── Mobile sign-in flows & headless auto-selection ───────────────────────────

const DEVICE_CODE_OPTION = /^device[_-]?code$/i;
const COPY_CODE_OPTION = /^copy[_-]?code$/i;
const BROWSER_OPTION = /^browser$/i;

/**
 * Pick the mobile-safe headless OAuth option automatically so phone users never
 * land on an unreachable `localhost` callback bound on the paired Mac:
 * - Codex (`openai-codex`) -> `device_code` (avoids `localhost:1455`)
 * - Anthropic (`anthropic`) -> `copy_code` (avoids `localhost:53692`)
 * - Any future provider offering `device_code` / `copy_code` alongside `browser`
 *   prefers `device_code`, then `copy_code`.
 * Returns `null` when the prompt should be shown to the user directly.
 */
export function selectMobileOAuthPromptOption(
  providerId: string,
  prompt: LoginPrompt | null | undefined,
): string | null {
  if (!prompt || prompt.kind !== "select" || !prompt.options || prompt.options.length === 0) {
    return null;
  }
  const options = prompt.options;
  if (providerId === "openai-codex") {
    const device = options.find((opt) => DEVICE_CODE_OPTION.test(opt.id) || /device\s*code/i.test(opt.label));
    return device?.id ?? null;
  }
  if (providerId === "anthropic") {
    const copy = options.find((opt) => COPY_CODE_OPTION.test(opt.id) || /copy\s*code/i.test(opt.label));
    return copy?.id ?? null;
  }
  const hasLocalBrowser = options.some((opt) => BROWSER_OPTION.test(opt.id));
  if (hasLocalBrowser) {
    const device = options.find((opt) => DEVICE_CODE_OPTION.test(opt.id));
    if (device) return device.id;
    const copy = options.find((opt) => COPY_CODE_OPTION.test(opt.id));
    if (copy) return copy.id;
  }
  return null;
}

export function shouldAutoStartSingleMethod(methods: readonly LoginMethod[]): LoginMethod | null {
  return methods.length === 1 ? (methods[0] ?? null) : null;
}

export type MobileMethodLabelKey =
  | "Sign in with device code"
  | "Sign in with Claude account"
  | "Sign in with browser"
  | "Add API key"
  | "Paste setup token"
  | "Replace setup token";

export function hasExistingSetupToken(
  provider: Pick<ProviderStatus, "id" | "accounts">,
): boolean {
  return (
    provider.id === "anthropic" &&
    provider.accounts.some(
      (account) => account.source === "setup-token" || account.type === "setup-token",
    )
  );
}

export function mobileLoginMethodLabelKey(
  providerId: string,
  method: LoginMethod,
  options?: { readonly hasExistingSetupToken?: boolean },
): MobileMethodLabelKey {
  if (method === "api_key") return "Add API key";
  if (method === "setup-token") {
    return options?.hasExistingSetupToken ? "Replace setup token" : "Paste setup token";
  }
  if (providerId === "openai-codex" || providerId === "xai") return "Sign in with device code";
  if (providerId === "anthropic") return "Sign in with Claude account";
  return "Sign in with browser";
}

export const MAX_MOBILE_AUTO_ANSWER_ATTEMPTS = 3;

export interface AutoAnswerTracker {
  readonly jobId: string;
  readonly promptId: number;
  readonly status: "in_flight" | "accepted" | "failed_pending_poll" | "retry_ready";
  readonly attempts: number;
}

export type AutoAnswerPlan =
  | { readonly action: "none" }
  | { readonly action: "manual_fallback" }
  | {
      readonly action: "send";
      readonly jobId: string;
      readonly promptId: number;
      readonly optionId: string;
      readonly nextTracker: AutoAnswerTracker;
    };

/**
 * Decide whether to auto-answer a mobile OAuth select prompt.
 * - Never double-sends while a POST is in flight, already accepted, or awaiting
 *   poll confirmation after a failed HTTP response.
 * - Retries ONLY after `reconcileAutoAnswerOnPoll` observes the exact same
 *   `(jobId, promptId)` still open on the Mac.
 * - Falls back to manual selection after `maxAttempts` so the user is never stranded.
 */
export function planMobileAutoAnswer(
  job: LoginJob | null | undefined,
  tracker: AutoAnswerTracker | null,
  maxAttempts = MAX_MOBILE_AUTO_ANSWER_ATTEMPTS,
): AutoAnswerPlan {
  if (!job || job.status !== "running" || !job.prompt) return { action: "none" };
  const optionId = selectMobileOAuthPromptOption(job.provider, job.prompt);
  if (optionId === null) return { action: "none" };

  const samePrompt =
    tracker !== null && tracker.jobId === job.id && tracker.promptId === job.prompt.id;

  if (!samePrompt) {
    return {
      action: "send",
      jobId: job.id,
      promptId: job.prompt.id,
      optionId,
      nextTracker: {
        jobId: job.id,
        promptId: job.prompt.id,
        status: "in_flight",
        attempts: 1,
      },
    };
  }

  if (tracker.status === "retry_ready") {
    if (tracker.attempts >= maxAttempts) {
      return { action: "manual_fallback" };
    }
    return {
      action: "send",
      jobId: job.id,
      promptId: job.prompt.id,
      optionId,
      nextTracker: {
        jobId: job.id,
        promptId: job.prompt.id,
        status: "in_flight",
        attempts: tracker.attempts + 1,
      },
    };
  }

  return { action: "none" };
}

export function markAutoAnswerAccepted(
  tracker: AutoAnswerTracker | null,
  jobId: string,
  promptId: number,
): AutoAnswerTracker | null {
  if (!tracker || tracker.jobId !== jobId || tracker.promptId !== promptId) return tracker;
  return { ...tracker, status: "accepted" };
}

export function markAutoAnswerFailed(
  tracker: AutoAnswerTracker | null,
  jobId: string,
  promptId: number,
): AutoAnswerTracker | null {
  if (!tracker || tracker.jobId !== jobId || tracker.promptId !== promptId) return tracker;
  if (tracker.status === "accepted") return tracker;
  return { ...tracker, status: "failed_pending_poll" };
}

/**
 * Reconcile a fresh `login-state` poll against the auto-answer tracker:
 * - If the job finished, changed, or the prompt closed/changed (e.g. a lost HTTP
 *   response where the Mac actually accepted the answer), clears the tracker cleanly.
 * - If a prior POST failed (`failed_pending_poll`) AND the exact same `(jobId, promptId)`
 *   is still open on the Mac, unlocks retry (`retry_ready`).
 */
export function reconcileAutoAnswerOnPoll(
  polledJob: LoginJob,
  tracker: AutoAnswerTracker | null,
): AutoAnswerTracker | null {
  if (!tracker) return null;
  if (
    polledJob.status !== "running" ||
    polledJob.id !== tracker.jobId ||
    polledJob.prompt?.id !== tracker.promptId
  ) {
    return null;
  }
  if (tracker.status === "failed_pending_poll") {
    return { ...tracker, status: "retry_ready" };
  }
  return tracker;
}

export function isAutoAnswerExhausted(
  job: LoginJob | null | undefined,
  tracker: AutoAnswerTracker | null,
  maxAttempts = MAX_MOBILE_AUTO_ANSWER_ATTEMPTS,
): boolean {
  if (!job || !tracker || job.status !== "running" || !job.prompt) return false;
  return (
    tracker.jobId === job.id &&
    tracker.promptId === job.prompt.id &&
    tracker.status === "retry_ready" &&
    tracker.attempts >= maxAttempts
  );
}

export type LoginJobView =
  | { readonly kind: "starting"; readonly info: string | null }
  | {
      readonly kind: "device_code";
      readonly userCode: string;
      readonly verificationUri: string;
      readonly info: string | null;
    }
  | {
      readonly kind: "auth_url_with_code";
      readonly url: string;
      readonly instructions: string | null;
      readonly prompt: LoginPrompt;
      readonly info: string | null;
    }
  | {
      readonly kind: "auth_url_polling";
      readonly url: string;
      readonly instructions: string | null;
      readonly info: string | null;
    }
  | {
      readonly kind: "secret_prompt";
      readonly prompt: LoginPrompt;
      readonly info: string | null;
    }
  | {
      readonly kind: "text_prompt";
      readonly prompt: LoginPrompt;
      readonly info: string | null;
    }
  | {
      readonly kind: "select_prompt";
      readonly prompt: LoginPrompt;
      readonly options: ReadonlyArray<LoginPromptOption>;
      readonly info: string | null;
    }
  | { readonly kind: "done"; readonly message: string | null }
  | { readonly kind: "cancelled" }
  | { readonly kind: "error"; readonly message: string | null };

/**
 * Classify a `LoginJob` snapshot into the exact mobile UI state.
 * When a `select` prompt is eligible for headless auto-selection (Codex `device_code`,
 * Anthropic `copy_code`), returns `starting` so the phone never flashes the desktop
 * browser-callback choice — unless `autoAnswerExhausted` is true, in which case it
 * falls back to `select_prompt` so the user is never stranded.
 */
export function classifyLoginJob(
  job: LoginJob,
  options?: { readonly autoAnswerExhausted?: boolean },
): LoginJobView {
  if (job.status === "done") return { kind: "done", message: job.message };
  if (job.status === "cancelled") return { kind: "cancelled" };
  if (job.status === "error") return { kind: "error", message: job.message };

  const info = job.info.length > 0 ? (job.info[job.info.length - 1] ?? null) : null;
  const prompt = job.prompt;

  if (
    prompt &&
    !options?.autoAnswerExhausted &&
    selectMobileOAuthPromptOption(job.provider, prompt) !== null
  ) {
    return { kind: "starting", info };
  }

  if (job.deviceCode) {
    return {
      kind: "device_code",
      userCode: job.deviceCode.userCode,
      verificationUri: job.deviceCode.verificationUri,
      info,
    };
  }

  if (job.authUrl && prompt && (prompt.kind === "manual_code" || prompt.kind === "text")) {
    return {
      kind: "auth_url_with_code",
      url: job.authUrl.url,
      instructions: job.authUrl.instructions,
      prompt,
      info,
    };
  }

  if (job.authUrl) {
    return {
      kind: "auth_url_polling",
      url: job.authUrl.url,
      instructions: job.authUrl.instructions,
      info,
    };
  }

  if (prompt) {
    if (prompt.kind === "select" && prompt.options && prompt.options.length > 0) {
      return { kind: "select_prompt", prompt, options: prompt.options, info };
    }
    if (prompt.kind === "secret") {
      return { kind: "secret_prompt", prompt, info };
    }
    return { kind: "text_prompt", prompt, info };
  }

  return { kind: "starting", info };
}

export type LoginAnswerValidation =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: "empty" | "invalid_setup_token" };

export function validateLoginAnswer(
  method: LoginMethod,
  promptKind: string,
  rawValue: string,
): LoginAnswerValidation {
  const trimmed = rawValue.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (method === "setup-token" && promptKind === "secret") {
    if (!trimmed.startsWith(CLAUDE_SETUP_TOKEN_PREFIX) || trimmed.length <= CLAUDE_SETUP_TOKEN_PREFIX.length) {
      return { ok: false, reason: "invalid_setup_token" };
    }
  }
  return { ok: true, value: trimmed };
}

export function isMultilineSecretProvider(providerId: string, method: LoginMethod): boolean {
  return providerId === "google-vertex" && method === "api_key";
}

export function isPollUnreachable(consecutiveFailures: number, threshold = 4): boolean {
  return consecutiveFailures >= threshold;
}

// ── Custom models helpers ────────────────────────────────────────────────────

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

/** Custom entries not yet present in the live catalogue snapshot. */
export function pendingCustomModelEntries(
  providerId: string,
  models: ReadonlyArray<{ readonly slug: string }>,
  customEntries: ReadonlyArray<CustomModelEntry>,
): ReadonlyArray<CustomModelEntry> {
  const liveIds = new Set(models.map((model) => modelIdFromSlug(providerId, model.slug)));
  return customEntries.filter((entry) => !liveIds.has(entry.id));
}

// ── Antigravity helpers ──────────────────────────────────────────────────────

export type AgyEntries = ReadonlyArray<readonly [string, ProviderInstanceConfig]>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function agyBinaryPathOf(entries: AgyEntries): string {
  for (const [, instance] of entries) {
    const config = instance.config;
    if (isRecord(config) && typeof config.binaryPath === "string" && config.binaryPath.trim()) {
      return config.binaryPath.trim();
    }
  }
  return "";
}

export function sortAgyEntries(
  providerInstances: Readonly<Record<string, ProviderInstanceConfig | undefined>> | undefined,
): AgyEntries {
  return Object.entries(providerInstances ?? {})
    .filter((entry): entry is [string, ProviderInstanceConfig] => entry[1]?.driver === ANTIGRAVITY_DRIVER)
    .sort(([leftId], [rightId]) => {
      if (leftId === "agy-rubato-lead") return -1;
      if (rightId === "agy-rubato-lead") return 1;
      return leftId.localeCompare(rightId);
    });
}

export function buildAgyIsolatedInstance(input: {
  readonly displayName: string;
  readonly binaryPath: string;
}): ProviderInstanceConfig {
  return {
    driver: ProviderDriverKind.make(ANTIGRAVITY_DRIVER),
    displayName: input.displayName,
    enabled: true,
    environment: [
      { name: LOCAL_AGY_AGENT_ENV, value: "rubato-lead", sensitive: false },
      { name: LOCAL_AGY_ISOLATED_ENV, value: "1", sensitive: false },
    ],
    config: {
      authMethod: "oauth-personal",
      binaryPath: input.binaryPath,
    },
  };
}

export interface AntigravityExitPlan {
  readonly cancelFlowId: string | null;
  readonly removeProvisionalSlot: boolean;
}

/**
 * Determine what cleanup must run when exiting Antigravity sign-in:
 * - Existing account (`createdForSignIn: false`): cancel active flow if any, never remove slot.
 * - Provisional account (`createdForSignIn: true`): cancel active flow if any AND remove the
 *   unauthenticated provisional slot unless sign-in completed or authenticated.
 */
export function planAntigravityExitCleanup(input: {
  readonly active: boolean;
  readonly flowId: string | null | undefined;
  readonly createdForSignIn: boolean;
  readonly authenticated: boolean;
  readonly completed: boolean;
}): AntigravityExitPlan {
  const cancelFlowId = input.active && input.flowId ? input.flowId : null;
  const removeProvisionalSlot =
    input.createdForSignIn && !input.completed && !input.authenticated;
  return { cancelFlowId, removeProvisionalSlot };
}
