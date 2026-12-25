import type { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const awaitPrepared = vi.hoisted(() => vi.fn());
const rubatoFetch = vi.hoisted(() => vi.fn());

vi.mock("../companions/rubatoHttp", () => ({
  RubatoRequestError: class RubatoRequestError extends Error {
    code: string;
    status: number;
    constructor(init: { code: string; message: string; status: number }) {
      super(init.message);
      this.code = init.code;
      this.status = init.status;
    }
  },
  isRubatoRequestError: (value: unknown) => value instanceof Error && "status" in value,
  awaitPrepared,
  rubatoFetch,
}));

import {
  AUTO_COMPACT_MAX_PERCENT,
  AUTO_COMPACT_MAX_TOKENS,
  AUTO_COMPACT_MIN_PERCENT,
  AUTO_COMPACT_MIN_TOKENS,
  clampNudgePercent,
  clampPreExpiryTokens,
  formatPreExpiryTokens,
  getAutoCompactSettings,
  normalizeAutoCompactSettings,
  setAutoCompactSettings,
  stepNudgePercent,
  stepPreExpiryTokens,
} from "./autoCompactApi";

const envId = "mac-1" as EnvironmentId;

describe("autoCompactApi", () => {
  beforeEach(() => {
    awaitPrepared.mockReset();
    rubatoFetch.mockReset();
    awaitPrepared.mockResolvedValue({ httpBaseUrl: "https://mac.local:3000/" });
  });

  it("clamps, steps, normalizes, and formats auto-compact thresholds", () => {
    expect(clampNudgePercent(10)).toBe(AUTO_COMPACT_MIN_PERCENT);
    expect(clampNudgePercent(120)).toBe(AUTO_COMPACT_MAX_PERCENT);
    expect(clampNudgePercent(73)).toBe(75);
    expect(stepNudgePercent(80, -1)).toBe(75);
    expect(stepNudgePercent(90, 1)).toBe(90);

    expect(clampPreExpiryTokens(1_000)).toBe(AUTO_COMPACT_MIN_TOKENS);
    expect(clampPreExpiryTokens(5_000_000)).toBe(AUTO_COMPACT_MAX_TOKENS);
    expect(stepPreExpiryTokens(250_000, 1)).toBe(300_000);
    expect(formatPreExpiryTokens(250_000)).toBe("250k");

    expect(normalizeAutoCompactSettings({ enabled: false, nudgePercent: 62 })).toEqual({
      enabled: false,
      nudgePercent: 60,
      preExpiryMinTokens: 250_000,
    });
  });

  it("fetches and updates /rubato/auto-compact using rubatoFetch", async () => {
    rubatoFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          settings: { enabled: false, nudgePercent: 75, preExpiryMinTokens: 300_000 },
        }),
        { status: 200 },
      ),
    );
    const loaded = await getAutoCompactSettings(envId);
    expect(loaded).toEqual({ enabled: false, nudgePercent: 75, preExpiryMinTokens: 300_000 });
    expect(rubatoFetch).toHaveBeenLastCalledWith(
      expect.anything(),
      "https://mac.local:3000/rubato/auto-compact",
      expect.objectContaining({ method: "GET" }),
    );

    rubatoFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          settings: { enabled: true, nudgePercent: 80, preExpiryMinTokens: 300_000 },
        }),
        { status: 200 },
      ),
    );
    const saved = await setAutoCompactSettings(envId, { enabled: true, nudgePercent: 80 });
    expect(saved.enabled).toBe(true);
    expect(rubatoFetch).toHaveBeenLastCalledWith(
      expect.anything(),
      "https://mac.local:3000/rubato/auto-compact",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ enabled: true, nudgePercent: 80 }),
      }),
    );
  });

  it("throws when disconnected or when the server returns an error", async () => {
    awaitPrepared.mockResolvedValueOnce(null);
    await expect(getAutoCompactSettings(envId)).rejects.toThrow("not connected");

    rubatoFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: "bad-request", message: "Invalid threshold" } }), {
        status: 400,
      }),
    );
    await expect(setAutoCompactSettings(envId, { nudgePercent: 80 })).rejects.toThrow(
      "Invalid threshold",
    );
  });
});
