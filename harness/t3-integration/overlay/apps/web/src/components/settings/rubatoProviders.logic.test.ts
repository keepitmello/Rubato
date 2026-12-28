import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";
import type { ProviderStatus } from "../../state/rubatoAuth";
import { ANTIGRAVITY_ACP_NAV_ID } from "./rubatoProviderNames";
import {
  accountRemoveConfirmMessage,
  agyBinaryPlaceholder,
  baseModelCandidates,
  buildProviderEnvironmentOptions,
  initialProviderEnvironmentId,
  canAddCustomModel,
  classifyAgyInstallPhase,
  formatCommandFailure,
  isAgyProviderActive,
  isRubatoProviderActive,
  modelIdFromSlug,
  partitionProviderItems,
  pendingCustomModelEntries,
  resolveAgyWizardStep,
  resolveProviderStatusErrorMessage,
  resolveSelectedProviderId,
  resolveSelectedProviderEnvironmentId,
  shouldShowAccountTag,
  shouldShowProviderDeviceTabs,
  type ProviderNavItem,
} from "./rubatoProviders.logic";

function makeProvider(id: string, overrides: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    id,
    label: id,
    methods: ["oauth"],
    state: "absent",
    disabled: false,
    loadBalancing: false,
    accounts: [],
    ...overrides,
  };
}

