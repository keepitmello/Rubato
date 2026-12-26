// @vitest-environment jsdom
// End-to-end regression tests mounting the real RubatoGitAndWorktreesRouteScreen with real
// SettingsEnvironmentSourceControlRouteScreen, SettingsWorktreesRouteScreen, and BranchNamingSettings
// to verify concurrent project-override mutations serialize and rebase without losing edits or
// restoring cleared overrides.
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
  useRubatoHideProjectOverrides,
  useRubatoNestedSettingsPage,
} from "./rubatoMobileSectionFilter";

type InputProps = {
  accessibilityLabel: string;
  defaultValue: string;
  onChangeText: (text: string) => void;
  onEndEditing: () => void;
};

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

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    updateSettings: vi.fn(),
    dialogAlert: vi.fn(),
    targets: [] as MockEnv[],
    inputs: new Map<string, InputProps>(),
    switchHandlers: new Map<string, (value: boolean) => void>(),
  },
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Alert: { alert: vi.fn() },
  Platform: { OS: "ios" },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({}),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => AsyncResult.success({}),
  useAtomSet: () => () => {},
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => {
    const nested = useRubatoNestedSettingsPage();
    return nested ? <>{children}</> : <div>{children}</div>;
  },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: InputProps) => {
    mocks.inputs.set(props.accessibilityLabel, props);
    return null;
  },
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({ children }: { children?: ReactNode }) => {
    const nested = useRubatoNestedSettingsPage();
    return nested ? <>{children}</> : <div>{children}</div>;
  },
}));
vi.mock("../settings/components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("../settings/components/SettingsRow", () => ({ SettingsRow: () => null }));
vi.mock("../settings/components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({
    label,
    value,
    disabled,
    onValueChange,
  }: {
    label: string;
    value: boolean | null;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => {
    mocks.switchHandlers.set(label, onValueChange);
    return (
      <button
        role="switch"
        aria-label={label}
        aria-checked={value ?? "mixed"}
        disabled={disabled}
        onClick={() => onValueChange(!value)}
      >
        {label}
      </button>
    );
  },
}));
vi.mock("../settings/components/SettingsProjectOverridesSection", () => ({
  SettingsProjectOverridesSection: ({
    hasOverrides,
    pending,
    disabled,
    onClear,
  }: {
    hasOverrides: boolean;
    pending: boolean;
    disabled?: boolean;
    onClear: () => void;
  }) => {
    if (useRubatoHideProjectOverrides()) return null;
    return (
      <div data-testid="unified-overrides" data-pending={String(pending)}>
        {!pending && hasOverrides ? (
          <button disabled={disabled} onClick={onClear}>
            Use defaults
          </button>
        ) : null}
      </div>
    );
  },
}));
vi.mock("../settings/components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({ title: "Filter", icon: "line.3.horizontal", items: [] }),
}));
vi.mock("../settings/components/AutoSettleDaysField", () => ({ AutoSettleDaysField: () => null }));
vi.mock("../settings/components/DatabaseStorageNotice", () => ({ DatabaseStorageNotice: () => null }));
vi.mock("../settings/components/IssueTrackerSection", () => ({ IssueTrackerSection: () => null }));
vi.mock("../settings/components/SourceControlProvidersSection", () => ({
  SourceControlProvidersSection: () => null,
}));
vi.mock("../threads/thread-settings-options", () => ({
  RUNTIME_MODE_CHOICES: [],
  withManagedRuntimeModeLimits: (choices: readonly unknown[]) => choices,
}));
vi.mock("../pull-requests/pullRequestGlyphs", () => ({
  PullRequestGlyph: { merged: "arrow.triangle.merge" },
}));
vi.mock("../settings/ThreadSettingsSections", () => ({
  AutoSettleSettingsRows: () => null,
  MachineBetaSection: () => null,
}));
vi.mock("../rubato-ai-settings/AutoCompactSettingsSection", () => ({
  AutoCompactSettingsSection: () => null,
}));
vi.mock("../rubato-shell/threadListVisibility", () => ({
  ThreadListVisibilitySettings: () => null,
}));
vi.mock("../settings/SettingsAppearanceRouteScreen", () => ({
  SettingsAppearanceRouteScreen: () => null,
}));
vi.mock("../settings/SettingsFollowUpRouteScreen", () => ({
  SettingsFollowUpRouteScreen: () => null,
}));
vi.mock("../settings/SettingsKeyboardRouteScreen", () => ({
  SettingsKeyboardRouteScreen: () => null,
}));
vi.mock("../settings/SettingsLanguageRouteScreen", () => ({
  LanguageSettingsSection: () => null,
}));
vi.mock("../settings/SettingsNavigationRouteScreen", () => ({
  SettingsNavigationRouteScreen: () => null,
}));
vi.mock("../settings/SettingsProjectGroupingRouteScreen", () => ({
  SettingsProjectGroupingRouteScreen: () => null,
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: {},
  saveMobilePreferences: {},
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(mocks.targets.map((target) => target.environmentId)),
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { updateSettings: {} } }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.updateSettings,
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: mocks.dialogAlert,
}));
vi.mock("../settings/settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    projectGroups: [
      {
        key: "project",
        label: "Project",
        members: mocks.targets.map((target) => ({
          project: { environmentId: target.environmentId, id: "project" },
        })),
      },
    ],
    selectedProjectKey: "project",
  }),
}));

