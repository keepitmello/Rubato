// How the sidebar's Working section draws its threads (Settings > Sidebar, status-board-edits.mjs):
// the person's own threads and the companions' leads each as a card, a two-line row or one line.
//   card  T3's card; the agents a thread runs sit inside it, on the bottom line before the gap, so
//         the provider's logo keeps its corner and the card its height
//   mid   two lines: the title and its status, then the project, the agents and the provider
//   slim  T3's one-line row with the agents and the provider before the time
// The agents take T3's "Running subagents" item (the thread row draws Rubato's in its place).
import { useClientSettings } from "../../hooks/useSettings";
import type { SidebarRowLayout, SidebarRowToken } from "./sidebarRowLayout";

export type WorkingDensity = "card" | "mid" | "slim";
export const WORKING_DENSITIES: readonly WorkingDensity[] = ["card", "mid", "slim"];

export const WORKING_DENSITY_LABEL: Record<WorkingDensity, string> = {
  card: "Card",
  mid: "Two lines",
  slim: "Slim",
};

export function isWorkingDensity(value: unknown): value is WorkingDensity {
  return value === "card" || value === "mid" || value === "slim";
}

export function useWorkingDensity(): WorkingDensity {
  return useClientSettings((settings) => settings.rubatoWorkingDensity);
}

export function useCompanionDensity(): WorkingDensity {
  return useClientSettings((settings) => settings.rubatoCompanionDensity);
}

const ALL_LINES = ["top", "middle", "bottom", "hidden"] as const;

function tokenOf(layout: SidebarRowLayout, id: SidebarRowToken["id"]): SidebarRowToken {
  for (const line of ALL_LINES) {
    const found = layout[line].find((token) => token.id === id);
    if (found) return found;
  }
  return { id, form: null, key: id };
}

const spacer = (n: number): SidebarRowToken => ({ id: "spacer", form: null, key: `rubato-spacer-${n}` });

/**
 * A Working card as the person arranged their cards, with the agents moved to the bottom line before
 * its gap: on the left, apart from the provider's logo in the corner.
 */
export function workingCardLayout(layout: SidebarRowLayout): SidebarRowLayout {
  const agents = tokenOf(layout, "subagents");
  const without = (line: (typeof ALL_LINES)[number]) => layout[line].filter((token) => token.id !== "subagents");
  const bottom = without("bottom");
  const gap = bottom.findIndex((token) => token.id === "spacer");
  return {
    top: without("top"),
    middle: without("middle"),
    bottom: gap === -1 ? [...bottom, agents] : [...bottom.slice(0, gap), agents, ...bottom.slice(gap)],
    hidden: without("hidden"),
    keepLines: layout.keepLines,
  };
}

/** Two lines: the title and its status, then the project, the agents and the provider. */
export function workingMidLayout(layout: SidebarRowLayout): SidebarRowLayout {
  const shown = ["title", "time", "projectIcon", "projectName", "subagents", "agents"] as const;
  const title = tokenOf(layout, "title");
  return {
    top: [{ ...title, form: "truncate" }, spacer(0), tokenOf(layout, "time")],
    middle: [],
    bottom: [
      tokenOf(layout, "projectIcon"),
      tokenOf(layout, "projectName"),
      tokenOf(layout, "subagents"),
      spacer(1),
      tokenOf(layout, "agents"),
    ],
    hidden: ALL_LINES.flatMap((line) =>
      layout[line].filter((token) => token.id !== "spacer" && !(shown as readonly string[]).includes(token.id)),
    ),
    keepLines: [],
  };
}

/** The layout a Working card takes at `density`; slim rows are T3's one-line rows instead. */
export function workingRowLayout(layout: SidebarRowLayout, density: WorkingDensity): SidebarRowLayout {
  return density === "mid" ? workingMidLayout(layout) : workingCardLayout(layout);
}
