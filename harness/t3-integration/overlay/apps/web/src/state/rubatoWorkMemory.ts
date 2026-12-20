import type { WorkLocations } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { uiText } from "../rubatoI18n";
import { useClientSettings } from "../hooks/useSettings";
import { readPrimaryEnvironmentId, useEnvironments } from "./environments";
import { postRubato } from "./rubatoHttp";
import { readPreparedConnection } from "./session";

function preparedForMemory(id: string) {
  const env = id as EnvironmentId;
  const prepared = readPreparedConnection(env);
  // Never fall back to the desktop credential on a secondary connection.
  return prepared && prepared.httpAuthorization?._tag !== "Dpop" &&
    (id === readPrimaryEnvironmentId() || prepared.httpAuthorization) ? env : null;
}

export function memoryPost<T>(id: string, action: string, body: Record<string, unknown>) {
  const env = preparedForMemory(id);
  if (!env) return Promise.reject(new Error("Device unavailable."));
  return postRubato<T>(env, "/rubato/memory", `work-${action}`, body, "shared memory",
    AbortSignal.timeout(action === "execute" ? 120_000 : 10_000));
}

type Pair = { hostId: string; clientId: string; folders: { id: string; host: ScopedProjectRef; client: ScopedProjectRef }[] };

// Only saved associations count. Neither Git grouping nor the selected default
// decides which machine holds a project's existing memory.
function workMemoryPairs(links: WorkLocations) {
  const pairs = new Map<string, Pair>();
  for (const { key, members } of links) {
    const [host, ...clients] = members;
    if (!host) continue;
    const hostId = host.environmentId;
    for (const client of clients) {
      const clientId = client.environmentId;
      if (hostId === clientId) continue;
      const id = JSON.stringify([hostId, clientId]);
      const pair: Pair = pairs.get(id) ?? { hostId, clientId, folders: [] };
      pair.folders.push({ id: key, host, client });
      pairs.set(id, pair);
    }
  }
  for (const pair of pairs.values()) pair.folders.sort((a, b) => a.id.localeCompare(b.id));
  return pairs;
}

export function useWorkMemoryLinks() {
  const { environments } = useEnvironments();
  const links = useClientSettings(s => s.rubatoWorkLocations);
  const online = new Set<string>(environments.filter(env => env.connection.phase === "connected").map(env => env.environmentId));
  return [...workMemoryPairs(links)].map(([id, { hostId, clientId, folders }]) => ({
    id, host: hostId, client: clientId, projects: JSON.stringify(folders.map(p => p.id)),
    connected: online.has(hostId) && online.has(clientId),
  }));
}

export async function syncWorkMemory(before: WorkLocations, after: WorkLocations,
  projects: readonly { environmentId: string; id: string; workspaceRoot: string }[]) {
  const previous = workMemoryPairs(before);
  const next = workMemoryPairs(after);
  const changed = [...new Set([...previous.keys(), ...next.keys()])].filter(key =>
    JSON.stringify(previous.get(key)) !== JSON.stringify(next.get(key)));
  const unavailable = () => new Error(uiText("Check the folder and device connection."));
  // A device cannot read two different user stores. Reject an opposite-origin
  // project before changing either end of an existing link.
  const sources = new Map<string, string>();
  for (const { hostId, clientId } of next.values()) {
    for (const device of [hostId, clientId]) {
      if (sources.has(device) && sources.get(device) !== hostId)
        throw new Error(uiText("These devices already use a different source for user memory."));
      sources.set(device, hostId);
    }
  }
  function folder(ref: ScopedProjectRef) {
    const project = projects.find(p => p.environmentId === ref.environmentId && p.id === ref.projectId);
    if (!project?.workspaceRoot) throw unavailable();
    return project.workspaceRoot;
  }
  const changes = changed.map(key => {
    const { hostId, clientId } = next.get(key) ?? previous.get(key)!;
    if (!preparedForMemory(hostId) || !preparedForMemory(clientId)) throw unavailable();
    let removed: unknown;
    let undoNeeded = false;
    function update(pair: Pair | undefined, prior: Pair | undefined, rollback = false) {
      const host = (pair?.folders ?? []).map(p => ({ id: p.id, cwd: folder(p.host) }));
      const client = (pair?.folders ?? []).map(p => ({ id: p.id, cwd: folder(p.client) }));
      const expectedHost = (prior?.folders ?? []).map(p => ({ id: p.id, cwd: folder(p.host) }));
      const expectedClient = (prior?.folders ?? []).map(p => ({ id: p.id, cwd: folder(p.client) }));
      return async () => {
        if (rollback && !undoNeeded) return;
        const result = await memoryPost<{ route: unknown; removed?: unknown; unchanged?: boolean }>(hostId, "link",
          { hostId, clientId, projects: host, expected: expectedHost, ...(removed ? { restore: removed } : {}) });
        undoNeeded = !result.unchanged;
        // If the work device disappears mid-reset it still has the old packet key.
        // Preserve it only until both calls complete, never in client settings.
        removed = result.removed;
        const { route } = result;
        await memoryPost(clientId, "link", { hostId, clientId, projects: client, expected: expectedClient, route });
      };
    }
    return { apply: update(next.get(key), previous.get(key)), undo: update(previous.get(key), next.get(key), true) };
  });
  const applied: typeof changes = [];
  try {
    for (const change of changes) {
      applied.push(change);
      await change.apply();
    }
  } catch {
    for (const change of applied.reverse()) await change.undo().catch(() => {});
    throw unavailable();
  }
}
