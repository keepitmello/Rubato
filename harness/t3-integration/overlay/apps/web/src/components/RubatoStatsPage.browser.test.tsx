import "~/index.css";
import "~/rubatoPolish.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { rubatoStats, type StatsPeriod, type StatsReady } from "../state/rubatoStats";
import { RubatoStatsPanel } from "./RubatoStatsPage";

const connection = vi.hoisted(() => ({ ready: true, localDisabled: false }));
vi.mock("./settings/RubatoMemorySettings", () => ({ useReadyEnvironmentId: () => (connection.ready ? "local" : null) }));
vi.mock("../localEnvironment", () => ({ isLocalEnvironmentDisabled: () => connection.localDisabled }));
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

it("moves the attendance highlight with the selected history period", async () => {
  using summary = vi.spyOn(rubatoStats, "summary").mockImplementation(async (_env, offsets) => {
    const previous = offsets?.monthOffset === 1;
    const startDay = previous ? "2026-10-30" : "2026-11-29";
    const endDay = previous ? "2026-11-28" : "2026-12-28";
    const daily = Array.from({ length: 30 }, (_, i) => [
      new Date(Date.parse(startDay) + i * 86_400_000).toISOString().slice(0, 10), 1,
    ] as const);
    return {
      ...stats, firstDay: "2026-11-02",
      periods: { ...stats.periods, month: { ...period, days: 30, startDay, endDay, daily } },
    };
  });
  await using screen = await render(<RubatoStatsPanel />);
  await screen.getByText("30d", { exact: true }).click();
  const cells = () => [...screen.container.querySelectorAll<HTMLElement>(".grid-flow-col > i")];
  // Nov 2 is a Monday, so cells 26 and 27 are Nov 28 and Nov 29.
  const boundary = () => [cells()[26]?.style.opacity, cells()[27]?.style.opacity];
  await expect.poll(boundary).toEqual(["0.22", "1"]);
  await screen.getByRole("button", { name: "Previous period" }).click();
  await expect.poll(() => summary.mock.lastCall?.[1]?.monthOffset).toBe(1);
  await expect.poll(boundary).toEqual(["1", "0.22"]);
  await screen.getByRole("button", { name: "Next period" }).click();
  await expect.poll(boundary).toEqual(["0.22", "1"]);
});

it("lets the user retry the same history period after its summary fails", async () => {
  const month = (startDay: string, endDay: string) => ({
    ...stats, firstDay: "2026-10-01",
    periods: { ...stats.periods, month: { ...period, days: 30, startDay, endDay } },
  });
  let previousRequests = 0;
  using summary = vi.spyOn(rubatoStats, "summary").mockImplementation(async (_env, offsets) => {
    if (!offsets?.monthOffset) return month("2026-11-29", "2026-12-28");
    if (++previousRequests === 1) throw new Error("Statistics service unavailable");
    return month("2026-10-30", "2026-11-28");
  });
  await using screen = await render(<RubatoStatsPanel />);
  await screen.getByText("30d", { exact: true }).click();
  const stepper = () => screen.container.querySelector("[data-rubato-period-stepper]")?.textContent;
  await expect.poll(stepper).toContain("Nov 29");
  await screen.getByRole("button", { name: "Previous period" }).click();
  await expect.poll(() => screen.container.querySelector('[role="alert"]')?.textContent ?? "").toContain("Statistics service unavailable");
  await screen.getByText("Retry", { exact: true }).click();
  await expect.poll(stepper).toContain("Oct 30");
  expect(summary.mock.calls.map(([, offsets]) => offsets?.monthOffset).filter(Boolean)).toEqual([1, 1]);
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});

it("distinguishes remote-only mode and connection startup from a real scan", async () => {
  using summary = vi.spyOn(rubatoStats, "summary")
    .mockResolvedValueOnce({ status: "scanning", progress: { done: 1, total: 2 } })
    .mockResolvedValue({ ...stats, firstDay: null });
  connection.ready = false;
  connection.localDisabled = true;
  try {
    await using screen = await render(<RubatoStatsPanel />);
    expect(screen.container.textContent).toContain("enable the local environment");
    expect(screen.container.textContent).not.toContain("Reading your session logs");
    expect(summary).not.toHaveBeenCalled();

    connection.localDisabled = false;
    await screen.rerender(<RubatoStatsPanel />);
    expect(screen.container.textContent).toContain("Connecting to environment…");
    expect(screen.container.textContent).not.toContain("enable the local environment");
    expect(summary).not.toHaveBeenCalled();

    connection.ready = true;
    await screen.rerender(<RubatoStatsPanel />);
    await expect.poll(() => screen.container.textContent).toContain("1 of 2 files");
    await expect.element(screen.getByText("Nothing to count yet")).toBeInTheDocument();
    expect(summary.mock.calls.map(([environment]) => environment)).toEqual(["local", "local"]);
  } finally {
    connection.localDisabled = false;
    connection.ready = true;
  }
});
