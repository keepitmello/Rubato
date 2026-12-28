import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  locale: "ko-KR",
  cacheResponse: null as Record<string, unknown> | null,
  fetchShouldFail: false,
  confirmCalls: [] as Array<{
    title: string;
    message?: string;
    cancelText?: string;
    confirmText: string;
    onCancel?: () => void;
    onConfirm: () => void;
  }>,
  nextChoice: "confirm" as "confirm" | "cancel",
}));

vi.mock("../companions/copy", () => ({
  phoneLocale: () => mocks.locale,
}));

vi.mock("../companions/rubatoHttp", () => ({
  awaitPrepared: vi.fn(async () => ({ httpBaseUrl: "http://127.0.0.1:3773" })),
  rubatoFetch: vi.fn(async () => {
    if (mocks.fetchShouldFail) throw new Error("network down");
    return {
      ok: true,
      json: async () => ({ cache: mocks.cacheResponse }),
    };
  }),
}));

vi.mock("../../components/ui/Dialog", () => ({
  confirm: vi.fn((request: (typeof mocks.confirmCalls)[number]) => {
    mocks.confirmCalls.push(request);
    if (mocks.nextChoice === "confirm") request.onConfirm();
    else request.onCancel?.();
  }),
}));

import {
  prefetchThreadCache, clearColdCacheGuardStateForTests,
  confirmColdCacheBeforeSend,
  formatColdCachePrompt,
  resolveSessionCacheVisibility,
} from "./coldCacheGuard";

const target = {
  threadKey: "mac:t1",
  environmentId: "mac" as EnvironmentId,
  threadId: "t1" as ThreadId,
};

beforeEach(() => {
  clearColdCacheGuardStateForTests();
  mocks.locale = "ko-KR";
  mocks.cacheResponse = null;
  mocks.fetchShouldFail = false;
  mocks.confirmCalls = [];
  mocks.nextChoice = "confirm";
});

