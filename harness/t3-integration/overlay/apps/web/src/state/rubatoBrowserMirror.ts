import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";
import { uiLanguage } from "../rubatoI18n";
import { postRubato } from "./rubatoHttp";

export type BrowserMirrorBackend = "ego" | "aside";

export interface BrowserMirrorTab {
  readonly targetId: string;
  readonly title: string;
  readonly url: string;
  readonly active: boolean;
}

export interface BrowserMirrorSession {
  readonly id: string;
  readonly backend: BrowserMirrorBackend;
  readonly prompt: string;
  readonly threadId: string | null;
  readonly asideSessionId: string | null;
  readonly status: "running" | "completed" | "failed" | "stopped";
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly finishedAt: number | null;
  readonly error: string | null;
}

export interface BrowserMirrorRecording {
  readonly active: boolean;
  readonly startedAt: number | null;
  readonly frameCount: number;
  readonly lastPath: string | null;
  readonly lastDurationMs: number | null;
  readonly lastFrameCount: number;
  readonly lastError: string | null;
}

export interface BrowserMirrorStep {
  readonly time: string | null;
  readonly tool: string;
  readonly summary: string;
  readonly done?: boolean;
  readonly failed?: boolean;
}

export interface BrowserMirrorStatus {
  readonly ok: boolean;
  readonly activeSession: BrowserMirrorSession | null;
  readonly activeSteps?: ReadonlyArray<BrowserMirrorStep>;
  readonly recentSessions: ReadonlyArray<BrowserMirrorSession>;
  readonly defaultBackend: BrowserMirrorBackend;
  readonly effectiveBackend: BrowserMirrorBackend;
  readonly selectedBackend: BrowserMirrorBackend | null;
  readonly selectedTargetId: string | null;
  readonly autoOpenSeq: number;
  readonly lastCaptureError: string | null;
  readonly recording: BrowserMirrorRecording;
}

export interface BrowserMirrorFrame {
  readonly ok: boolean;
  readonly empty?: boolean;
  readonly backend?: BrowserMirrorBackend;
  readonly targetId?: string;
  readonly url?: string;
  readonly title?: string;
  readonly width?: number;
  readonly height?: number;
  readonly mimeType?: string;
  readonly base64?: string;
  readonly tabs?: ReadonlyArray<BrowserMirrorTab>;
  readonly capturedAt?: number;
  readonly error?: string;
}

export interface BrowserMirrorRecordStopResult {
  readonly ok: boolean;
  readonly path?: string | null;
  readonly durationMs?: number | null;
  readonly frameCount?: number;
  readonly warning?: string | null;
  readonly error?: string;
}

const ROUTE = "/rubato/browser-mirror";
const AUTO_OPEN_POLL_MS = 2_500;

export function postBrowserMirror<T>(
  environmentId: EnvironmentId | null,
  action: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  return postRubato<T>(environmentId, ROUTE, action, { ...body, locale: uiLanguage() }, "browser mirror", signal);
}

// Module-level PiP overlay state so thread switches / re-renders never re-open a dismissed run.
interface BrowserMirrorOverlayState {
  readonly open: boolean;
  readonly minimized: boolean;
  readonly lastHandledSeq: number | null;
}

let overlayState: BrowserMirrorOverlayState = {
  open: false,
  minimized: false,
  lastHandledSeq: null,
};

const listeners = new Set<() => void>();
function emit() {
  for (const listener of listeners) listener();
}

function setOverlayState(updater: (prev: BrowserMirrorOverlayState) => BrowserMirrorOverlayState) {
  const next = updater(overlayState);
  if (
    next.open === overlayState.open &&
    next.minimized === overlayState.minimized &&
    next.lastHandledSeq === overlayState.lastHandledSeq
  ) {
    return;
  }
  overlayState = next;
  emit();
}

export function openBrowserMirrorOverlay() {
  setOverlayState((prev) => ({ ...prev, open: true, minimized: false }));
}

export function closeBrowserMirrorOverlay() {
  setOverlayState((prev) => ({ ...prev, open: false, minimized: false }));
}

export function toggleBrowserMirrorMinimized() {
  setOverlayState((prev) => ({ ...prev, minimized: !prev.minimized }));
}

export function useBrowserMirrorOverlayState(): BrowserMirrorOverlayState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => overlayState,
    () => overlayState,
  );
}

/**
 * Watches `/rubato/browser-mirror/status` and opens the floating PiP overlay ONCE
 * per new `browser_agent` run (`autoOpenSeq`). Closing the PiP stays closed until
 * a genuinely newer run increments `autoOpenSeq`.
 */
export function useBrowserMirrorAutoOpen(
  environmentId: EnvironmentId | null,
  enabled: boolean,
): void {
  const activeEnvId = enabled ? environmentId : null;

  useEffect(() => {
    if (!activeEnvId) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const status = await postBrowserMirror<BrowserMirrorStatus>(
          activeEnvId,
          "status",
          {},
          abort.signal,
        );
        if (abort.signal.aborted) return;
        const seq = typeof status?.autoOpenSeq === "number" ? status.autoOpenSeq : 0;
        const running = status?.activeSession?.status === "running";

        setOverlayState((prev) => {
          if (prev.lastHandledSeq === null) {
            return {
              ...prev,
              lastHandledSeq: seq,
              open: running ? true : prev.open,
              minimized: running ? false : prev.minimized,
            };
          }
          if (seq > prev.lastHandledSeq && running) {
            return {
              ...prev,
              lastHandledSeq: seq,
              open: true,
              minimized: false,
            };
          }
          return prev;
        });
      } catch {
        // Server unavailable or relay connection; ignore quietly.
      }
      if (!abort.signal.aborted) {
        timer = setTimeout(() => void poll(), AUTO_OPEN_POLL_MS);
      }
    };

    void poll();
    return () => {
      abort.abort();
      if (timer !== null) clearTimeout(timer);
    };
  }, [activeEnvId]);
}
