// @vitest-environment jsdom
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type ProjectScopedServerSettingKey,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  matchesRubatoMobileRowFilter,
  matchesRubatoMobileSectionFilter,
  useRubatoHideProjectOverrides,
  useRubatoMobileSectionFilter,
  useRubatoNestedSettingsPage,
  useRubatoSharedServerSettingsWriter,
  useRubatoSuppressChromeNotice,
} from "./rubatoMobileSectionFilter";

function makeEnv(
  environmentId: string,
  label: string,
  overrides?: Partial<Record<ProjectScopedServerSettingKey, unknown>>,
) {
  return {
    environmentId,
    label,
    connection: { phase: "connected" },
    serverConfig: {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: overrides ? { project: overrides } : {},
      },
      environment: {
        capabilities: { projectSettingsOverrides: true, threadAutoSettlement: true },
      },
    },
  };
}

type MockEnv = ReturnType<typeof makeEnv>;

const { mocks } = vi.hoisted(() => ({
  mocks: {
    updateSettings: vi.fn(),
    targets: [] as MockEnv[],
    projectSelected: false,
  },
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("gt-react-native", () => ({
  useGT: () => (strings: TemplateStringsArray) => strings.join(""),
  useLocale: () => "en",
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => {
    const nested = useRubatoNestedSettingsPage();
    return nested ? <>{children}</> : <div data-testid="outer-scroll">{children}</div>;
  },
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({ title, children }: { title: string; children?: ReactNode }) => {
    const nested = useRubatoNestedSettingsPage();
    return nested ? <>{children}</> : <div data-screen-title={title}>{children}</div>;
  },
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title?: string; children?: ReactNode }) => {
    const filter = useRubatoMobileSectionFilter();
    if (filter && !matchesRubatoMobileSectionFilter(title, children, filter)) return null;
    return <section data-section-title={title ?? ""}>{children}</section>;
  },
}));
vi.mock("../settings/components/SettingsRow", () => ({
  SettingsRow: ({ label, target }: { label: string; target?: string }) => {
    const filter = useRubatoMobileSectionFilter();
    if (filter && !matchesRubatoMobileRowFilter(target, filter)) return null;
    return <div data-row-target={target ?? ""}>{label}</div>;
  },
}));
vi.mock("../settings/components/SettingsProjectOverridesSection", () => ({
  SettingsProjectOverridesSection: ({
    projectLabel,
    hasOverrides,
    onClear,
  }: {
    projectLabel: string;
    hasOverrides: boolean;
    onClear: () => void;
  }) => {
    if (useRubatoHideProjectOverrides()) return null;
    return (
      <div data-testid="project-overrides" data-has-overrides={String(hasOverrides)}>
        <span>{projectLabel}</span>
        {hasOverrides ? <button onClick={onClear}>Use defaults</button> : null}
      </div>
    );
  },
}));
vi.mock("../settings/components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({ title: "Filter", icon: "line.3.horizontal", items: [] }),
}));
vi.mock("../settings/settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    projectGroups: [
      {
        key: "project",
        label: "My Project",
        members: mocks.targets.map((target) => ({
          project: { environmentId: target.environmentId, id: "project" },
        })),
      },
    ],
    selectedProjectKey: mocks.projectSelected ? "project" : null,
  }),
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(mocks.targets.map((t) => t.environmentId)),
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { updateSettings: {} } }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.updateSettings,
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: vi.fn(),
}));
vi.mock("../rubato-ai-settings/AutoCompactSettingsSection", () => ({
  AutoCompactSettingsSection: () => <div data-testid="auto-compact" />,
}));
vi.mock("../rubato-shell/threadListVisibility", () => ({
  ThreadListVisibilitySettings: () => <div data-testid="thread-list-visibility" />,
}));
vi.mock("../settings/SettingsFollowUpRouteScreen", () => ({
  SettingsFollowUpRouteScreen: () => <div data-testid="upstream-follow-up" />,
}));
vi.mock("../settings/SettingsKeyboardRouteScreen", () => ({
  SettingsKeyboardRouteScreen: () => <div data-testid="upstream-keyboard" />,
}));
vi.mock("../settings/SettingsAppearanceRouteScreen", () => ({
  SettingsAppearanceRouteScreen: () => {
    const filter = useRubatoMobileSectionFilter();
    const showThreadRows = matchesRubatoMobileRowFilter("SettingsThreadRows", filter);
    return (
      <div data-testid="upstream-appearance">
        <div data-testid="usage-consumed" />
        {showThreadRows ? <div data-testid="duplicate-thread-rows" /> : null}
      </div>
    );
  },
}));
vi.mock("../settings/SettingsLanguageRouteScreen", () => ({
  LanguageSettingsSection: () => <div data-testid="language-section" />,
}));
vi.mock("../settings/SettingsNavigationRouteScreen", () => ({
  SettingsNavigationRouteScreen: () => <div data-testid="upstream-navigation" />,
}));
vi.mock("../settings/SettingsProjectGroupingRouteScreen", () => ({
  SettingsProjectGroupingRouteScreen: () => {
    const filter = useRubatoMobileSectionFilter();
    const showLanguage = matchesRubatoMobileRowFilter("SettingsLanguage", filter);
    return (
      <div data-testid="upstream-project-grouping">
        {showLanguage ? <div data-testid="duplicate-language" /> : null}
      </div>
    );
  },
}));
vi.mock("../settings/SettingsServerControlsRouteScreen", () => ({
  SettingsThreadsRouteScreen: () => {
    const filter = useRubatoMobileSectionFilter();
    const showPreview = matchesRubatoMobileSectionFilter("Preview browser", null, filter);
    return (
      <div data-testid="upstream-threads">
        {showPreview ? <div data-testid="preview-browser" /> : null}
      </div>
    );
  },
  SettingsEnvironmentSourceControlRouteScreen: () => {
    const hideOverrides = useRubatoHideProjectOverrides();
    const suppressNotice = useRubatoSuppressChromeNotice();
    const sharedWriter = useRubatoSharedServerSettingsWriter();
    return (
      <div data-testid="upstream-source-control">
        {!suppressNotice ? <div data-testid="policy-notice" /> : null}
        {!hideOverrides ? <div data-testid="inner-overrides-sc" /> : null}
        <button
          data-testid="toggle-auto-pull-off"
          disabled={sharedWriter?.pending ?? false}
          onClick={() => sharedWriter?.write({ defaultAutoPull: false })}
        >
          Auto pull off
        </button>
      </div>
    );
  },
  SettingsWorktreesRouteScreen: () => {
    const hideOverrides = useRubatoHideProjectOverrides();
    const suppressNotice = useRubatoSuppressChromeNotice();
    const sharedWriter = useRubatoSharedServerSettingsWriter();
    return (
      <div data-testid="upstream-worktrees">
        {!suppressNotice ? <div data-testid="policy-notice" /> : null}
        {!hideOverrides ? <div data-testid="inner-overrides-wt" /> : null}
        <button
          data-testid="toggle-start-from-origin-on"
          disabled={sharedWriter?.pending ?? false}
          onClick={() => sharedWriter?.write({ newWorktreesStartFromOrigin: true })}
        >
          Start from origin on
        </button>
        <button
          data-testid="blur-branch-prefix"
          onClick={() => sharedWriter?.write({ branchNamePrefix: "feat/" })}
        >
          Blur prefix
        </button>
      </div>
    );
  },
  SettingsEnvironmentMaintenanceRouteScreen: () => <div data-testid="upstream-maintenance" />,
}));
vi.mock("../settings/ThreadSettingsSections", () => ({
  MachineBetaSection: ({ setting }: { setting: string }) => (
    <div data-testid={`machine-beta-${setting}`} />
  ),
}));

