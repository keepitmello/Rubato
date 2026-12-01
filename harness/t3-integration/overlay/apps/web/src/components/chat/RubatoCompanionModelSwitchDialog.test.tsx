import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  confirmCompanionModelSwitch,
  RubatoCompanionModelSwitchHost,
  settleCompanionModelSwitch,
} from "./RubatoCompanionModelSwitchDialog";

vi.mock("../ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-companion-model-switch-dialog="open">{children}</div> : null,
  AlertDialogPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogClose: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
}));

afterEach(() => {
  settleCompanionModelSwitch("cancel");
});

describe("RubatoCompanionModelSwitchDialog", () => {
  it("opens with fresh-context and continue options plus the cache-miss warning", async () => {
    const pending = confirmCompanionModelSwitch();
    const markup = renderToStaticMarkup(<RubatoCompanionModelSwitchHost />);
    expect(markup).toContain('data-companion-model-switch-dialog="open"');
    expect(markup).toContain("Open in fresh context");
    expect(markup).toContain("Continue conversation");
    expect(markup).toContain("prompt cache");

    settleCompanionModelSwitch("fresh");
    await expect(pending).resolves.toBe("fresh");
  });

  it("resolves continue and cancel choices cleanly", async () => {
    const p1 = confirmCompanionModelSwitch();
    settleCompanionModelSwitch("continue");
    await expect(p1).resolves.toBe("continue");

    const p2 = confirmCompanionModelSwitch();
    settleCompanionModelSwitch("cancel");
    await expect(p2).resolves.toBe("cancel");
  });
});
