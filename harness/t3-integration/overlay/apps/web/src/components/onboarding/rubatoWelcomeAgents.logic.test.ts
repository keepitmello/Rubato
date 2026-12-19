import { describe, expect, it } from "vite-plus/test";

import type { ProviderStatus } from "../../state/rubatoAuth";
import { rubatoAgentState, rubatoAgyRowState, splitWelcomeAgents, welcomeToolAction } from "./rubatoWelcomeAgents.logic";

const provider = (overrides: Partial<ProviderStatus>): ProviderStatus => ({
  id: "anthropic",
  label: "Anthropic",
  methods: ["oauth", "setup-token"],
  state: "connected",
  accounts: [],
  ...overrides,
});

describe("first-run agents read Rubato's sign-ins", () => {
  it("is ready when the Rubato login is connected and on, whatever T3's own driver says", () => {
    expect(rubatoAgentState(provider({}), false)).toBe("ready");
    expect(rubatoAgentState(provider({ disabled: true }), false)).toBe("off");
    expect(rubatoAgentState(provider({ state: "stale" }), false)).toBe("signIn");
    expect(rubatoAgentState(provider({ state: "absent" }), false)).toBe("absent");
    expect(rubatoAgentState(null, true)).toBe("checking");
    expect(rubatoAgentState(null, false)).toBe("absent");
  });

  it("offers installation, update or a read-only retry independently of login readiness", () => {
    const tool = { supported: true, provider: "openai-codex", binaryPath: null, installedVersion: null, latestVersion: null };
    expect(welcomeToolAction(undefined)).toBeNull();
    expect(welcomeToolAction({ ...tool, state: "missing" })).toBe("install");
    expect(welcomeToolAction({ ...tool, state: "broken" })).toBe("install");
    expect(welcomeToolAction({ ...tool, state: "outdated" })).toBe("update");
    expect(welcomeToolAction({ ...tool, state: "unknown" })).toBe("check");
    expect(welcomeToolAction({ ...tool, state: "current" })).toBeNull();
    expect(welcomeToolAction({ ...tool, state: "missing", supported: false })).toBeNull();
  });

  it("counts Antigravity ready once any Google login is", () => {
    expect(rubatoAgyRowState([{ state: "signin" }, { state: "connected" }])).toBe("ready");
    expect(rubatoAgyRowState([{ state: "signin" }, { state: "off" }])).toBe("signIn");
    expect(rubatoAgyRowState([{ state: "off" }])).toBe("off");
    expect(rubatoAgyRowState([])).toBe("absent");
  });

  it("lists Claude, Codex and Antigravity always, any other provider with a sign-in, and the rest under More", () => {
    const { shown, more } = splitWelcomeAgents([
      { id: "anthropic", state: "absent" },
      { id: "openai-codex", state: "ready" },
      { id: "antigravity-acp", state: "absent" },
      { id: "xai", state: "ready" },
      { id: "opengateway", state: "off" },
      { id: "nanogpt", state: "absent" },
      { id: "cursor", state: "absent" },
    ] as const);
    expect(shown.map((agent) => agent.id)).toEqual(["anthropic", "openai-codex", "antigravity-acp", "xai", "opengateway"]);
    expect(more.map((agent) => agent.id)).toEqual(["nanogpt", "cursor"]);
  });
});
