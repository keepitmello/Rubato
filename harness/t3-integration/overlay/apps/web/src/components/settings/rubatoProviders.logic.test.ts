import { describe, expect, it } from "vite-plus/test";

import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";
import type { ProviderStatus } from "../../state/rubatoAuth";
import { ANTIGRAVITY_ACP_NAV_ID } from "./rubatoProviderNames";
import {
  accountRemoveConfirmMessage,
  agyBinaryPlaceholder,
  isAgyProviderActive,
  isRubatoProviderActive,
  partitionProviderItems,
  resolveAgyWizardStep,
  resolveSelectedProviderId,
  shouldShowAccountTag,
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
  });

  it("returns OS-appropriate agy binary placeholder", () => {
    expect(agyBinaryPlaceholder("Win32")).toBe("C:\\Users\\you\\.local\\bin\\agy.exe");
    expect(agyBinaryPlaceholder("MacIntel")).toBe("/Users/you/.local/bin/agy");
  });

  it("warns about shared tools when removing a Claude setup-token account", () => {
    const msg = accountRemoveConfirmMessage("Claude", { name: "setup-token", source: "setup-token" });
    expect(msg).toContain("setup-token");
    expect(msg).toContain("Other tools");
    const regular = accountRemoveConfirmMessage("Grok", { name: "default", source: "login" });
    expect(regular).toContain("default");
  });

  it("hides duplicate [tag] badge when the account title already includes it", () => {
    expect(shouldShowAccountTag("Antigravity [sub2]", "sub2")).toBe(false);
    expect(shouldShowAccountTag("sub2", "sub2")).toBe(false);
    expect(shouldShowAccountTag("Sub account", "sub")).toBe(true);
    expect(shouldShowAccountTag("Work", "sub2")).toBe(true);
    expect(shouldShowAccountTag("Antigravity", null)).toBe(false);
  });
});