import {
  GIT_AND_WORKTREE_PROJECT_KEYS,
  RubatoAdvancedSettingsRouteScreen,
  RubatoChatSettingsRouteScreen,
  RubatoDisplaySettingsRouteScreen,
  RubatoGitAndWorktreesRouteScreen,
  RubatoListsAndTabsSettingsRouteScreen,
  RubatoSessionsAndThreadsRouteScreen,
} from "./RubatoMobileCompositeSettingsPages";

function sentOverrides(callIndex: number): unknown {
  const call = mocks.updateSettings.mock.calls[callIndex]?.[0] as {
    readonly input: { readonly patch: ServerSettingsPatch };
  };
  return call.input.patch.projectSettingsOverrides?.[ProjectId.make("project")];
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.targets = [makeEnv("local", "Local")];
  mocks.projectSelected = false;
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
});

afterEach(() => {
  act(() => root.unmount());
});

describe("RubatoMobileCompositeSettingsPages", () => {
  it("composes Follow-up and Keyboard on Chat", () => {
    act(() => root.render(<RubatoChatSettingsRouteScreen />));
    expect(container.querySelector('[data-screen-title="Chat"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-follow-up"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-keyboard"]')).not.toBeNull();
  });

  it("composes Appearance (filtering Thread rows) and Language on Display", () => {
    act(() => root.render(<RubatoDisplaySettingsRouteScreen />));
    expect(container.querySelector('[data-screen-title="Display"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-appearance"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="usage-consumed"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="duplicate-thread-rows"]')).toBeNull();
    expect(container.querySelector('[data-testid="language-section"]')).not.toBeNull();
  });

  it("composes Navigation, Thread rows link, and Project grouping (filtering Language) on Lists & Tabs", () => {
    act(() => root.render(<RubatoListsAndTabsSettingsRouteScreen />));
    expect(container.querySelector('[data-screen-title="Lists & Tabs"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-navigation"]')).not.toBeNull();
    expect(container.querySelector('[data-row-target="SettingsThreadRows"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-project-grouping"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="duplicate-language"]')).toBeNull();
  });

  it("composes Auto-compact, ThreadListVisibility, and Threads (filtering Preview browser) on Sessions & Threads", () => {
    act(() => root.render(<RubatoSessionsAndThreadsRouteScreen />));
    expect(container.querySelector('[data-screen-title="Sessions & Threads"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="auto-compact"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="thread-list-visibility"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-threads"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="preview-browser"]')).toBeNull();
  });

  it("deduplicates notices and unifies project overrides across Source control and Worktrees", async () => {
    mocks.projectSelected = true;
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        branchNamePrefix: "rubato/",
        defaultRuntimeMode: "full-access",
      }),
    ];

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    expect(container.querySelector('[data-screen-title="Git & Worktrees"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="policy-notice"]')).toHaveLength(1);
    expect(container.querySelector('[data-testid="inner-overrides-sc"]')).toBeNull();
    expect(container.querySelector('[data-testid="inner-overrides-wt"]')).toBeNull();

    const overridesCard = container.querySelector<HTMLElement>('[data-testid="project-overrides"]');
    expect(overridesCard?.dataset.hasOverrides).toBe("true");

    const clearBtn = overridesCard?.querySelector("button");
    expect(clearBtn).not.toBeNull();
    await act(async () => {
      clearBtn?.click();
    });

    expect(mocks.updateSettings).toHaveBeenCalledOnce();
    expect(sentOverrides(0)).toEqual({
      defaultRuntimeMode: "full-access",
    });
    expect(GIT_AND_WORKTREE_PROJECT_KEYS).toContain("branchNamePrefix");
    expect(GIT_AND_WORKTREE_PROJECT_KEYS).toContain("defaultAutoPull");
  });

  it("serializes and rebases concurrent Source control + Worktrees writes without reverting earlier edits", async () => {
    mocks.projectSelected = true;
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        defaultRuntimeMode: "full-access",
      }),
    ];
    const firstWrite = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings
      .mockReturnValueOnce(firstWrite.promise)
      .mockResolvedValueOnce(AsyncResult.success(undefined));

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    const autoPullBtn = container.querySelector<HTMLButtonElement>('[data-testid="toggle-auto-pull-off"]')!;
    const worktreeBtn = container.querySelector<HTMLButtonElement>('[data-testid="toggle-start-from-origin-on"]')!;

    // 1. Toggle defaultAutoPull off -> first write is delayed in flight; both halves lock.
    act(() => autoPullBtn.click());
    expect(mocks.updateSettings).toHaveBeenCalledOnce();
    expect(autoPullBtn.disabled).toBe(true);
    expect(worktreeBtn.disabled).toBe(true);

    // 2. While first write is still pending (server snapshot unchanged), trigger a Worktrees write.
    //    (Button is disabled, so invoke via a non-disabled blur/unmount-style callback too, and
    //     verify React onClick handler when enabled vs programmatic write.)
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="blur-branch-prefix"]')?.click();
    });
    // Still only 1 in-flight server write (serialized).
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    // 3. First write settles -> second write drains rebased onto post-first-write optimistic state.
    await act(async () => {
      firstWrite.resolve(AsyncResult.success(undefined));
    });

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(sentOverrides(0)).toEqual({
      defaultAutoPull: false,
      defaultRuntimeMode: "full-access",
    });
    expect(sentOverrides(1)).toEqual({
      defaultAutoPull: false,
      branchNamePrefix: "feat/",
      defaultRuntimeMode: "full-access",
    });
  });

  it("serializes and rebases a Worktrees edit queued behind a pending Use defaults clear without restoring cleared keys", async () => {
    mocks.projectSelected = true;
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        branchNamePrefix: "demo/",
        defaultRuntimeMode: "full-access",
      }),
    ];
    const clearWrite = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings
      .mockReturnValueOnce(clearWrite.promise)
      .mockResolvedValueOnce(AsyncResult.success(undefined));

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    const clearBtn = container.querySelector<HTMLButtonElement>('[data-testid="project-overrides"] button')!;
    const blurPrefixBtn = container.querySelector<HTMLButtonElement>('[data-testid="blur-branch-prefix"]')!;

    // 1. Press Use defaults (delayed).
    act(() => clearBtn.click());
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    // 2. While clear is pending, a branch prefix blur/unmount save fires against stale targets.
    act(() => blurPrefixBtn.click());
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    // 3. Clear settles -> queued prefix save drains rebased on cleared overrides.
    await act(async () => {
      clearWrite.resolve(AsyncResult.success(undefined));
    });

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(sentOverrides(0)).toEqual({
      defaultRuntimeMode: "full-access",
    });
    expect(sentOverrides(1)).toEqual({
      branchNamePrefix: "feat/",
      defaultRuntimeMode: "full-access",
    });
  });

  it("renders only one disconnected notice on Git & Worktrees when no target is connected", () => {
    mocks.targets = [];
    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));
    expect(container.querySelector('[data-testid="upstream-source-control"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-worktrees"]')).toBeNull();
  });

  it("composes Maintenance and Archive on Advanced", () => {
    act(() => root.render(<RubatoAdvancedSettingsRouteScreen />));
    expect(container.querySelector('[data-screen-title="Advanced"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upstream-maintenance"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="machine-beta-deleteOldToolCalls"]')).not.toBeNull();
    expect(container.querySelector('[data-row-target="SettingsArchive"]')).not.toBeNull();
  });

  it("surfaces Fast worktree checkout on Git & Worktrees when connected", () => {
    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));
    expect(container.querySelector('[data-testid="machine-beta-fastWorktreeCheckout"]')).not.toBeNull();
  });
});
