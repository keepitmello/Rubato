/**
 * Rubato's floating PiP Browser Agent overlay.
 * View-only live mirror for `ego` or `aside` browser workers.
 * Starts collapsed as a quiet chip on every thread; supports drag-to-move, corner resizing,
 * PiP/Expanded size toggle, and multi-worker switching.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import {
  ChevronLeft,
  ChevronRight,
  Globe,
  Maximize2,
  Minimize2,
  Minus,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { subscribeUiLanguage, uiLanguage, uiText } from "~/rubatoI18n";
import {
  postBrowserMirror,
  useBrowserMirrorOverlay,
  type BrowserMirrorFrame,
  type BrowserMirrorStatus,
} from "../state/rubatoBrowserMirror";

export interface RubatoBrowserMirrorOverlayProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}

const FRAME_POLL_RUNNING_MS = 900;
const PIP_SIZE = { width: 400, height: 270 };
const EXPANDED_SIZE = { width: 760, height: 500 };
const MIN_WIDTH = 300;
const MIN_HEIGHT = 200;
const EDGE_MARGIN = 16;

const FLOATING_GLASS_STYLE: CSSProperties = {
  background: "color-mix(in srgb, var(--popover) var(--glass-opacity), transparent)",
  WebkitBackdropFilter: "blur(var(--rb-glass-blur)) saturate(var(--rb-glass-saturate))",
  backdropFilter: "blur(var(--rb-glass-blur)) saturate(var(--rb-glass-saturate))",
  boxShadow:
    "0 0 0 0.5px var(--rb-edge), inset 0 0 0 0.5px var(--rb-hairline-strong), inset 0 0.5px 0 var(--rb-rim), var(--rb-shadow-float)",
};

const FLOATING_CARD_SHADOW =
  "0 0 0 0.5px var(--rb-edge), inset 0 0 0 0.5px var(--rb-hairline-strong), inset 0 0.5px 0 var(--rb-rim), var(--rb-shadow-pop)";

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function shortHost(rawUrl?: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl.slice(0, 28);
  }
}

export function RubatoBrowserMirrorOverlay(props: RubatoBrowserMirrorOverlayProps) {
  return <ThreadMirror key={JSON.stringify([props.environmentId, props.threadId])} {...props} />;
}

function ThreadMirror({ environmentId, threadId }: RubatoBrowserMirrorOverlayProps) {
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const overlay = useBrowserMirrorOverlay(environmentId, threadId);
  const { status } = overlay;
  if (!status?.activeSession) {
    if (!overlay.emptyNotice) return null;
    return (
      <div
        data-mirror-empty-notice
        style={FLOATING_GLASS_STYLE}
        className="fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-[var(--rb-radius-pop)] px-3 py-2 text-[13px] text-popover-foreground"
      >
        <Globe className="size-3.5 shrink-0 text-muted-foreground" />
        <span>{uiText("No browser task is running.")}</span>
        <button
          type="button"
          onClick={overlay.dismissEmptyNotice}
          data-mirror-action="dismiss-notice"
          aria-label={uiText("Close")}
          className="flex size-5 items-center justify-center rounded-[var(--rb-radius-control)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </div>
    );
  }
  return <WorkerMirror key={status.activeSession.id} environmentId={environmentId} threadId={threadId}
    overlay={overlay} status={status} />;
}

function WorkerMirror({ environmentId, threadId, overlay, status }: RubatoBrowserMirrorOverlayProps & {
  overlay: ReturnType<typeof useBrowserMirrorOverlay>;
  status: BrowserMirrorStatus;
}) {
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const [frame, setFrame] = useState<BrowserMirrorFrame | null>(null);
  const { id: sessionId, backend } = status.activeSession!;
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Floating geometry: anchored to bottom-right until dragged.
  const [size, setSize] = useState(PIP_SIZE);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const isRunning = status?.activeSession?.status === "running";
  const isExpanded = size.width >= 600 || size.height >= 400;
  const activeSessions = status.activeSessions?.length ? status.activeSessions : status.activeSession ? [status.activeSession] : [];
  const currentIndex = Math.max(0, activeSessions.findIndex((s) => s.id === sessionId));

  const refreshFrame = useCallback(async (signal: AbortSignal, force = false) => {
    try {
      const next = await postBrowserMirror<BrowserMirrorFrame>(environmentId, "frame",
        { threadId, sessionId, backend, force, workerOnly: true }, signal);
      if (signal.aborted) return;
      setFrame(next);
    } catch {
      if (!signal.aborted) setFrame(null);
    }
  }, [environmentId, threadId, sessionId, backend]);

  useEffect(() => {
    if (!overlay.documentVisible || overlay.minimized) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      await refreshFrame(abort.signal);
      if (!abort.signal.aborted) timer = setTimeout(() => void loop(), FRAME_POLL_RUNNING_MS);
    };
    void loop();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [overlay.documentVisible, overlay.minimized, refreshFrame]);

  // Keep elapsed run timer ticking smoothly while expanded and running.
  useEffect(() => {
    if (!isRunning || !overlay.documentVisible || overlay.minimized) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isRunning, overlay.documentVisible, overlay.minimized]);

  const handleToggleExpand = () => setSize(isExpanded ? PIP_SIZE : EXPANDED_SIZE);

  const handleCycleSession = (delta: -1 | 1) => {
    if (activeSessions.length < 2) return;
    const next = activeSessions[(currentIndex + delta + activeSessions.length) % activeSessions.length];
    if (next) overlay.selectSession(next.id);
  };

  // Only the initiating pointer may move the card. Interruptions (including a
  // lost pointerup outside the window) end the gesture at its last position.
  const gesture = useRef<AbortController | null>(null);
  useEffect(() => () => gesture.current?.abort(), [overlay.minimized, environmentId]);
  const beginDrag = (event: PointerEvent<HTMLDivElement>, resize: boolean) => {
    if (event.button !== 0 || (event.target as Element).closest("button, input")) return;
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    event.stopPropagation();
    const { clientX, clientY, pointerId } = event;
    const view = event.currentTarget.ownerDocument.defaultView ?? window;
    gesture.current?.abort();
    const controller = new AbortController();
    gesture.current = controller;
    const { signal } = controller;
    const end = (e: globalThis.PointerEvent) => {
      if (e.pointerId === pointerId) controller.abort();
    };
    view.addEventListener("pointerup", end, { signal });
    view.addEventListener("pointercancel", end, { signal });
    view.addEventListener("blur", () => controller.abort(), { signal });
    view.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - clientX;
      const dy = e.clientY - clientY;
      if (resize) {
        setPos({ x: rect.left, y: rect.top });
        setSize({
          width: Math.min(view.innerWidth - rect.left - EDGE_MARGIN, Math.max(MIN_WIDTH, rect.width + dx)),
          height: Math.min(view.innerHeight - rect.top - EDGE_MARGIN, Math.max(MIN_HEIGHT, rect.height + dy)),
        });
      } else {
        setPos({ x: rect.left + dx, y: rect.top + dy });
      }
    }, { signal });
  };

  const backendLabel = backend === "aside" ? "Aside" : "Ego";
  const hostLabel = shortHost(frame?.url || status.latestFrameMeta?.url);
  const dataUrl =
    frame?.ok && frame.base64
      ? `data:${frame.mimeType === "image/png" ? "image/png" : "image/jpeg"};base64,${frame.base64}`
      : null;
  const latestStep = status?.activeSteps?.at(-1)?.summary ?? "";
  const runElapsedMs =
    isRunning && status?.activeSession?.startedAt
      ? Math.max(0, nowMs - status.activeSession.startedAt)
      : 0;

  // Collapsed floating PiP chip (default on every thread; quiet Liquid Glass)
  if (overlay.minimized) {
    return (
      <div
        data-mirror-chip
        style={FLOATING_GLASS_STYLE}
        className="fixed right-5 bottom-5 z-50 flex items-center gap-1.5 rounded-[var(--rb-radius-pop)] py-1.5 pr-1.5 pl-2.5 text-[13px] text-popover-foreground"
      >
        <button
          type="button"
          data-mirror-action="restore"
          onClick={overlay.toggle}
          className="flex min-w-0 items-center gap-1.5 text-foreground transition-opacity hover:opacity-80"
        >
          <Globe className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="max-w-[160px] truncate font-medium" translate={hostLabel ? "no" : undefined}>
            {hostLabel || backendLabel}
          </span>
          {activeSessions.length > 1 ? (
            <span className="shrink-0 tabular-nums text-xs text-muted-foreground">· {activeSessions.length}</span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={overlay.close}
          data-mirror-action="close"
          aria-label={uiText("Close")}
          className="flex size-5 items-center justify-center rounded-[var(--rb-radius-control)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          title={uiText("Close")}
        >
          <X className="size-3" />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={cardRef}
      style={{
        width: size.width,
        height: size.height,
        maxWidth: `calc(100vw - ${2 * EDGE_MARGIN}px)`,
        maxHeight: `calc(100vh - ${2 * EDGE_MARGIN}px)`,
        boxShadow: FLOATING_CARD_SHADOW,
        ...(pos ? {
          left: `clamp(${EDGE_MARGIN}px, ${pos.x}px, 100vw - ${size.width + EDGE_MARGIN}px)`,
          top: `clamp(${EDGE_MARGIN}px, ${pos.y}px, 100vh - ${size.height + EDGE_MARGIN}px)`,
        } : { right: 20, bottom: 20 }),
      }}
      className="group fixed z-50 flex flex-col overflow-hidden rounded-[var(--rb-radius-card)] bg-card text-card-foreground"
    >
      {/* Single calm header bar with 0.5px hairline separator */}
      <div data-mirror-header className="shrink-0">
        <div
          onPointerDown={(event) => beginDrag(event, false)}
          style={{ boxShadow: "inset 0 -0.5px 0 var(--rb-hairline)" }}
          className="flex h-9 cursor-grab touch-none select-none items-center justify-between gap-2 bg-card px-2.5 active:cursor-grabbing"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
            <Globe className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate font-medium text-foreground" translate={hostLabel ? "no" : undefined}>
              {hostLabel || uiText("Browser worker")}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground" translate="no">
              · {backendLabel}
            </span>
            {runElapsedMs > 0 ? (
              <span className="shrink-0 tabular-nums text-xs text-muted-foreground/80">
                {formatDuration(runElapsedMs)}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {activeSessions.length > 1 ? (
              <div className="mr-1 flex items-center gap-0.5 text-xs text-muted-foreground">
                <button
                  type="button"
                  onClick={() => handleCycleSession(-1)}
                  data-mirror-action="prev-session"
                  aria-label={uiText("Previous browser task")}
                  title={uiText("Previous browser task")}
                  className="rounded-[var(--rb-radius-control)] p-0.5 transition-colors hover:bg-accent hover:text-foreground"
                >
                  <ChevronLeft className="size-3" />
                </button>
                <span className="px-0.5 tabular-nums">
                  {currentIndex + 1}/{activeSessions.length}
                </span>
                <button
                  type="button"
                  onClick={() => handleCycleSession(1)}
                  data-mirror-action="next-session"
                  aria-label={uiText("Next browser task")}
                  title={uiText("Next browser task")}
                  className="rounded-[var(--rb-radius-control)] p-0.5 transition-colors hover:bg-accent hover:text-foreground"
                >
                  <ChevronRight className="size-3" />
                </button>
              </div>
            ) : null}
            <button
              type="button"
              onClick={handleToggleExpand}
              data-mirror-action="expand"
              title={isExpanded ? uiText("Shrink to PiP") : uiText("Expand")}
              className="flex size-6 items-center justify-center rounded-[var(--rb-radius-control)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {isExpanded ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
            </button>
            <button
              type="button"
              onClick={overlay.toggle}
              data-mirror-action="minimize"
              title={uiText("Minimize")}
              className="flex size-6 items-center justify-center rounded-[var(--rb-radius-control)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Minus className="size-3" />
            </button>
            <button
              type="button"
              onClick={overlay.close}
              data-mirror-action="close"
              aria-label={uiText("Close")}
              title={uiText("Close")}
              className="flex size-6 items-center justify-center rounded-[var(--rb-radius-control)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Clean full-bleed view-only viewport */}
      <div className="relative flex min-h-0 flex-1 w-full items-center justify-center overflow-hidden bg-muted/30">
        {dataUrl ? (
          <img
            src={dataUrl}
            alt={frame?.title || uiText("Browser Agent live view")}
            draggable={false}
            className="h-full w-full select-none object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-1.5 px-4 text-center text-[13px] text-muted-foreground">
            <Globe className="size-5 opacity-45" />
            <span>{frame?.error || uiText(`Waiting for ${backendLabel} view`)}</span>
          </div>
        )}

        {/* Quiet hover caption so the viewport stays unboxed at rest */}
        {latestStep ? (
          <div
            style={FLOATING_GLASS_STYLE}
            className="pointer-events-none absolute right-7 bottom-2 left-2 z-10 truncate rounded-[var(--rb-radius-control)] px-2 py-1 text-xs text-popover-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100"
          >
            {latestStep}
          </div>
        ) : null}

        {/* Quiet 1.5px accent hairline while running */}
        {isRunning ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] bg-transparent">
            <div className="h-full w-1/3 animate-pulse bg-primary/65" />
          </div>
        ) : null}

        {/* Bottom-right corner resize grip */}
        <div
          onPointerDown={(event) => beginDrag(event, true)}
          data-mirror-action="resize"
          title={uiText("Drag to resize")}
          className="absolute right-0 bottom-0 z-20 flex size-4 cursor-nwse-resize touch-none items-end justify-end p-0.5 text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100 hover:text-foreground"
        >
          <svg viewBox="0 0 12 12" className="size-2.5">
            <path d="M10 2L2 10M10 6L6 10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
}
