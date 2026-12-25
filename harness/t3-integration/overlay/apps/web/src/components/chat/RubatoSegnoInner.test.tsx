// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { RubatoSegnoSpanPieces } from "./RubatoSegnoInner";

vi.mock("../../state/rubatoCompanion", () => ({ rubatoCompanion: {} }));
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
