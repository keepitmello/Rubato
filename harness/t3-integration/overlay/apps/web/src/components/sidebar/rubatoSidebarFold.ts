// What the person unfolded or folded in the sidebar's Working section, kept across launches in one
// localStorage entry: a thread's agents (folded to a row of logos until opened), a companion lead's
// team (folded to its one line until opened) and a companion's leads (open until folded).
import { createElement, useCallback, useSyncExternalStore } from "react";

const STORAGE_KEY = "rubato:sidebar-folds:v1";
/** The most recent choices kept; an older one falls back to its default. */
const MAX_KEYS = 200;

let toggled: readonly string[] = read();
const listeners = new Set<() => void>();

function read(): readonly string[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function write(next: readonly string[]) {
  toggled = next.slice(-MAX_KEYS);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(toggled));
  } catch {
    // Private mode: the choice lasts this session.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const readToggled = () => toggled;

/**
 * Whether `key` is open: `defaultOpen` until the person flips it, then their choice. The key says
 * what it is ("agents:", "lead:", "companion:") so one list keeps all three.
 */
export function useSidebarFold(key: string, defaultOpen: boolean): [boolean, () => void] {
  const flipped = useSyncExternalStore(subscribe, readToggled, readToggled).includes(key);
  const toggle = useCallback(() => {
    write(toggled.includes(key) ? toggled.filter((item) => item !== key) : [...toggled, key]);
  }, [key]);
  return [flipped ? !defaultOpen : defaultOpen, toggle];
}

/**
 * Working's header button (status-board-edits.mjs): unfolds or folds every thread's agents in `keys`
 * at once ("agents:<thread key>", folded by default). Shown while there is something to unfold.
 */
export function RubatoExpandAllAgents({ keys }: { keys: readonly string[] }) {
  const current = useSyncExternalStore(subscribe, readToggled, readToggled);
  if (keys.length === 0) return null;
  const allOpen = keys.every((key) => current.includes(key));
  return createElement(
    "button",
    {
      type: "button",
      "data-rubato-expand-all": allOpen ? "collapse" : "expand",
      onClick: (event: { stopPropagation: () => void }) => {
        event.stopPropagation();
        const rest = toggled.filter((key) => !keys.includes(key));
        write(allOpen ? rest : [...rest, ...keys]);
      },
      onPointerDown: (event: { stopPropagation: () => void }) => event.stopPropagation(),
      className:
        "rounded-[5px] bg-sidebar px-1.5 text-[11px] leading-5 text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
    },
    allOpen ? "Collapse all" : "Expand all",
  );
}

/** Tests: forget every choice. */
export function __resetSidebarFoldsForTests() {
  write([]);
}
