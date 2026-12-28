import { describe, expect, it, vi } from "vite-plus/test";
import { statsTipPosition } from "./RubatoStatsPage";

vi.mock("../state/server", () => ({ primaryServerProvidersAtom: null }));
vi.mock("../state/rubatoStats", () => ({ rubatoStats: {} }));
vi.mock("./settings/RubatoMemorySettings", () => ({ useReadyEnvironmentId: () => null }));

describe("Stats tooltip viewport placement", () => {
  const viewport = { width: 1024, height: 600 };
  const tip = { width: 164, height: 26 };

  it("prefers the space above and to the right of the cursor", () => {
    expect(statsTipPosition({ x: 300, y: 200 }, tip, viewport)).toEqual({ left: 312, top: 166 });
  });

  it("flips left near the right edge and stays above the bottom edge", () => {
    expect(statsTipPosition({ x: 980, y: 598 }, tip, viewport)).toEqual({ left: 804, top: 564 });
  });

  it("flips below at the top and clamps to the inset if neither side fits", () => {
    expect(statsTipPosition({ x: 3, y: 2 }, tip, viewport)).toEqual({ left: 15, top: 10 });
    expect(statsTipPosition({ x: 500, y: 300 }, { width: 1008, height: 584 }, viewport)).toEqual({
      left: 8,
      top: 8,
    });
  });
});
