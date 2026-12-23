import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { rubatoOnboarding, type ImportItem } from "../../state/rubatoOnboarding";
import { RubatoImportPicker } from "./RubatoImportPicker";

const env = EnvironmentId.make("local");
const picker = <RubatoImportPicker environmentId={env} language="ko" />;
const project: ImportItem = {
  kind: "project",
  id: "new",
  name: "orchard",
  sources: ["Codex", "Claude Code"],
  summary: "/work/orchard",
};
const items: ImportItem[] = [
  project,
  { ...project, id: "old", name: "studio", registered: true },
  { ...project, id: "other", name: "notes", summary: "/work/notes" },
  {
    kind: "skill",
    id: "review",
    name: "review",
    summary: "문서 확인",
    sources: ["Antigravity"],
    conflict: true,
  },
  {
    kind: "mcp",
    id: "db",
    name: "db",
    summary: "MCP · HTTP",
    sources: ["Claude Code"],
    unavailable: "unsupported-mcp",
  },
];

it("explains an empty or registered-only inventory in the explicit manual view", async () => {
  const scan = vi.spyOn(rubatoOnboarding, "scan");
  for (const list of [[], items.filter((item) => item.registered || item.unavailable)]) {
    scan.mockResolvedValue({ items: list, job: null });
    await using screen = await render(picker);
    await vi.waitFor(() => expect(screen.container.querySelector('[data-import-state="empty"]')).not.toBeNull());
    expect(screen.container.querySelector("input")).toBeNull();
  }
  expect(scan).toHaveBeenCalledTimes(2);
  scan.mockRestore();
});

it("filters the current tab, preserves cross-tab choices, sends selected IDs once and shows the changes", async () => {
  const scan = vi.spyOn(rubatoOnboarding, "scan").mockResolvedValue({ items, job: null });
  const start = vi.spyOn(rubatoOnboarding, "startImport").mockResolvedValue({
    job: { running: true, phase: "optimizing", completed: 1, total: 2 },
  });
  const progress = vi.spyOn(rubatoOnboarding, "importProgress").mockResolvedValue({
    job: {
      running: false,
      imported: 2,
      skipped: 0,
      failed: 0,
      results: [
        { id: project.id, name: project.name, status: "imported" },
        { id: "review", name: "review", status: "imported", summary: "겹치는 지침을 정리했어요." },
      ],
    },
  });
  await using screen = await render(picker);
  const byAction = (name: string) => screen.container.querySelector<HTMLButtonElement>(`[data-import-action="${name}"]`)!;
  await vi.waitFor(() => expect(byAction("toggle-visible")).not.toBeNull());
  byAction("toggle-visible").click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-import-selected-count]")?.getAttribute("data-import-selected-count")).toBe("2"),
  );
  byAction("clear-all").click();
  await screen.getByRole("textbox").fill("orchard");
  byAction("toggle-visible").click();
  const tabs = screen.getByRole("tab").elements();
  (tabs[1] as HTMLElement).click();
  await vi.waitFor(() => expect(screen.container.querySelector("[data-import-conflict]")).not.toBeNull());
  await screen.getByText("review").click();
  (tabs[2] as HTMLElement).click();
  await vi.waitFor(() => expect(byAction("toggle-visible").disabled).toBe(true));
  byAction("submit").click();
  expect(start).toHaveBeenCalledExactlyOnceWith(env, [project.id, "review"], "ko");
  await vi.waitFor(() => expect(screen.container.querySelector('[data-import-phase="optimizing"]')).not.toBeNull());
  await expect.element(screen.getByText(/겹치는 지침을 정리/)).toBeVisible();
  await vi.waitFor(() => expect(byAction("submit").disabled).toBe(true));
  progress.mockRestore();
  start.mockRestore();
  scan.mockRestore();
});
