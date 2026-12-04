import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { postRubato } from "./rubatoHttp";

const ONBOARDING_ROUTE = "/rubato/onboarding";
const ONBOARDING_DISMISSED_KEY = "rubato:onboarding-dismissed";

export interface OnboardingStatus {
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
      readonly platform: string;
    };
    readonly memory: {
      readonly done: boolean;
      readonly redis: boolean;
      readonly python: boolean;
      readonly java: boolean;
      readonly apiKey: boolean;
      readonly expectedJava: string;
      readonly dockerAvailable: boolean;
      readonly uvAvailable: boolean;
    };
    readonly segno: {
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

/** Whether onboarding has been fetched and still has incomplete items (< 5/5). */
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
  async saveMemoryKey(env: EnvironmentId | null, apiKey: string): Promise<OnboardingStatus> {
    const next = await call<OnboardingStatus>(env, "save-memory-key", { apiKey });
    publish(next);
    return next;
  },
  async setupMsearchRedis(env: EnvironmentId | null): Promise<OnboardingStatus> {
    const next = await call<OnboardingStatus>(env, "setup-msearch-redis");
    publish(next);
    return next;
  },
  async enableSegno(env: EnvironmentId | null): Promise<OnboardingStatus> {
    const next = await call<OnboardingStatus>(env, "enable-segno");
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
