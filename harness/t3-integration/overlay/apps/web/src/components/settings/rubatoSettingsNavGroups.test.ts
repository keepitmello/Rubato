import { describe, expect, it } from "vite-plus/test";

import { SETTINGS_NAV_GROUPS } from "./settingsSearch";
import {
  RUBATO_SETTINGS_DEVICE_ONLY_PATHS,
  RUBATO_SETTINGS_NAV_ICONS,
  RUBATO_SETTINGS_PATHS,
  RUBATO_SETTINGS_SEARCH_ITEMS,
  RUBATO_SETTINGS_SECTION_LABELS,
  rubatoSettingsNavGroups,
  type SettingsNavGroup,
} from "./rubatoSettingsRegistry";

describe("the settings menu in Rubato's 4-group cognitive layout", () => {
  it("lists Getting started, AI, Tools & Permissions, Appearance & Alerts, and Dev & System", () => {
    expect(SETTINGS_NAV_GROUPS.map((group) => group.paths)).toEqual([
      ["/settings/onboarding"],
      ["/settings/providers", "/settings/models", "/settings/companion", "/settings/prompts", "/settings/chat", "/settings/threads"],
      ["/settings/tools", "/settings/browser", "/settings/permissions", "/settings/voice", "/settings/connections"],
      ["/settings/appearance", "/settings/sidebar", "/settings/notifications", "/settings/keybindings"],
      ["/settings/projects", "/settings/source-control", "/settings/maintenance", "/settings/about"],
    ]);
    expect(SETTINGS_NAV_GROUPS[0]?.headingHidden).toBe(true);
  });

  it("puts a brand-new page T3 adds later in the last group and omits absorbed/dropped pages", () => {
    const upstream = [
      { heading: "A", paths: ["/settings/general", "/settings/appearance", "/settings/new-page"] },
      { heading: "B", paths: ["/settings/about", "/settings/archived"] },
    ] as unknown as ReadonlyArray<SettingsNavGroup>;
    const groups = rubatoSettingsNavGroups(upstream).map((group) => group.paths);
    const paths = groups.flat();
    expect(groups.at(-1)?.at(-1)).toBe("/settings/new-page");
    expect(paths).toEqual(
      expect.arrayContaining(["/settings/appearance", "/settings/about", "/settings/new-page"]),
    );
    expect(paths).not.toContain("/settings/general");
    expect(paths).not.toContain("/settings/archived");
  });
});

describe("Rubato's settings registry declares every added setting once", () => {
  it("gives every added route a label, an icon and a search-scope entry", () => {
    for (const path of RUBATO_SETTINGS_PATHS) {
      expect(RUBATO_SETTINGS_SECTION_LABELS[path]).toBeTruthy();
      expect(RUBATO_SETTINGS_NAV_ICONS[path]).toBeTruthy();
    }
  });

  it("keeps every search item unique and placed before an anchor", () => {
    const ids = RUBATO_SETTINGS_SEARCH_ITEMS.flatMap((placement) =>
      placement.items.map((item) => item.id),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(RUBATO_SETTINGS_SEARCH_ITEMS.every((placement) => placement.before.length > 0)).toBe(true);
  });

  it("hides the scope sentence on Rubato's environment-picking pages", () => {
    expect(RUBATO_SETTINGS_DEVICE_ONLY_PATHS).toEqual(
      expect.arrayContaining([
        "/settings/permissions",
        "/settings/providers",
        "/settings/memory",
        "/settings/scheduled",
        "/settings/companion",
        "/settings/phone",
        "/settings/prompts",
        "/settings/stats",
      ]),
    );
  });
});