describe("mobile coldCacheGuard", () => {
  it("lets sends through immediately when the cache is warm, unknown, or unreachable", async () => {
    const now = 1_700_000_000_000;
    mocks.cacheResponse = { state: "warm", expiresAt: now + 60_000 };
    await expect(
      confirmColdCacheBeforeSend({ ...target, contextWindow: null }, { now }),
    ).resolves.toBe(true);
    expect(mocks.confirmCalls).toHaveLength(0);

    clearColdCacheGuardStateForTests();
    mocks.cacheResponse = { state: "unknown" };
    await expect(
      confirmColdCacheBeforeSend({ ...target, contextWindow: null }, { now }),
    ).resolves.toBe(true);
    expect(mocks.confirmCalls).toHaveLength(0);

    clearColdCacheGuardStateForTests();
    mocks.fetchShouldFail = true;
    await expect(
      confirmColdCacheBeforeSend({ ...target, contextWindow: null }, { now }),
    ).resolves.toBe(true);
    expect(mocks.confirmCalls).toHaveLength(0);
  });

  it("shows a Korean warning with context size when cold and returns false on cancel", async () => {
    mocks.cacheResponse = { state: "cold" };
    mocks.nextChoice = "cancel";
    const usage = deriveLatestContextWindowSnapshot([], {
      usedTokens: 128_000,
      maxTokens: 200_000,
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never);

    await expect(
      confirmColdCacheBeforeSend({ ...target, contextWindow: usage }),
    ).resolves.toBe(false);
    expect(mocks.confirmCalls).toHaveLength(1);
    expect(mocks.confirmCalls[0]?.title).toMatch(/[가-힣]/);
    expect(mocks.confirmCalls[0]?.message).toContain("128k");
    expect(mocks.confirmCalls[0]?.message).toContain("64%");
    expect(mocks.confirmCalls[0]?.cancelText).toMatch(/[가-힣]/);
    expect(mocks.confirmCalls[0]?.confirmText).toMatch(/[가-힣]/);
  });

  it("catches expired warm caches and returns true when the user confirms", async () => {
    const now = 1_700_000_000_000;
    mocks.locale = "en-US";
    mocks.cacheResponse = { state: "warm", expiresAt: now - 1 };
    mocks.nextChoice = "confirm";

    await expect(
      confirmColdCacheBeforeSend({ ...target, contextWindow: null }, { now }),
    ).resolves.toBe(true);
    expect(mocks.confirmCalls).toHaveLength(1);
    expect(mocks.confirmCalls[0]?.title).toBeTruthy();
    expect(mocks.confirmCalls[0]?.title).not.toMatch(/[가-힣]/);
    expect(mocks.confirmCalls[0]?.message).toBeTruthy();
    expect(mocks.confirmCalls[0]?.message).not.toMatch(/prompt cache|\d+k|%/i);
  });

  it("formats context without percentage when maxTokens is absent", () => {
    const usage = deriveLatestContextWindowSnapshot([], {
      usedTokens: 42_000,
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never);
    const koPrompt = formatColdCachePrompt(usage, true);
    const enPrompt = formatColdCachePrompt(usage, false);
    expect(koPrompt.message).toContain("42k");
    expect(koPrompt.message).not.toContain("%");
    expect(enPrompt.message).toContain("42k");
    expect(enPrompt.message).not.toContain("%");
  });

  it("resolves mobile card controls accurately across all 4 thread/companion × native/AGY combinations", () => {
    // 1. Companion + AGY: only auto-compact
    expect(
      resolveSessionCacheVisibility(
        {
          state: "unknown",
          sessionId: "s1",
          companion: true,
          autoCompact: { enabled: true, supported: true },
          warming: { mode: "idle", supported: false, enabled: false, active: false },
        },
        { companionId: "segno" },
      ),
    ).toMatchObject({
      isCompanion: true,
      showCacheSection: false,
      showWarmingControls: false,
      showCompanionWarmingStatus: false,
      showAutoCompact: true,
    });

    // 2. Companion + native warmer model: read-only warming, editable auto-compact
    expect(
      resolveSessionCacheVisibility(
        {
          state: "warm",
          sessionId: "s2",
          companion: true,
          hitPercent: 94,
          expiresAt: Date.now() + 60_000,
          autoCompact: { enabled: false, supported: true },
          warming: { mode: "idle", enabled: true, indefinite: true, active: true },
        },
        { companionId: "segno" },
      ),
    ).toMatchObject({
      isCompanion: true,
      showCacheSection: true,
      showWarmingControls: false,
      showCompanionWarmingStatus: true,
      showAutoCompact: true,
    });
    expect(resolveSessionCacheVisibility({
      state: "unknown", sessionId: "legacy", companion: true,
      autoCompact: { enabled: false, supported: false },
    }).showAutoCompact).toBe(false);
    expect(resolveSessionCacheVisibility(
      { state: "unknown", sessionId: "new" }, { companionId: "roo" },
    ).showAutoCompact).toBe(true);

    // 3. Ordinary thread + AGY: no cache section, no warmer controls, auto-compact enabled
    expect(
      resolveSessionCacheVisibility({
        state: "unknown",
        sessionId: "s3",
        autoCompact: { enabled: false, supported: true },
        warming: { mode: "idle", supported: false, enabled: false, active: false },
      }),
    ).toMatchObject({
      isCompanion: false,
      showCacheSection: false,
      showWarmingControls: false,
      showCompanionWarmingStatus: false,
      showAutoCompact: true,
    });

    // 4. Ordinary thread + native warmer model: full cache, warmer controls, and auto-compact
    expect(
      resolveSessionCacheVisibility({
        state: "warm",
        sessionId: "s4",
        hitPercent: 92,
        expiresAt: Date.now() + 60_000,
        autoCompact: { enabled: true, supported: true },
        warming: { mode: "idle", enabled: true, active: true, until: Date.now() + 7_200_000 },
      }),
    ).toMatchObject({
      isCompanion: false,
      showCacheSection: true,
      showWarmingControls: true,
      showCompanionWarmingStatus: false,
      showAutoCompact: true,
    });
  });
});

it("bounds send even when a shared prefetch is still waiting for the Mac", async () => {
  const { rubatoFetch } = await import("../companions/rubatoHttp");
  vi.useFakeTimers();
  try {
    vi.mocked(rubatoFetch).mockImplementationOnce(() => new Promise(() => {}));
    prefetchThreadCache(target.environmentId, target.threadId);
    const settled = vi.fn();
    void confirmColdCacheBeforeSend({...target, contextWindow: null}).then(settled);
    await vi.advanceTimersByTimeAsync(1499);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(true);
  } finally { vi.useRealTimers(); }
});
