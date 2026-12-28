// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { RubatoTimelineWorkerCard, isRubatoWorkerItem } from "./RubatoWorkerCard";

const language = vi.hoisted(() => ({ current: "en" }));
vi.mock("../../rubatoI18n", () => ({ uiLanguage: () => language.current, subscribeUiLanguage: () => () => {} }));
vi.mock("../../state/queries", () => ({ useTurnItemDetail: () => ({}) }));
vi.mock("../../state/rubatoBrowserMirror", () => ({ openBrowserMirrorOverlay: vi.fn(), postBrowserMirror: vi.fn() }));

it("shows Stop only for an addressable active Pi or AGY desktop worker", () => {
  const render = (toolName: string, status: "completed" | "failed" | "running" = "completed", output = "Progress: /tmp/test/progress.jsonl") => {
    const item = { type: "dynamic_tool" as const, toolName, status, output };
    expect(isRubatoWorkerItem(item)).toBe(status === "completed");
    return renderToStaticMarkup(<RubatoTimelineWorkerCard projectedItem={{ item } as never} environmentId={"env" as never} />);
  };
  for (const name of ["computer_use", "mcp_rubato-tools_computer_use", "rubato-tools.computer_use"]) {
    expect(render(name)).toContain('data-worker-action="stop"');
    expect(render(name, "failed")).not.toContain('data-worker-action="stop"');
    expect(isRubatoWorkerItem({ type: "dynamic_tool", toolName: name, status: "running" })).toBe(false);
    expect(render(name, "completed", "No worker")).not.toContain('data-worker-action="stop"');
  }
  expect(render("browser_agent")).not.toContain('data-worker-action="stop"');
  language.current = "ko";
  const koHtml = render("computer_use");
  expect(koHtml).toContain('data-worker-action="stop"');
  expect(koHtml).toMatch(/[가-힣]/);
  language.current = "en";
});
