import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { useClientSettings } from "../../hooks/useSettings";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { threadGroupDestinations } from "../Sidebar.logic";
import { useRubatoHomeHiddenProjects } from "./RubatoHomeProjectFilter";
import {
  scopedNewThreadProjectRef,
  selectRecentThreads,
  withoutHiddenProjects,
} from "./rubatoProjectRail.logic";
import { clampRecentLimit } from "./rubatoSidebarBlocks";
import {
  resolveGroupNewThreadProjectRef,
  useRubatoGroupScopeState,
  useRubatoThreadGroups,
} from "./rubatoThreadGroupScope";

// The home filter never applies to search, an explicit project or a focused group.
// Recent shows the home inbox even when a different project is in focus.
export function useRubatoSidebarScope(input: {
  projectScopeKey: string | null;
  projectGroups: readonly SidebarProjectSnapshot[];
  scopedProjectGroups: readonly SidebarProjectSnapshot[];
  allProjects: boolean;
  listedThreads: readonly EnvironmentThreadShell[];
}) {
  const { hidden } = useRubatoHomeHiddenProjects();
  const limit = useClientSettings((settings) => settings.rubatoRecentLimit);
  const group = useRubatoGroupScopeState(useRubatoThreadGroups(), input.projectScopeKey);
  const project =
    input.scopedProjectGroups.length === 1 ? (input.scopedProjectGroups[0] ?? null) : null;
  const home = (threads: readonly EnvironmentThreadShell[]) =>
    withoutHiddenProjects(threads, input.projectGroups, hidden);
  return {
    group,
    project,
    threads: group
      ? input.listedThreads.filter((thread) => thread.group?.id === group.group.id)
      : input.allProjects
        ? home(input.listedThreads)
        : input.listedThreads,
    recent(options: {
      threads: readonly EnvironmentThreadShell[];
      serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
      workingShelfEnabled: boolean;
      returnedAt: Parameters<typeof selectRecentThreads>[0]["returnedAt"];
      delegatedUnderParent: ReadonlySet<string>;
    }) {
      if (input.allProjects) return [];
      const capabilities = (thread: EnvironmentThreadShell) =>
        options.serverConfigs.get(thread.environmentId)?.environment.capabilities;
      return selectRecentThreads({
        threads: home(options.threads),
        supportsSettlement: (thread) => capabilities(thread)?.threadSettlement === true,
        supportsSnooze: (thread) => capabilities(thread)?.threadSnooze === true,
        workingShelfEnabled: options.workingShelfEnabled,
        returnedAt: options.workingShelfEnabled ? options.returnedAt : undefined,
        now: new Date().toISOString(),
        limit: clampRecentLimit(limit),
        delegatedUnderParent: options.delegatedUnderParent,
      });
    },
    newThread(
      contextProjectRef: ScopedProjectRef | null,
      destinations: (id: string) => ReturnType<typeof threadGroupDestinations>,
    ) {
      if (group) {
        const projectRef = resolveGroupNewThreadProjectRef({
          destinations: destinations(group.group.id),
          contextProjectRef,
        });
        if (projectRef) return { projectRef, options: { group: group.group } };
      }
      const projectRef = scopedNewThreadProjectRef({ group: project, contextProjectRef });
      return projectRef ? { projectRef, options: undefined } : null;
    },
  };
}
