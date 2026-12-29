// @effect-diagnostics nodeBuiltinImport:off - reads the applied Stack.tsx to test real deep-link resolution.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { restoreSettingsLinkState } from "../settings/settings-navigation";

const requireFromNative = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
);
const { getStateFromPath } = requireFromNative("@react-navigation/core") as {
  readonly getStateFromPath: typeof import("@react-navigation/native").getStateFromPath;
};

interface ParsedStackScreen {
  readonly name: string;
  readonly screen: string;
  readonly linking?: string | { path: string; alias?: string[] };
}

function parseSettingsScreensFromStack(): ReadonlyMap<string, ParsedStackScreen> {
  const stackPath = NodePath.resolve(__dirname, "../../Stack.tsx");
  const source = NodeFS.readFileSync(stackPath, "utf8");
  const start = source.indexOf("const SETTINGS_SCREENS = {");
  if (start < 0) throw new Error("SETTINGS_SCREENS block not found in Stack.tsx");
  const end = source.indexOf("\n};", start);
  const block = source.slice(start, end);
  const map = new Map<string, ParsedStackScreen>();
  const entryRe =
    /(\w+):\s*createNativeStackScreen\(\{([\s\S]*?)\n  \}\),/g;
  for (const match of block.matchAll(entryRe)) {
    const name = match[1]!;
    const body = match[2]!;
    const screenMatch = /\bscreen:\s*(\w+)/.exec(body);
    if (!screenMatch) continue;
    let linking: ParsedStackScreen["linking"];
    const stringLink = /\blinking:\s*"([^"]+)"/.exec(body);
    const objectLink = /\blinking:\s*\{\s*path:\s*"([^"]+)"(?:,\s*alias:\s*\[([^\]]*)\])?\s*\}/.exec(body);
    if (stringLink) {
      linking = stringLink[1]!;
    } else if (objectLink) {
      const aliases = [...(objectLink[2] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
      linking = aliases.length > 0 ? { path: objectLink[1]!, alias: aliases } : { path: objectLink[1]! };
    }
    map.set(name, { name, screen: screenMatch[1]!, ...(linking ? { linking } : {}) });
  }
  return map;
}

describe("mobile Settings deep-link resolution", () => {
  const parsed = parseSettingsScreensFromStack();
  const screens: Record<string, string | { path: string; alias?: string[] }> = {
    Home: "",
  };
  for (const entry of parsed.values()) {
    if (entry.linking !== undefined) screens[entry.name] = entry.linking;
  }

  function resolveLink(path: string) {
    const raw = getStateFromPath(path, { initialRouteName: "Home", screens });
    const restored = restoreSettingsLinkState(raw, undefined);
    const top = restored?.routes.at(-1)?.name ?? null;
    return {
      routeNames: restored?.routes.map((route) => route.name) ?? [],
      topRoute: top,
      screenComponent: top ? (parsed.get(top)?.screen ?? null) : null,
    };
  }

  it.each([
    ["settings/labs", "SettingsLabs", "RubatoAdvancedSettingsRouteScreen"],
    ["settings/maintenance", "SettingsEnvironmentMaintenance", "RubatoAdvancedSettingsRouteScreen"],
    ["settings/thread-preferences", "SettingsThreads", "RubatoSessionsAndThreadsRouteScreen"],
    ["settings/new-threads", "SettingsEnvironmentNewThreads", "RubatoSessionsAndThreadsRouteScreen"],
    ["settings/agent-behavior", "SettingsEnvironmentAgentBehavior", "RubatoSessionsAndThreadsRouteScreen"],
    ["settings/source-control", "SettingsEnvironmentSourceControl", "RubatoGitAndWorktreesRouteScreen"],
    ["settings/worktrees", "SettingsWorktrees", "RubatoGitAndWorktreesRouteScreen"],
    ["settings/scheduled-tasks", "SettingsScheduledTasks", "SettingsRubatoScheduleRouteScreen"],
    ["settings/scheduled-tasks/new", "SettingsScheduledTaskNew", "SettingsRubatoScheduleNewRouteScreen"],
    ["settings/provider-accounts", "SettingsProviderAccounts", "SettingsRubatoProvidersRouteScreen"],
    ["settings/models", "SettingsModels", "SettingsModelsRouteScreen"],
    ["settings/memory", "SettingsMemory", "SettingsRubatoMemoryRouteScreen"],
    ["settings/stats", "SettingsStats", "SettingsStatsRouteScreen"],
    ["settings/browser-agent", "SettingsBrowserAgent", "SettingsBrowserAgentRouteScreen"],
    ["settings/voice", "SettingsVoice", "SettingsRubatoVoiceRouteScreen"],
    ["settings/microphone", "SettingsVoice", "SettingsRubatoVoiceRouteScreen"],
    ["settings/keyboard", "SettingsKeyboard", "RubatoChatSettingsRouteScreen"],
    ["settings/follow-ups", "SettingsFollowUp", "RubatoChatSettingsRouteScreen"],
    ["settings/appearance", "SettingsAppearance", "RubatoDisplaySettingsRouteScreen"],
    ["settings/lists-tabs", "SettingsOrganization", "RubatoListsAndTabsSettingsRouteScreen"],
    ["settings/organization", "SettingsOrganization", "RubatoListsAndTabsSettingsRouteScreen"],
    ["settings/project-grouping", "SettingsProjectGrouping", "RubatoListsAndTabsSettingsRouteScreen"],
  ])("resolves %s to %s -> %s", (path, expectedRoute, expectedScreen) => {
    const resolved = resolveLink(path);
    expect(resolved.routeNames).toEqual(["Home", "Settings", expectedRoute]);
    expect(resolved.screenComponent).toBe(expectedScreen);
  });

  it("never binds any Stack settings route to removed upstream T3 screens", () => {
    const boundScreens = new Set([...parsed.values()].map((entry) => entry.screen));
    for (const removed of [
      "SettingsLabsRouteScreen",
      "SettingsScheduledTasksRouteScreen",
      "SettingsScheduledTaskNewRouteScreen",
      "SettingsScheduledTaskEditRouteScreen",
      "SettingsProviderAccountsRouteScreen",
      "SettingsVoiceRouteScreen",
      "SettingsKeyboardRouteScreen",
      "SettingsFollowUpRouteScreen",
      "SettingsAppearanceRouteScreen",
      "SettingsProjectGroupingRouteScreen",
      "SettingsThreadsRouteScreen",
      "SettingsEnvironmentSourceControlRouteScreen",
      "SettingsWorktreesRouteScreen",
      "SettingsEnvironmentMaintenanceRouteScreen",
    ]) {
      expect(boundScreens.has(removed), `Stack.tsx must not bind ${removed}`).toBe(false);
    }
  });
});
