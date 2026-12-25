// Mobile API client and pure helpers for global auto-compact settings (/rubato/auto-compact).
import type { EnvironmentId } from "@t3tools/contracts";

import {
  RubatoRequestError,
  awaitPrepared,
  isRubatoRequestError,
  rubatoFetch,
} from "../companions/rubatoHttp";

const AUTO_COMPACT_ROUTE = "/rubato/auto-compact";
const CONNECTION_WAIT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface AutoCompactSettings {
  readonly enabled: boolean;
  readonly nudgePercent: number;
  readonly preExpiryMinTokens: number;
}

export const DEFAULT_AUTO_COMPACT_SETTINGS: AutoCompactSettings = {
  enabled: true,
  nudgePercent: 90,
  preExpiryMinTokens: 250_000,
};

export const AUTO_COMPACT_MIN_PERCENT = 40;
export const AUTO_COMPACT_MAX_PERCENT = 90;
export const AUTO_COMPACT_PERCENT_STEP = 5;
export const AUTO_COMPACT_MIN_TOKENS = 50_000;
export const AUTO_COMPACT_MAX_TOKENS = 1_000_000;
export const AUTO_COMPACT_TOKENS_STEP = 50_000;

export function clampNudgePercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_AUTO_COMPACT_SETTINGS.nudgePercent;
  const rounded = Math.round(value / AUTO_COMPACT_PERCENT_STEP) * AUTO_COMPACT_PERCENT_STEP;
  return Math.min(AUTO_COMPACT_MAX_PERCENT, Math.max(AUTO_COMPACT_MIN_PERCENT, rounded));
}

export function clampPreExpiryTokens(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_AUTO_COMPACT_SETTINGS.preExpiryMinTokens;
  const rounded = Math.round(value / AUTO_COMPACT_TOKENS_STEP) * AUTO_COMPACT_TOKENS_STEP;
  return Math.min(AUTO_COMPACT_MAX_TOKENS, Math.max(AUTO_COMPACT_MIN_TOKENS, rounded));
}

export function stepNudgePercent(current: number, direction: -1 | 1): number {
  return clampNudgePercent(current + direction * AUTO_COMPACT_PERCENT_STEP);
}

export function stepPreExpiryTokens(current: number, direction: -1 | 1): number {
  return clampPreExpiryTokens(current + direction * AUTO_COMPACT_TOKENS_STEP);
}

export function formatPreExpiryTokens(tokens: number): string {
  return `${Math.round(clampPreExpiryTokens(tokens) / 1_000)}k`;
}

export function normalizeAutoCompactSettings(
  raw: Partial<AutoCompactSettings> | null | undefined,
): AutoCompactSettings {
  return {
    enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_AUTO_COMPACT_SETTINGS.enabled,
    nudgePercent:
      typeof raw?.nudgePercent === "number"
        ? clampNudgePercent(raw.nudgePercent)
        : DEFAULT_AUTO_COMPACT_SETTINGS.nudgePercent,
    preExpiryMinTokens:
      typeof raw?.preExpiryMinTokens === "number"
        ? clampPreExpiryTokens(raw.preExpiryMinTokens)
        : DEFAULT_AUTO_COMPACT_SETTINGS.preExpiryMinTokens,
  };
}

async function requestAutoCompact(
  environmentId: EnvironmentId,
  method: "GET" | "POST",
  body?: Partial<AutoCompactSettings>,
  signal?: AbortSignal,
): Promise<AutoCompactSettings> {
  const prepared = await awaitPrepared(environmentId, CONNECTION_WAIT_MS, signal);
  if (!prepared) {
    throw new RubatoRequestError({
      code: "unavailable",
      message: "This Mac is not connected.",
      status: 0,
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort);

  let response: Response;
  try {
    response = await rubatoFetch(
      prepared,
      `${prepared.httpBaseUrl.replace(/\/+$/, "")}${AUTO_COMPACT_ROUTE}`,
      {
        method,
        ...(method === "POST"
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body ?? {}),
            }
          : {}),
        signal: controller.signal,
      },
    );
  } catch (cause) {
    if (isRubatoRequestError(cause)) throw cause;
    throw new RubatoRequestError({
      code: "network",
      message:
        cause instanceof Error && cause.name === "AbortError"
          ? "The Mac did not answer."
          : "Could not reach the Mac.",
      status: 0,
    });
  } finally {
    signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
  }

  const payload = (await response.json().catch(() => null)) as {
    readonly settings?: Partial<AutoCompactSettings>;
    readonly error?: { readonly code?: string; readonly message?: string } | string;
  } | null;
  if (!response.ok || !payload?.settings) {
    const error = payload?.error;
    const code = typeof error === "object" && error?.code ? error.code : `http-${response.status}`;
    const message =
      typeof error === "object" && error?.message
        ? error.message
        : typeof error === "string"
          ? error
          : `The Mac returned an error (HTTP ${response.status}).`;
    throw new RubatoRequestError({ code, message, status: response.status });
  }
  return normalizeAutoCompactSettings(payload.settings);
}

export function getAutoCompactSettings(
  environmentId: EnvironmentId,
  options?: { readonly signal?: AbortSignal },
): Promise<AutoCompactSettings> {
  return requestAutoCompact(environmentId, "GET", undefined, options?.signal);
}

export function setAutoCompactSettings(
  environmentId: EnvironmentId,
  patch: Partial<AutoCompactSettings>,
): Promise<AutoCompactSettings> {
  return requestAutoCompact(environmentId, "POST", patch);
}