import { RubatoGitAndWorktreesRouteScreen } from "./RubatoMobileCompositeSettingsPages";

let root: Root;
let container: HTMLDivElement;

function findSwitch(label: string): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`);
  if (!el) throw new Error(`Switch not found: ${label}`);
  return el;
}

function sentProjectOverrides(callIndex: number): unknown {
  const arg = mocks.updateSettings.mock.calls[callIndex]?.[0] as {
    readonly input: { readonly patch: ServerSettingsPatch };
  };
  return arg.input.patch.projectSettingsOverrides?.[ProjectId.make("project")];
}

function sentCallForEnv(environmentId: string, startIndex = 0): unknown {
  const match = mocks.updateSettings.mock.calls
    .slice(startIndex)
    .map((args) => args[0] as { readonly environmentId: string; readonly input: { readonly patch: ServerSettingsPatch } })
    .find((call) => call.environmentId === environmentId);
  return match?.input.patch.projectSettingsOverrides?.[ProjectId.make("project")];
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.targets = [];
  mocks.inputs.clear();
  mocks.switchHandlers.clear();
  mocks.dialogAlert.mockReset();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
});

afterEach(() => {
  act(() => root.unmount());
});

describe("Git & Worktrees end-to-end project write coordination", () => {
  it("toggling defaultAutoPull off then newWorktreesStartFromOrigin on before first write returns keeps both changes and preserves defaultRuntimeMode", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        defaultRuntimeMode: "full-access",
      }),
    ];
    const firstPending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings
      .mockReturnValueOnce(firstPending.promise)
      .mockResolvedValueOnce(AsyncResult.success(undefined));

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    // 1. Toggle Automatically pull off (Source control half).
    act(() => findSwitch("Automatically pull").click());
    expect(mocks.updateSettings).toHaveBeenCalledOnce();
    // Both halves disable while write is in flight.
    expect(findSwitch("Automatically pull").disabled).toBe(true);
    expect(findSwitch("Start from remote").disabled).toBe(true);

    // 2. While first write is still pending on stale server snapshot, fire Worktrees switch change.
    act(() => mocks.switchHandlers.get("Start from remote")!(true));
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    // 3. First write completes -> second write drains rebased onto optimistic state.
    await act(async () => firstPending.resolve(AsyncResult.success(undefined)));

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(sentProjectOverrides(0)).toEqual({
      defaultAutoPull: false,
      defaultRuntimeMode: "full-access",
    });
    expect(sentProjectOverrides(1)).toEqual({
      defaultAutoPull: false,
      newWorktreesStartFromOrigin: true,
      defaultRuntimeMode: "full-access",
    });
  });

  it("pressing Use defaults then toggling a worktree switch or blurring prefix draft never restores cleared auto-pull or old prefix", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        branchNamingMode: "static",
        branchNamePrefix: "demo/",
        defaultRuntimeMode: "full-access",
      }),
    ];
    const clearPending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings
      .mockReturnValueOnce(clearPending.promise)
      .mockResolvedValueOnce(AsyncResult.success(undefined));

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Use defaults",
    )!;
    expect(clearButton).toBeDefined();

    // Edit prefix draft before pressing Use defaults, then press Use defaults (delayed).
    act(() => mocks.inputs.get("Branch prefix")!.onChangeText("new/"));
    act(() => clearButton.click());
    expect(mocks.updateSettings).toHaveBeenCalledOnce();
    expect(findSwitch("Start from remote").disabled).toBe(true);

    // While clear is pending, both a worktree toggle and a prefix blur fire on stale targets.
    act(() => mocks.switchHandlers.get("Start from remote")!(true));
    act(() => mocks.inputs.get("Branch prefix")!.onEndEditing());
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    // Clear resolves -> queued worktree edits coalesce and rebase onto cleared project entry.
    await act(async () => clearPending.resolve(AsyncResult.success(undefined)));

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(sentProjectOverrides(0)).toEqual({
      defaultRuntimeMode: "full-access",
    });
    expect(sentProjectOverrides(1)).toEqual({
      newWorktreesStartFromOrigin: true,
      branchNamePrefix: "new/",
      defaultRuntimeMode: "full-access",
    });
  });

  it("handles clearing the entire project entry (null) followed by a queued worktree switch", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        branchNamePrefix: "demo/",
      }),
    ];
    const clearPending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings
      .mockReturnValueOnce(clearPending.promise)
      .mockResolvedValueOnce(AsyncResult.success(undefined));

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Use defaults",
    )!;
    act(() => clearButton.click());
    act(() => mocks.switchHandlers.get("Start from remote")!(true));
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    await act(async () => clearPending.resolve(AsyncResult.success(undefined)));

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(sentProjectOverrides(0)).toBeNull();
    expect(sentProjectOverrides(1)).toEqual({
      newWorktreesStartFromOrigin: true,
    });
  });

  it("does not silently apply a failed Use defaults (AtomCommand Failure) on the next successful edit", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        branchNamePrefix: "demo/",
        defaultRuntimeMode: "full-access",
      }),
    ];
    const clearPending = Promise.withResolvers<AsyncResult.Failure<void, Error>>();
    mocks.updateSettings
      .mockReturnValueOnce(clearPending.promise)
      .mockResolvedValueOnce(AsyncResult.success(undefined));

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Use defaults",
    )!;
    act(() => clearButton.click());
    act(() => mocks.switchHandlers.get("Start from remote")!(true));
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    // Clear fails as an AtomCommand Failure (which alerts, never rejects).
    await act(async () =>
      clearPending.resolve(AsyncResult.fail(new Error("permission denied"))),
    );

    expect(mocks.dialogAlert).toHaveBeenCalledOnce();
    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    // Failed clear must NOT have removed defaultAutoPull or branchNamePrefix!
    expect(sentProjectOverrides(1)).toEqual({
      defaultAutoPull: true,
      branchNamePrefix: "demo/",
      newWorktreesStartFromOrigin: true,
      defaultRuntimeMode: "full-access",
    });
  });

  it("does not silently apply a rejected Use defaults promise on the next successful edit", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        branchNamePrefix: "demo/",
        defaultRuntimeMode: "full-access",
      }),
    ];
    const clearPending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings
      .mockReturnValueOnce(clearPending.promise)
      .mockResolvedValueOnce(AsyncResult.success(undefined));

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Use defaults",
    )!;
    act(() => clearButton.click());
    act(() => mocks.switchHandlers.get("Start from remote")!(true));

    await act(async () => clearPending.reject(new Error("socket closed")));

    expect(mocks.dialogAlert).toHaveBeenCalledOnce();
    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(sentProjectOverrides(1)).toEqual({
      defaultAutoPull: true,
      branchNamePrefix: "demo/",
      newWorktreesStartFromOrigin: true,
      defaultRuntimeMode: "full-access",
    });
  });

  it("retains confirmed deltas only for environments that succeeded on a partial multi-env failure", async () => {
    mocks.targets = [
      makeEnv("envA", "Mac A", {
        defaultAutoPull: true,
        branchNamePrefix: "demo/",
        defaultRuntimeMode: "full-access",
      }),
      makeEnv("envB", "Mac B", {
        defaultAutoPull: true,
        branchNamePrefix: "demo/",
        defaultRuntimeMode: "full-access",
      }),
    ];
    mocks.updateSettings.mockImplementation(
      async (arg: { readonly environmentId: string; readonly input: { readonly patch: ServerSettingsPatch } }) => {
        // First round (clear): envA succeeds, envB fails.
        if (mocks.updateSettings.mock.calls.length <= 2 && arg.environmentId === "envB") {
          return AsyncResult.fail(new Error("offline"));
        }
        return AsyncResult.success(undefined);
      },
    );

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Use defaults",
    )!;
    await act(async () => clearButton.click());
    await act(async () => mocks.switchHandlers.get("Start from remote")!(true));

    expect(mocks.updateSettings).toHaveBeenCalledTimes(4);
    // Second round (calls 2 & 3): envA kept its clear, envB did not!
    expect(sentCallForEnv("envA", 2)).toEqual({
      newWorktreesStartFromOrigin: true,
      defaultRuntimeMode: "full-access",
    });
    expect(sentCallForEnv("envB", 2)).toEqual({
      defaultAutoPull: true,
      branchNamePrefix: "demo/",
      newWorktreesStartFromOrigin: true,
      defaultRuntimeMode: "full-access",
    });
  });

  it("preserves a confirmed edit when a freshly cloned stale snapshot object arrives before the next write", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        defaultRuntimeMode: "full-access",
      }),
    ];
    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    // Edit A: toggle defaultAutoPull off (succeeds).
    await act(async () => findSwitch("Automatically pull").click());
    expect(sentProjectOverrides(0)).toEqual({
      defaultAutoPull: false,
      defaultRuntimeMode: "full-access",
    });

    // Supply a brand-new cloned object with the OLD values (simulating unrelated store rerender).
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        defaultRuntimeMode: "full-access",
      }),
    ];
    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    // Edit B: enable Start from remote -> must NOT revert defaultAutoPull back to true!
    await act(async () => mocks.switchHandlers.get("Start from remote")!(true));
    expect(sentProjectOverrides(1)).toEqual({
      defaultAutoPull: false,
      newWorktreesStartFromOrigin: true,
      defaultRuntimeMode: "full-access",
    });
  });

  it("preserves B across a delayed echo sequence (A -> B -> echo A arrives -> C before echo B)", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        defaultRuntimeMode: "full-access",
      }),
    ];
    const bPending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings
      .mockResolvedValueOnce(AsyncResult.success(undefined)) // A
      .mockReturnValueOnce(bPending.promise) // B (delayed)
      .mockResolvedValueOnce(AsyncResult.success(undefined)); // C

    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    // 1. Send A (defaultAutoPull: false) and let it succeed.
    await act(async () => findSwitch("Automatically pull").click());

    // 2. Send B (newWorktreesStartFromOrigin: true) while server still holds pre-A snapshot.
    act(() => mocks.switchHandlers.get("Start from remote")!(true));
    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);

    // 3. While B is still in flight, Echo A arrives (new object ref carrying A, without B).
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: false,
        defaultRuntimeMode: "full-access",
      }),
    ];
    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    // 4. B completes, then C (branchNamePrefix: "demo/") runs BEFORE Echo B arrives.
    await act(async () => bPending.resolve(AsyncResult.success(undefined)));
    act(() => mocks.inputs.get("Branch prefix")!.onChangeText("demo/"));
    await act(async () => mocks.inputs.get("Branch prefix")!.onEndEditing());

    expect(mocks.updateSettings).toHaveBeenCalledTimes(3);
    expect(sentProjectOverrides(2)).toEqual({
      defaultAutoPull: false,
      newWorktreesStartFromOrigin: true,
      branchNamePrefix: "demo/",
      defaultRuntimeMode: "full-access",
    });
  });

  it("preserves a flip-back edit (true -> false -> true) when delayed Echo A arrives before C", async () => {
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: true,
        defaultRuntimeMode: "full-access",
      }),
    ];
    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    // A: true -> false (succeeds, echo not yet arrived)
    await act(async () => mocks.switchHandlers.get("Automatically pull")!(false));
    // B: false -> true (succeeds while stale snapshot still says true!)
    await act(async () => mocks.switchHandlers.get("Automatically pull")!(true));

    // Delayed Echo A arrives saying defaultAutoPull: false.
    mocks.targets = [
      makeEnv("local", "Local", {
        defaultAutoPull: false,
        defaultRuntimeMode: "full-access",
      }),
    ];
    act(() => root.render(<RubatoGitAndWorktreesRouteScreen />));

    // C: enable Start from remote before Echo B arrives -> B (true) must survive Echo A!
    await act(async () => mocks.switchHandlers.get("Start from remote")!(true));
    expect(sentProjectOverrides(2)).toEqual({
      defaultAutoPull: true,
      newWorktreesStartFromOrigin: true,
      defaultRuntimeMode: "full-access",
    });
  });
});
