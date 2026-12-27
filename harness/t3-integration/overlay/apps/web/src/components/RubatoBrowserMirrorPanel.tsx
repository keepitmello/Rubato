/**
 * Rubato's floating PiP Browser Agent overlay.
 * Mirrors the live browser controlled by `ego` or `aside` without taking over the right panel.
 * Supports drag-to-move, free corner resizing, PiP/Expanded size toggle, pill minimize,
 * direct mouse/scroll/keyboard takeover, and MP4 recording.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import {
  Check,
  Circle,
  Copy,
  Globe,
  Hand,
  Keyboard,
  Maximize2,
  Minimize2,
  Minus,
  RefreshCw,
  Send,
  Square,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { cn } from "~/lib/utils";
import { subscribeUiLanguage, uiLanguage, uiText } from "~/rubatoI18n";
import {
  postBrowserMirror,
  useBrowserMirrorOverlay,
  type BrowserMirrorFrame,
  type BrowserMirrorRecordStopResult,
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
  const overlay = useBrowserMirrorOverlay(environmentId, threadId);
  const { status } = overlay;
  if (!status?.activeSession) return null;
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
  const [interactive, setInteractive] = useState(true);
  const [showControls, setShowControls] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [typeInput, setTypeInput] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; copyPath?: string } | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const [recordElapsedMs, setRecordElapsedMs] = useState(0);

  // Floating geometry: anchored to bottom-right until dragged.
  const [size, setSize] = useState(PIP_SIZE);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const isRunning = status?.activeSession?.status === "running";
  const isRecording = status?.recording?.active === true;
  const isExpanded = size.width >= 600 || size.height >= 400;

  const refreshFrame = useCallback(async (signal: AbortSignal, force = false) => {
    try {
      const next = await postBrowserMirror<BrowserMirrorFrame>(environmentId, "frame",
        { threadId, sessionId, backend, force, workerOnly: true }, signal);
      if (signal.aborted) return;
      setFrame(next);
      if (next.ok && next.url) setUrlInput((prev) => prev || next.url || "");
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

  // Recording elapsed timer.
  useEffect(() => {
    if (!isRecording || !status?.recording?.startedAt) {
      setRecordElapsedMs(0);
      return;
    }
    if (!overlay.documentVisible) return;
    const startedAt = status.recording.startedAt;
    const tick = () => setRecordElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isRecording, status?.recording?.startedAt, overlay.documentVisible]);

  const sendInput = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!environmentId) return;
      setBusyAction(action);
      try {
        const res = await postBrowserMirror<{ ok: boolean; error?: string }>(
          environmentId,
          "input",
          { ...payload, action, backend, threadId, sessionId },
        );
        if (!res.ok) {
          console.error("[RubatoBrowserMirrorPanel] input failed", action, res.error);
          setToast({ text: uiText("Could not send browser input. Try again.") });
        }
      } catch (error) {
        console.error("[RubatoBrowserMirrorPanel] input error", action, error);
        setToast({ text: uiText("Could not send browser input. Try again.") });
      } finally {
        setBusyAction(null);
      }
    },
    [environmentId, threadId, sessionId, backend],
  );

  const handleToggleExpand = () => setSize(isExpanded ? PIP_SIZE : EXPANDED_SIZE);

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

  // object-contain centers the bitmap inside the image element. Only its painted
  // pixels are interactive; capture pixels can also differ from viewport CSS pixels.
  const framePoint = (event: MouseEvent<HTMLImageElement> | WheelEvent<HTMLImageElement>) => {
    if (!interactive) return null;
    const image = event.currentTarget;
    const { naturalWidth, naturalHeight } = image;
    const box = image.getBoundingClientRect();
    if (!naturalWidth || !naturalHeight || !box.width || !box.height) return null;
    const scale = Math.min(box.width / naturalWidth, box.height / naturalHeight);
    const width = naturalWidth * scale, height = naturalHeight * scale;
    const localX = event.clientX - box.left, localY = event.clientY - box.top;
    const u = (localX - (box.width - width) / 2) / width;
    const v = (localY - (box.height - height) / 2) / height;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
    const vpWidth = frame?.width || naturalWidth, vpHeight = frame?.height || naturalHeight;
    return {
      x: Math.min(vpWidth - 1, Math.round(u * vpWidth)),
      y: Math.min(vpHeight - 1, Math.round(v * vpHeight)),
      ripple: { x: 100 * localX / box.width, y: 100 * localY / box.height, id: Date.now() },
    };
  };

  const handleImageClick = async (event: MouseEvent<HTMLImageElement>) => {
    const point = framePoint(event);
    if (!point) return;
    setRipple(point.ripple);
    await sendInput(event.detail >= 2 ? "dblclick" : "click", {
      x: point.x,
      y: point.y,
      button: event.button === 2 ? "right" : "left",
    });
  };

  const handleImageWheel = (event: WheelEvent<HTMLImageElement>) => {
    const point = framePoint(event);
    if (!point) return;
    void sendInput("scroll", {
      x: point.x,
      y: point.y,
      deltaX: Math.round(event.deltaX),
      deltaY: Math.round(event.deltaY),
    });
  };

  const handleToggleRecord = async () => {
    if (!environmentId) return;
    setBusyAction("record");
    try {
      if (isRecording) {
        const res = await postBrowserMirror<BrowserMirrorRecordStopResult>(
          environmentId,
          "record-stop",
          { threadId, sessionId },
        );
        if (res.ok && res.path) {
          setToast({ text: uiText("Recording saved"), copyPath: res.path });
        } else if (!res.ok) {
          console.error("[RubatoBrowserMirrorPanel] record-stop failed", res.error);
          setToast({ text: uiText("Could not stop recording. Try again.") });
        }
      } else {
        await postBrowserMirror(environmentId, "record-start", { backend, threadId, sessionId });
      }
    } catch (error) {
      console.error("[RubatoBrowserMirrorPanel] record toggle error", error);
      setToast({
        text: uiText(
          isRecording
            ? "Could not stop recording. Try again."
            : "Could not start recording. Try again.",
        ),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitControl = async (event: FormEvent) => {
    event.preventDefault();
    const raw = typeInput.trim();
    if (!raw) return;
    setTypeInput("");
    if (/^https?:\/\//i.test(raw)) {
      await sendInput("goto", { url: raw });
    } else {
      await sendInput("type", { text: raw });
    }
  };

  const handleCopyPath = async (filePath: string) => {
    try {
      await navigator.clipboard.writeText(filePath);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1600);
    } catch {
      // Ignore clipboard failure.
    }
  };


  const hostLabel = shortHost(frame?.url || urlInput);
  const dataUrl =
    frame?.ok && frame.base64
      ? `data:${frame.mimeType === "image/png" ? "image/png" : "image/jpeg"};base64,${frame.base64}`
      : null;
  const latestStep = status?.activeSteps?.at(-1)?.summary ?? "";
  const runElapsedMs =
    isRunning && status?.activeSession?.startedAt
      ? Math.max(0, Date.now() - status.activeSession.startedAt)
      : 0;

  // Minimized floating PiP chip (clean hairline, no pulsing LEDs)
  if (overlay.minimized) {
    return (
      <div className="fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-lg border border-border/70 bg-background/95 px-2.5 py-1.5 text-xs shadow-lg backdrop-blur-md">
        <button
          type="button"
          data-mirror-action="restore"
          onClick={overlay.toggle}
          className="flex items-center gap-2 text-foreground hover:opacity-90"
        >
          <Globe className="size-3.5 text-muted-foreground" />
          <span className="font-medium">{backend === "aside" ? "Aside" : "Ego"}</span>
          {isRecording ? (
            <span className="tabular-nums text-destructive">REC {formatDuration(recordElapsedMs)}</span>
          ) : hostLabel ? (
            <span className="max-w-[140px] truncate text-muted-foreground">{hostLabel}</span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={overlay.close}
          data-mirror-action="close"
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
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
        ...(pos ? {
          left: `clamp(${EDGE_MARGIN}px, ${pos.x}px, 100vw - ${size.width + EDGE_MARGIN}px)`,
          top: `clamp(${EDGE_MARGIN}px, ${pos.y}px, 100vh - ${size.height + EDGE_MARGIN}px)`,
        } : { right: 20, bottom: 20 }),
      }}
      className="group fixed z-50 overflow-hidden rounded-xl border border-black/15 bg-neutral-950 text-white shadow-[0_20px_50px_rgba(0,0,0,0.34)] dark:border-white/15"
    >
      {/* Full-bleed clean PiP viewport */}
      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-neutral-950">
        {dataUrl ? (
          <div className="relative flex h-full w-full items-center justify-center">
            <img
              src={dataUrl}
              alt={frame?.title || uiText("Browser Agent live view")}
              onClick={(e) => void handleImageClick(e)}
              onWheel={handleImageWheel}
              draggable={false}
              className={cn(
                "h-full w-full select-none object-contain",
                interactive ? "cursor-crosshair" : "cursor-default",
              )}
            />
            {ripple ? (
              <span
                key={ripple.id}
                style={{ left: `${ripple.x}%`, top: `${ripple.y}%` }}
                className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border-2 border-primary bg-primary/30"
              />
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1.5 px-4 text-center text-[11px] text-white/55">
            <Globe className="size-5 opacity-40" />
            <span>{frame?.error || uiText(`Waiting for ${backend === "ego" ? "Ego" : "Aside"} view`)}</span>
          </div>
        )}

        {/* Edge-to-edge quiet macOS glass toolbar — visible on hover, focus, or when input bar is open */}
        <div
          className={cn(
            "absolute inset-x-0 top-0 z-10 transition-opacity duration-150",
            showControls || !dataUrl
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
          )}
        >
          <div
            onPointerDown={(event) => beginDrag(event, false)}
            className="flex h-8 cursor-grab touch-none select-none items-center justify-between gap-2 border-b border-white/10 bg-neutral-950/80 px-2.5 backdrop-blur-md active:cursor-grabbing"
          >
            <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
              <span className="truncate font-medium text-white/90">
                {hostLabel || uiText("Browser worker")}
              </span>
              <span className="shrink-0 text-white/45">· {backend === "aside" ? "Aside" : "Ego"}</span>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => setInteractive((v) => !v)}
                data-mirror-action="interactive"
                title={interactive ? uiText("Direct control on (click & scroll)") : uiText("View only")}
                className={cn(
                  "rounded px-1.5 py-1 text-[10.5px] transition-colors",
                  interactive
                    ? "bg-white/15 text-white"
                    : "text-white/65 hover:bg-white/10 hover:text-white",
                )}
              >
                <Hand className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => setShowControls((v) => !v)}
                data-mirror-action="controls"
                title={uiText("Go to URL or type")}
                className={cn(
                  "rounded p-1 transition-colors",
                  showControls
                    ? "bg-white/15 text-white"
                    : "text-white/65 hover:bg-white/10 hover:text-white",
                )}
              >
                <Keyboard className="size-3" />
              </button>
              <button
                type="button"
                disabled={busyAction === "record"}
                onClick={() => void handleToggleRecord()}
                data-mirror-action="record"
                title={isRecording ? uiText("Stop recording and save MP4") : uiText("Start recording")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px] font-medium transition-colors",
                  isRecording
                    ? "bg-red-500/20 text-red-300"
                    : "text-white/65 hover:bg-white/10 hover:text-white",
                )}
              >
                {isRecording ? (
                  <>
                    <Square className="size-2.5 fill-current" />
                    <span className="tabular-nums">{formatDuration(recordElapsedMs)}</span>
                  </>
                ) : (
                  <Circle className="size-2.5 fill-red-400 text-red-400" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void sendInput("reload")}
                data-mirror-action="reload"
                title={uiText("Reload")}
                className="rounded p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                <RefreshCw className={cn("size-3", busyAction === "reload" && "animate-spin")} />
              </button>
              <button
                type="button"
                onClick={handleToggleExpand}
                data-mirror-action="expand"
                title={isExpanded ? uiText("Shrink to PiP") : uiText("Expand")}
                className="rounded p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                {isExpanded ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
              </button>
              <button
                type="button"
                onClick={overlay.toggle}
                data-mirror-action="minimize"
                title={uiText("Minimize")}
                className="rounded p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                <Minus className="size-3" />
              </button>
              <button
                type="button"
                onClick={overlay.close}
                data-mirror-action="close"
                title={uiText("Close")}
                className="rounded p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="size-3" />
              </button>
            </div>
          </div>

          {showControls ? (
            <form
              onSubmit={(e) => void handleSubmitControl(e)}
              className="flex items-center gap-1 border-b border-white/10 bg-neutral-950/85 px-2 py-1 backdrop-blur-md"
            >
              <input
                type="text"
                value={typeInput}
                onChange={(e) => setTypeInput(e.target.value)}
                placeholder={uiText("Enter URL (https://...) or text to type…")}
                className="min-w-0 flex-1 rounded border border-white/15 bg-black/50 px-2 py-0.5 text-[11px] text-white outline-none placeholder:text-white/40 focus:border-white/40"
              />
              <button
                type="button"
                onClick={() => void sendInput("press", { key: "Enter" })}
                className="rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-white/75 hover:bg-white/10 hover:text-white"
                title="Enter"
              >
                ⏎
              </button>
              <button
                type="submit"
                disabled={!typeInput.trim() || busyAction !== null}
                className="rounded bg-white/15 px-1.5 py-0.5 text-white hover:bg-white/25 disabled:opacity-40"
              >
                <Send className="size-2.5" />
              </button>
            </form>
          ) : null}
        </div>

        {/* Hover-only bottom status strip showing the latest worker step */}
        {(latestStep || isRunning) && !toast ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center justify-between gap-2 bg-gradient-to-t from-black/80 to-transparent px-3 pt-4 pb-2 text-[11px] text-white/85 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <span className="truncate">{latestStep || uiText("Browser task in progress")}</span>
            {runElapsedMs > 0 ? (
              <span className="shrink-0 tabular-nums text-white/55">{formatDuration(runElapsedMs)}</span>
            ) : null}
          </div>
        ) : null}

        {/* Quiet 1.5px bottom hairline while running (no blinking dots) */}
        {isRunning ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] bg-white/15">
            <div className="h-full w-1/3 animate-pulse bg-white/60" />
          </div>
        ) : null}

        {/* Subtle floating toast for saved recordings or errors */}
        {toast ? (
          <div className="absolute right-2 bottom-2 left-2 z-20 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/85 px-2.5 py-1.5 text-[11px] text-white backdrop-blur-md">
            <span className="truncate">{toast.copyPath ? `${toast.text}: ${toast.copyPath}` : toast.text}</span>
            <div className="flex shrink-0 items-center gap-1">
              {toast.copyPath ? (
                <button
                  type="button"
                  onClick={() => void handleCopyPath(toast.copyPath!)}
                  className="inline-flex items-center gap-1 rounded bg-white/15 px-1.5 py-0.5 text-[10px] hover:bg-white/25"
                >
                  {copiedPath ? <Check className="size-2.5 text-emerald-400" /> : <Copy className="size-2.5" />}
                  <span>{copiedPath ? uiText("Copied") : uiText("Copy")}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setToast(null)}
                className="rounded p-0.5 text-white/70 hover:text-white"
              >
                <X className="size-3" />
              </button>
            </div>
          </div>
        ) : null}

        {/* Bottom-right corner resize grip */}
        <div
          onPointerDown={(event) => beginDrag(event, true)}
          data-mirror-action="resize"
          title={uiText("Drag to resize")}
          className="absolute right-0 bottom-0 z-20 size-4 cursor-nwse-resize touch-none opacity-0 transition-opacity group-hover:opacity-100"
        >
          <svg
            viewBox="0 0 12 12"
            className="size-3 translate-x-0.5 translate-y-0.5 text-white/35 hover:text-white/75"
          >
            <path d="M10 2L2 10M10 6L6 10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
}
