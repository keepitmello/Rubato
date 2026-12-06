import { describe, expect, it } from "vite-plus/test";

import type { ProviderStatus } from "../../state/rubatoAuth";
import { rubatoAgentState, rubatoAgyRowState } from "./rubatoWelcomeAgents.logic";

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

  it("counts Antigravity ready once any Google login is", () => {
    expect(rubatoAgyRowState([{ state: "signin" }, { state: "connected" }])).toBe("ready");
    expect(rubatoAgyRowState([{ state: "signin" }, { state: "off" }])).toBe("signIn");
    expect(rubatoAgyRowState([{ state: "off" }])).toBe("off");
    expect(rubatoAgyRowState([])).toBe("absent");
  });
});
