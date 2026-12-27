import { describe, expect, it } from "vite-plus/test";
import {
  type ListThread, decodeCheckedImports, encodeCheckedImports, mergeCompanionOrigins,
  toggleProjectVisibility, unclassifiedImports, visibleProjects, visibleThreadList,
} from "./threadListVisibilityModel";

const row = (id: string, role?: ListThread["source"]["rubatoListRole"], environmentId = "mac") => ({
  id, environmentId, projectId: "p", source: role ? { rubatoListRole: role } : {},
});
const empty = { launches: new Map(), origins: new Map(), placements: new Map(), checked: new Map() };

describe("first visible thread list", () => {
  const normal = row("native");
  const room = row("import:pi:room", "room");
  const lead = row("import:pi:lead", "companion");
  const promoted = row("import:agy:kept", "ordinary");
  const rows = [normal, room, lead, promoted];

  it("uses the cached shell before any HTTP answers and never exposes rooms, even with show enabled", () => {
    expect(visibleThreadList(rows, empty, false, new Set(), false)).toEqual({ threads: [], pending: true });
    expect(visibleThreadList(rows, empty, false, new Set(), true)).toEqual({ threads: [normal, promoted], pending: false });
    expect(visibleThreadList(rows, empty, true, new Set(), true).threads).toEqual([normal, lead, promoted]);
    expect(visibleThreadList(rows, empty, true, new Set(["mac:p"]), true).threads).toEqual([]);
    expect(unclassifiedImports(rows).size).toBe(0);
  });

  it("keeps the same row objects and applies explicit moves in either direction", () => {
    const work = { ...empty, placements: new Map([["mac", {
      kept: { mode: "companion", companionId: "other" }, lead: { mode: "ordinary", companionId: "segno" },
    } as const]]) };
    const result = visibleThreadList(rows, work, false, new Set(), true);
    expect(result.threads).toEqual([normal, lead]);
    expect(result.threads[0]).toBe(normal);
    const unchanged = [normal, promoted];
    expect(visibleThreadList(unchanged, empty, false, new Set(), true).threads).toBe(unchanged);
  });

  it("restores only checked legacy imports, not a whole machine, and rejects a corrupt cache", () => {
    const local = row("import:pi:a");
    const unknown = row("import:agy:b");
    const remote = row(local.id, undefined, "other");
    const legacy = [local, remote, unknown, row(lead.id)];
    const saved = encodeCheckedImports(new Map([["mac", new Map([["a", "ordinary"], ["lead", "companion"]])]]));
    expect(visibleThreadList(legacy, { ...empty, checked: decodeCheckedImports(saved) }, false, new Set(), true))
      .toEqual({ threads: [local], pending: true });
    expect(visibleThreadList(legacy, { ...empty, checked: decodeCheckedImports("broken") }, false, new Set(), true))
      .toEqual({ threads: [], pending: true });
    expect(unclassifiedImports(legacy)).toEqual(new Map([["mac", ["a", "b", "lead"]], ["other", ["a"]]]));
  });
});

describe("thread list visibility", () => {
  it("hides scoped projects without hiding the same project identifier on another Mac", () => {
    const a = { environmentId: "mac-a", projectId: "p1" };
    const b = { environmentId: "mac-b", projectId: "p1" };
    expect(visibleProjects([a, b], new Set(["mac-a:p1"]))).toEqual([b]);
  });

  it("toggles an entire project group without losing other hidden projects", () => {
    const hidden = toggleProjectVisibility(["c", "a"], ["a", "b"]);
    expect(hidden).toEqual(["c", "a", "b"]);
    expect(toggleProjectVisibility(hidden, ["a", "b"])).toEqual(["c"]);
  });

  it("merges a complete launch history without changing older snapshots or republishing unchanged IDs", () => {
    const history = Array.from({ length: 500 }, (_, i) => `launch-${i}`);
    expect(mergeCompanionOrigins(undefined, "first", [])).toBeUndefined();
    const first = mergeCompanionOrigins(undefined, "first", history)!;
    expect(first.size).toBe(history.length);
    expect(mergeCompanionOrigins(first, "first", history)).toBe(first);

    const moved = mergeCompanionOrigins(first, "second", ["launch-1", "launch-1", "new"])!;
    expect(moved.get("launch-0")).toBe("first");
    expect(moved.get("launch-1")).toBe("second");
    expect(moved.get("new")).toBe("second");
    expect(moved.size).toBe(history.length + 1);
    expect(first.get("launch-1")).toBe("first");
    expect(first.has("new")).toBe(false);
  });
});
