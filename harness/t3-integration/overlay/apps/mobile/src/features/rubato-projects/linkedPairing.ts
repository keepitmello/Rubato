import type { LinkedEnvironmentConnection } from "@t3tools/client-runtime/linked-thread";
import { peerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";

// The same machine may be advertised by several hosts. A manual tap joins an
// ongoing attempt but can retry a completed failure without waiting for focus.
export function createLinkedPairing(storage: {
  getItemSync(key: string): string | null;
  setItemSync(key: string, value: string): void;
}) {
  const key = (id: EnvironmentId) => `rubato:removed-environment:${id}`;
  function isRemoved(id: EnvironmentId) {
    try {
      return storage.getItemSync(key(id)) !== null;
    } catch {
      return true; // Never assume consent if local preferences are unreadable.
    }
  }
  const attempted = new Set<EnvironmentId>();
  const pending = new Map<EnvironmentId, Promise<LinkedEnvironmentConnection>>();
  return {
    isRemoved,
    foreground: () => attempted.clear(),
    removed(id: EnvironmentId) {
      storage.setItemSync(key(id), "1");
    },
    connect(link: PeerLinkSummary, paired: boolean, manual: boolean,
      start: () => Promise<LinkedEnvironmentConnection>) {
      const id = link.environmentId;
      if (paired) return;
      const running = pending.get(id);
      if (running) return running;
      if (!manual) {
        if (attempted.has(id) || link.access !== "full-access" ||
            peerLinkHealth(link, DateTime.nowUnsafe()).kind !== "reachable") return;
        if (isRemoved(id)) return;
      }
      attempted.add(id);
      const work = start().catch((): LinkedEnvironmentConnection => ({
        type: "manual", label: link.label, host: null,
      })).finally(() => pending.delete(id));
      pending.set(id, work);
      return work;
    },
  };
}
