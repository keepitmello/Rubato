import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/state/server", () => ({ serverEnvironment: {} }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => () => {} }));

import { hiddenUnifiedAgyInstances } from "./rubatoAgyPicker";

const id = (value: string) => value as ProviderInstanceId;
const driver = (value: string) => value as ProviderDriverKind;

const instances = {
  rubato: { driver: "rubato-pi" },
  "agy-rubato-lead-sub2": {
    driver: "antigravity",
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
    ],
  },
  "agy-rubato-lead-sub": {
    driver: "antigravity",
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
    ],
  },
  "agy-rubato-lead-sub-helena": {
    driver: "antigravity",
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "헬레나" },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
      { name: "RUBATO_LOCAL_AGY_LOGIN", value: "agy-rubato-lead-sub" },
    ],
  },
  "antigravity-plain": {
    driver: "antigravity",
    environment: [],
  },
} as never;

const entries = [
  { instanceId: id("rubato"), driverKind: driver("rubato-pi") },
  { instanceId: id("agy-rubato-lead-sub2"), driverKind: driver("antigravity") },
  { instanceId: id("agy-rubato-lead-sub"), driverKind: driver("antigravity") },
  { instanceId: id("agy-rubato-lead-sub-helena"), driverKind: driver("antigravity") },
  { instanceId: id("antigravity-plain"), driverKind: driver("antigravity") },
];

const unifiedModels = new Map<ProviderInstanceId, ReadonlyArray<{ readonly slug: string }>>([
  [id("rubato"), [{ slug: "anthropic/claude-opus-5-5" }, { slug: "agy/main/gemini-4-neon" }, { slug: "agy/sub/gemini-4-neon" }]],
  [id("agy-rubato-lead-sub2"), [{ slug: "gemini-4-neon" }]],
  [id("agy-rubato-lead-sub"), [{ slug: "gemini-4-neon" }]],
  [id("agy-rubato-lead-sub-helena"), [{ slug: "gemini-4-neon" }]],
  [id("antigravity-plain"), [{ slug: "gemini-4-neon" }]],
]);

describe("hiddenUnifiedAgyInstances", () => {
  it("hides duplicate local-AGY instances on new threads and rubato-pi threads when Rubato lists agy/* models", () => {
    for (const lockedProvider of [null, driver("rubato-pi")] as const) {
      const hidden = hiddenUnifiedAgyInstances({
        instances,
        instanceEntries: entries,
        modelOptionsByInstance: unifiedModels,
        lockedProvider,
        activeInstanceId: id("rubato"),
      });
      expect([...hidden]).toEqual([
        id("agy-rubato-lead-sub2"),
        id("agy-rubato-lead-sub"),
        id("agy-rubato-lead-sub-helena"),
      ]);
      expect(hidden.has(id("antigravity-plain"))).toBe(false);
    }
  });

  it("keeps all Antigravity instances visible on legacy antigravity threads", () => {
    const hidden = hiddenUnifiedAgyInstances({
      instances,
      instanceEntries: entries,
      modelOptionsByInstance: unifiedModels,
      lockedProvider: driver("antigravity"),
      activeInstanceId: id("agy-rubato-lead-sub2"),
    });
    expect(hidden.size).toBe(0);
  });

  it("keeps Antigravity instances visible on stopped legacy antigravity threads where lockedProvider is null", () => {
    for (const legacyId of [id("agy-rubato-lead-sub2"), id("antigravity-plain")]) {
      const hidden = hiddenUnifiedAgyInstances({
        instances,
        instanceEntries: entries,
        modelOptionsByInstance: unifiedModels,
        lockedProvider: null,
        activeInstanceId: legacyId,
      });
      expect(hidden.size).toBe(0);
    }
  });

  it("keeps Antigravity instances visible if Rubato has not exposed unified agy/* models", () => {
    const noAgyModels = new Map<ProviderInstanceId, ReadonlyArray<{ readonly slug: string }>>([
      [id("rubato"), [{ slug: "anthropic/claude-opus-5-5" }]],
      [id("agy-rubato-lead-sub2"), [{ slug: "gemini-4-neon" }]],
    ]);
    const hidden = hiddenUnifiedAgyInstances({
      instances,
      instanceEntries: entries,
      modelOptionsByInstance: noAgyModels,
      lockedProvider: null,
    });
    expect(hidden.size).toBe(0);
  });
});
