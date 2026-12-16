import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/i18n/I18nProvider", () => ({ useFormattingLocale: () => undefined }));
// The send button reads its labels through GT, which the app sets up at startup.
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useGT: () => {
    const gt = (text: string | TemplateStringsArray | Record<string, unknown>, ...args: unknown[]): unknown => {
      if (Array.isArray(text)) {
        return text.reduce((out, part, i) => {
          const arg = args[i];
          const val = arg && typeof arg === "object" ? Object.values(arg as Record<string, unknown>).join("") : String(arg ?? "");
          return out + part + (i < args.length ? val : "");
        }, "");
      }
      if (text && typeof text === "object") return gt;
      const values = (args[0] as Record<string, unknown> | undefined) ?? {};
      return String(text).replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
    };
    return gt;
  },
  useMessages: () => (text: string) => text,
  T: ({ children }: { children: ReactNode }) => children,
  Var: ({ children }: { children: ReactNode }) => children,
}));

// No keyboard on the server render: no modifier held.
vi.mock("../shortcutModifierState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../shortcutModifierState")>()),
  useShortcutModifierState: () => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }),
}));

import { RubatoPanelComposer } from "./RubatoPanelComposer";

const base = {
  onChange: () => undefined,
  onSend: () => undefined,
  placeholder: "Ask in this side chat…",
  ariaLabel: "Message to this side chat",
};

const disabledButton = (html: string, label: string) =>
  new RegExp(`<button[^>]*disabled=""[^>]*aria-label="${label}"`).test(html);

describe("RubatoPanelComposer", () => {
  it("wears the thread composer's surface and round send button", () => {
    const html = renderToStaticMarkup(<RubatoPanelComposer {...base} value="" hint="Same model as the thread" />);
    expect(html).toContain('data-slot="composer-shell"');
    expect(html).toContain('data-chat-composer-main-surface="true"');
    expect(html).toContain('aria-label="Message to this side chat"');
    expect(html).toContain("Same model as the thread");
    // Nothing written yet: the send button is there but cannot send.
    expect(disabledButton(html, "Submit message")).toBe(true);
    expect(html).not.toContain("Stop generation");
  });

  it("a written draft can be sent", () => {
    const html = renderToStaticMarkup(<RubatoPanelComposer {...base} value="why?" />);
    expect(html).toContain('aria-label="Submit message"');
    expect(disabledButton(html, "Submit message")).toBe(false);
  });

  it("keeps the agent controls and hint beside the primary action", () => {
    const html = renderToStaticMarkup(
      <RubatoPanelComposer {...base} value="next" hint="Parent note"
        controls={<button type="button">Change model</button>} />,
    );
    expect(html).toMatch(/Change model.*Parent note.*Submit message/);
  });

  it("while the conversation runs it offers Stop, and the steer arrow beside it once the draft can go", () => {
    const stop = () => undefined;
    const held = renderToStaticMarkup(
      <RubatoPanelComposer {...base} value="next" running onStop={stop} canSend={false} />,
    );
    expect(held).toContain('aria-label="Stop generation"');
    expect(held).not.toContain("Steer message");

    const told = renderToStaticMarkup(<RubatoPanelComposer {...base} value="next" running onStop={stop} />);
    expect(told).toContain('aria-label="Stop generation"');
    expect(told).toContain('aria-label="Steer message"');
  });

  it("shows what went wrong above the surface", () => {
    const html = renderToStaticMarkup(<RubatoPanelComposer {...base} value="" error="Session is gone" />);
    expect(html).toContain("Session is gone");
  });
});
