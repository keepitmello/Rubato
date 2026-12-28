// Mobile prompt-cache guard: when resuming a thread whose prompt cache has gone cold,
// ask before sending and show the current context size so an accidental tap does not
// rebuild the whole prompt cache unexpectedly.
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import * as Dialog from "../../components/ui/Dialog";
import { phoneLocale } from "../companions/copy";
import { awaitPrepared, rubatoFetch } from "../companions/rubatoHttp";
import {
  answerColdCacheBeforeSend,
  answerPrefetchColdCache,
  type ColdCacheBeforeSendInput,
} from "./beforeSend";

export interface RubatoCacheSnapshot {
  readonly state: "warm" | "cold" | "unknown";
  readonly sessionId?: string;
  readonly companion?: boolean;
  readonly hitPercent?: number;
  readonly expiresAt?: number;
  readonly autoCompact?: {
    readonly enabled: boolean;
    readonly supported?: boolean;
  };
  readonly warming?: {
    readonly mode: "off" | "idle" | "streaming";
    readonly supported?: boolean;
    readonly enabled: boolean;
    readonly indefinite?: boolean;
    readonly from?: number;
    readonly active: boolean;
    readonly until?: number;
  };
}

export interface SessionCacheVisibility {
  readonly isCompanion: boolean;
  readonly hasCacheLifetime: boolean;
  readonly warmingSupported: boolean;
  readonly showCacheSection: boolean;
  readonly showWarmingControls: boolean;
  readonly showCompanionWarmingStatus: boolean;
  readonly showAutoCompact: boolean;
}

export function resolveSessionCacheVisibility(
  cache: RubatoCacheSnapshot | null | undefined,
  options?: { readonly companionId?: string | undefined },
): SessionCacheVisibility {
  const isCompanion = Boolean(options?.companionId) || cache?.companion === true;
  const warmingSupported = Boolean(cache?.warming) && cache?.warming?.supported !== false;
  const hasCacheLifetime =
    cache?.state === "warm" || cache?.state === "cold" || cache?.hitPercent != null;
  const showCacheSection = Boolean(cache) && (hasCacheLifetime || warmingSupported);
  const showWarmingControls = !isCompanion && Boolean(cache?.sessionId) && warmingSupported;
  const showCompanionWarmingStatus = isCompanion && warmingSupported;
  const showAutoCompact = Boolean(cache?.sessionId) && cache?.autoCompact?.supported !== false;
  return {
    isCompanion,
    hasCacheLifetime,
    warmingSupported,
    showCacheSection,
    showWarmingControls,
    showCompanionWarmingStatus,
    showAutoCompact,
  };
}

interface CachedEntry {
  readonly cache: RubatoCacheSnapshot | null;
  readonly fetchedAt: number;
}

const FRESH_MS = 10_000;
const SEND_FETCH_TIMEOUT_MS = 1_500;
const PREFETCH_TIMEOUT_MS = 4_000;

const cacheByThreadKey = new Map<string, CachedEntry>();
const inFlightByThreadKey = new Map<string, Promise<RubatoCacheSnapshot | null>>();
let confirming = false;

function threadCacheKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}:${threadId}`;
}

export function rubatoCacheIsCold(cache: RubatoCacheSnapshot | null | undefined, now: number): boolean {
  if (!cache) return false;
  if (cache.state === "cold") return true;
  return cache.state === "warm" && typeof cache.expiresAt === "number" && cache.expiresAt <= now;
}

export function formatContextTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "0";
  if (value < 1_000) return `${Math.round(value)}`;
  if (value < 10_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  if (value < 999_500) return `${Math.round(value / 1_000)}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

function formatPercentage(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value < 10) return `${value.toFixed(1).replace(/\.0$/, "")}`;
  return `${Math.round(value)}`;
}

export function formatColdCachePrompt(
  contextWindow: ContextWindowSnapshot | null | undefined,
  korean: boolean,
): {
  readonly title: string;
  readonly message: string;
  readonly cancelText: string;
  readonly confirmText: string;
} {
  const usedTokens = contextWindow?.usedTokens ?? null;
  const hasTokens = usedTokens !== null && Number.isFinite(usedTokens) && usedTokens > 0;
  const tokens = hasTokens ? formatContextTokens(usedTokens) : null;
  const percent = hasTokens ? formatPercentage(contextWindow?.usedPercentage ?? null) : null;

  if (korean) {
    const message =
      tokens !== null && percent !== null
        ? `현재 컨텍스트는 ${tokens}(${percent}%)입니다. 지금 보내면 대화를 다시 불러와 사용량이 더 늘 수 있습니다. 보낼까요?`
        : tokens !== null
          ? `현재 컨텍스트는 ${tokens}입니다. 지금 보내면 대화를 다시 불러와 사용량이 더 늘 수 있습니다. 보낼까요?`
          : "지금 보내면 대화를 다시 불러와 사용량이 더 늘 수 있습니다. 보낼까요?";
    return {
      title: "세션 캐시가 만료되었습니다",
      message,
      cancelText: "취소하기",
      confirmText: "보내기",
    };
  }

  const message =
    tokens !== null && percent !== null
      ? `This session has ${tokens} of context (${percent}%). Sending now reloads this conversation and uses more quota. Send anyway?`
      : tokens !== null
        ? `This session has ${tokens} of context. Sending now reloads this conversation and uses more quota. Send anyway?`
        : "Sending now reloads this conversation and uses more quota. Send anyway?";
  return {
    title: "Session expired from cache",
    message,
    cancelText: "Cancel",
    confirmText: "Send",
  };
}

