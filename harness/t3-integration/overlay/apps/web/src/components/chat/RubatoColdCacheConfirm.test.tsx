import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  confirmRubatoColdCacheSend,
  formatColdCacheDescription,
  RubatoColdCacheConfirmHost,
  settleRubatoColdCacheConfirm,
} from "./RubatoColdCacheConfirm";

vi.mock("../ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-cold-cache-dialog="open">{children}</div> : null,
  AlertDialogPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogClose: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
}));

afterEach(() => {
  settleRubatoColdCacheConfirm(false);
});

const coldCache = {
  state: "cold" as const,
  warming: { mode: "off" as const, enabled: false, active: false },
};

describe("RubatoColdCacheConfirm", () => {
  it("resolves true immediately when cache is warm, unknown, or absent", async () => {
    const now = 1_700_000_000_000;
    await expect(
      confirmRubatoColdCacheSend({
        threadKey: "t1",
        cache: { state: "warm", expiresAt: now + 60_000, warming: { mode: "off", enabled: false, active: false } },
        contextWindow: null,
        now,
      }),
    ).resolves.toBe(true);
    await expect(
      confirmRubatoColdCacheSend({
        threadKey: "t1",
        cache: { state: "unknown", warming: { mode: "off", enabled: false, active: false } },
        contextWindow: null,
        now,
      }),
    ).resolves.toBe(true);
    await expect(
      confirmRubatoColdCacheSend({ threadKey: "t1", cache: null, contextWindow: null, now }),
    ).resolves.toBe(true);
  });

  it("opens the confirmation dialog with context tokens and percentage when cache is cold", async () => {
    const usage = deriveLatestContextWindowSnapshot([], {
      usedTokens: 128_000,
      maxTokens: 200_000,
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never);
    const pending = confirmRubatoColdCacheSend({
      threadKey: "env:thread-1",
      cache: coldCache,
      contextWindow: usage,
    });

    const markup = renderToStaticMarkup(<RubatoColdCacheConfirmHost threadKey="env:thread-1" />);
    expect(markup).toContain('data-cold-cache-dialog="open"');
    expect(markup).toContain("Prompt cache is cold");
    expect(markup).toContain("This session has 128k of context (64%) and its prompt cache is cold. Send anyway?");
    expect(markup).toContain("Cancel");
    expect(markup).toContain("Send");

    // A second send while the dialog is open does not stack another prompt.
    await expect(
      confirmRubatoColdCacheSend({ threadKey: "env:thread-1", cache: coldCache, contextWindow: usage }),
    ).resolves.toBe(false);

    settleRubatoColdCacheConfirm(true);
    await expect(pending).resolves.toBe(true);
  });

  it("also catches warm snapshots whose expiresAt has passed and resolves false on cancel", async () => {
    const now = 1_700_000_000_000;
    const pending = confirmRubatoColdCacheSend({
      threadKey: "env:thread-2",
      cache: { state: "warm", expiresAt: now - 1, warming: { mode: "off", enabled: false, active: false } },
      contextWindow: null,
      now,
    });
    const markup = renderToStaticMarkup(<RubatoColdCacheConfirmHost threadKey="env:thread-2" />);
    expect(markup).toContain("This session&#x27;s prompt cache is cold. Send anyway?");

    settleRubatoColdCacheConfirm(false);
    await expect(pending).resolves.toBe(false);
  });

  it("formats context without percentage when maxTokens is absent", () => {
    const usage = deriveLatestContextWindowSnapshot([], {
      usedTokens: 42_000,
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never);
    expect(formatColdCacheDescription(usage)).toBe(
      "This session has 42k of context and its prompt cache is cold. Send anyway?",
    );
  });
});
