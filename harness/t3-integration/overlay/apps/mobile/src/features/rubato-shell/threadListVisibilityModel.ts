import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { importedWorkSessionId, type CompanionWorkStore } from "@t3tools/shared/rubatoCompanionWorkThreads";

interface ProjectRef {
  readonly environmentId: string;
  readonly projectId: string;
}

export interface ListThread extends ProjectRef {
  readonly id: string;
  readonly source: Pick<OrchestrationV2ThreadShell, "rubatoListRole">;
}

// Older shells did not carry a role. Remember their answers by session, never an
// environment-wide "ready" flag that would admit a new import before its own check.
export type CheckedImports = ReadonlyMap<string, ReadonlyMap<string, "ordinary" | "companion">>;

export function decodeCheckedImports(raw: string | null): CheckedImports {
  try {
    if (!raw) return new Map();
    const result = new Map<string, Map<string, "ordinary" | "companion">>();
    for (const [environment, entries] of JSON.parse(raw)) {
      if (typeof environment !== "string") continue;
      const roles = new Map<string, "ordinary" | "companion">();
      for (const [id, role] of entries) {
        if (typeof id === "string" && (role === "ordinary" || role === "companion")) roles.set(id, role);
      }
      result.set(environment, roles);
    }
    return result;
  } catch {
    return new Map();
  }
}

export function encodeCheckedImports(checked: CheckedImports) {
  return JSON.stringify([...checked].map(([environment, roles]) => [environment, [...roles]]));
}

export function unclassifiedImports(threads: readonly ListThread[]) {
  const ids = new Map<string, string[]>();
  for (const thread of threads) {
    if (thread.source.rubatoListRole) continue;
    const id = importedWorkSessionId(thread.id);
    if (!id) continue;
    const group = ids.get(thread.environmentId);
    if (group) group.push(id);
    else ids.set(thread.environmentId, [id]);
  }
  return ids;
}

/** Settlement stays on the same shell; the list partitions it after project and work filtering. */
export function visibleThreadList<T extends ListThread>(
  threads: readonly T[],
  work: CompanionWorkStore & { readonly checked: CheckedImports },
  showLeads: boolean,
  hidden: ReadonlySet<string>,
  preferencesReady: boolean,
) {
  if (!preferencesReady) return { threads: [] as readonly T[], pending: true };
  let pending = false;
  const listed = threads.filter((thread) => {
    const { environmentId, source } = thread;
    if (hidden.has(projectKey(thread)) || source.rubatoListRole === "room") return false;
    const id = importedWorkSessionId(thread.id);
    if (!id) return showLeads || source.rubatoListRole !== "companion";
    const placements = work.placements.get(environmentId);
    const launched = work.launches.get(environmentId)?.has(id);
    // The shell already accounts for promotions. A newer room history also knows
    // about launches predating the inventory mark; respect it once moves are known.
    const role = placements?.[id]?.mode ?? (launched && placements ? "companion" : source.rubatoListRole) ??
      (launched ? "companion" : work.checked.get(environmentId)?.get(id));
    if (!role) {
      pending = true;
      return false;
    }
    return showLeads || role === "ordinary";
  });
  return { threads: listed.length === threads.length ? threads : listed, pending };
}

export const projectKey = (project: ProjectRef) => `${project.environmentId}:${project.projectId}`;

export function visibleProjects<T extends ProjectRef>(items: readonly T[], hidden: ReadonlySet<string>): readonly T[] {
  return hidden.size === 0 ? items : items.filter((item) => !hidden.has(projectKey(item)));
}

export function toggleProjectVisibility(previous: readonly string[], keys: readonly string[]): string[] {
  const next = new Set(previous);
  const show = keys.every((key) => next.has(key));
  for (const key of keys) {
    if (show) next.delete(key);
    else next.add(key);
  }
  return [...next];
}

/** Copy the published index at most once for a companion's whole launch history. */
export function mergeCompanionOrigins(
  previous: ReadonlyMap<string, string> | undefined,
  companionId: string,
  ids: readonly string[],
): ReadonlyMap<string, string> | undefined {
  let next: Map<string, string> | undefined;
  for (const id of ids) {
    if ((next ?? previous)?.get(id) === companionId) continue;
    next ??= new Map(previous);
    next.set(id, companionId);
  }
  return next ?? previous;
}
