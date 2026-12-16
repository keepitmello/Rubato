// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { RubatoTimelineWorkerCard, isRubatoWorkerItem } from "./RubatoWorkerCard";

vi.mock("../../state/queries", () => ({ useTurnItemDetail: () => ({}) }));
vi.mock("../../state/rubatoBrowserMirror", () => ({ openBrowserMirrorOverlay: vi.fn(), postBrowserMirror: vi.fn() }));

it("shows Stop only for an addressable active Pi or AGY desktop worker", () => {
  const render = (toolName: string, status = "completed", output = "Progress: /tmp/test/progress.jsonl") => {
    const item = { type: "dynamic_tool" as const, toolName, status, output };
    expect(isRubatoWorkerItem(item)).toBe(true);
    return renderToStaticMarkup(<RubatoTimelineWorkerCard projectedItem={{ item } as never} environmentId={"env" as never} />);
  };
  for (const name of ["computer_use", "mcp_rubato-tools_computer_use", "rubato-tools.computer_use"]) {
    expect(render(name)).toContain(">Stop<");
    expect(render(name, "failed")).not.toContain(">Stop<");
    expect(render(name, "completed", "No worker")).not.toContain(">Stop<");
  }
  expect(render("browser_agent")).not.toContain(">Stop<");
});
