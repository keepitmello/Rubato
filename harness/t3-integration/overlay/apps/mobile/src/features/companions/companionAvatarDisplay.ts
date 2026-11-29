import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";

import { mascotSvg } from "./mascotSvg";

export function hasCompanionMascot(id: string | undefined): id is keyof typeof mascotSvg {
  return id === "segno" || id === "roo";
}

const key = (id: string) => `rubato.companion.avatar-display.${id}`;
const listeners = new Set<() => void>();
const preferences = new Map<string, boolean>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setCompanionMascot(id: string, enabled: boolean) {
  if (!hasCompanionMascot(id)) return;
  Storage.setItemSync(key(id), enabled ? "mascot" : "picture");
  preferences.set(id, enabled);
  for (const listener of listeners) listener();
}

export function companionMascotEnabled(id: string | undefined) {
  if (!hasCompanionMascot(id)) return false;
  const cached = preferences.get(id);
  if (cached !== undefined) return cached;
  try {
    const enabled = Storage.getItemSync(key(id)) === "mascot";
    preferences.set(id, enabled);
    return enabled;
  } catch {
    return false;
  }
}

export function useCompanionMascot(id: string | undefined) {
  return useSyncExternalStore(subscribe, () => companionMascotEnabled(id));
}
