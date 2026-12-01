/**
 * Rubato's Browser Agent right-panel surface.
 * Mirrors the live browser controlled by `ego` or `aside`, lets the user take over with
 * mouse/keyboard input, and records the session to an MP4 under ~/.rubato/recordings/.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Circle,
  Copy,
  Globe,
  Hand,
  RefreshCw,
  Send,
  Square,
  Video,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type WheelEvent,
} from "react";
import { cn } from "~/lib/utils";
import {
  postBrowserMirror,
  type BrowserMirrorBackend,
  type BrowserMirrorFrame,
  type BrowserMirrorRecordStopResult,
  type BrowserMirrorStatus,
} from "../state/rubatoBrowserMirror";

export interface RubatoBrowserMirrorPanelProps {
  readonly environmentId: EnvironmentId;
}

const FRAME_POLL_RUNNING_MS = 900;
const FRAME_POLL_IDLE_MS = 2_000;

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function RubatoBrowserMirrorPanel({ environmentId }: RubatoBrowserMirrorPanelProps) {
  const [status, setStatus] = useState<BrowserMirrorStatus | null>(null);
  const [frame, setFrame] = useState<BrowserMirrorFrame | null>(null);
  const [backend, setBackend] = useState<BrowserMirrorBackend>("aside");
  const [urlInput, setUrlInput] = useState("");
  const [urlEditing, setUrlEditing] = useState(false);
  const [interactive, setInteractive] = useState(true);
  const [typeInput, setTypeInput] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const [recordElapsedMs, setRecordElapsedMs] = useState(0);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const backendRef = useRef<BrowserMirrorBackend>(backend);
  backendRef.current = backend;

  const isRunning = status?.activeSession?.status === "running";
  const isRecording = status?.recording?.active === true;

  const refreshStatusAndFrame = useCallback(
    async (signal?: AbortSignal, forceFrame = false) => {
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
          { backend: backendRef.current, force: forceFrame },
          signal,
        );
        if (signal?.aborted) return;
        setFrame(nextFrame);
        if (nextFrame.ok && typeof nextFrame.url === "string" && !urlEditing) {
          setUrlInput(nextFrame.url);
        }
      } catch (error) {
        if (signal?.aborted) return;
        setNotice(error instanceof Error ? error.message : String(error));
      }
    },
    [environmentId, urlEditing],
  );

  // Poll status + live frame while mounted.
  useEffect(() => {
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
  }, [refreshStatusAndFrame, isRunning, isRecording]);

  // Update recording timer every second while recording.
  useEffect(() => {
    if (!isRecording || !status?.recording?.startedAt) {
      setRecordElapsedMs(0);
      return;
    }
    const startedAt = status.recording.startedAt;
    const update = () => setRecordElapsedMs(Math.max(0, Date.now() - startedAt));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [isRecording, status?.recording?.startedAt]);

  const sendInput = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      setBusyAction(action);
      setNotice(null);
      try {
        const res = await postBrowserMirror<{ ok: boolean; error?: string }>(
          environmentId,
          "input",
          { action, backend: backendRef.current, ...payload },
        );
        if (!res.ok && res.error) setNotice(res.error);
        await refreshStatusAndFrame(undefined, true);
      } catch (error) {
        setNotice(error instanceof Error ? error.message : String(error));
      } finally {
        setBusyAction(null);
      }
    },
    [environmentId, refreshStatusAndFrame],
  );

  const handleSelectBackend = async (next: BrowserMirrorBackend) => {
    setBackend(next);
    backendRef.current = next;
    await sendInput("selectBackend", { backend: next });
  };

  const handleNavigate = async (event: FormEvent) => {
    event.preventDefault();
    const raw = urlInput.trim();
    if (!raw) return;
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    setUrlInput(url);
    setUrlEditing(false);
    await sendInput("goto", { url });
  };

  const mapPointerToViewport = (event: MouseEvent<HTMLImageElement>) => {
    const el = imgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const vpWidth = frame?.width || el.naturalWidth || 1280;
    const vpHeight = frame?.height || el.naturalHeight || 800;
    const relX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const relY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    return {
      x: Math.round(relX * vpWidth),
      y: Math.round(relY * vpHeight),
      pctX: relX * 100,
      pctY: relY * 100,
    };
  };

  const handleImageClick = async (event: MouseEvent<HTMLImageElement>) => {
    if (!interactive) return;
    const coords = mapPointerToViewport(event);
    if (!coords) return;
    setRipple({ x: coords.pctX, y: coords.pctY, id: Date.now() });
    await sendInput(event.detail >= 2 ? "dblclick" : "click", {
      x: coords.x,
      y: coords.y,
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
    setBusyAction("record");
    setNotice(null);
    try {
      if (isRecording) {
        const res = await postBrowserMirror<BrowserMirrorRecordStopResult>(
          environmentId,
          "record-stop",
          {},
        );
        if (res.ok && res.path) {
          setNotice(`녹화 저장됨: ${res.path}`);
        } else if (res.error) {
          setNotice(res.error);
        }
      } else {
        await postBrowserMirror(environmentId, "record-start", { backend: backendRef.current });
      }
      await refreshStatusAndFrame(undefined, false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendText = async (event: FormEvent) => {
    event.preventDefault();
    const text = typeInput;
    if (!text.trim()) return;
    setTypeInput("");
    const activeAside = isRunning && status?.activeSession?.backend === "aside" && status.activeSession.asideSessionId;
    if (activeAside && !interactive) {
      await sendInput("steer", { prompt: text.trim() });
    } else {
      await sendInput("type", { text });
    }
  };

  const handleQuickKey = (key: string) => {
    void sendInput("press", { key });
  };

  const handleKeyInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      handleQuickKey("Escape");
    }
  };

  const handleCopyRecordingPath = async () => {
    const filePath = status?.recording?.lastPath;
    if (!filePath) return;
    try {
      await navigator.clipboard.writeText(filePath);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // Clipboard unavailable.
    }
  };

  const tabs = frame?.tabs ?? [];
  const dataUrl =
    frame?.ok && frame.base64
      ? `data:${frame.mimeType === "image/png" ? "image/png" : "image/jpeg"};base64,${frame.base64}`
      : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* Header toolbar: backend switch + live badge + interactive & record controls */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/60 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5 text-xs">
            {(["aside", "ego"] as const).map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => void handleSelectBackend(item)}
                className={cn(
                  "rounded px-2 py-0.5 font-medium transition-colors",
                  backend === item
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item === "aside" ? "Aside" : "Ego"}
              </button>
            ))}
          </div>
          {isRunning ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
              실행 중
            </span>
          ) : (
            <span className="text-[11px] text-muted-foreground">대기</span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setInteractive((v) => !v)}
            title={interactive ? "직접 조작 켜짐 (화면 클릭·스크롤·키보드 입력)" : "보기 전용"}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
              interactive
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border/70 bg-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <Hand className="size-3.5" />
            <span>{interactive ? "조작 ON" : "보기만"}</span>
          </button>

          <button
            type="button"
            disabled={busyAction === "record"}
            onClick={() => void handleToggleRecord()}
            title={isRecording ? "녹화 중지 및 저장" : "브라우저 화면 녹화 시작"}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
              isRecording
                ? "border-destructive/50 bg-destructive/15 text-destructive"
                : "border-border/70 bg-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {isRecording ? (
              <>
                <Square className="size-3 fill-current" />
                <span className="tabular-nums">{formatDuration(recordElapsedMs)}</span>
              </>
            ) : (
              <>
                <Circle className="size-3 fill-red-500 text-red-500" />
                <span>녹화</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Navigation bar */}
      <form
        onSubmit={(e) => void handleNavigate(e)}
        className="flex items-center gap-1 border-b border-border/50 px-2 py-1.5"
      >
        <button
          type="button"
          onClick={() => void sendInput("back")}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="뒤로"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void sendInput("forward")}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="앞으로"
        >
          <ArrowRight className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void sendInput("reload")}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="새로고침"
        >
          <RefreshCw className={cn("size-3.5", busyAction === "reload" && "animate-spin")} />
        </button>
        <input
          type="text"
          value={urlInput}
          onFocus={() => setUrlEditing(true)}
          onBlur={() => setUrlEditing(false)}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder="https://..."
          className="min-w-0 flex-1 rounded-md border border-border/60 bg-muted/30 px-2 py-1 text-xs text-foreground outline-none focus:border-primary/60"
        />
      </form>

      {/* Open tabs strip (when 2+ tabs exist) */}
      {tabs.length > 1 ? (
        <div className="flex items-center gap-1 overflow-x-auto border-b border-border/40 px-2 py-1">
          {tabs.map((tab) => {
            const selected = tab.targetId === frame?.targetId;
            return (
              <button
                key={tab.targetId}
                type="button"
                onClick={() => void sendInput("selectTab", { targetId: tab.targetId })}
                className={cn(
                  "max-w-[160px] shrink-0 truncate rounded px-2 py-0.5 text-[11px] transition-colors",
                  selected
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
                title={tab.url || tab.title}
              >
                {tab.title || tab.url || "Tab"}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Active task prompt banner */}
      {status?.activeSession?.prompt ? (
        <div className="border-b border-border/40 bg-muted/25 px-2.5 py-1 text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground">작업:</span>{" "}
          <span className="line-clamp-1">{status.activeSession.prompt}</span>
        </div>
      ) : null}

      {/* Live mirrored viewport */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/90 p-2">
        {dataUrl ? (
          <div className="relative flex max-h-full max-w-full items-center justify-center">
            <img
              ref={imgRef}
              src={dataUrl}
              alt={frame?.title || "Browser Agent live view"}
              onClick={(e) => void handleImageClick(e)}
              onWheel={handleImageWheel}
              draggable={false}
              className={cn(
                "max-h-full max-w-full select-none rounded border border-white/10 object-contain shadow-lg",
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
          <div className="flex max-w-xs flex-col items-center gap-2 text-center text-xs text-muted-foreground">
            <Globe className="size-8 opacity-40" />
            <p className="font-medium text-foreground/80">
              {backend === "ego" ? "Ego Browser" : "Aside Browser"} 화면 대기 중
            </p>
            <p className="text-[11px] leading-relaxed">
              {frame?.error ||
                "브라우저 에이전트가 작업을 시작하면 여기로 실시간 미러링돼. 위 주소창으로 직접 페이지를 열어도 돼."}
            </p>
          </div>
        )}
      </div>

      {/* Notice / saved recording bar */}
      {(notice || status?.recording?.lastPath) ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/50 bg-muted/30 px-2.5 py-1 text-[11px] text-muted-foreground">
          <div className="flex min-w-0 items-center gap-1.5">
            <Video className="size-3.5 shrink-0 text-primary" />
            <span className="truncate">
              {notice || `최근 녹화: ${status?.recording?.lastPath}`}
            </span>
          </div>
          {status?.recording?.lastPath ? (
            <button
              type="button"
              onClick={() => void handleCopyRecordingPath()}
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
            >
              {copiedPath ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
              <span>{copiedPath ? "복사됨" : "경로 복사"}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Bottom keyboard / steer bar */}
      <form
        onSubmit={(e) => void handleSendText(e)}
        className="flex items-center gap-1 border-t border-border/60 px-2 py-1.5"
      >
        <input
          type="text"
          value={typeInput}
          onChange={(e) => setTypeInput(e.target.value)}
          onKeyDown={handleKeyInputKeyDown}
          placeholder={interactive ? "화면에 텍스트 입력 후 Enter..." : "Aside 실행 중 지시 보내기..."}
          className="min-w-0 flex-1 rounded-md border border-border/60 bg-muted/30 px-2 py-1 text-xs text-foreground outline-none focus:border-primary/60"
        />
        <button
          type="button"
          onClick={() => handleQuickKey("Enter")}
          className="rounded border border-border/60 px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          title="Enter 키 전송"
        >
          ⏎
        </button>
        <button
          type="button"
          onClick={() => handleQuickKey("Backspace")}
          className="rounded border border-border/60 px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          title="Backspace 키 전송"
        >
          ⌫
        </button>
        <button
          type="submit"
          disabled={!typeInput.trim() || busyAction !== null}
          className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs font-medium text-primary-foreground disabled:opacity-40"
        >
          <Send className="size-3" />
        </button>
      </form>
    </div>
  );
}
