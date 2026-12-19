import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/** The route Rubato adds to the T3 server on this Mac for Settings > Providers. */
const AUTH_ROUTE = "/rubato/auth";

export type ConnectionState = "connected" | "stale" | "blocked" | "absent";
export type LoginMethod = "oauth" | "api_key" | "setup-token";

export interface ProviderAccount {
  readonly name: string;
  /** Manual model mapping; null means this account has no dedicated model row. */
  readonly modelSuffix?: "" | "-sub" | "-sub2" | null;
  /** Where the credential lives: `login` (auth.json), `setup-token` (~/.claude) or `env`. */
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
  /** Switched off: the login stays, its models are out of the pickers and the Agent lists. */
  readonly disabled?: boolean;
  readonly loadBalancing?: boolean;
}

export interface ProviderToolStatus {
  readonly provider: string;
  readonly state: "missing" | "broken" | "outdated" | "current" | "unknown";
  readonly installedVersion: string | null;
  readonly latestVersion: string | null;
  readonly binaryPath: string | null;
  readonly supported: boolean;
}

export interface AuthStatus {
  readonly providers: readonly ProviderStatus[];
  readonly setupToken: { readonly path: string; readonly account: string };
}

export interface LoginPrompt {
  readonly id: number;
  /** `select`, `secret`, `text` or `manual_code` (a paste box racing the browser callback). */
  readonly kind: string;
  readonly message: string;
  readonly placeholder: string | null;
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }> | null;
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

/** Pi's thinking levels, weakest first (src/auth/effort.mjs EFFORT_LEVELS). */
export type EffortLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** The levels new conversations start at: for every model, and the models that keep their own. */
export interface EffortSettings {
  /** null: Pi's own default (the level a new conversation opens at). */
  readonly defaultLevel: EffortLevel | null;
  /** `provider/model-id` → that model's own level. */
  readonly models: Readonly<Record<string, EffortLevel>>;
}

export type EffortChange =
  | { readonly defaultLevel: EffortLevel }
  | { readonly model: string; readonly level: EffortLevel | null };

export interface CustomModelEntry {
  readonly id: string;
  readonly baseId: string;
  readonly name?: string;
}

export interface CustomModelsResponse {
  readonly providers: Readonly<Record<string, readonly CustomModelEntry[]>>;
}

function call<T>(environmentId: EnvironmentId | null, action: string, body: Record<string, unknown> = {}): Promise<T> {
  return postRubato<T>(environmentId, AUTH_ROUTE, action, body, "provider accounts");
}

export const rubatoAuth = {
  status: (env: EnvironmentId | null) => call<AuthStatus>(env, "status"),
  check: (env: EnvironmentId | null, provider: string, account: string) =>
    call<CheckResult>(env, "check", { provider, account }),
  pin: (env: EnvironmentId | null, provider: string, account: string | null) =>
    call<{ ok: true }>(env, "pin", { provider, account }),
  setEnabled: (env: EnvironmentId | null, provider: string, enabled: boolean) =>
    call<{ ok: true; disabled: readonly string[] }>(env, "enabled", { provider, enabled }),
  setLoadBalancing: (env: EnvironmentId | null, provider: string, enabled: boolean) =>
    call<{ ok: true; loadBalancing: boolean }>(env, "load-balancing", { provider, enabled }),
  providerStatus: (env: EnvironmentId | null, provider: string) =>
    call<ProviderToolStatus>(env, "provider-status", { provider }),
  installProvider: (env: EnvironmentId | null, provider: string) =>
    call<ProviderToolStatus>(env, "install-provider", { provider }),
  prepareAgy: (env: EnvironmentId | null) =>
    call<{ ok: true; agyBinaryPath: string | null; setupWarnings?: readonly string[] }>(env, "prepare-agy", {}),
  remove: (env: EnvironmentId | null, provider: string, account: string) =>
    call<{ ok: true }>(env, "remove", { provider, account }),
  effort: (env: EnvironmentId | null) => call<EffortSettings>(env, "effort"),
  setEffort: (env: EnvironmentId | null, change: EffortChange) =>
    call<EffortSettings>(env, "set-effort", change as Record<string, unknown>),
  customModels: (env: EnvironmentId | null) => call<CustomModelsResponse>(env, "custom-models"),
  addCustomModel: (
    env: EnvironmentId | null,
    input: { readonly provider: string; readonly id: string; readonly baseId: string; readonly name?: string },
  ) => call<CustomModelsResponse>(env, "add-custom-model", input as Record<string, unknown>),
  removeCustomModel: (env: EnvironmentId | null, provider: string, id: string) =>
    call<CustomModelsResponse>(env, "remove-custom-model", { provider, id }),
  login: (env: EnvironmentId | null, provider: string, method: LoginMethod) =>
    call<LoginJob>(env, "login", { provider, method }),
  loginState: (env: EnvironmentId | null, job: string) => call<LoginJob>(env, "login-state", { job }),
  answer: (env: EnvironmentId | null, job: string, prompt: number, value: string) =>
    call<LoginJob>(env, "answer", { job, prompt, value }),
  cancel: (env: EnvironmentId | null, job: string) => call<LoginJob>(env, "cancel", { job }),
};
