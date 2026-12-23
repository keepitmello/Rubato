import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { uiLanguage } from "../rubatoI18n";
import { postRubato } from "./rubatoHttp";

const ONBOARDING_ROUTE = "/rubato/onboarding";
const ONBOARDING_DISMISSED_KEY = "rubato:onboarding-dismissed";

export type PhoneChoice = "skip" | "android" | "ios";
export interface ImportItem {
  readonly id: string;
  readonly kind: "project" | "skill" | "instruction" | "preference" | "mcp";
  readonly name: string;
  readonly summary: string;
  readonly sources: string[];
  readonly recentAt?: string;
  readonly conflict?: boolean;
  readonly registered?: boolean;
  readonly unavailable?: string;
}

export type ImportJob = {
  readonly running: true;
  readonly total: number;
  readonly completed: number;
  readonly phase: "projects" | "optimizing" | "applying";
} | {
  readonly running: false;
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
  readonly results: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly status: "imported" | "skipped" | "failed";
    readonly reason?: string;
    readonly summary?: string;
  }>;
};

export interface SetupJob {
  readonly running: boolean;
  readonly active: string | null;
  readonly error?: string;
  readonly results: Readonly<Record<string, { readonly done?: boolean; readonly error?: string; readonly nextAction?: string }>>;
}

export interface OnboardingStatus {
  readonly job?: SetupJob | null;
  readonly platform: string;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly allDone: boolean;
  readonly steps: {
    readonly models: {
      readonly done: boolean;
      readonly connectedCount: number;
      readonly connectedProviders: ReadonlyArray<string>;
      readonly authError?: string;
    };
    readonly browser: {
      readonly done: boolean;
      readonly backend: "aside" | "ego";
      readonly asideSupported: boolean;
      readonly installed: {
        readonly aside: boolean;
        readonly ego: boolean;
      };
      readonly egoModel: string;
      readonly soul?: {
        readonly applied: boolean;
        readonly ready?: boolean;
        readonly bundlePath: string;
        readonly scriptPath: string;
        readonly targets: ReadonlyArray<string>;
      };
    };
    readonly computerUse: {
      readonly done: boolean;
      readonly installed: boolean;
      readonly running: boolean;
      readonly permissionsGranted: boolean;
      readonly nextAction?: string | null;
      readonly platform: string;
    };
    readonly auxiliary: {
      readonly done: boolean;
      readonly configured: boolean;
      readonly error?: string;
    };
    readonly phone: {
      readonly phone?: PhoneChoice;
      readonly state: string;
      readonly done: boolean;
      readonly appUrl?: string | null;
      readonly tailscaleAppUrl?: string;
      readonly actionUrl?: string;
      readonly canPair?: boolean;
    };
    readonly segno: {
      readonly preserved?: boolean;
      readonly done: boolean;
      readonly enabled: boolean;
    };
  };
}

let cachedStatus: OnboardingStatus | null = null;
let cachedStatusJson: string | null = null;
let lastFetchedAt = 0;
let inFlightStatus: Promise<OnboardingStatus> | null = null;
const STATUS_TTL_MS = 5_000;
const listeners = new Set<() => void>();
const dismissedListeners = new Set<() => void>();

