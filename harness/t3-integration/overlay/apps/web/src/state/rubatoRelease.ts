// Rubato: the packaged app's release updater as the web app sees it (desktop RubatoReleaseUpdater.ts
// over window.desktopBridge.rubatoRelease). The sidebar's update button and Settings > About both
// read this one state and call the same check and install, so neither can race the other.
import type { RubatoReleaseState } from "@t3tools/contracts";
import { useEffect, useState } from "react";

type ReleaseBridge = NonNullable<NonNullable<Window["desktopBridge"]>["rubatoRelease"]>;

function releaseBridge(): ReleaseBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.rubatoRelease;
}

/**
 * The updater's live state; `null` while unknown or outside a packaged app (its getState answers
 * null there). `packaged` turns true once the desktop answered with a state.
 */
export function useRubatoRelease() {
  const bridge = releaseBridge();
  const [state, setState] = useState<RubatoReleaseState | null>(null);
  const [known, setKnown] = useState(false);
  useEffect(() => {
    if (!bridge?.getState) {
      setKnown(true);
      return;
    }
    let active = true;
    const unsubscribe = bridge.onState?.((next) => {
      if (active) setState(next);
    });
    bridge.getState().then(
      (next) => {
        if (!active) return;
        setState((current) => current ?? next);
        setKnown(true);
      },
      () => {
        if (active) setKnown(true);
      },
    );
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [bridge]);
  return { bridge: state ? bridge : undefined, state, known, packaged: state !== null };
}

export type RubatoReleaseAction = "check" | "install" | "none";

export interface RubatoReleaseView {
  /** What pressing the main control does. */
  readonly action: RubatoReleaseAction;
  /** A check, download or install is running: the control is disabled. */
  readonly busy: boolean;
  readonly icon: "idle" | "checking" | "available" | "downloading" | "downloaded";
  /** One line for the tooltip and Settings > About. */
  readonly line: string;
  readonly tone: "normal" | "attention" | "error";
}

/** How the button and Settings > About show the updater's state. */
export function describeRubatoRelease(state: RubatoReleaseState): RubatoReleaseView {
  const percent = state.downloadPercent === null ? "" : ` (${Math.round(state.downloadPercent)}%)`;
  switch (state.phase) {
    case "disabled":
      return { action: "none", busy: false, icon: "idle", line: state.message ?? "Updates are off.", tone: "normal" };
    case "checking":
      return { action: "none", busy: true, icon: "checking", line: "Checking for updates…", tone: "normal" };
    case "available":
      return {
        action: "none",
        busy: true,
        icon: "available",
        line: `Rubato ${state.availableVersion ?? ""} is available. Downloading…`.replace("  ", " "),
        tone: "attention",
      };
    case "downloading":
      return {
        action: "none",
        busy: true,
        icon: "downloading",
        line: `Downloading Rubato ${state.availableVersion ?? ""}${percent}…`.replace("  ", " "),
        tone: "attention",
      };
    case "downloaded":
      return {
        action: "install",
        busy: false,
        icon: "downloaded",
        line: state.message
          ? `Rubato ${state.downloadedVersion} is ready to install. ${state.message}`
          : `Rubato ${state.downloadedVersion} is ready. Restart to install it.`,
        tone: state.errorContext === "install" ? "error" : "attention",
      };
    case "installing":
      return {
        action: "none",
        busy: true,
        icon: "downloaded",
        line: `Installing Rubato ${state.downloadedVersion ?? ""}. Rubato restarts when running work is done…`.replace("  ", " "),
        tone: "attention",
      };
    case "error":
      return { action: "check", busy: false, icon: "idle", line: state.message ?? "The update failed.", tone: "error" };
    case "up-to-date":
      return {
        action: "check",
        busy: false,
        icon: "idle",
        line: state.notAppliedVersion && state.message ? state.message : `Rubato ${state.currentVersion} is up to date.`,
        tone: state.notAppliedVersion ? "error" : "normal",
      };
    case "idle":
      return {
        action: "check",
        busy: false,
        icon: "idle",
        line: state.notAppliedVersion && state.message ? state.message : `Rubato ${state.currentVersion}. Check for updates.`,
        tone: state.notAppliedVersion ? "error" : "normal",
      };
  }
}

/** Runs the view's action through the bridge; resolves with an error line to show, or null. */
export async function runRubatoReleaseAction(
  bridge: Pick<ReleaseBridge, "check" | "install">,
  action: RubatoReleaseAction,
): Promise<string | null> {
  try {
    if (action === "check") {
      const state = await bridge.check();
      return state?.phase === "error" ? (state.message ?? "Could not check for updates.") : null;
    }
    if (action === "install") {
      const result = await bridge.install();
      return result.accepted ? null : (result.reason ?? "The update did not start.");
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