async function fetchThreadCache(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  timeoutMs: number,
): Promise<RubatoCacheSnapshot | null> {
  const key = threadCacheKey(environmentId, threadId);
  const existing = inFlightByThreadKey.get(key);
  if (existing) return existing;

  const promise = (async (): Promise<RubatoCacheSnapshot | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const prepared = await awaitPrepared(environmentId, timeoutMs, controller.signal);
      if (!prepared) return null;
      const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/session-state?threadId=${encodeURIComponent(threadId)}`;
      const response = await rubatoFetch(prepared, url, { method: "GET", signal: controller.signal });
      if (!response.ok) return null;
      const body = (await response.json().catch(() => null)) as { cache?: RubatoCacheSnapshot | null } | null;
      const cache = body?.cache && typeof body.cache === "object" ? body.cache : null;
      cacheByThreadKey.set(key, { cache, fetchedAt: Date.now() });
      return cache;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inFlightByThreadKey.delete(key);
    }
  })();

  inFlightByThreadKey.set(key, promise);
  return promise;
}

export function prefetchThreadCache(environmentId: EnvironmentId, threadId: ThreadId): void {
  void fetchThreadCache(environmentId, threadId, PREFETCH_TIMEOUT_MS);
}

export async function readMobileThreadCache(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Promise<RubatoCacheSnapshot | null> {
  return fetchThreadCache(environmentId, threadId, PREFETCH_TIMEOUT_MS);
}

export async function setMobileSessionCacheWarming(
  environmentId: EnvironmentId,
  sessionId: string,
  change: { readonly enabled?: boolean; readonly hours?: number },
): Promise<RubatoCacheSnapshot> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PREFETCH_TIMEOUT_MS);
  try {
    const prepared = await awaitPrepared(environmentId, PREFETCH_TIMEOUT_MS, controller.signal);
    if (!prepared) throw new Error("Mac unavailable");
    const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/cache-warming`;
    const response = await rubatoFetch(prepared, url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, ...change }),
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => null)) as
      | { cache?: RubatoCacheSnapshot; error?: { message?: string } }
      | null;
    if (!response.ok || !body?.cache) {
      throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
    }
    return body.cache;
  } finally {
    clearTimeout(timer);
  }
}

export async function setMobileSessionAutoCompact(
  environmentId: EnvironmentId,
  sessionId: string,
  enabled: boolean,
): Promise<{ readonly enabled: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PREFETCH_TIMEOUT_MS);
  try {
    const prepared = await awaitPrepared(environmentId, PREFETCH_TIMEOUT_MS, controller.signal);
    if (!prepared) throw new Error("Mac unavailable");
    const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/auto-compact`;
    const response = await rubatoFetch(prepared, url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, enabled }),
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => null)) as
      | { autoCompact?: { readonly enabled: boolean }; error?: { message?: string } }
      | null;
    if (!response.ok || !body?.autoCompact) {
      throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
    }
    return body.autoCompact;
  } finally {
    clearTimeout(timer);
  }
}

export function clearColdCacheGuardStateForTests(): void {
  cacheByThreadKey.clear();
  inFlightByThreadKey.clear();
  confirming = false;
}

export async function confirmColdCacheBeforeSend(
  input: ColdCacheBeforeSendInput,
  options?: { readonly now?: number },
): Promise<boolean> {
  const now = options?.now ?? Date.now();
  const key = threadCacheKey(input.environmentId, input.threadId);
  const cached = cacheByThreadKey.get(key);
  let cache: RubatoCacheSnapshot | null;
  if (cached && now - cached.fetchedAt <= FRESH_MS) {
    cache = cached.cache;
  } else {
    // A shared prefetch can have a longer lifetime than this send. Don't cancel it for other readers.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fetched = await Promise.race([
      fetchThreadCache(input.environmentId, input.threadId, SEND_FETCH_TIMEOUT_MS),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), SEND_FETCH_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    cache = fetched ?? cached?.cache ?? null;
  }

  if (!rubatoCacheIsCold(cache, options?.now ?? Date.now())) {
    return true;
  }
  if (confirming) return false;

  confirming = true;
  const prompt = formatColdCachePrompt(input.contextWindow, phoneLocale().startsWith("ko"));
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      confirming = false;
      if (confirmed) cacheByThreadKey.delete(key);
      resolve(confirmed);
    };
    Dialog.confirm({
      title: prompt.title,
      message: prompt.message,
      cancelText: prompt.cancelText,
      confirmText: prompt.confirmText,
      onCancel: () => finish(false),
      onConfirm: () => finish(true),
    });
  });
}

answerColdCacheBeforeSend(confirmColdCacheBeforeSend);
answerPrefetchColdCache(prefetchThreadCache);
