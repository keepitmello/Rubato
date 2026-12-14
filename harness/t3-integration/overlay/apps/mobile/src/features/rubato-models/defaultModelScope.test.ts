import { describe, expect, it } from "vite-plus/test";

import { hasMultipleDefaultModelEnvironments } from "./defaultModelScope";

const target = (environmentId: string) => ({ environment: { environmentId } as never });

describe("hasMultipleDefaultModelEnvironments (#85)", () => {
  it("returns false for zero, one, or multiple targets in the same environment", () => {
    expect(hasMultipleDefaultModelEnvironments([])).toBe(false);
    expect(hasMultipleDefaultModelEnvironments([target("mac-a")])).toBe(false);
    expect(hasMultipleDefaultModelEnvironments([target("mac-a"), target("mac-a")])).toBe(false);
  });

  it("returns true when targets span multiple environments", () => {
    expect(hasMultipleDefaultModelEnvironments([target("mac-a"), target("win-b")])).toBe(true);
  });
});
