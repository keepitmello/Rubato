import path from "node:path"
import type { AgyInstance, AgySettings } from "../agy-accounts.mjs"

export function agyInstance(displayName: string, isolated = false, overrides: Partial<AgyInstance> = {}): AgyInstance {
  return {
    driver: "antigravity",
    enabled: true,
    displayName,
    config: { binaryPath: path.resolve("official-agy"), authMethod: "oauth-personal" },
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
      ...(isolated ? [{ name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" }] : []),
    ],
    ...overrides,
  }
}

type SelectionCase = { name: string; settings: AgySettings; expected: string | undefined }
export const agySelectionCases: readonly SelectionCase[] = [
  { name: "live Mac labels", settings: { providerInstances: {
    "agy-rubato-lead": agyInstance("루바토 리드"), "agy-rubato-lead-sub": agyInstance("코드스미스", true),
  } }, expected: "agy-rubato-lead" },
  ...["main", "default", "MAIN", "Default"].map((label) => ({
    name: `isolated ${label}`, settings: { providerInstances: {
      cli: agyInstance("work"), isolated: agyInstance(label, true),
    } }, expected: "isolated",
  })),
  { name: "bracket main", settings: { providerInstances: {
    cli: agyInstance("work"), isolated: agyInstance("Antigravity [main]", true),
  } }, expected: "isolated" },
  { name: "isolated custom name wins over display", settings: {
    providerInstances: { cli: agyInstance("work"), isolated: agyInstance("main", true) },
    rubatoAccountNames: { isolated: "sub" },
  }, expected: "cli" },
  { name: "agy-cli custom name", settings: {
    providerInstances: { isolated: agyInstance("sub", true), cli: agyInstance("office") },
    rubatoAccountNames: { "agy-cli": "main" },
  }, expected: "cli" },
  { name: "CLI custom label overrides generic main fallback", settings: {
    providerInstances: { cli: agyInstance("루바토 리드"), isolated: agyInstance("default", true) },
    rubatoAccountNames: { "agy-cli": "work", cli: "main" },
  }, expected: "isolated" },
  ...["Antigravity", "루바토 리드", "루바토   리드"].map((label) => ({
    name: `generic display ${label}`, settings: { providerInstances: {
      cli: agyInstance(label), isolated: agyInstance("default", true),
    } }, expected: "cli",
  })),
  { name: "all isolated without main/default has no primary", settings: { providerInstances: {
    first: agyInstance("sub", true), second: agyInstance("sub2", true),
  } }, expected: undefined },
  { name: "single isolated sub2 has no primary", settings: { providerInstances: {
    "agy-rubato-lead-sub2": agyInstance("Antigravity [sub2]", true),
  } }, expected: undefined },
  { name: "main slot with custom display name stays primary", settings: { providerInstances: {
    "agy-rubato-lead-main": agyInstance("Work", true),
  } }, expected: "agy-rubato-lead-main" },
  { name: "main slot renamed via rubatoAccountNames stays primary", settings: {
    providerInstances: { "agy-rubato-lead-main": agyInstance("Main", true) },
    rubatoAccountNames: { "agy-rubato-lead-main": "Work" },
  }, expected: "agy-rubato-lead-main" },
  { name: "explicit main label beats renamed main slot", settings: {
    providerInstances: {
      "agy-rubato-lead-main": agyInstance("Work", true),
      "agy-rubato-lead-sub": agyInstance("Main", true),
    },
  }, expected: "agy-rubato-lead-sub" },
  { name: "non-isolated CLI beats renamed main slot", settings: {
    providerInstances: {
      "agy-rubato-lead-main": agyInstance("Work", true),
      cli: agyInstance("office"),
    },
  }, expected: "cli" },
  { name: "duplicate primary labels", settings: { providerInstances: {
    first: agyInstance("default", true), second: agyInstance("main", true), cli: agyInstance("work"),
  } }, expected: "first" },
  { name: "multiple CLI accounts", settings: { providerInstances: {
    first: agyInstance("work"), second: agyInstance("office"),
  } }, expected: "first" },
  { name: "non-isolated fallback before isolated", settings: { providerInstances: {
    isolated: agyInstance("sub", true), cli: agyInstance("work"),
  } }, expected: "cli" },
  ...[
    ["disabled", { enabled: false }],
    ["wrong driver", { driver: "other" }],
    ["relative binary", { config: { binaryPath: "agy" } }],
    ["missing binary", { config: {} }],
    ["wrong auth", { config: { binaryPath: path.resolve("agy"), authMethod: "api-key" } }],
    ["login route", { environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }, { name: "RUBATO_LOCAL_AGY_LOGIN", value: "other" },
    ] }],
    ["wrong agent", { environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-agent" }] }],
  ].map(([name, overrides]) => ({
    name: `ineligible ${name}`, settings: { providerInstances: {
      rejected: agyInstance("main", false, overrides as Partial<AgyInstance>), selected: agyInstance("work"),
    } }, expected: "selected",
  })),
  { name: "empty settings", settings: {}, expected: undefined },
  { name: "only ineligible account", settings: { providerInstances: {
    rejected: agyInstance("main", false, { config: { binaryPath: "agy" } }),
  } }, expected: undefined },
]
