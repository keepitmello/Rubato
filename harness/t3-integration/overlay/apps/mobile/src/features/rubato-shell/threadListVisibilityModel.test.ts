import { describe, expect, it } from "vite-plus/test";
import { mergeCompanionOrigins, toggleProjectVisibility, visibleProjects } from "./threadListVisibilityModel";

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
