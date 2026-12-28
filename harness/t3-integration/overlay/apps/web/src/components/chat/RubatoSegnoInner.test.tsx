// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts";
import { rubatoCompanion, type SegnoSpanSummary } from "../../state/rubatoCompanion";
import { RubatoSegnoSpanLine, RubatoSegnoSpanPieces } from "./RubatoSegnoInner";

vi.mock("../../state/rubatoCompanion", () => ({ rubatoCompanion: { innerItems: vi.fn() } }));
vi.mock("./TimelineToolActivityIcon", () => ({ ToolActivityIconView: () => null }));

it("opens the raw input independently of the untouched terminal output", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const input = '{ "command": "pwd", "toolSummary": "internal" }';
  const output = "  /tmp\n";
  act(() => root.render(<RubatoSegnoSpanPieces locale="en" items={[
    { kind: "tool", id: "t", name: "bash", summary: "pwd", input, output, at: 1, done: 2 },
  ]} />));
  act(() => host.querySelector("button")!.click());
  expect(host.querySelector("pre")?.textContent).toBe("Command  pwd");
  expect(host.querySelector("pre[data-output]")?.textContent).toBe(output);
  const toggle = host.querySelector<HTMLButtonElement>("[data-rubato-segno-more]")!;
  expect(toggle.textContent).toBe("Raw JSON");
  act(() => toggle.click());
  expect(host.textContent).toContain(input);
  act(() => toggle.click());
  expect(host.textContent).not.toContain(input);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("opens background work and live activity without interleaving normal chat with counters", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const normal = { thinking: 9, text: 1, tools: 13, wakes: 0, messages: 0, from: 0, to: 392 * 60_000 };
  const render = (summary: SegnoSpanSummary | null, placement: "attached" | "quiet" | "live") => {
    const place = { index: 1, after: 0, until: placement === "live" ? null : normal.to, placement };
    act(() => root.render(<RubatoSegnoSpanLine place={place} summary={summary} locale="en"
      environmentId={"mac" as EnvironmentId} companionId="room" />));
  };
  try {
    render(normal, "attached");
    expect(host.childElementCount).toBe(0);
    render(normal, "quiet");
    expect(host.childElementCount).toBe(0);
    render(null, "live");
    expect(host.textContent).toBe("View activity");
    render(normal, "live");
    expect(host.textContent).toBe("View activity");
    render({ ...normal, messages: 1, to: 999 }, "quiet");
    expect(host.textContent).toBe("View activity");
    render({ ...normal, messages: 1, from: null }, "quiet");
    expect(host.textContent).toBe("View activity");
    render({ ...normal, wakes: 1 }, "attached");
    expect(Array.from(host.querySelectorAll("[data-part]"), (part) => part.textContent)).toEqual(["View activity", "6h 32m"]);
    vi.mocked(rubatoCompanion.innerItems).mockResolvedValue({ items: [
      { kind: "wake", what: "schedule", at: 1, text: "Reminder" },
      { kind: "thinking", text: "Check files", at: 2 },
      { kind: "tool", id: "t", name: "bash", summary: "pwd", input: "", at: 3, done: 4 },
    ] });
    await act(async () => host.querySelector("button")!.click());
    expect(rubatoCompanion.innerItems).toHaveBeenCalledWith("mac", "room", 0, normal.to, expect.any(AbortSignal), undefined);
    expect(Array.from(host.querySelectorAll("[data-rubato-segno-piece]"), (part) => part.getAttribute("data-rubato-segno-piece")))
      .toEqual(["wake", "thinking", "tool"]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
