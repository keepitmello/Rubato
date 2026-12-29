import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";
import { appAtomRegistry } from "../../state/atom-registry";
import { awaitPrepared, rubatoFetch } from "../companions/rubatoHttp";
import { decodeDesktopLocations, workLocationsAtom } from "./mobileWorkLocations";

export function useDesktopWorkLocations(id: EnvironmentId, foreground: number) {
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 15_000);
    async function read() {
      const prepared = await awaitPrepared(id, 5000, signal);
      if (!prepared || signal.aborted) return;
      const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/desktop/client`;
      const response = await rubatoFetch(prepared, url, { method: "GET", signal });
      if (!response.ok) return;
      const { values } = decodeDesktopLocations(await response.json());
      if (signal.aborted) return;
      const next = new Map(appAtomRegistry.get(workLocationsAtom));
      next.set(id, values.rubatoWorkLocations);
      appAtomRegistry.set(workLocationsAtom, next);
    }
    // A non-Rubato host need not expose desktop settings.
    void read().catch(() => {}).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [id, foreground]);
  useEffect(() => () => {
    const next = new Map(appAtomRegistry.get(workLocationsAtom));
    next.delete(id);
    appAtomRegistry.set(workLocationsAtom, next);
  }, [id]);
}
