import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { importedWorkSessionId, type CompanionThreadPlacements } from "@t3tools/shared/rubatoCompanionWorkThreads";
import type { PiBridge, PiSummary } from "./provider/Drivers/RubatoPiDriver.ts";

// Like lead-sessions, this is the server's running Pi bridge inventory. Missing
// imports (including sessions still waiting for a handoff) are not negative hits.
export function makeListRoles() {
  const sessions = new Map<string, NonNullable<OrchestrationV2ThreadShell["rubatoListRole"]>>();
  let rooms = new Set<string>();
  let bridge: Pick<PiBridge, "threadPlacements"> | undefined;
  let placements: CompanionThreadPlacements | undefined;
  function refresh() {
    try { placements = bridge?.threadPlacements?.(); }
    catch { placements = undefined; }
  }
  function role(id: string): OrchestrationV2ThreadShell["rubatoListRole"] {
    if (!bridge) return undefined;
    if (rooms.has(id)) return "room";
    const sessionId = importedWorkSessionId(id);
    if (!sessionId) return "ordinary";
    const entry = sessions.get(sessionId);
    if (entry === "room") return "room";
    if (!entry || !placements) return undefined;
    return placements[sessionId]?.mode ?? entry;
  }
  function row<T extends { readonly id: string }>(thread: T): T & Pick<OrchestrationV2ThreadShell, "rubatoListRole"> {
    const rubatoListRole = role(thread.id);
    return rubatoListRole ? { ...thread, rubatoListRole } : thread;
  }
  return {
    publish(entries: ReadonlyArray<Pick<PiSummary, "sessionId" | "companion" | "companionLead">>,
      indexedRooms: ReadonlyMap<string, string>, source: Pick<PiBridge, "threadPlacements">,
      launches: readonly string[] | null) {
      sessions.clear();
      for (const entry of entries) {
        if (entry.companion) sessions.set(entry.sessionId, "room");
        else if (entry.companionLead) sessions.set(entry.sessionId, "companion");
        else if (launches) sessions.set(entry.sessionId, "ordinary");
      }
      for (const id of launches ?? []) {
        if (sessions.get(id) !== "room") sessions.set(id, "companion");
      }
      rooms = new Set(indexedRooms.values());
      bridge = source;
      refresh();
    },
    clear() {
      sessions.clear();
      rooms.clear();
      bridge = undefined;
      placements = undefined;
    },
    // A promotion can land between inventory passes. Read once per snapshot,
    // after the SQL transaction. Live rows only consult the in-memory index.
    snapshot(threads: ReadonlyArray<OrchestrationV2ThreadShell>) {
      refresh();
      return threads.map(row);
    },
    row,
  };
}

export const rubatoListRoles = makeListRoles();
