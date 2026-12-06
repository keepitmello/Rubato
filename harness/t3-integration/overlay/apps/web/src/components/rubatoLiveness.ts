/**
 * Whether an agent is alive, the Agents panel's rule (RubatoAgentsPanel), over the facts the
 * server reads off disk (Rubato's src/status-board/scan.mjs):
 *
 *   lifecycle      live | ended | failed | stopped | lost (its process died or it was evicted)
 *   turnOpen       its transcript ends inside a turn
 *
 *   lost/ended/failed/stopped → that, whatever the record says
 *   live, turn open           → working, however long since it last wrote (a long tool call
 *                               writes nothing until it ends, so silence is no sign of trouble)
 *   live, turn closed         → resting (waiting for a message or its own job)
 */

export type Lifecycle = "live" | "ended" | "failed" | "stopped" | "lost";
export type Liveness = "working" | "resting" | "done" | "failed" | "stopped" | "lost";

export interface LivenessFacts {
  readonly lifecycle: Lifecycle;
  readonly turnOpen: boolean;
}

export function livenessOf(facts: LivenessFacts): Liveness {
  switch (facts.lifecycle) {
    case "lost":
      return "lost";
    case "ended":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    default:
      break;
  }
  return facts.turnOpen ? "working" : "resting";
}

/** "12s ago", "3m ago", "2h ago", "4d ago": the dictionary reads these as "12초 전" and so on. */
export function formatAgo(at: number | null, now: number): string | null {
  if (at === null) return null;
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** How each state reads and looks. The colors are the Agents panel's: blue works, a ring rests. */
export const LIVENESS_VISUALS: Record<
  Liveness,
  { readonly label: string; readonly dotClass: string; readonly textClass: string }
> = {
  working: { label: "Working", dotClass: "bg-info animate-pulse", textClass: "text-info-foreground" },
  resting: {
    label: "Waiting",
    dotClass: "bg-transparent ring-1 ring-inset ring-muted-foreground",
    textClass: "text-muted-foreground",
  },
  done: { label: "Done", dotClass: "bg-success", textClass: "text-success-foreground" },
  failed: { label: "Failed", dotClass: "bg-destructive", textClass: "text-destructive-foreground" },
  stopped: { label: "Stopped", dotClass: "bg-muted-foreground/50", textClass: "text-muted-foreground" },
  lost: { label: "Lost", dotClass: "bg-destructive/70", textClass: "text-destructive-foreground" },
};
