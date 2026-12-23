import type { EnvironmentId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/i18n/I18nProvider", () => ({ useFormattingLocale: () => undefined }));
import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { ContextWindowMeter } from "./RubatoContextWindowMeter";
import { warmingLeft } from "./RubatoCacheSection";

vi.mock("../ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverPopup: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: ({ closeDelay, render }: { closeDelay: number; render: ReactNode }) => (
    <div data-close-delay={closeDelay}>{render}</div>
  ),
}));

const HOUR = 60 * 60_000;
/** The warmer switch's state as the server render marks it. */
const switchOf = (markup: string) => markup.match(/<[^>]*data-(checked|unchecked)=""[^>]*role="switch"/)?.[1];

function meterWith(cache: Record<string, unknown>, usedTokens = 10_000) {
  const usage = deriveLatestContextWindowSnapshot([], {
    usedTokens,
    maxTokens: 200_000,
    updatedAt: "2026-09-27T03:00:00.000Z",
  } as never);
  if (!usage) throw new Error("The fixture did not produce a snapshot.");
  return renderToStaticMarkup(
    <ContextWindowMeter
      usage={usage}
      environmentId={"env" as EnvironmentId}
      rubatoCache={cache as never}
    />,
  );
}

describe("the context ring's prompt cache", () => {
  it("paints the ring red when the cache is cold", () => {
    const markup = meterWith({ state: "cold", hitPercent: 92, warming: { mode: "idle", enabled: true, active: false } });
    expect(markup).toContain('stroke="var(--color-error)"');
    expect(markup).toContain("Cold");
  });

  it("leaves a warm ring alone and lists hit rate, lifetime and the hours left to warm instead of the compaction note", () => {
    const from = Date.now() - HOUR;
    const markup = meterWith({
      state: "warm",
      sessionId: "s1",
      hitPercent: 92,
      expiresAt: Date.now() + 2 * HOUR + 5 * 60_000,
      warming: { mode: "idle", enabled: true, from, active: true, until: from + 4 * HOUR },
    });
    expect(markup).not.toContain("var(--color-error)");
    expect(markup).toContain("Hit rate");
    expect(markup).toContain("92%");
    expect(markup).toMatch(/Warm · 2h [45]m left/);
    expect(markup).toContain(">3h<");
    expect(markup).toContain("until ");
    expect(markup).not.toContain("after your last message");
    expect(markup).not.toContain(">Off<");
    expect(markup).not.toContain("compacts automatically");
    expect(markup).toContain('data-close-delay="150"');
  });

  it("switches this thread's warmer, with the hours and end time only while it is on", () => {
    const from = Date.now() - HOUR;
    const on = meterWith({ state: "warm", sessionId: "s1", expiresAt: Date.now() + HOUR, warming: { mode: "idle", enabled: true, from, active: true, until: from + 3 * HOUR } });
    expect(switchOf(on)).toBe("checked");
    expect(on).toContain(">2h<");
    expect(on).toContain("until ");
    const off = meterWith({ state: "warm", sessionId: "s1", expiresAt: Date.now() + HOUR, warming: { mode: "idle", enabled: false, from, active: false, until: from + 3 * HOUR } });
    expect(switchOf(off)).toBe("unchecked");
    expect(off).not.toContain(">2h<");
    expect(off).not.toContain("until ");
  });

  it("puts the prompt cache above the context window", () => {
    const markup = meterWith({ state: "warm", sessionId: "s1", expiresAt: Date.now() + HOUR, warming: { mode: "idle", enabled: true, active: true } });
    const cacheIdx = markup.indexOf("Keep warm");
    const windowIdx = markup.indexOf("Context Window");
    expect(cacheIdx).toBeGreaterThan(-1);
    expect(cacheIdx).toBeLessThan(windowIdx);
  });

  it("says when a window already ended, with nothing left to shorten", () => {
    const from = Date.now() - 3 * HOUR;
    const markup = meterWith({ state: "cold", sessionId: "s1", warming: { mode: "idle", enabled: true, from, active: false, until: from + 2 * HOUR } });
    expect(markup).toContain("ended ");
    expect(markup).toContain(">0h<");
    expect(markup).toMatch(/aria-label="One hour less"[^>]*disabled/);
  });

  it("does not count from an old message when agent turns kept the cache warm", () => {
    // The latest message was 9 hours ago; the warmer's window ended 7 hours ago, yet a wake
    // turn rewrote the cache a minute ago. The stepper starts from now, not from that message.
    const from = Date.now() - 9 * HOUR;
    const markup = meterWith({ state: "warm", sessionId: "s1", expiresAt: Date.now() + 58 * 60_000, warming: { mode: "idle", enabled: true, from, active: false, until: from + 2 * HOUR } });
    expect(markup).toContain("Warm · 5");
    expect(markup).toContain(">0h<");
    expect(markup).not.toMatch(/aria-label="One hour more"[^>]*disabled/);
  });

  it("tells a cold thread with the warmer on that the next message warms it", () => {
    const from = Date.now() - 3 * HOUR;
    const markup = meterWith({ state: "cold", sessionId: "s1", warming: { mode: "idle", enabled: true, from, active: false, until: Date.now() + HOUR } });
    expect(markup).toContain("Warms again after your next message.");
  });

  it("keeps a nearly full context out of red while the cache is warm", () => {
    const markup = meterWith({ state: "warm", expiresAt: Date.now() + 2 * HOUR, warming: { mode: "idle", enabled: true, active: true } }, 195_000);
    expect(markup).not.toContain("var(--color-error)");
  });

  it("locks the switch and hides the hours when warming is off in settings", () => {
    const markup = meterWith({ state: "warm", sessionId: "s1", expiresAt: Date.now() + HOUR, warming: { mode: "off", enabled: true, active: false } });
    expect(markup).toContain("Off in settings");
    expect(switchOf(markup)).toBe("unchecked");
    expect(markup).not.toContain(">1h<");
  });

  it("shows only the auto-compact switch on an AGY companion session", () => {
    const markup = meterWith({
      state: "unknown",
      sessionId: "s-agy-comp",
      companion: true,
      autoCompact: { enabled: true, supported: true },
      warming: { mode: "idle", supported: false, enabled: false, active: false },
    });
    expect(markup).toContain("Context Window");
    expect(markup).not.toContain("Session cache");
    expect(markup).not.toContain("Keep warm");
    expect(markup).toContain('aria-label="Automatically wrap up and compact this thread"');
    expect(switchOf(markup)).toBe("checked");
    expect(markup.match(/role="switch"/g)).toHaveLength(1);
  });

  it("shows auto-compact but keeps native companion warming read-only", () => {
    const markup = meterWith({
      state: "warm",
      sessionId: "s-native-comp",
      companion: true,
      hitPercent: 95,
      expiresAt: Date.now() + HOUR,
      autoCompact: { enabled: false, supported: true },
      warming: { mode: "idle", enabled: true, indefinite: true, active: true },
    });
    expect(markup).toContain("95%");
    expect(markup).toContain("Always on");
    expect(markup).not.toContain(">0h<");
    expect(markup).toContain('aria-label="Automatically wrap up and compact this thread"');
    expect(switchOf(markup)).toBe("unchecked");
    expect(markup.match(/role="switch"/g)).toHaveLength(1);
  });

  it("honors an older engine's unsupported auto-compact response", () => {
    const markup = meterWith({
      state: "unknown", sessionId: "legacy", companion: true,
      autoCompact: { enabled: false, supported: false },
      warming: { mode: "idle", supported: false, enabled: false, active: false },
    });
    expect(markup).not.toContain("Auto-summarize");
    expect(markup).not.toContain('role="switch"');
  });

  it("hides prompt cache/warmer but keeps auto-compact with new-window copy on an AGY ordinary thread", () => {
    const markup = meterWith({
      state: "unknown",
      sessionId: "s-agy-thread",
      autoCompact: { enabled: true, supported: true },
      warming: { mode: "idle", supported: false, enabled: false, active: false },
    });
    expect(markup).not.toContain("Session cache");
    expect(markup).not.toContain("Keep warm");
    expect(markup).toContain('aria-label="Automatically wrap up and compact this thread"');
    expect(switchOf(markup)).toBe("checked");
    const off = meterWith({
      state: "unknown",
      sessionId: "s-agy-thread",
      autoCompact: { enabled: false, supported: true },
      warming: { mode: "idle", supported: false, enabled: false, active: false },
    });
    expect(switchOf(off)).toBe("unchecked");
    expect(off).toContain('aria-label="Automatically wrap up and compact this thread"');
  });
});

describe("the hours left to warm", () => {
  const now = 1_790_000_000_000;
  it("rounds to whole hours from one hour up and shows minutes under it", () => {
    expect(warmingLeft(now + 3 * HOUR - 60_000, now)).toEqual({ label: "3h", base: 3 });
    expect(warmingLeft(now + HOUR + 20 * 60_000, now)).toEqual({ label: "1h", base: 1 });
    expect(warmingLeft(now + 45 * 60_000, now)).toEqual({ label: "45m", base: 1 });
  });
  it("is nothing once the window ended or before there is one", () => {
    expect(warmingLeft(now - 1, now)).toEqual({ label: "0h", base: 0 });
    expect(warmingLeft(undefined, now)).toEqual({ label: "0h", base: 0 });
  });
});
