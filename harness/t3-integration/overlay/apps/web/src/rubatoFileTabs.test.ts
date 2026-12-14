import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface, ThreadRightPanelState } from "./rightPanelStore";
import {
  closeFileSurfaces,
  type FileSurface,
  renameFileSurfaces,
} from "./rubatoFileTabs";

const file = (relativePath: string): FileSurface => ({
  id: `file:${relativePath}`,
  kind: "file",
  relativePath,
  revealLine: null,
  revealRequestId: 1,
});
const terminal: RightPanelSurface = {
  id: "terminal:t",
  kind: "terminal",
  resourceId: "t",
  terminalIds: ["t"],
  activeTerminalId: "t",
};
const ids = (surfaces: readonly RightPanelSurface[]) => surfaces.map((entry) => entry.id);
const state = (surfaces: RightPanelSurface[], active: string | null): ThreadRightPanelState => ({
  isOpen: true,
  activeSurfaceId: active,
  surfaces,
});

describe("file tabs", () => {
  it("follows a folder rename into its open tabs and the active tab", () => {
    const current = state(
      [file("docs/a.md"), file("docs/sub/b.md"), file("docsx/c.md"), terminal],
      "file:docs/sub/b.md",
    );
    const next = renameFileSurfaces(current, "docs", "notes");
    expect(ids(next.surfaces)).toEqual([
      "file:notes/a.md",
      "file:notes/sub/b.md",
      "file:docsx/c.md",
      "terminal:t",
    ]);
    expect(next.activeSurfaceId).toBe("file:notes/sub/b.md");
  });

  it("closes the tabs of a deleted folder and activates the next remaining tab", () => {
    const current = state(
      [file("x.md"), file("docs/a.md"), file("docs/b.md"), terminal],
      "file:docs/a.md",
    );
    const next = closeFileSurfaces(current, "docs");
    expect(ids(next.surfaces)).toEqual(["file:x.md", "terminal:t"]);
    expect(next.activeSurfaceId).toBe("terminal:t");
    expect(closeFileSurfaces(next, "docs")).toBe(next);
  });
});
