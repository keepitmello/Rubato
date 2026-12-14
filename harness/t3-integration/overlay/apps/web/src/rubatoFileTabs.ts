import type { RightPanelSurface, ThreadRightPanelState } from "./rightPanelStore";

/**
 * Keeps open workspace file tabs synchronized when the explorer renames or
 * moves entries to the trash (preview/keep tabs are handled natively by T3).
 */
export type FileSurface = Extract<RightPanelSurface, { kind: "file" }>;

const isWorkspaceFile = (surface: RightPanelSurface): surface is FileSurface =>
  surface.kind === "file" && surface.attachment === undefined;

const within = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** Moves the tabs of `from` (a file, or a folder and everything in it) to `to`. */
export function renameFileSurfaces(
  state: ThreadRightPanelState,
  from: string,
  to: string,
): ThreadRightPanelState {
  const renamedIds = new Map<string, string>();
  const surfaces = state.surfaces.map((entry): RightPanelSurface => {
    if (!isWorkspaceFile(entry) || !within(entry.relativePath, from)) return entry;
    const relativePath = `${to}${entry.relativePath.slice(from.length)}`;
    const id = `file:${relativePath}` as const;
    renamedIds.set(entry.id, id);
    return { ...entry, id, relativePath };
  });
  if (renamedIds.size === 0) return state;
  return {
    ...state,
    surfaces,
    activeSurfaceId:
      state.activeSurfaceId === null
        ? null
        : (renamedIds.get(state.activeSurfaceId) ?? state.activeSurfaceId),
  };
}

/** Closes the tabs of a deleted file, or of a deleted folder and everything in it. */
export function closeFileSurfaces(
  state: ThreadRightPanelState,
  relativePath: string,
): ThreadRightPanelState {
  const closes = (entry: RightPanelSurface) =>
    isWorkspaceFile(entry) && within(entry.relativePath, relativePath);
  const surfaces = state.surfaces.filter((entry) => !closes(entry));
  if (surfaces.length === state.surfaces.length) return state;
  const activeIndex = state.surfaces.findIndex((entry) => entry.id === state.activeSurfaceId);
  const active = state.surfaces[activeIndex];
  let activeSurfaceId = state.activeSurfaceId;
  if (active !== undefined && closes(active)) {
    // The nearest tab that stays, looking right first, as closing one tab does.
    const after = state.surfaces.slice(activeIndex + 1).find((entry) => !closes(entry));
    const before = state.surfaces
      .slice(0, activeIndex)
      .toReversed()
      .find((entry) => !closes(entry));
    activeSurfaceId = (after ?? before)?.id ?? null;
  }
  return {
    ...state,
    isOpen: surfaces.length > 0 && state.isOpen,
    surfaces,
    activeSurfaceId,
  };
}
