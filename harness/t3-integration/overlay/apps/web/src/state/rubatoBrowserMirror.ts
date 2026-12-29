import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRubatoRoomVisible } from "../hooks/useRubatoRoomVisible";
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
  readonly takeover?: boolean;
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

type OverlayPreference = "closed" | "minimized";

const STORAGE_KEY = "rubato.browserMirrorPreferences.v1";
const MAX_PREFERENCES = 128;

function threadKeyOf(environmentId: EnvironmentId, threadId: string): string {
  return JSON.stringify([environmentId, threadId]);
}

function loadPreferences(): Map<string, OverlayPreference> {
  const loaded = new Map<string, OverlayPreference>();
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return loaded;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return loaded;
    for (const entry of parsed) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && (entry[1] === "closed" || entry[1] === "minimized")) {
        loaded.set(entry[0], entry[1]);
      }
    }
  } catch {
    // Ignore unavailable or corrupted storage.
  }
  return loaded;
}

function savePreferences(map: Map<string, OverlayPreference>) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...map.entries()]));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

// Remember per-thread dismiss/minimize choices across remounts and new worker runs.
// On every open, the server still confirms that this thread has a live worker.
const preferences = loadPreferences();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function setPreference(key: string, value?: OverlayPreference) {
  preferences.delete(key);
  if (value) preferences.set(key, value);
  while (preferences.size > MAX_PREFERENCES) preferences.delete(preferences.keys().next().value!);
  savePreferences(preferences);
  for (const listener of listeners) listener();
}

export function openBrowserMirrorOverlay(environmentId: EnvironmentId, threadId: string) {
  setPreference(threadKeyOf(environmentId, threadId));
}

export function useBrowserMirrorOverlay(environmentId: EnvironmentId, threadId: string) {
  const documentVisible = useRubatoRoomVisible(true);
  const [status, setStatus] = useState<BrowserMirrorStatus | null>(null);
  const active = status?.activeSession;
  const key = threadKeyOf(environmentId, threadId);
  const preference = useSyncExternalStore(subscribe, () => preferences.get(key));
  const closed = preference === "closed";
  const visible = !!active && !closed;
  const minimized = preference === "minimized";
  const heldId = visible ? active?.id : undefined;
  const interval = visible && !minimized ? 900 : AUTO_OPEN_POLL_MS;
  useEffect(() => {
    if (!documentVisible || closed) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await postBrowserMirror<BrowserMirrorStatus>(environmentId, "status", { threadId, sessionId: heldId }, abort.signal);
        if (abort.signal.aborted) return;
        const run = result?.activeSession;
        const held = result?.takeover && run?.id === heldId && run?.status === "stopped";
        setStatus(result?.ok && run?.threadId === threadId && (run.status === "running" || held) ? result : null);
      } catch {
        if (!abort.signal.aborted) setStatus(null);
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), interval);
    };
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [environmentId, threadId, interval, heldId, documentVisible, closed]);
  return {
    status: visible ? status : null,
    documentVisible,
    minimized,
    close: () => setPreference(key, "closed"),
    toggle: () => setPreference(key, minimized ? undefined : "minimized"),
  };
}
