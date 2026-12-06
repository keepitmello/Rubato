import { describe, expect, it } from "vite-plus/test";

import { rubatoProviderLabel, rubatoProviderLabelOf } from "./rubatoProviderLabels.ts";

describe("rubatoProviderLabel", () => {
  it("names a route by its company and keeps a route it does not know", () => {
    expect(rubatoProviderLabel("openai-codex")).toBe("OpenAI");
    expect(rubatoProviderLabel("anthropic")).toBe("Anthropic");
    expect(rubatoProviderLabel("agy")).toBe("Antigravity");
    expect(rubatoProviderLabel("someone-new")).toBe("someone-new");
    expect(rubatoProviderLabel(undefined)).toBe("");
    expect(rubatoProviderLabelOf("someone-new")).toBeNull();
  });
});
