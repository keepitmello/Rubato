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
    await expect.element(screen.getByText("새로 가져올 항목이 없어요.")).toBeVisible();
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
  const action = (name: string) => screen.getByRole("button", { name, exact: true });
  await action("전체 선택").click();
  await expect.element(screen.getByText("2개 선택")).toBeVisible();
  await action("모두 해제").click();
  await screen.getByRole("textbox").fill("orchard");
  await action("검색 결과 선택").click();
  await screen.getByRole("tab", { name: /스킬/ }).click();
  await expect.element(screen.getByText("겹치는 항목")).toBeVisible();
  await screen.getByText("review").click();
  await screen.getByRole("tab", { name: /전역 설정/ }).click();
  await expect.element(action("전체 선택")).toBeDisabled();
  await action("선택한 항목 가져오기").click();
  expect(start).toHaveBeenCalledExactlyOnceWith(env, [project.id, "review"], "ko");
  await expect.element(screen.getByText(/스킬과 설정을 다듬고/)).toBeVisible();
  await expect.element(screen.getByText(/겹치는 지침을 정리/)).toBeVisible();
  await expect.element(action("선택한 항목 가져오기")).toBeDisabled();
  progress.mockRestore();
  start.mockRestore();
  scan.mockRestore();
});
