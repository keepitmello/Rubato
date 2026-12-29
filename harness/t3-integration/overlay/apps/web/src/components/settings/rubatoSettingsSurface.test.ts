import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  RUBATO_HIDDEN_SETTINGS,
  RUBATO_PROJECT_LIST_ANCHOR,
  rubatoOpensProjectList,
  rubatoSettingsSearchItems,
} from "./rubatoSettingsSurface";
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  searchSettings,
  SETTINGS_SEARCH_ITEMS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";

const ITEMS: readonly SettingsSearchItem[] = SETTINGS_SEARCH_ITEMS;
const byId = (items: readonly SettingsSearchItem[], id: string) =>
  items.find((item) => item.id === id);
const navPaths = SETTINGS_NAV_GROUPS.flatMap((group) => group.paths);
const groupOf = (path: SettingsPath) =>
  SETTINGS_NAV_GROUPS.find((group) => group.paths.includes(path))?.paths;

describe("Rubato on T3's settings", () => {
  it("uses menu names for breadcrumbs and still finds the old section names", () => {
    for (const [to, alias] of [
      ["/settings/appearance", "Appearance"], ["/settings/threads", "Threads"],
      ["/settings/connections", "Environments"], ["/settings/source-control", "Source control & issues"],
      ["/settings/maintenance", "Maintenance"], ["/settings/notifications", "Notifications & Confirmations"],
    ] as const) {
      expect(mSource(SETTINGS_SECTION_LABELS[to])).toBe(mSource(SETTINGS_NAV_LABELS[to]));
      const item = { id: "example", title: "Example", to };
      expect(searchSettings(alias, [item])).toEqual([item]);
    }
  });

  it("hides rows T3 still has", () => {
    const rows = [...RUBATO_HIDDEN_SETTINGS].filter((id) => id !== "source-control-text-generation");
    expect(rows.filter((id) => byId(ITEMS, id) === undefined)).toEqual([]);
  });

  it("leaves hidden rows out of search", () => {
    const results = rubatoSettingsSearchItems(ITEMS);
    expect(results.filter((item) => RUBATO_HIDDEN_SETTINGS.has(item.id)).map((item) => item.id)).toEqual([
      "project-order",
    ]);
    expect(byId(results, "agent-browser-access")).toBeUndefined();
    expect(byId(results, "rubato-browser-agent")).toBeDefined();
    expect(byId(ITEMS, "scheduled-tasks")).toBeDefined();
    expect(byId(results, "scheduled-tasks")).toBeUndefined();
    expect(byId(results, "rubato-scheduled-tasks")).toBeDefined();
    expect(RUBATO_HIDDEN_SETTINGS.has("keep-running-in-tray")).toBe(true);
    expect(byId(ITEMS, "keep-running-in-tray")).toBeDefined();
    expect(byId(results, "keep-running-in-tray")).toBeUndefined();
    expect(results.length).toBe(
      ITEMS.length -
        [...RUBATO_HIDDEN_SETTINGS, "scheduled-tasks"].filter((id) => id !== "project-order" && byId(ITEMS, id))
          .length,
    );
  });

  it("keeps the list's identity for the same input", () => {
    expect(rubatoSettingsSearchItems(ITEMS)).toBe(rubatoSettingsSearchItems(ITEMS));
  });

  it("sends version results to Rubato's About section on the About tab", () => {
    const results = rubatoSettingsSearchItems([
      { id: "app-version", title: "Version", to: "/settings/about" },
      { id: "update-track", title: "Update track", to: "/settings/maintenance" },
    ]);
    expect(results.map((item) => [item.to, item.targetId])).toEqual([
      ["/settings/about", "rubato-about"],
      ["/settings/about", "rubato-about"],
    ]);
  });

  it("routes absorbed General and upstream pages to their new composite tabs", () => {
    const results = rubatoSettingsSearchItems([
      { id: "in-app-notifications", title: "Notifications", to: "/settings/general" },
      { id: "rubato-recent-limit", title: "Recent threads", to: "/settings/general" },
      { id: "auto-settle", title: "Auto-settle", to: "/settings/threads" },
      { id: "diffs", title: "Diffs", to: "/settings/diffs" },
      { id: "rubato-phone", title: "Phone", to: "/settings/phone" },
      { id: "beta", title: "Beta", to: "/settings/labs" },
    ]);
    expect(results.map((item) => item.to)).toEqual([
      "/settings/notifications",
      "/settings/sidebar",
      "/settings/threads",
      "/settings/source-control",
      "/settings/connections",
      "/settings/maintenance",
    ]);
  });

  it("opens the project list for the project order and the new-thread screen's projects", () => {
    const order: SettingsSearchItem = { id: "project-order", title: "Project order", to: "/settings/general" };
    const [moved] = rubatoSettingsSearchItems([order]);
    expect(moved).toMatchObject({ to: "/settings/projects", targetId: RUBATO_PROJECT_LIST_ANCHOR });
    expect(rubatoOpensProjectList(moved!)).toBe(true);
    expect(rubatoOpensProjectList(byId(ITEMS, "rubato-home-projects")!)).toBe(true);
    expect(rubatoOpensProjectList({ id: "project-actions", title: "Actions", to: "/settings/projects" })).toBe(
      false,
    );
  });

  it("places Permissions in Tools & Permissions and keeps rail-only pages out of the settings sidebar", () => {
    expect(groupOf("/settings/companion")).toContain("/settings/providers");
    expect(groupOf("/settings/permissions")).toContain("/settings/browser");
    expect(groupOf("/settings/notifications")).toContain("/settings/appearance");
    for (const path of [
      "/settings/memory",
      "/settings/scheduled",
      "/settings/scheduled-tasks",
    ] as const) {
      expect(navPaths).not.toContain(path);
    }
  });
});
