import { describe, expect, it } from "vite-plus/test";

import { formatAgo, livenessOf, type LivenessFacts } from "./rubatoLiveness";

const NOW = Date.parse("2026-11-10T07:00:00.000Z");
const facts = (overrides: Partial<LivenessFacts>): LivenessFacts => ({
  lifecycle: "live",
  turnOpen: true,
  ...overrides,
});

describe("livenessOf", () => {
  it("works while its turn is open, however long since it last wrote", () => {
    expect(livenessOf(facts({}))).toBe("working");
  });

  it("never reads a lost or evicted agent as working", () => {
    expect(livenessOf(facts({ lifecycle: "lost" }))).toBe("lost");
  });

  it("rests when its turn is closed", () => {
    expect(livenessOf(facts({ turnOpen: false }))).toBe("resting");
  });

  it("keeps an ended run's ending", () => {
    expect(livenessOf(facts({ lifecycle: "ended" }))).toBe("done");
    expect(livenessOf(facts({ lifecycle: "failed" }))).toBe("failed");
    expect(livenessOf(facts({ lifecycle: "stopped" }))).toBe("stopped");
  });
});

describe("formatAgo", () => {
  it("counts seconds, then minutes, hours and days", () => {
    expect(formatAgo(NOW - 12_400, NOW)).toBe("12s ago");
    expect(formatAgo(NOW - 3 * 60_000 - 5_000, NOW)).toBe("3m ago");
    expect(formatAgo(NOW - 2 * 3_600_000, NOW)).toBe("2h ago");
    expect(formatAgo(NOW - 4 * 86_400_000, NOW)).toBe("4d ago");
    expect(formatAgo(NOW + 2_000, NOW)).toBe("0s ago");
    expect(formatAgo(null, NOW)).toBeNull();
  });
});
