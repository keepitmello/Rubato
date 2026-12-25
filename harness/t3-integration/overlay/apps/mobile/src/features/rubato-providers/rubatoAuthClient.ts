// Mobile HTTP client for the paired Mac's `/rubato/auth/*` routes
// (harness/t3-integration/src/auth/service.mjs). Uses the authenticated
// `postRubato` helper from `../companions/rubatoHttp` so Bearer and DPoP
// pairings both work without duplicating auth plumbing. Secrets passed to
// `answer` go straight over the connection and are never logged or stored.
import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato, type RubatoRequestError } from "../companions/rubatoHttp";

const AUTH_ROUTE = "/rubato/auth";

export type ConnectionState = "connected" | "stale" | "blocked" | "absent";
export type LoginMethod = "oauth" | "api_key" | "setup-token";

export interface ProviderAccount {
  readonly name: string;
  /** Manual model mapping; null means this account has no dedicated model row. */
  readonly modelSuffix?: "" | "-sub" | "-sub2" | null;
  /** Where the credential lives: `login` (auth.json), `setup-token` (~/.claude), `env`, or `keychain`. */
  readonly source: string;
  readonly type: "oauth" | "api_key" | "setup-token" | null;
  readonly state: ConnectionState;
  readonly pinned: boolean;
  readonly removable: boolean;
}

export interface ProviderStatus {
  readonly id: string;
  readonly label: string;
  readonly methods: readonly LoginMethod[];
  readonly state: ConnectionState;
  readonly accounts: readonly ProviderAccount[];
  /** Switched off: the login stays, its models are out of the pickers and Agent lists. */
  readonly disabled?: boolean;
  readonly loadBalancing?: boolean;
}

export interface AuthStatus {
  readonly providers: readonly ProviderStatus[];
  readonly setupToken: { readonly path: string; readonly account: string };
}

export interface LoginPromptOption {
  readonly id: string;
  readonly label: string;
}

export interface LoginPrompt {
  readonly id: number;
  /** `select`, `secret`, `text` or `manual_code`. */
  readonly kind: string;
  readonly message: string;
  readonly placeholder: string | null;
  readonly options: ReadonlyArray<LoginPromptOption> | null;
}

export interface LoginJob {
  readonly id: string;
  readonly provider: string;
  readonly method: LoginMethod;
  readonly status: "running" | "done" | "error" | "cancelled";
  readonly authUrl: { readonly url: string; readonly instructions: string | null } | null;
  readonly deviceCode: { readonly userCode: string; readonly verificationUri: string } | null;
  readonly info: readonly string[];
  readonly prompt: LoginPrompt | null;
  readonly message: string | null;
}

export interface CheckResult {
  readonly kind: "ok" | "unsupported" | "stale" | "renew_failed";
  readonly message: string;
}

export interface CustomModelEntry {
  readonly id: string;
  readonly baseId: string;
  readonly name?: string;
}

export interface CustomModelsResponse {
  readonly providers: Readonly<Record<string, readonly CustomModelEntry[]>>;
}

export interface PrepareAgyResponse {
  readonly ok: true;
  readonly agyBinaryPath: string | null;
  readonly setupWarnings?: readonly string[];
}

export type { RubatoRequestError };

function call<T>(
  environmentId: EnvironmentId,
  action: string,
  body: Record<string, unknown> = {},
  options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number; readonly waitForConnectionMs?: number },
): Promise<T> {
  return postRubato<T>(environmentId, AUTH_ROUTE, action, body, {
    waitForConnectionMs: 5_000,
    ...options,
  });
}

export const rubatoAuth = {
  status: (env: EnvironmentId, signal?: AbortSignal) =>
    call<AuthStatus>(env, "status", {}, { signal, timeoutMs: 20_000 }),
  check: (env: EnvironmentId, provider: string, account: string) =>
    call<CheckResult>(env, "check", { provider, account }, { timeoutMs: 120_000 }),
  pin: (env: EnvironmentId, provider: string, account: string | null) =>
    call<{ readonly ok: true }>(env, "pin", { provider, account }),
  setEnabled: (env: EnvironmentId, provider: string, enabled: boolean) =>
    call<{ readonly ok: true; readonly disabled: readonly string[] }>(env, "enabled", { provider, enabled }),
  setLoadBalancing: (env: EnvironmentId, provider: string, enabled: boolean) =>
    call<{ readonly ok: true; readonly loadBalancing: boolean }>(env, "load-balancing", { provider, enabled }),
  remove: (env: EnvironmentId, provider: string, account: string) =>
    call<{ readonly ok: true }>(env, "remove", { provider, account }),
  customModels: (env: EnvironmentId, signal?: AbortSignal) =>
    call<CustomModelsResponse>(env, "custom-models", {}, { signal }),
  addCustomModel: (
    env: EnvironmentId,
    input: { readonly provider: string; readonly id: string; readonly baseId: string; readonly name?: string },
  ) => call<CustomModelsResponse>(env, "add-custom-model", input as Record<string, unknown>),
  removeCustomModel: (env: EnvironmentId, provider: string, id: string) =>
    call<CustomModelsResponse>(env, "remove-custom-model", { provider, id }),
  prepareAgy: (env: EnvironmentId, signal?: AbortSignal) =>
    call<PrepareAgyResponse>(env, "prepare-agy", {}, { signal }),
  login: (env: EnvironmentId, provider: string, method: LoginMethod) =>
    call<LoginJob>(env, "login", { provider, method }, { timeoutMs: 25_000 }),
  loginState: (env: EnvironmentId, job: string, signal?: AbortSignal) =>
    call<LoginJob>(env, "login-state", { job }, { signal, timeoutMs: 10_000, waitForConnectionMs: 2_000 }),
  answer: (env: EnvironmentId, job: string, prompt: number, value: string) =>
    call<LoginJob>(env, "answer", { job, prompt, value }, { timeoutMs: 25_000 }),
  cancel: (env: EnvironmentId, job: string) =>
    call<LoginJob>(env, "cancel", { job }, { timeoutMs: 10_000, waitForConnectionMs: 0 }),
};
