import type { EnvironmentId, ProjectId, ThreadGroup } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildRubatoThreadGroupItems,
  resolveGroupNewThreadProjectRef,
} from "./rubatoThreadGroupScope";

const envA = "env-a" as EnvironmentId;
const projA = "proj-a" as ProjectId;
const projB = "proj-b" as ProjectId;

function thread(input: {
  group?: ThreadGroup | null;
  archivedAt?: string | null;
  settledOverride?: "settled" | "active" | null;
}) {
  return {
    group: input.group ?? null,
    archivedAt: input.archivedAt ?? null,
    settledOverride: input.settledOverride ?? null,
  };
}

describe("buildRubatoThreadGroupItems", () => {
  it("groups unarchived threads, counts active vs total, and prefers a member icon", () => {
    const gReleasePlain: ThreadGroup = { id: "g-release", name: "Release" };
    const gReleaseIcon: ThreadGroup = {
      id: "g-release",
      name: "Release",
      icon: { kind: "lucide", name: "rocket", color: "blue" },
    };
    const gAccount: ThreadGroup = { id: "g-account", name: "Account" };
    const gArchived: ThreadGroup = { id: "g-archived", name: "Archived Only" };
    const gSettled: ThreadGroup = { id: "g-settled", name: "Settled Only" };

    const result = buildRubatoThreadGroupItems([
      thread({ group: gReleasePlain }),
      thread({ group: gReleaseIcon, settledOverride: "settled" }),
      thread({ group: gAccount }),
      thread({ group: gArchived, archivedAt: "2026-12-01T00:00:00.000Z" }),
      thread({ group: gSettled, settledOverride: "settled" }),
      thread({ group: null }),
    ]);

    // Sorted by name; all-settled and archived-only groups are left out of the picker list.
    expect(result.groups.map((item) => item.group.id)).toEqual(["g-account", "g-release"]);
    const release = result.byId.get("g-release");
    expect(release?.group.icon).toEqual(gReleaseIcon.icon);
    expect(release?.activeCount).toBe(1);
    expect(release?.totalCount).toBe(2);
    // All-settled groups stay in byId so an active focus view does not disappear mid-session.
    expect(result.byId.get("g-settled")?.activeCount).toBe(0);
    expect(result.byId.get("g-settled")?.totalCount).toBe(1);
    expect(result.byId.has("g-archived")).toBe(false);
  });

  it("keeps an all-settled group in the list while it is the currently scoped group", () => {
    const gSettled: ThreadGroup = { id: "g-settled", name: "Done Batch" };
    const result = buildRubatoThreadGroupItems(
      [thread({ group: gSettled, settledOverride: "settled" })],
      "g-settled",
    );
    expect(result.groups.map((item) => item.group.id)).toEqual(["g-settled"]);
    expect(result.groups[0]?.activeCount).toBe(0);
    expect(result.groups[0]?.totalCount).toBe(1);
  });
});

describe("resolveGroupNewThreadProjectRef", () => {
  it("prefers the context project when it is one of the group's destinations", () => {
    const refA = { environmentId: envA, projectId: projA };
    const refB = { environmentId: envA, projectId: projB };
    expect(
      resolveGroupNewThreadProjectRef({
        destinations: [{ projectRef: refA }, { projectRef: refB }],
        contextProjectRef: refB,
      }),
    ).toEqual(refB);
  });

  it("falls back to the leading destination when the context project is outside the group", () => {
    const refA = { environmentId: envA, projectId: projA };
    const refB = { environmentId: envA, projectId: projB };
    expect(
      resolveGroupNewThreadProjectRef({
        destinations: [{ projectRef: refA }],
        contextProjectRef: refB,
      }),
    ).toEqual(refA);
  });

  it("returns null when the group has no available destinations", () => {
    expect(
      resolveGroupNewThreadProjectRef({
        destinations: [],
        contextProjectRef: { environmentId: envA, projectId: projA },
      }),
    ).toBeNull();
  });
});
