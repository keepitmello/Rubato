import type { ModelSelection, ProviderDriverKind, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/hooks/useSettings", () => ({ useUpdateEnvironmentModelPreferences: () => async () => undefined }));
vi.mock("~/state/server", () => ({ serverEnvironment: {} }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => () => {} }));

import {
  filterWebVisibleComposerProviders,
  hiddenUnifiedAgyInstances,
  isWebLegacyLocalAgyMigrating,
  normalizeWebLegacyAgySelection,
} from "./rubatoAgyPicker";

const id = (value: string) => value as ProviderInstanceId;
const driver = (value: string) => value as ProviderDriverKind;

const instances = {
  rubato: { driver: "rubato-pi" },
  "agy-rubato-lead-sub2": {
    driver: "antigravity",
    displayName: "main",
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
    ],
  },
  "agy-rubato-lead-sub": {
    driver: "antigravity",
    displayName: "Antigravity [sub]",
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
    ],
  },
  "agy-rubato-lead-sub-helena": {
    driver: "antigravity",
    displayName: "헬레나",
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "헬레나" },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
      { name: "RUBATO_LOCAL_AGY_LOGIN", value: "agy-rubato-lead-sub" },
    ],
  },
  "antigravity-plain": {
    driver: "antigravity",
    displayName: "Custom AGY",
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
  it("unconditionally hides all local-AGY instances across draft, Pi, AND legacy antigravity threads", () => {
    for (const [lockedProvider, activeInstanceId] of [
      [null, id("rubato")],
      [driver("rubato-pi"), id("rubato")],
      [driver("antigravity"), id("agy-rubato-lead-sub2")],
      [null, id("agy-rubato-lead-sub2")],
      [null, id("agy-rubato-lead-sub-helena")],
      [null, id("antigravity-plain")],
    ] as const) {
      const hidden = hiddenUnifiedAgyInstances({
        instances,
        instanceEntries: entries,
        modelOptionsByInstance: unifiedModels,
        lockedProvider,
        activeInstanceId,
      });
      expect([...hidden]).toEqual([
        id("agy-rubato-lead-sub2"),
        id("agy-rubato-lead-sub"),
        id("agy-rubato-lead-sub-helena"),
      ]);
      expect(hidden.has(id("antigravity-plain"))).toBe(false);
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

describe("web legacy AGY composer migration helpers", () => {
  const providers = [
    {
      instanceId: id("rubato"),
      driver: driver("rubato-pi"),
      enabled: true,
      models: [
        { slug: "agy/main/gemini-4-neon" },
        { slug: "agy/sub/gemini-4-neon" },
      ],
    },
    {
      instanceId: id("agy-rubato-lead-sub2"),
      driver: driver("antigravity"),
      enabled: true,
      models: [{ slug: "gemini-4-neon" }],
    },
    {
      instanceId: id("agy-rubato-lead-sub-helena"),
      driver: driver("antigravity"),
      enabled: true,
      models: [{ slug: "gemini-4-neon" }],
    },
    {
      instanceId: id("antigravity-plain"),
      driver: driver("antigravity"),
      enabled: true,
      models: [{ slug: "gemini-4-neon" }],
    },
  ] as unknown as ReadonlyArray<ServerProvider>;
  const settings = { providerInstances: instances, rubatoAccountNames: { "agy-rubato-lead-sub": "sub" } };

  it("maps legacy local-AGY thread/default selections onto rubato-pi and unlocks migration", () => {
    const legacySel: ModelSelection = {
      instanceId: id("agy-rubato-lead-sub2"),
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "medium" }],
    };
    expect(normalizeWebLegacyAgySelection(legacySel, providers, settings)).toEqual({
      instanceId: id("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    });
    expect(isWebLegacyLocalAgyMigrating(id("agy-rubato-lead-sub-helena"), providers, settings)).toBe(true);
    expect(isWebLegacyLocalAgyMigrating(id("antigravity-plain"), providers, settings)).toBe(false);
  });

  it("omits only local-AGY providers from composer provider catalog while keeping non-local Antigravity", () => {
    const visible = filterWebVisibleComposerProviders(providers, settings);
    expect(visible.map((provider) => provider.instanceId)).toEqual([
      id("rubato"),
      id("antigravity-plain"),
    ]);
  });
});
