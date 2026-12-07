// The phone's project list (project-list-edits.mjs): what Choose project and Settings > Projects
// show and what a swipe removes. Both list the same projects in the same order, so a project
// removed in one is gone from the other and from the Mac, which removes the same server entry.
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

export interface ListedProjectScope {
  readonly key: string;
  readonly title: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}

/**
 * The projects a person picks from: open ones, pinned first, without the No project home (it has
 * its own row and is not something to remove).
 */
export function listedProjectScopes<S extends ListedProjectScope>(
  scopes: ReadonlyArray<S>,
  scratchRootOf: (project: EnvironmentProject) => string | null | undefined,
): S[] {
  return pickableProjectGroups(scopes).filter(
    (scope) => !scope.projects.every((project) => isScratchProject(project, scratchRootOf(project) ?? undefined)),
  );
}
