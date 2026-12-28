import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, type EnvironmentId, type ProviderInstanceId } from "@t3tools/contracts";

import {
  applyAccountNamesToLimits,
  applyUsageWeights,
  formatUsageWeight,
  normalizeAccountName,
  normalizeUsageWeight,
  orderPickerItems,
  mobilePoolLayout,
  poolColumnFlexWeights,
  poolColumnGridTemplate,
  reorderPickerIds,
  resolveUsageWeight,
  usageWeightKey,
} from "./rubatoAccountPrefs.ts";
import { AGY_CLI_ACCOUNT_KEY } from "./rubatoAgyAccounts.ts";
import type { LimitAccount, LimitPool } from "./usageLimits.ts";

function makeAccount(overrides: Partial<LimitAccount> & { key: string }): LimitAccount {
  return {
    driver: ProviderDriverKind.make("antigravity"),
    displayName: overrides.key,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: { checkedAt: "2026-11-29T12:00:00.000Z", windows: [] },
    ...overrides,
  };
}

describe("rubatoAccountPrefs usage weights", () => {
  it("normalizes and formats manual multipliers", () => {
    expect(normalizeUsageWeight(20)).toBe(20);
    expect(normalizeUsageWeight("5")).toBe(5);
    expect(normalizeUsageWeight("2.5")).toBe(2.5);
    expect(normalizeUsageWeight(0)).toBeNull();
    expect(normalizeUsageWeight(-5)).toBeNull();
    expect(normalizeUsageWeight("abc")).toBeNull();
    expect(formatUsageWeight(20)).toBe("20x");
    expect(formatUsageWeight(2.5)).toBe("2.5x");
  });

  it("computes weighted remaining percent and restore percent for 20x + 1x + 1x", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    const sub2 = makeAccount({ key: "env:agy", displayName: "sub2", email: "sub2@example.com" });
    const sub = makeAccount({ key: "env:agy-sub", displayName: "sub", email: "sub@example.com" });
    const main = makeAccount({ key: "env:agy-main", displayName: "main", email: "main@example.com" });

    const sub2Window = {
      id: "gemini-weekly",
      kind: "weekly" as const,
      label: "Gemini · Weekly",
      usedPercent: 100,
      resetsAt: "2026-12-03T06:00:00.000Z",
      windowDurationMins: 7 * 24 * 60,
    };
    const subWindow = {
      id: "gemini-weekly",
      kind: "weekly" as const,
      label: "Gemini · Weekly",
      usedPercent: 95,
      resetsAt: "2026-12-03T11:00:00.000Z",
      windowDurationMins: 7 * 24 * 60,
    };
    const mainWindow = {
      id: "gemini-weekly",
      kind: "weekly" as const,
      label: "Gemini · Weekly",
      usedPercent: 0,
      windowDurationMins: 7 * 24 * 60,
    };

    const members = [
      { account: sub2, window: sub2Window, refillPercent: 100 },
      { account: sub, window: subWindow, refillPercent: 95 },
      { account: main, window: mainWindow, refillPercent: 0 },
    ];
    const pool: LimitPool = {
      driver: ProviderDriverKind.make("antigravity"),
      accounts: [sub2, sub, main],
      windows: [
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Gemini · Weekly",
          members,
          columns: members,
          usedPercent: 65,
          remainingPercent: 35,
          paceRemainingPercent: null,
          pace: "ahead",
          resets: [
            { member: members[0]!, at: Date.parse(sub2Window.resetsAt), restoresPercent: 33 },
            { member: members[1]!, at: Date.parse(subWindow.resetsAt), restoresPercent: 32 },
          ],
        },
      ],
    };

    const weights = { [usageWeightKey(main)]: 20 };
    const [weighted] = applyUsageWeights([pool], weights, now);
    const weekly = weighted!.windows[0]!;
    // (1*0 + 1*5 + 20*100) / 22 = 91.13 -> 91% remaining
    expect(weekly.remainingPercent).toBe(91);
    expect(weekly.usedPercent).toBe(9);
    // 1x account restoring 100% of itself restores 1/22 = 4.54 -> 5% of pool
    expect(weekly.resets[0]!.restoresPercent).toBe(5);
    expect(weekly.resets[1]!.restoresPercent).toBe(4);
    // Column order (soonest reset first) stays untouched
    expect(weekly.columns.map((c) => c.account.displayName)).toEqual(["sub2", "sub", "main"]);
  });

  it("builds proportional-with-min-width grid templates and clamped mobile flex shares", () => {
    const a = makeAccount({ key: "a" });
    const b = makeAccount({ key: "b" });
    const main = makeAccount({ key: "main" });
    const cols = [{ account: a }, { account: b }, { account: main }];

    expect(poolColumnGridTemplate(cols, undefined)).toBe("repeat(3, minmax(0, 1fr))");
    expect(poolColumnGridTemplate(cols, { main: 20 })).toBe(
      "minmax(min(7.5rem, 33%), 1fr) minmax(min(7.5rem, 33%), 1fr) minmax(min(7.5rem, 33%), 20fr)",
    );

    const equalFlex = poolColumnFlexWeights(cols, undefined);
    expect(equalFlex).toEqual([1 / 3, 1 / 3, 1 / 3]);

    const weightedFlex = poolColumnFlexWeights(cols, { main: 20 }, 0.14);
    expect(weightedFlex[0]).toBeCloseTo(0.14, 5);
    expect(weightedFlex[1]).toBeCloseTo(0.14, 5);
    expect(weightedFlex[2]).toBeCloseTo(0.72, 5);
  });

  it("allocates the same post-gap width to each forecast and its own label thresholds", () => {
    const accounts = ["small", "main"].map((key) => ({ account: makeAccount({ key }) }));
    const shares = poolColumnFlexWeights(accounts, { main: 20 });
    const { columns, gap } = mobilePoolLayout(shares, 496, true);
    expect(columns[0]!.width).toBeCloseTo((496 - gap) * 0.14);
    expect(columns[0]!.width + columns[1]!.width + gap).toBeCloseTo(496);
    expect(columns.map((column) => column.flex)).toEqual(shares);
    expect(columns[0]).toMatchObject({ inlineLabels: false, inlineReset: false, inlineName: false });
    expect(columns[1]).toMatchObject({ inlineLabels: true, inlineReset: true, inlineName: true });
    for (const [key, threshold] of [["inlineLabels", 96], ["inlineReset", 150], ["inlineName", 220]] as const) {
      const width = threshold * 2 + gap;
      expect(mobilePoolLayout([0.5, 0.5], width - 1, true).columns[0]![key]).toBe(false);
      expect(mobilePoolLayout([0.5, 0.5], width, true).columns[0]![key]).toBe(true);
      expect(mobilePoolLayout([0.5, 0.5], width, false).columns[0]![key]).toBe(false);
    }
  });

  it("resolves weights by email key first and falls back to account key", () => {
    const acc = makeAccount({ key: "env:1", email: "User@Example.com" });
    expect(resolveUsageWeight(acc, { "antigravity:user@example.com": 10 })).toBe(10);
    expect(resolveUsageWeight(acc, { "env:1": 5 })).toBe(5);
    expect(resolveUsageWeight(acc, undefined)).toBe(1);
  });
});