describe("rubatoProviders.logic", () => {
  it("partitions connected and not-connected providers in canonical display order", () => {
    const items: ProviderNavItem[] = [
      { kind: "rubato", id: "cursor", provider: makeProvider("cursor", { state: "connected", accounts: [{ name: "default", source: "login", modelSuffix: null, type: "oauth", state: "connected", pinned: false, removable: true }] }), active: true },
      { kind: "antigravity-acp", id: ANTIGRAVITY_ACP_NAV_ID, active: false },
      { kind: "rubato", id: "anthropic", provider: makeProvider("anthropic", { state: "connected", accounts: [{ name: "setup-token", source: "setup-token", modelSuffix: null, type: "setup-token", state: "connected", pinned: false, removable: true }] }), active: true },
      { kind: "rubato", id: "openai-codex", provider: makeProvider("openai-codex"), active: false },
    ];

    const { connected, notConnected } = partitionProviderItems(items);
    expect(connected.map((item) => item.id)).toEqual(["anthropic", "cursor"]);
    expect(notConnected.map((item) => item.id)).toEqual(["openai-codex", ANTIGRAVITY_ACP_NAV_ID]);
  });

  it("marks disabled providers inactive even when accounts exist", () => {
    const disabled = makeProvider("anthropic", {
      disabled: true,
      state: "connected",
      accounts: [{ name: "default", source: "login", modelSuffix: null, type: "oauth", state: "connected", pinned: false, removable: true }],
    });
    expect(isRubatoProviderActive(disabled)).toBe(false);

    const offAgy: AgyAccount[] = [{ key: "agy-1", isolated: true, name: "Main", state: "off", models: [], prompts: [] }];
    expect(isAgyProviderActive(offAgy)).toBe(false);
  });

  it("keeps current selection when still present and falls back to the first connected item", () => {
    const connected: ProviderNavItem[] = [
      { kind: "rubato", id: "anthropic", provider: makeProvider("anthropic", { state: "connected" }), active: true },
    ];
    const notConnected: ProviderNavItem[] = [
      { kind: "antigravity-acp", id: ANTIGRAVITY_ACP_NAV_ID, active: false },
    ];
    expect(resolveSelectedProviderId(ANTIGRAVITY_ACP_NAV_ID, connected, notConnected)).toBe(ANTIGRAVITY_ACP_NAV_ID);
    expect(resolveSelectedProviderId("missing", connected, notConnected)).toBe("anthropic");
    expect(resolveSelectedProviderId(null, [], notConnected)).toBe(ANTIGRAVITY_ACP_NAV_ID);
  });

  it("advances Antigravity wizard steps cleanly from runtime to sign-in to done", () => {
    expect(resolveAgyWizardStep({ runtimeReady: false, signedIn: false })).toBe("runtime");
    expect(resolveAgyWizardStep({ runtimeReady: true, signedIn: false })).toBe("signin");
    expect(resolveAgyWizardStep({ runtimeReady: true, signedIn: true })).toBe("done");
    expect(resolveAgyWizardStep({ runtimeReady: true, signedIn: false, forceRuntime: true })).toBe("runtime");
  });

  it("returns OS-appropriate agy binary placeholder", () => {
    expect(agyBinaryPlaceholder("Win32")).toBe("C:\\Users\\you\\AppData\\Local\\agy\\bin\\agy.exe");
    expect(agyBinaryPlaceholder("MacIntel")).toBe("/Users/you/.local/bin/agy");
  });

  it("classifies Antigravity installation phases against ProviderInstallState contract", () => {
    expect(classifyAgyInstallPhase(null)).toEqual({ kind: "idle" });
    expect(classifyAgyInstallPhase({ phase: "downloading", installedVersion: null, message: null })).toEqual({
      kind: "active",
    });
    expect(classifyAgyInstallPhase({ phase: "extracting", installedVersion: null, message: null })).toEqual({
      kind: "active",
    });
    expect(classifyAgyInstallPhase({ phase: "verifying", installedVersion: null, message: null })).toEqual({
      kind: "active",
    });
    expect(
      classifyAgyInstallPhase({
        phase: "failed",
        installedVersion: null,
        message: "ENOENT: /tmp/raw-internal-stderr",
      }),
    ).toEqual({
      kind: "failed",
      message: "Automatic installation failed. Try again or use an existing app path.",
      canRetry: true,
    });
    const cancelled = classifyAgyInstallPhase({
      phase: "cancelled",
      installedVersion: null,
      message: "SIGTERM raw-internal-cancel",
    });
    expect(cancelled).toMatchObject({ kind: "failed", canRetry: true });
    expect(cancelled.kind === "failed" && cancelled.message.length > 0).toBe(true);
    expect(cancelled.kind === "failed" && cancelled.message).not.toContain("SIGTERM");
    expect(classifyAgyInstallPhase({ phase: "succeeded", installedVersion: "1.5.31", message: null })).toEqual({
      kind: "installed",
      version: "1.5.31",
    });
    expect(classifyAgyInstallPhase({ phase: "idle", installedVersion: "1.5.31", message: null })).toEqual({
      kind: "installed",
      version: "1.5.31",
    });
  });

  it("keeps raw command failures off the UI and returns the safe fallback", () => {
    expect(
      formatCommandFailure({ _tag: "Failure", cause: { detail: "Antivirus locked agy.exe" } }, "fallback"),
    ).toBe("fallback");
    expect(formatCommandFailure(new Error("Connection refused"), "fallback")).toBe("fallback");
    expect(formatCommandFailure({ _tag: "Failure" }, "fallback")).toBe("fallback");
  });

  it("warns about shared tools when removing a Claude setup-token account", () => {
    const msg = accountRemoveConfirmMessage("Claude", { name: "setup-token", source: "setup-token" });
    expect(msg).toContain("Claude");
    const regular = accountRemoveConfirmMessage("Grok", { name: "default", source: "login" });
    expect(regular).toContain("Grok");
    expect(regular).toContain("default");
    expect(msg).not.toBe(accountRemoveConfirmMessage("Claude", { name: "setup-token", source: "login" }));
  });

  it("hides duplicate [tag] badge when the account title already includes it", () => {
    expect(shouldShowAccountTag("Antigravity [sub2]", "sub2")).toBe(false);
    expect(shouldShowAccountTag("sub2", "sub2")).toBe(false);
    expect(shouldShowAccountTag("Sub account", "sub")).toBe(true);
    expect(shouldShowAccountTag("Work", "sub2")).toBe(true);
    expect(shouldShowAccountTag("Antigravity", null)).toBe(false);
  });

  it("allows custom models on rubato providers except agy and b-ai", () => {
    expect(canAddCustomModel("openai-codex")).toBe(true);
    expect(canAddCustomModel("anthropic")).toBe(true);
    expect(canAddCustomModel("opengateway")).toBe(true);
    expect(canAddCustomModel("agy")).toBe(false);
    expect(canAddCustomModel("b-ai")).toBe(false);
  });

  it("extracts model IDs including nested vendor slashes and filters base candidates", () => {
    expect(modelIdFromSlug("openai-codex", "openai-codex/gpt-6.2-sol")).toBe("gpt-6.2-sol");
    expect(modelIdFromSlug("opengateway", "opengateway/deepseek/deepseek-v4.1-flash-eco")).toBe(
      "deepseek/deepseek-v4.1-flash-eco",
    );

    const live = [
      { slug: "openai-codex/gpt-6.2-sol", name: "Sol 6.2" },
      { slug: "openai-codex/gpt-6.2-sol-sub", name: "Sol 6.2 [sub]" },
      { slug: "openai-codex/gpt-6.3-sol", name: "Sol 6.3" },
    ];
    const custom = [
      { id: "gpt-6.3-sol", baseId: "gpt-6.2-sol", name: "Sol 6.3" },
      { id: "gpt-6.4-sol", baseId: "gpt-6.2-sol", name: "Sol 6.4" },
    ];
    expect(baseModelCandidates("openai-codex", live, custom)).toEqual([
      { id: "gpt-6.2-sol", name: "Sol 6.2" },
    ]);
    expect(pendingCustomModelEntries("openai-codex", live, custom)).toEqual([
      { id: "gpt-6.4-sol", baseId: "gpt-6.2-sol", name: "Sol 6.4" },
    ]);

    // When the server marks a previously-custom model as official (isCustom: false),
    // it becomes eligible as a clone base candidate and is not surfaced as pending.
    const promotedLive = [
      { slug: "opengateway/deepseek/deepseek-v4.1-flash-eco", name: "v4.1 Flash Eco", isCustom: false },
      { slug: "opengateway/deepseek/deepseek-v4.1-flash-santa", name: "v4.1 Flash Santa", isCustom: false },
      { slug: "opengateway/deepseek/deepseek-v4.1-flash-custom", name: "Flash Custom", isCustom: true },
    ];
    const promotedCustom = [
      { id: "deepseek/deepseek-v4.1-flash-santa", baseId: "deepseek/deepseek-v4.1-flash-eco", name: "My Santa" },
      { id: "deepseek/deepseek-v4.1-flash-custom", baseId: "deepseek/deepseek-v4.1-flash-eco", name: "Flash Custom" },
    ];
    expect(baseModelCandidates("opengateway", promotedLive, promotedCustom)).toEqual([
      { id: "deepseek/deepseek-v4.1-flash-eco", name: "v4.1 Flash Eco" },
      { id: "deepseek/deepseek-v4.1-flash-santa", name: "v4.1 Flash Santa" },
    ]);
    expect(pendingCustomModelEntries("opengateway", promotedLive, promotedCustom)).toEqual([]);
  });

  it("shows device switcher tabs only when remote or multiple environments are configured", () => {
    expect(shouldShowProviderDeviceTabs([])).toBe(false);
    expect(shouldShowProviderDeviceTabs([{ environmentId: "mac", isPrimaryTarget: true }])).toBe(false);
    expect(shouldShowProviderDeviceTabs([{ environmentId: "oci", isPrimaryTarget: false }])).toBe(true);
    expect(
      shouldShowProviderDeviceTabs([
        { environmentId: "mac", isPrimaryTarget: true },
        { environmentId: "oci", isPrimaryTarget: false },
      ]),
    ).toBe(true);
  });

  it("opens Providers on the device chosen in Models rather than the primary device", () => {
    const primary = EnvironmentId.make("env-mac");
    const remote = EnvironmentId.make("env-remote");
    const devices = [
      { environmentId: primary, label: "Mac" },
      { environmentId: remote, label: "Remote" },
    ];
    const active = (search: Parameters<typeof initialProviderEnvironmentId>[0]) =>
      resolveSelectedProviderEnvironmentId(devices, initialProviderEnvironmentId(search, primary), primary);

    expect(active({ environmentId: remote })).toBe(remote);
    expect(active({ environment: remote })).toBe(remote);
    expect(active({ environmentId: remote, environment: primary })).toBe(remote);
    expect(active({})).toBe(primary);
    expect(initialProviderEnvironmentId({}, null)).toBeNull();
    expect(active({ environmentId: "disconnected-device" })).toBe(primary);
  });

  it("orders primary environment first and falls back cleanly when selected environment disappears", () => {
    const mac = EnvironmentId.make("env-mac");
    const oci = EnvironmentId.make("env-oci");
    const win = EnvironmentId.make("env-win");
    const sorted = buildProviderEnvironmentOptions(
      [
        { environmentId: win, label: "WY-DESKTOP" },
        { environmentId: oci, label: "oci-rubato" },
        { environmentId: mac, label: "WY@Mac" },
      ],
      mac,
    );
    expect(sorted.map((item) => item.environmentId)).toEqual([mac, oci, win]);
    expect(resolveSelectedProviderEnvironmentId(sorted, oci, mac)).toBe(oci);
    expect(resolveSelectedProviderEnvironmentId(sorted, EnvironmentId.make("missing"), mac)).toBe(mac);
    expect(resolveSelectedProviderEnvironmentId([], oci, mac)).toBeNull();
  });

  it("surfaces unavailable and unauthorized RubatoRequestError messages while hiding transport details", () => {
    expect(
      resolveProviderStatusErrorMessage({
        _tag: "RubatoRequestError",
        code: "unavailable",
        message: "Provider accounts are not available on this connection.",
      }),
    ).toBe("Provider accounts are not available on this connection.");
    expect(
      resolveProviderStatusErrorMessage({
        _tag: "RubatoRequestError",
        code: "unauthorized",
        message: "This connection is not allowed to change provider accounts.",
      }),
    ).toBe("This connection is not allowed to change provider accounts.");
    expect(
      resolveProviderStatusErrorMessage({
        _tag: "RubatoRequestError",
        code: "network",
        message: "Could not reach this device: ECONNREFUSED",
      }),
    ).toBe("Could not load provider status. Try again in a moment.");
    expect(resolveProviderStatusErrorMessage(new Error("boom"))).toBe(
      "Could not load provider status. Try again in a moment.",
    );
  });
});
