import { describe, expect, it } from "vite-plus/test";

import { rubatoSettingsRouteTitle } from "./rubatoSettingsCopy";
import { buildRubatoSettingsSections } from "./rubatoSettingsLayout";

describe("buildRubatoSettingsSections", () => {
  it("builds the Desktop-aligned 4-group layout in English with no T3 remnants", () => {
    const sections = buildRubatoSettingsSections({
      locale: "en",
      savedConnectionsCount: 2,
      noServerTargets: false,
      selectedProjectLabel: "rubato-lab",
    });

    expect(sections.map((section) => section.title)).toEqual([
      "AI",
      "Tools & Connections",
      "Appearance & Alerts",
      "Dev & System",
    ]);

    expect(sections[0]!.rows.map((row) => [row.id, row.label])).toEqual([
      ["SettingsProviderAccounts", "Providers"],
      ["SettingsModels", "Models"],
      ["SettingsCompanions", "Companion"],
      ["SettingsFollowUp", "Chat"],
      ["SettingsThreads", "Sessions & Threads"],
      ["SettingsScheduledTasks", "Scheduled tasks"],
      ["SettingsMemory", "Memory"],
      ["SettingsStats", "Stats"],
    ]);

    expect(sections[1]!.rows.map((row) => [row.id, row.label, row.value])).toEqual([
      ["SettingsTools", "Tools", undefined],
      ["SettingsEnvironments", "Connections & Devices", "2"],
      ["SettingsAccess", "Sharing & access", undefined],
      ["SettingsVoice", "Voice", undefined],
      ["SettingsBrowserAgent", "Browser agent", undefined],
    ]);

    expect(sections[2]!.rows.map((row) => [row.id, row.label])).toEqual([
      ["SettingsAppearance", "Display"],
      ["SettingsOrganization", "Lists & Tabs"],
      ["SettingsNotifications", "Notifications"],
    ]);

    expect(sections[3]!.rows.map((row) => [row.id, row.label, row.value])).toEqual([
      ["SettingsProjectOverview", "Projects", "rubato-lab"],
      ["SettingsEnvironmentSourceControl", "Git & Worktrees", undefined],
      ["SettingsEnvironmentMaintenance", "Advanced", undefined],
      ["SettingsAbout", "About", undefined],
    ]);

    const allIds = sections.flatMap((section) => section.rows.map((row) => row.id));
    for (const removed of [
      "SettingsLabs",
      "SettingsKeyboard",
      "SettingsWorktrees",
      "SettingsNavigation",
      "SettingsThreadRows",
      "SettingsArchive",
    ]) {
      expect(allIds).not.toContain(removed);
    }
  });

  it("localizes group headings, row labels, and route titles to Korean", () => {
    const sections = buildRubatoSettingsSections({
      locale: "ko",
      savedConnectionsCount: 1,
      noServerTargets: true,
    });

    expect(sections.map((section) => section.title)).toEqual([
      "AI",
      "도구 및 연결",
      "화면 및 알림",
      "개발 및 시스템",
    ]);
    expect(sections[0]!.rows.map((row) => row.label)).toEqual([
      "프로바이더",
      "모델",
      "컴패니언",
      "채팅",
      "세션 및 스레드",
      "예약 작업",
      "메모리",
      "통계",
    ]);
    expect(sections[1]!.rows.map((row) => row.label)).toEqual([
      "도구",
      "연결 및 기기",
      "공유 및 액세스",
      "음성",
      "브라우저 에이전트",
    ]);
    expect(sections[2]!.rows.map((row) => row.label)).toEqual([
      "화면",
      "목록 및 탭",
      "알림",
    ]);
    expect(sections[3]!.rows.map((row) => row.label)).toEqual([
      "프로젝트",
      "Git 및 worktree",
      "고급",
      "정보",
    ]);

    // Server-scoped pages (Tools, Git & Worktrees) require a connected server target; Advanced stays enabled for Archive.
    const toolsRow = sections[1]!.rows.find((row) => row.id === "SettingsTools");
    const gitRow = sections[3]!.rows.find((row) => row.id === "SettingsEnvironmentSourceControl");
    const advancedRow = sections[3]!.rows.find((row) => row.id === "SettingsEnvironmentMaintenance");
    expect(toolsRow?.disabled).toBe(true);
    expect(gitRow?.disabled).toBe(true);
    expect(advancedRow?.disabled).toBeUndefined();

    expect(rubatoSettingsRouteTitle("SettingsModels", "ko")).toBe("모델");
    expect(rubatoSettingsRouteTitle("SettingsMemory", "ko")).toBe("메모리");
    expect(rubatoSettingsRouteTitle("SettingsBrowserAgent", "ko")).toBe("브라우저 에이전트");
    expect(rubatoSettingsRouteTitle("SettingsOrganization", "ko")).toBe("목록 및 탭");
    expect(rubatoSettingsRouteTitle("SettingsKeyboard", "en")).toBe("Chat");
  });

  it("prepends overflow workspace tabs when present", () => {
    const sections = buildRubatoSettingsSections({
      locale: "en",
      savedConnectionsCount: 0,
      noServerTargets: true,
      overflowRows: [{ id: "usage", icon: "chart.bar.xaxis", label: "Usage" }],
    });

    expect(sections).toHaveLength(5);
    expect(sections[0]!.title).toBeUndefined();
    expect(sections[0]!.rows.map((row) => row.id)).toEqual(["usage"]);
  });
});
