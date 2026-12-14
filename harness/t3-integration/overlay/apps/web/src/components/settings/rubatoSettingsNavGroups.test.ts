import { describe, expect, it } from "vite-plus/test";

import { SETTINGS_NAV_GROUPS } from "./settingsSearch";
import { rubatoSettingsNavGroups, type SettingsNavGroup } from "./rubatoSettingsNavGroups";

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
    expect(rubatoSettingsNavGroups(upstream).map((group) => group.paths)).toEqual([
      ["/settings/appearance"],
      ["/settings/about", "/settings/new-page"],
    ]);
  });
});