function readDismissed(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(ONBOARDING_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

let cachedDismissed = readDismissed();

export function isRubatoOnboardingDismissed(): boolean {
  return cachedDismissed;
}

export function setRubatoOnboardingDismissed(dismissed: boolean): void {
  if (cachedDismissed === dismissed) return;
  cachedDismissed = dismissed;
  try {
    if (typeof localStorage !== "undefined") {
      if (dismissed) localStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
      else localStorage.removeItem(ONBOARDING_DISMISSED_KEY);
    }
  } catch {
    /* ignore storage errors */
  }
  for (const listener of dismissedListeners) listener();
}

function subscribeDismissed(listener: () => void) {
  dismissedListeners.add(listener);
  return () => {
    dismissedListeners.delete(listener);
  };
}

export function useRubatoOnboardingDismissed(): boolean {
  return useSyncExternalStore(subscribeDismissed, isRubatoOnboardingDismissed, () => false);
}

function publish(next: OnboardingStatus) {
  const serialized = JSON.stringify(next);
  lastFetchedAt = Date.now();
  if (serialized === cachedStatusJson) return;
  cachedStatusJson = serialized;
  cachedStatus = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether onboarding has been fetched and still has incomplete items. */
export function isRubatoOnboardingIncomplete(): boolean {
  return !cachedDismissed && cachedStatus !== null && !cachedStatus.allDone;
}

export function cachedRubatoOnboardingStatus(): OnboardingStatus | null {
  return cachedStatus;
}

function call<T = OnboardingStatus>(
  environmentId: EnvironmentId | null,
  action: string,
  body: Record<string, unknown> = {},
) {
  return postRubato<T>(environmentId, ONBOARDING_ROUTE, action, body, "onboarding");
}

export const rubatoOnboarding = {
  language: (env: EnvironmentId, language: string) => call<unknown>(env, "language", { language }),
  scan: (env: EnvironmentId) => call<{ items: ImportItem[]; job: ImportJob | null }>(env, "scan"),
  startImport: (env: EnvironmentId, ids: string[], language: string) =>
    call<{ job: ImportJob }>(env, "start-import", { ids, language }),
  importProgress: (env: EnvironmentId) => call<{ job: ImportJob | null }>(env, "import-progress"),
  async status(env: EnvironmentId | null): Promise<OnboardingStatus> {
    if (inFlightStatus) return inFlightStatus;
    inFlightStatus = call<OnboardingStatus>(env, "status")
      .then((next) => {
        publish(next);
        return next;
      })
      .finally(() => {
        inFlightStatus = null;
      });
    return inFlightStatus;
  },
  async start(env: EnvironmentId, phone: PhoneChoice) {
    const { job } = await call<{ job: SetupJob }>(env, "start", { phone, language: uiLanguage() });
    if (cachedStatus) publish({ ...cachedStatus, job });
    return job;
  },
  async progress(env: EnvironmentId) {
    const { job } = await call<{ job: SetupJob | null }>(env, "progress");
    if (cachedStatus && job?.running) publish({ ...cachedStatus, job });
    return job;
  },
  async setupComputerUse(env: EnvironmentId | null) {
    const result = await call<{ done: boolean }>(env, "setup-computer-use");
    await rubatoOnboarding.status(env);
    return result;
  },
  async installAside(env: EnvironmentId | null) {
    const result = await call<{ done: boolean; error?: string }>(env, "install-aside");
    if (!result.done) throw new Error(result.error ?? "Could not verify Aside.");
    await rubatoOnboarding.status(env);
  },
  async installEgo(env: EnvironmentId | null): Promise<{ launched: boolean; status: OnboardingStatus }> {
    const res = await call<{ launched: boolean; status: OnboardingStatus }>(env, "install-ego");
    if (res.status) publish(res.status);
    return res;
  },
  async applyBrowserSoul(
    env: EnvironmentId | null,
    target?: "aside" | "ego" | "auto",
  ): Promise<{
    ok: boolean;
    applied: ReadonlyArray<string>;
    unchanged: ReadonlyArray<string>;
    backups: ReadonlyArray<string>;
    sourcePath: string;
    status: OnboardingStatus;
  }> {
    const res = await call<{
      ok: boolean;
      applied: ReadonlyArray<string>;
      unchanged: ReadonlyArray<string>;
      backups: ReadonlyArray<string>;
      sourcePath: string;
      status: OnboardingStatus;
    }>(env, "apply-browser-soul", target ? { target } : {});
    if (res.status) publish(res.status);
    return res;
  },
  async enableSegno(env: EnvironmentId | null): Promise<OnboardingStatus> {
    const next = await call<OnboardingStatus>(env, "enable-segno", { language: uiLanguage() });
    publish(next);
    return next;
  },
};

export function useRubatoOnboarding(environmentId: EnvironmentId | null) {
  const status = useSyncExternalStore(subscribe, cachedRubatoOnboardingStatus, () => null);
  const [loading, setLoading] = useState(status === null);

  const refresh = useCallback(async () => {
    if (environmentId === null) return null;
    setLoading(true);
    try {
      return await rubatoOnboarding.status(environmentId);
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, [environmentId]);

  useEffect(() => {
    if (environmentId === null) return;
    if (cachedStatus !== null && Date.now() - lastFetchedAt < STATUS_TTL_MS) return;
    void refresh();
  }, [environmentId, refresh]);

  return { status, loading, refresh };
}
