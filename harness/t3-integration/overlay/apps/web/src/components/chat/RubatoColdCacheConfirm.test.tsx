// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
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
    expect(markup).toContain("128k");
    expect(markup).toContain("64%");
    expect(markup).toContain('data-cold-cache-action="send"');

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
    expect(markup).toContain('data-cold-cache-dialog="open"');
    expect(formatColdCacheDescription(null)).not.toContain("%");

    settleRubatoColdCacheConfirm(false);
    await expect(pending).resolves.toBe(false);
  });

  it("formats context without percentage when maxTokens is absent", () => {
    const usage = deriveLatestContextWindowSnapshot([], {
      usedTokens: 42_000,
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never);
    const text = formatColdCacheDescription(usage);
    expect(text).toContain("42k");
    expect(text).not.toContain("%");
  });
});

it.each(["main", "side"])("a cold send from %s stays open with both chats mounted", async (owner) => {
  const pane = document.createElement("div");
  const root = createRoot(pane);
  const render = (main: string, side: string) => act(async () => {
    root.render(<><RubatoColdCacheConfirmHost threadKey={main} /><RubatoColdCacheConfirmHost threadKey={side} /></>);
  });
  const request = () => confirmRubatoColdCacheSend({ threadKey: owner, cache: coldCache, contextWindow: null });
  try {
    await render("main", "side");
    let decision!: Promise<boolean>;
    await act(async () => { decision = request(); });
    expect(pane.querySelectorAll("[data-cold-cache-dialog]")).toHaveLength(1);
    await act(async () => { pane.querySelector<HTMLButtonElement>('[data-cold-cache-action="send"]')!.click(); });
    await expect(decision).resolves.toBe(true);

    await act(async () => { decision = request(); });
    await render(owner === "main" ? "next" : "main", owner === "side" ? "next" : "side");
    await expect(decision).resolves.toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});
