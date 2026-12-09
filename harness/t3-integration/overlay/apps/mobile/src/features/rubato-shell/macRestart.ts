// Rubato: restarting or updating a paired computer's Rubato from the phone (harness/t3-integration/
// src/app/service.mjs: restart-app, update-app, restart-status, restart-now). A Mac running Rubato
// from source rebuilds first through its restart job; a packaged app on macOS or Windows restarts
// or updates itself through its own release updater (RubatoRemoteRestart.ts). The phone's
// connection drops while the computer restarts, so this reads the status again until the computer
// answers with this job's result.

/** The packaged app's release updater as the status carries it (desktop RubatoReleaseUpdater.ts). */
export interface MacUpdaterState {
  readonly phase: string;
  readonly availableVersion?: string | null;
  readonly downloadedVersion?: string | null;
  readonly downloadPercent?: number | null;
  readonly message?: string | null;
}

/** What /rubato/app/restart-status answers (service.mjs restartStatus). */
export interface MacRestartStatus {
  readonly busy: boolean;
  readonly job?: { readonly token: string | null; readonly stage: "building" | "draining"; readonly now: boolean } | null;
  readonly result: {
    readonly token: string | null;
    readonly kind: "update" | "restart";
    readonly status: "running" | "succeeded" | "failed" | null;
    readonly message: string | null;
  } | null;
  /** The restart job's log on that computer; null for a packaged app, which keeps none. */
  readonly log: string | null;
  /** A packaged app's release, and its updater's live state while that app runs. */
  readonly release?: string | null;
  readonly updater?: MacUpdaterState | null;
}

export type MacJobKind = "restart" | "update";

export type MacRestartView =
  | { readonly phase: "idle" }
  | { readonly phase: "building" | "reconnecting" }
  | { readonly phase: "draining"; readonly now: boolean }
  | { readonly phase: "succeeded" }
  | { readonly phase: "unconfirmed" }
  | { readonly phase: "failed"; readonly message: string | null; readonly log: string | null };

export const MAC_RESTART_START_MS = 20_000;
// A source Mac allows up to 30 minutes for the job and 20 minutes for the new window.
export const MAC_RESTART_RESULT_MS = 55 * 60_000;

/**
 * Where this restart is, from the token it started with and the Mac's last answer.
 * `status` null means the Mac did not answer (it is restarting, or the phone reconnects).
 */
export function describeMacRestart(
  token: string | null,
  status: MacRestartStatus | null,
  elapsedMs = 0,
): MacRestartView {
  if (token === null) return { phase: "idle" };
  if (status?.result?.token === token) {
    if (status.result.status === "succeeded") return { phase: "succeeded" };
    if (status.result.status === "failed") return { phase: "failed", message: status.result.message, log: status.log };
  }
  if (elapsedMs >= MAC_RESTART_RESULT_MS) return { phase: "unconfirmed" };
  if (status === null) return { phase: "reconnecting" };
  if (status.busy && status.job?.token === token) {
    return status.job.stage === "draining"
      ? { phase: "draining", now: status.job.now }
      : { phase: "building" };
  }
  if (status.result?.token !== token && elapsedMs >= MAC_RESTART_START_MS)
    return { phase: "unconfirmed" };
  // The job is not visible yet (just spawned) or the Mac is between processes.
  return { phase: "building" };
}

/** What a running update is doing, from the computer's updater; null when it did not say. */
export function macUpdaterLine(updater: MacUpdaterState | null | undefined): string | null {
  if (!updater) return null;
  const version = updater.downloadedVersion ?? updater.availableVersion ?? null;
  const named = version ? `Rubato ${version}` : "the new release";
  switch (updater.phase) {
    case "checking":
      return "Looking for the new release…";
    case "available":
    case "downloading":
      return updater.downloadPercent != null
        ? `Downloading ${named} (${Math.round(updater.downloadPercent)}%)…`
        : `Downloading ${named}…`;
    case "downloaded":
      return `${named.charAt(0).toUpperCase()}${named.slice(1)} is downloaded. Waiting for running work to finish…`;
    case "installing":
      return `Installing ${named}. Rubato reopens when it is done…`;
    default:
      return null;
  }
}

export function macRestartLine(
  view: MacRestartView,
  kind: MacJobKind = "restart",
  updater?: MacUpdaterState | null,
): string | null {
  const update = kind === "update";
  switch (view.phase) {
    case "idle":
      return null;
    case "building":
      return update ? (macUpdaterLine(updater) ?? "Getting the update ready…") : "Getting Rubato ready to restart…";
    case "reconnecting":
      return update
        ? "Rubato is installing the update and reopening. This phone reconnects when it is back…"
        : "Rubato is restarting. This phone reconnects when it is back…";
    case "draining":
      return view.now
        ? "Restarting now…"
        : "Waiting for running work to finish before restarting.";
    case "succeeded":
      return update ? "Rubato updated." : "Rubato restarted.";
    case "unconfirmed":
      return update
        ? "This phone could not confirm the update. Check whether Rubato is open on that computer."
        : "This phone could not confirm the restart. Check whether Rubato is open on that computer.";
    case "failed":
      return `The ${update ? "update" : "restart"} failed${view.message ? `: ${view.message.replace(/\.?$/, ".")}` : "."}${view.log ? ` The log on that computer is at ${view.log}.` : ""}`;
  }
}
