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
  type FormEvent,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { cn } from "~/lib/utils";
import {
  closeBrowserMirrorOverlay,
  postBrowserMirror,
  toggleBrowserMirrorMinimized,
  useBrowserMirrorAutoOpen,
  useBrowserMirrorOverlayState,
  type BrowserMirrorBackend,
  type BrowserMirrorFrame,
  type BrowserMirrorRecordStopResult,
  type BrowserMirrorStatus,
} from "../state/rubatoBrowserMirror";

export interface RubatoBrowserMirrorOverlayProps {
  readonly environmentId: EnvironmentId | null;
  readonly enabled: boolean;
}

const FRAME_POLL_RUNNING_MS = 900;
const FRAME_POLL_IDLE_MS = 2_200;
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

export function RubatoBrowserMirrorOverlay({
  environmentId,
  enabled,
}: RubatoBrowserMirrorOverlayProps) {
  useBrowserMirrorAutoOpen(environmentId, enabled);
  const overlay = useBrowserMirrorOverlayState();

  const [status, setStatus] = useState<BrowserMirrorStatus | null>(null);
  const [frame, setFrame] = useState<BrowserMirrorFrame | null>(null);
  const [backend, setBackend] = useState<BrowserMirrorBackend>("aside");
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

  const imgRef = useRef<HTMLImageElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const backendRef = useRef<BrowserMirrorBackend>(backend);
  backendRef.current = backend;

  const isRunning = status?.activeSession?.status === "running";
  const isRecording = status?.recording?.active === true;
  const isExpanded = size.width >= 600 || size.height >= 400;

  const refreshStatusAndFrame = useCallback(
    async (signal?: AbortSignal, forceFrame = false) => {
      if (!environmentId) return;
      try {
        const nextStatus = await postBrowserMirror<BrowserMirrorStatus>(
          environmentId,
          "status",
          {},
          signal,
        );
        if (signal?.aborted) return;
        setStatus(nextStatus);
        const eff = nextStatus.effectiveBackend ?? "aside";
        if (nextStatus.activeSession?.status === "running" && eff !== backendRef.current) {
          setBackend(eff);
          backendRef.current = eff;
        }
        const nextFrame = await postBrowserMirror<BrowserMirrorFrame>(
          environmentId,
          "frame",
          { backend: backendRef.current, force: forceFrame, workerOnly: true },
          signal,
        );
        if (signal?.aborted) return;
        setFrame(nextFrame);
        if (nextFrame.ok && typeof nextFrame.url === "string") {
          setUrlInput((prev) => (prev ? prev : nextFrame.url ?? ""));
        }
      } catch {
        // Ignore transient poll errors while PiP is open.
      }
    },
    [environmentId],
  );

  // Poll frames only while PiP overlay is open (and not minimized).
  useEffect(() => {
    if (!overlay.open || overlay.minimized || !environmentId) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async () => {
      await refreshStatusAndFrame(abort.signal, false);
      if (abort.signal.aborted) return;
      const delay = isRunning || isRecording ? FRAME_POLL_RUNNING_MS : FRAME_POLL_IDLE_MS;
      timer = setTimeout(() => void loop(), delay);
    };
    void loop();
    return () => {
      abort.abort();
      if (timer !== null) clearTimeout(timer);
    };
  }, [overlay.open, overlay.minimized, environmentId, refreshStatusAndFrame, isRunning, isRecording]);

  // Recording elapsed timer.
  useEffect(() => {
    if (!isRecording || !status?.recording?.startedAt) {
      setRecordElapsedMs(0);
      return;
    }
    const startedAt = status.recording.startedAt;
    const tick = () => setRecordElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isRecording, status?.recording?.startedAt]);

  const sendInput = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (!environmentId) return;
      setBusyAction(action);
      try {
        const res = await postBrowserMirror<{ ok: boolean; error?: string }>(
          environmentId,
          "input",
          { action, backend: backendRef.current, ...payload },
        );
        if (!res.ok && res.error) setToast({ text: res.error });
        await refreshStatusAndFrame(undefined, true);
      } catch (error) {
        setToast({ text: error instanceof Error ? error.message : String(error) });
      } finally {
        setBusyAction(null);
      }
    },
    [environmentId, refreshStatusAndFrame],
  );

  const handleToggleBackend = () => {
    const next: BrowserMirrorBackend = backend === "aside" ? "ego" : "aside";
    setBackend(next);
    backendRef.current = next;
    void sendInput("selectBackend", { backend: next });
  };

  const handleToggleExpand = () => {
    const target = isExpanded ? PIP_SIZE : EXPANDED_SIZE;
    const maxW = Math.max(MIN_WIDTH, window.innerWidth - EDGE_MARGIN * 2);
    const maxH = Math.max(MIN_HEIGHT, window.innerHeight - EDGE_MARGIN * 2);
    const nextW = Math.min(target.width, maxW);
    const nextH = Math.min(target.height, maxH);
    setSize({ width: nextW, height: nextH });
    setPos((prev) => {
      if (!prev) return null;
      return {
        x: Math.max(EDGE_MARGIN, Math.min(prev.x, window.innerWidth - nextW - EDGE_MARGIN)),
        y: Math.max(EDGE_MARGIN, Math.min(prev.y, window.innerHeight - nextH - EDGE_MARGIN)),
      };
    });
  };

  // Header drag-to-move
  const handleHeaderPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button, input")) return;
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = rect.left;
    const originY = rect.top;

    const onMove = (e: globalThis.PointerEvent) => {
      const nextX = Math.max(
        EDGE_MARGIN,
        Math.min(originX + (e.clientX - startX), window.innerWidth - rect.width - EDGE_MARGIN),
      );
      const nextY = Math.max(
        EDGE_MARGIN,
        Math.min(originY + (e.clientY - startY), window.innerHeight - rect.height - EDGE_MARGIN),
      );
      setPos({ x: nextX, y: nextY });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Bottom-right corner drag-to-resize
  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startW = rect.width;
    const startH = rect.height;
    const originX = rect.left;
    const originY = rect.top;

    setPos({ x: originX, y: originY });

    const onMove = (e: globalThis.PointerEvent) => {
      const maxW = Math.max(MIN_WIDTH, window.innerWidth - originX - EDGE_MARGIN);
      const maxH = Math.max(MIN_HEIGHT, window.innerHeight - originY - EDGE_MARGIN);
      setSize({
        width: Math.max(MIN_WIDTH, Math.min(startW + (e.clientX - startX), maxW)),
        height: Math.max(MIN_HEIGHT, Math.min(startH + (e.clientY - startY), maxH)),
      });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleImageClick = async (event: MouseEvent<HTMLImageElement>) => {
    if (!interactive) return;
    const el = imgRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const vpWidth = frame?.width || el.naturalWidth || 1280;
    const vpHeight = frame?.height || el.naturalHeight || 800;
    const relX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const relY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    setRipple({ x: relX * 100, y: relY * 100, id: Date.now() });
    await sendInput(event.detail >= 2 ? "dblclick" : "click", {
      x: Math.round(relX * vpWidth),
      y: Math.round(relY * vpHeight),
      button: event.button === 2 ? "right" : "left",
    });
  };

  const handleImageWheel = (event: WheelEvent<HTMLImageElement>) => {
    if (!interactive) return;
    const el = imgRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vpWidth = frame?.width || 1280;
    const vpHeight = frame?.height || 800;
    const x = Math.round(((event.clientX - rect.left) / Math.max(1, rect.width)) * vpWidth);
    const y = Math.round(((event.clientY - rect.top) / Math.max(1, rect.height)) * vpHeight);
    void sendInput("scroll", {
      x,
      y,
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
          {},
        );
        if (res.ok && res.path) {
          setToast({ text: `녹화 저장됨`, copyPath: res.path });
        } else if (res.error) {
          setToast({ text: res.error });
        }
      } else {
        await postBrowserMirror(environmentId, "record-start", { backend: backendRef.current });
      }
      await refreshStatusAndFrame(undefined, false);
    } catch (error) {
      setToast({ text: error instanceof Error ? error.message : String(error) });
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

  if (!overlay.open || !environmentId) return null;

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
          onClick={toggleBrowserMirrorMinimized}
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
          onClick={closeBrowserMirrorOverlay}
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="닫기"
        >
          <X className="size-3" />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={cardRef}
      style={
        pos
          ? { left: pos.x, top: pos.y, width: size.width, height: size.height }
          : { right: 20, bottom: 20, width: size.width, height: size.height }
      }
      className="group fixed z-50 overflow-hidden rounded-xl border border-black/15 bg-neutral-950 text-white shadow-[0_20px_50px_rgba(0,0,0,0.34)] dark:border-white/15"
    >
      {/* Full-bleed clean PiP viewport */}
      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-neutral-950">
        {dataUrl ? (
          <div className="relative flex h-full w-full items-center justify-center">
            <img
              ref={imgRef}
              src={dataUrl}
              alt={frame?.title || "Browser Agent live view"}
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
            <span>{frame?.error || `${backend === "ego" ? "Ego" : "Aside"} 화면 대기 중`}</span>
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
            onPointerDown={handleHeaderPointerDown}
            className="flex h-8 cursor-grab select-none items-center justify-between gap-2 border-b border-white/10 bg-neutral-950/80 px-2.5 backdrop-blur-md active:cursor-grabbing"
          >
            <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
              <span className="truncate font-medium text-white/90">
                {hostLabel || "브라우저 워커"}
              </span>
              <button
                type="button"
                onClick={handleToggleBackend}
                title="클릭해서 Aside / Ego 전환"
                className="shrink-0 text-white/45 transition-colors hover:text-white/85"
              >
                · {backend === "aside" ? "Aside" : "Ego"}
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => setInteractive((v) => !v)}
                title={interactive ? "직접 조작 켜짐 (클릭·스크롤)" : "보기 전용"}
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
                title="URL 이동 · 키보드 입력"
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
                title={isRecording ? "녹화 중지 및 MP4 저장" : "녹화 시작"}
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
                title="새로고침"
                className="rounded p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                <RefreshCw className={cn("size-3", busyAction === "reload" && "animate-spin")} />
              </button>
              <button
                type="button"
                onClick={handleToggleExpand}
                title={isExpanded ? "PiP 크기로 줄이기" : "크게 보기"}
                className="rounded p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                {isExpanded ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
              </button>
              <button
                type="button"
                onClick={toggleBrowserMirrorMinimized}
                title="최소화"
                className="rounded p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                <Minus className="size-3" />
              </button>
              <button
                type="button"
                onClick={closeBrowserMirrorOverlay}
                title="닫기"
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
                placeholder="URL(https://...) 또는 입력할 텍스트..."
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
            <span className="truncate">{latestStep || "브라우저 작업 진행 중"}</span>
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
                  <span>{copiedPath ? "복사됨" : "복사"}</span>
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
          onPointerDown={handleResizePointerDown}
          title="드래그해서 크기 조절"
          className="absolute right-0 bottom-0 z-20 size-4 cursor-nwse-resize opacity-0 transition-opacity group-hover:opacity-100"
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
