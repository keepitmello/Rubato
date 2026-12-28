import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  RUBATO_USAGE_ENVIRONMENTS_KEY,
  readSavedUsageEnvironmentIds,
  saveUsageEnvironmentIds,
} from "./rubatoUsageEnvironmentFilter";

let values: Map<string, string>;
let storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;

beforeEach(() => {
  values = new Map();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  vi.stubGlobal("window", { localStorage: storage });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Usage environment filter persistence", () => {
  it("defaults to null (all environments) when nothing is saved", () => {
    expect(readSavedUsageEnvironmentIds()).toBeNull();
  });

  it("round-trips a subset of environment IDs, an empty set, and clears on null", () => {
    const mac = EnvironmentId.make("env-mac");
    const oci = EnvironmentId.make("env-oci");

    saveUsageEnvironmentIds(new Set([mac]));
    expect([...(readSavedUsageEnvironmentIds() ?? [])]).toEqual([mac]);

    saveUsageEnvironmentIds(new Set([mac, oci]));
    expect([...(readSavedUsageEnvironmentIds() ?? [])]).toEqual([mac, oci]);

    saveUsageEnvironmentIds(new Set());
    expect(readSavedUsageEnvironmentIds()).toEqual(new Set());

    saveUsageEnvironmentIds(null);
    expect(readSavedUsageEnvironmentIds()).toBeNull();
    expect(values.has(RUBATO_USAGE_ENVIRONMENTS_KEY)).toBe(false);
  });

  it("falls back to null on corrupt storage and recovers on next save", () => {
    const mac = EnvironmentId.make("env-mac");
    values.set(RUBATO_USAGE_ENVIRONMENTS_KEY, "not-json");
    expect(readSavedUsageEnvironmentIds()).toBeNull();

    values.set(RUBATO_USAGE_ENVIRONMENTS_KEY, '{"wrong":true}');
    expect(readSavedUsageEnvironmentIds()).toBeNull();

    saveUsageEnvironmentIds(new Set([mac]));
    expect([...(readSavedUsageEnvironmentIds() ?? [])]).toEqual([mac]);
  });
});
