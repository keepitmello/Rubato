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
  clearColdCacheGuardStateForTests,
  confirmColdCacheBeforeSend,
  formatColdCachePrompt,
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
    expect(mocks.confirmCalls[0]?.title).toBe("캐시가 식어 있습니다");
    expect(mocks.confirmCalls[0]?.message).toBe(
      "컨텍스트가 128k(64%)인데 캐시가 식어 있습니다. 보낼까요?",
    );
    expect(mocks.confirmCalls[0]?.cancelText).toBe("취소");
    expect(mocks.confirmCalls[0]?.confirmText).toBe("보내기");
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
    expect(mocks.confirmCalls[0]?.title).toBe("Prompt cache is cold");
    expect(mocks.confirmCalls[0]?.message).toBe(
      "This session's prompt cache is cold. Send anyway?",
    );
  });

  it("formats context without percentage when maxTokens is absent", () => {
    const usage = deriveLatestContextWindowSnapshot([], {
      usedTokens: 42_000,
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never);
    expect(formatColdCachePrompt(usage, true).message).toBe(
      "컨텍스트가 42k인데 캐시가 식어 있습니다. 보낼까요?",
    );
    expect(formatColdCachePrompt(usage, false).message).toBe(
      "This session has 42k of context and its prompt cache is cold. Send anyway?",
    );
  });
});
