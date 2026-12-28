import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

// A scroll changes just the HTML leaves at the viewport edges, not the row tree.
export function roomVisibility() {
  let ids = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    visible: (id: string) => ids.has(id),
    update(next: Set<string>) {
      ids = next;
      for (const listener of listeners) listener();
    },
  };
}
export const RoomViewport = createContext<ReturnType<typeof roomVisibility> | null>(null);
export const RoomRowId = createContext<string | null>(null);
const noop = () => () => {};
export function useRowVisible() {
  const viewport = useContext(RoomViewport);
  const id = useContext(RoomRowId);
  return useSyncExternalStore(viewport?.subscribe ?? noop,
    useCallback(() => !viewport || !id || viewport.visible(id), [viewport, id]));
}