describe("rubatoAccountPrefs picker order and account names", () => {
  it("orders picker items by saved ids and appends new items in original order", () => {
    const items = [{ id: "rubato" }, { id: "agy-cli" }, { id: "agy-sub" }, { id: "agy-main" }];
    const ordered = orderPickerItems(items, ["rubato", "agy-main", "agy-cli"], (item) => item.id);
    expect(ordered.map((item) => item.id)).toEqual(["rubato", "agy-main", "agy-cli", "agy-sub"]);
    expect(reorderPickerIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
  });

  it("normalizes account names and applies custom names to Antigravity limit accounts", () => {
    expect(normalizeAccountName("  main  ")).toBe("main");
    expect(normalizeAccountName("   ")).toBeNull();

    const envId = "env-1" as EnvironmentId;
    const cliAccount = makeAccount({
      key: `${envId}:antigravity`,
      displayName: "Antigravity",
      redeem: { environmentId: envId, input: { instanceId: "antigravity" as ProviderInstanceId } },
    });
    const subAccount = makeAccount({
      key: `${envId}:antigravity-sub`,
      displayName: "Antigravity [sub]",
      redeem: { environmentId: envId, input: { instanceId: "antigravity-sub" as ProviderInstanceId } },
    });

    const claudeAccount = makeAccount({
      key: `${envId}:rubato:Claude · Sub`,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude · Sub",
    });

    const settingsByEnv = new Map([
      [
        envId,
        {
          providerInstances: {
            antigravity: {
              driver: "antigravity",
              environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }],
            },
            "antigravity-sub": {
              driver: "antigravity",
              environment: [
                { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
                { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
              ],
            },
          },
          rubatoAccountNames: {
            [AGY_CLI_ACCOUNT_KEY]: "sub",
            "antigravity-sub": "sub2",
            [`${envId}:rubato:Claude · Sub`]: "클로드 서브",
          },
        },
      ],
    ]);

    const renamed = applyAccountNamesToLimits([cliAccount, subAccount, claudeAccount], settingsByEnv);
    expect(renamed.map((account) => account.displayName)).toEqual(["sub", "sub2", "클로드 서브"]);
  });
});
