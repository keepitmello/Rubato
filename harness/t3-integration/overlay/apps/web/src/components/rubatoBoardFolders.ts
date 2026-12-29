import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo } from "react";

import { usePrimaryEnvironmentId } from "../state/environments";
import { useProjects } from "../state/entities";

/** Folder paths belong to a single server, even when two checkouts share the same path. */
export function useBoardFolders(requested?: EnvironmentId | null) {
  const primary = usePrimaryEnvironmentId();
  const environmentId = requested ?? primary;
  const projects = useProjects();
  return useMemo(() => {
    const byEnvironment = new Map<EnvironmentId, string[]>();
    for (const project of projects) {
      if (!project.workspaceRoot) continue;
      const folders = byEnvironment.get(project.environmentId) ?? [];
      if (!folders.includes(project.workspaceRoot)) folders.push(project.workspaceRoot);
      byEnvironment.set(project.environmentId, folders);
    }
    const folders = environmentId ? byEnvironment.get(environmentId) ?? [] : [];
    if (environmentId) byEnvironment.delete(environmentId);
    return { environmentId, folders, peers: byEnvironment };
  }, [environmentId, projects]);
}
