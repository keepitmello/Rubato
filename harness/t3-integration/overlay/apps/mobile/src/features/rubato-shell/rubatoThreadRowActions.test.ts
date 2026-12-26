import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { buildRubatoThreadRowActions } from "./rubatoThreadRowActions";

function makeThread(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: "env-1",
    id: "thread-1",
    title: "sample",
    watchLater: false,
    pinnedAt: null,
    settledAt: null,
    unsettledAt: null,
    runtime: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("buildRubatoThreadRowActions", () => {
  it("exposes six flat long-press actions with no delete or subactions", () => {
    const row = buildRubatoThreadRowActions({
      thread: makeThread(),
      variant: "card",
      inFolder: false,
      groupEnd: false,
      snoozedRow: false,
      canOperateThread: true,
      triageOnly: false,
      settlementSupported: true,
      pinningSupported: true,
      copy: (key) => key,
      onWatchLater: async () => {},
      onSettleThread: () => {},
      onUnsettleThread: () => {},
      onPinThread: () => {},
      onUnpinThread: () => {},
      onRenameThread: () => {},
      onArchiveThread: () => {},
    });
    expect(row.menuActions.map((a) => a.id)).toEqual([
      "settle",
      "watch-later",
      "pin",
      "select",
      "rename",
      "archive",
    ]);
    expect(row.menuActions.every((a) => !("subactions" in a))).toBe(true);
  });

  it.each([
    ["card", false, true, "Settle", "Later"],
    ["folder", true, true, "Settle", "Unsave"],
    ["slim", false, true, "Unsettle", "Later"],
    ["folder", true, false, "Unsave", undefined],
  ] as const)(
    "routes full swipe and second button for %s (watchLater=%s, settle=%s)",
    (variant, watchLater, settlementSupported, first, second) => {
      const calls: Array<[string, EnvironmentThreadShell]> = [];
      const thread = makeThread({ watchLater });
      const row = buildRubatoThreadRowActions({
        thread,
        variant,
        inFolder: variant === "folder",
        groupEnd: true,
        snoozedRow: false,
        canOperateThread: true,
        triageOnly: false,
        settlementSupported,
        pinningSupported: true,
        copy: (key) => key,
        onWatchLater: async ([t], save) => {
          if (t) calls.push([save ? "Later" : "Unsave", t]);
        },
        onSettleThread: (t) => {
          calls.push(["Settle", t]);
        },
        onUnsettleThread: (t) => {
          calls.push(["Unsettle", t]);
        },
        onPinThread: () => {},
        onUnpinThread: () => {},
        onRenameThread: () => {},
        onArchiveThread: () => {},
      });
      expect([row.primaryAction?.label, row.secondaryAction?.label]).toEqual([first, second]);
      row.primaryAction?.onPress();
      row.secondaryAction?.onPress();
      expect(calls).toEqual([first, second].filter(Boolean).map((l) => [l, thread]));
      expect(row.savedChild).toBe(watchLater && variant === "folder");
      expect(row.drawerGap).toBe(watchLater && variant === "folder" ? "mb-2" : undefined);
    },
  );
});
