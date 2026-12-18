import type { ClientSettings, DesktopBridge } from "@t3tools/contracts";

// One preload per window. The web store serializes its reads and writes but
// hands us full snapshots. Only send fields changed since *this window's* last
// read/write. Electron's context bridge clones nested values on each call.
export function desktopSettingsPersistence(
  read: () => Promise<ClientSettings>,
  patch: (changes: Partial<ClientSettings>) => Promise<void>,
  subscribe: (invalidate: () => void) => void,
): Pick<DesktopBridge, "getClientSettings" | "setClientSettings"> {
  let previous: ClientSettings | undefined;
  // Reuse the web store's cross-tab invalidation and queued reread. A null key
  // signals a full refresh; this never writes browser storage or the file.
  subscribe(() => window.dispatchEvent(new StorageEvent("storage")));
  return {
    async getClientSettings() {
      previous = await read();
      return previous;
    },
    async setClientSettings(next) {
      const base = previous ?? await read();
      const changed = new Set([...Object.keys(base), ...Object.keys(next)] as (keyof ClientSettings)[]);
      const entries = [...changed].filter((key) => JSON.stringify(base[key]) !== JSON.stringify(next[key]));
      if (entries.length) await patch(Object.fromEntries(entries.map((key) => [key, next[key]])));
      previous = next;
    },
  };
}
