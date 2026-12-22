import { describe, expect, it } from "vite-plus/test";
import { columnStyle, cropDiameter, diagramSize, pictureGrid } from "./rubatoResponsive";
import {
  workspaceSelectionsIn, workspaceTabColumns, workspaceTabNavigationState,
} from "../features/layout/workspace/workspace-tab-navigation";

describe("tablet columns and sheets", () => {
  it.each([360, 390, 448, 540, 680, 820, 1194, 1366])("fits the measured %dpt pane", width => {
    const grid = pictureGrid(width, 4);
    expect(grid.columns * grid.size + (grid.columns - 1) * 4 + 32).toBeLessThanOrEqual(Math.min(width, 840));
    expect(grid.columns).toBe(width <= 540 ? 3 : width <= 680 ? 4 : 6);
    for (const ratio of [0.5, 1, 4]) {
      const size = diagramSize(width, 480, ratio);
      expect(size.width).toBeLessThanOrEqual(width - 24);
      expect(size.height).toBeLessThanOrEqual(456);
      expect(size.height / size.width).toBeCloseTo(ratio);
    }
  });
  it("reserves crop chrome above and below the centre", () => {
    const insets = { top: 24, bottom: 32, left: 0, right: 0 };
    expect(cropDiameter(390, 844, insets)).toBe(342);
    expect(cropDiameter(1194, 420, insets)).toBe(212);
    expect(cropDiameter(1024, 768, insets)).toBe(420);
  });
  it("keeps coding and dashboards wider than settings", () => {
    expect(columnStyle("summary").maxWidth).toBe(960);
    expect(columnStyle("coding").maxWidth).toBe(960);
    expect(columnStyle("settings").maxWidth).toBe(640);
  });
});

describe.each(["android", "ios"])("%s companion tab", platform => {
  it("restores only in split view, preserving environment, latest parameters and key", () => {
    const home = { name: "Home", key: "home" };
    const room = { name: "CompanionRoom", key: "room", params: { companionId: "segno", environmentId: "a" } };
    const loaded = { ...room, params: { ...room.params, environmentId: "b", threadId: "thread" } };
    const selected = workspaceSelectionsIn([home, loaded], workspaceSelectionsIn([home, room], {}));
    expect(workspaceSelectionsIn([home, loaded], selected)).toBe(selected);
    const check = { thread: () => true, issue: () => true, pullRequest: () => true };
    const away = workspaceTabNavigationState({ routes: [home, loaded] }, "threads", selected, { columns: true, check });
    const back = (split: boolean) => workspaceTabNavigationState(away, "companions", workspaceSelectionsIn(away.routes, selected),
      { columns: workspaceTabColumns(platform, "companions", split), check });
    expect(back(true).routes).toEqual([home, loaded]);
    expect(back(false).routes).toEqual([home]);
  });
});
