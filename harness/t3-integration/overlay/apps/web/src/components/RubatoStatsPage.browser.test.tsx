import "~/index.css";
import "~/rubatoPolish.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import type { StatsPeriod, StatsReady } from "../state/rubatoStats";
import { RubatoStatsPanel } from "./RubatoStatsPage";

vi.mock("./settings/RubatoMemorySettings", () => ({ useReadyEnvironmentId: () => "local" }));
vi.mock("../state/rubatoStats", () => ({ rubatoStats: { summary: async () => stats } }));

const path = `/workspace/${"long-project-path".repeat(45)}`;
const project = { name: "Project fixture", path, sessions: 2, turns: 20, tokens: 100, topModel: "project-model" };
const period: StatsPeriod = {
  days: 1, sessions: 2, turns: 20, calls: 3,
  tokens: { input: 10, cacheRead: 0, cacheWrite: 0, output: 90 },
  daily: [["2026-12-28", 20]], heat: Array.from({ length: 7 }, () => Array<number>(24).fill(0)),
  hourly: Array<number>(24).fill(0), nightShare: 0, busiest: null, bestStreak: 1, levels: {},
  models: [], speed: [], projects: [project],
  delegation: { agents: 2, teams: 1, models: [{ model: "preset:Delegation fixture", count: 2 }] },
  work: { seconds: 0, agentSeconds: 0, activeDays: 0, averageSeconds: 0, longestDay: null, daily: [] },
  run: null, longestSession: null, episodes: [],
};
const stats: StatsReady = {
  status: "ready", refreshing: false, generatedAt: "2026-12-28", today: "2026-12-28",
  firstDay: "2026-12-28", activeDays: 1, currentStreak: 1, bestStreak: 1,
  attendance: { "2026-12-28": 20 }, periods: { week: period, month: period, all: period },
};

it("keeps both bar tracks usable before and after the Stats container splits", async () => {
  await page.viewport(1280, 800);
  await using screen = await render(<div style={{ width: 716 }}><RubatoStatsPanel /></div>);
  await expect.element(screen.getByText(project.name, { exact: true })).toBeInTheDocument();
  const projectRow = screen.getByText(project.name, { exact: true }).element().parentElement!;
  const delegationRow = screen.getByText("Delegation fixture", { exact: true }).element().parentElement!.parentElement!;
  const columns = projectRow.parentElement!.parentElement!;
  const host = screen.container.firstElementChild as HTMLElement;
  const tracks = () => getComputedStyle(columns).gridTemplateColumns.split(" ");

  // The viewport never changes; only the Stats width available beside the sidebar does.
  for (const [width, columns] of [[360, 1], [716, 1], [963, 1], [964, 2]] as const) {
    host.style.width = `${width}px`;
    expect(tracks()).toHaveLength(columns);
    for (const row of [projectRow, delegationRow]) {
      expect(row.children[1]!.getBoundingClientRect().width).toBeGreaterThanOrEqual(48);
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    }
  }
});

it("contains a long project readout at the right and bottom edges", async () => {
  await page.viewport(1024, 600);
  await using screen = await render(<RubatoStatsPanel />);
  const label = screen.getByText(project.name, { exact: true });
  await expect.element(label).toBeInTheDocument();
  label.element().dispatchEvent(new MouseEvent("mousemove", {
    bubbles: true, clientX: window.innerWidth - 4, clientY: window.innerHeight - 2,
  }));

  const tooltip = screen.getByRole("tooltip");
  await expect.element(tooltip).toHaveTextContent(`${path} · 2 sessions · 100 tokens`);
  const bounds = tooltip.element().getBoundingClientRect();
  expect(bounds.left).toBeGreaterThanOrEqual(8);
  expect(bounds.right).toBeLessThanOrEqual(window.innerWidth - 8);
  expect(bounds.top).toBeGreaterThanOrEqual(8);
  expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight - 8);
  expect(tooltip.element().scrollWidth).toBeLessThanOrEqual(tooltip.element().clientWidth);
});
