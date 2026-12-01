import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef } from "react";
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

export interface BrowserMirrorStatus {
  readonly ok: boolean;
  readonly activeSession: BrowserMirrorSession | null;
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
  return postRubato<T>(environmentId, ROUTE, action, body, "browser mirror", signal);
}

/**
 * Watches `/rubato/browser-mirror/status` while a server thread is active and
 * automatically invokes `onAutoOpen` once whenever a new `browser_agent` run starts.
 */
export function useBrowserMirrorAutoOpen(
  threadRef: ScopedThreadRef | null,
  enabled: boolean,
  onAutoOpen: () => void,
): { readonly hasLiveSession: boolean } {
  const seenSeqRef = useRef<number | null>(null);
  const liveRef = useRef<boolean>(false);
  const onAutoOpenRef = useRef(onAutoOpen);
  onAutoOpenRef.current = onAutoOpen;

  const environmentId = enabled ? (threadRef?.environmentId ?? null) : null;

  useEffect(() => {
    if (!environmentId) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const status = await postBrowserMirror<BrowserMirrorStatus>(
          environmentId,
          "status",
          {},
          abort.signal,
        );
        if (abort.signal.aborted) return;
        const seq = typeof status?.autoOpenSeq === "number" ? status.autoOpenSeq : 0;
        const running = status?.activeSession?.status === "running";
        liveRef.current = running;

        if (seenSeqRef.current === null) {
          seenSeqRef.current = seq;
          if (running) onAutoOpenRef.current();
        } else if (seq > seenSeqRef.current) {
          seenSeqRef.current = seq;
          onAutoOpenRef.current();
        }
      } catch {
        // Server not reachable or relay connection; ignore quietly.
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
  }, [environmentId]);

  return { hasLiveSession: liveRef.current };
}
