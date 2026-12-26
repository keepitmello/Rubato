import { describe, expect, it } from "vite-plus/test";

import { buildRubatoSettingsSections } from "./rubatoSettingsLayout";
import { filterRubatoSettingsSections, RUBATO_SETTINGS_SEARCH_TERMS } from "./rubatoSettingsSearch";

describe("filterRubatoSettingsSections", () => {
  const englishSections = buildRubatoSettingsSections({
    locale: "en",
    savedConnectionsCount: 1,
    noServerTargets: false,
  });
  const koreanSections = buildRubatoSettingsSections({
    locale: "ko",
    savedConnectionsCount: 1,
    noServerTargets: false,
  });

  const matchIds = (sections: typeof englishSections, query: string) =>
    filterRubatoSettingsSections(sections, query).flatMap((section) =>
      section.rows.map((row) => row.id),
    );

  it.each([
    ["device code", "SettingsProviderAccounts"],
    ["default model", "SettingsModels"],
    ["auto-compact", "SettingsThreads"],
    ["return key", "SettingsFollowUp"],
    ["hardware keyboard", "SettingsFollowUp"],
    ["cron", "SettingsScheduledTasks"],
    ["dream", "SettingsMemory"],
    ["mcp", "SettingsTools"],
    ["sharing", "SettingsAccess"],
    ["aside", "SettingsBrowserAgent"],
    ["language", "SettingsAppearance"],
    ["thread rows", "SettingsOrganization"],
    ["tab order", "SettingsOrganization"],
    ["branch prefix", "SettingsEnvironmentSourceControl"],
    ["fast worktree checkout", "SettingsEnvironmentSourceControl"],
    ["archive", "SettingsEnvironmentMaintenance"],
    ["delete old tool calls", "SettingsEnvironmentMaintenance"],
    ["keep awake", "SettingsEnvironmentMaintenance"],
  ])("finds %s in English under %s", (query, expectedId) => {
    expect(matchIds(englishSections, query)).toContain(expectedId);
  });

  it.each([
    ["프로바이더", "SettingsProviderAccounts"],
    ["기본 모델", "SettingsModels"],
    ["자동 압축", "SettingsThreads"],
    ["리턴 키", "SettingsFollowUp"],
    ["예약 작업", "SettingsScheduledTasks"],
    ["메모리", "SettingsMemory"],
    ["도구", "SettingsTools"],
    ["공유", "SettingsAccess"],
    ["브라우저 에이전트", "SettingsBrowserAgent"],
    ["언어", "SettingsAppearance"],
    ["스레드 행", "SettingsOrganization"],
    ["탭 순서", "SettingsOrganization"],
    ["워크트리", "SettingsEnvironmentSourceControl"],
    ["빠른 워크트리 체크아웃", "SettingsEnvironmentSourceControl"],
    ["아카이브", "SettingsEnvironmentMaintenance"],
    ["오래된 도구 호출 삭제", "SettingsEnvironmentMaintenance"],
    ["실시간 현황", "SettingsNotifications"],
  ])("finds %s in Korean under %s", (query, expectedId) => {
    expect(matchIds(koreanSections, query)).toContain(expectedId);
  });

  it("does not index removed T3 remnants", () => {
    const keys = Object.keys(RUBATO_SETTINGS_SEARCH_TERMS);
    expect(keys).not.toContain("SettingsLabs");
    expect(keys).not.toContain("SettingsKeyboard");
    expect(keys).not.toContain("SettingsWorktrees");
    expect(keys).not.toContain("SettingsNavigation");
    expect(keys).not.toContain("SettingsThreadRows");

    expect(matchIds(englishSections, "labs")).toEqual([]);
    expect(matchIds(englishSections, "preview browser")).toEqual([]);
    expect(matchIds(englishSections, "branch instructions")).toEqual([]);
  });
});
