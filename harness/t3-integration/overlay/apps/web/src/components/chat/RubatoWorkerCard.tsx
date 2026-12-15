// Clean inline progress card for `computer_use` and `browser_agent` tool calls.
// Displays live step progress in the human UI without polluting the main AI context.
import { turnItemDetailRevision, turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import type { EnvironmentId, OrchestrationV2ProjectedTurnItem, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { Check, ChevronDown, ChevronUp, Globe, Monitor, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useReadyEnvironmentId } from "../../state/rubatoCompanion";
import { getClientSettings } from "../../hooks/useSettings";
import { hasDesktopNotifications } from "../../threadNotifications";
import { cn } from "~/lib/utils";
import { useTurnItemDetail } from "../../state/queries";
import {
  openBrowserMirrorOverlay,
  postBrowserMirror,
  type BrowserMirrorStep,
} from "../../state/rubatoBrowserMirror";
import { toolOutputText, workCardModelLabel } from "./rubatoWorkCardModel";

const approvalLabels = {
  reversible: "한 번 승인", send: "이 메시지 보내기", destructive: "삭제 확인", financial: "결제 내용 확인",
  foreground: "이 작업 동안 앞에서 제어 허용", consequential: "직접 확인 필요",
} as const;

const WORKER_TOOL_NAMES = new Set(["computer_use", "browser_agent"]);
const RUBATO_MCP_WORKER_RE = /^(?:Run(?:ning)?\s+)?(?:mcp_rubato-tools_|rubato-tools\.)(?<tool>[A-Za-z0-9_.-]+)\??$/i;
const POLL_MS = 1_400;

function normalizeWorkerToolName(toolName: string | null | undefined): string | null {
  if (typeof toolName !== "string") return null;
  const trimmed = toolName.trim();
  if (!trimmed) return null;
  const stripped = RUBATO_MCP_WORKER_RE.exec(trimmed)?.groups?.tool ?? trimmed;
  return WORKER_TOOL_NAMES.has(stripped) ? stripped : null;
}

interface WorkerProgressResponse {
  readonly ok: boolean;
  readonly steps: ReadonlyArray<BrowserMirrorStep & { readonly since?: number }>;
  readonly approval?: { severity: keyof typeof approvalLabels; summary: string; expiresAt: number } | null;
  readonly receipt?: { summary: string; before: string; after: string; reason: string; canReconcile: boolean } | null;
  readonly resolution?: string;
  readonly control?: { jobId: string; token: string; sessionKey: string; approvalId: string | null; generation: number } | null;
  readonly stopped?: boolean;
  readonly uncertain?: boolean;
  readonly done: boolean;
  readonly succeeded: boolean | null;
  readonly model: string | null;
  readonly workerError: string | null;
}

export function isRubatoWorkerItem(
  item: Pick<OrchestrationV2TurnItem, "type"> & { readonly toolName?: string | null },
): boolean {
  return item.type === "dynamic_tool" && normalizeWorkerToolName(item.toolName) !== null;
}

function parseProgressPath(outputText: string): string | null {
  const match = outputText.match(/^Progress:\s*(.+?progress\.jsonl)\s*$/m);
  return match?.[1]?.trim() || null;
}

function extractTaskSnippet(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const prompt = (input as Record<string, unknown>).prompt;
  if (typeof prompt !== "string") return "";
  const first = prompt.trim().split(/\r?\n/, 1)[0] ?? "";
  return first.length > 72 ? `${first.slice(0, 72)}…` : first;
}

function formatStepTime(iso: string | null, baseMs: number | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  if (baseMs !== null && Number.isFinite(baseMs)) {
    const sec = Math.max(0, Math.floor((ms - baseMs) / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function RubatoTimelineWorkerCard({
  projectedItem,
  environmentId,
}: {
  projectedItem: OrchestrationV2ProjectedTurnItem;
  environmentId: EnvironmentId | null | undefined;
}) {
  const needsDetail = turnItemNeedsDetailFetch(projectedItem.item);
  const detail = useTurnItemDetail(
    needsDetail && environmentId
      ? {
          environmentId,
          threadId: projectedItem.sourceThreadId,
          itemId: projectedItem.sourceItemId,
          revision: turnItemDetailRevision(projectedItem.item),
        }
      : null,
  );
  const fetched = detail.data?.item;
  const item =
    fetched && fetched.type === projectedItem.item.type
      ? (fetched as typeof projectedItem.item)
      : projectedItem.item;
  const toolItem = item.type === "dynamic_tool" ? item : null;
  const isBrowser = toolItem ? normalizeWorkerToolName(toolItem.toolName) === "browser_agent" : false;
  const outputText = toolOutputText(toolItem?.output);
  const progressPath = parseProgressPath(outputText);
  const snippet = extractTaskSnippet(toolItem?.input);
  const inputTier =
    toolItem?.input && typeof toolItem.input === "object" && typeof (toolItem.input as Record<string, unknown>).tier === "string"
      ? String((toolItem.input as Record<string, unknown>).tier)
      : null;

  const [expanded, setExpanded] = useState(false);
  const [progress, setProgress] = useState<WorkerProgressResponse | null>(null);

  const [stopState, setStopState] = useState<"idle" | "pending" | "failed">("idle");
  const [now, setNow] = useState(Date.now);
  const callFailed = item.status === "failed" || item.status === "interrupted" || item.status === "cancelled";
  const isDone = callFailed || progress?.done === true;
  const succeeded = callFailed ? false : progress?.succeeded ?? null;

  useEffect(() => {
    setProgress(null);
    setStopState("idle");
    if (!environmentId || !progressPath) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const res = await postBrowserMirror<WorkerProgressResponse>(
          environmentId,
          "worker-progress",
          { progressPath },
        );
        if (cancelled) return;
        if (res?.ok) setProgress(res);
        if (!res?.done || res.receipt) {
          timer = setTimeout(() => void poll(), POLL_MS);
        }
      } catch {
        if (!cancelled) timer = setTimeout(() => void poll(), POLL_MS * 2);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [environmentId, progressPath]);

  const steps = progress?.steps ?? [];
  const since = steps.at(-1)?.since;
  useEffect(() => {
    if (isDone || !since) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isDone, since]);
  async function stopDesktop() {
    if (!progress?.control || stopState === "pending" || !environmentId) return;
    setStopState("pending");
    try {
      const result = await postBrowserMirror<{ ok: boolean }>(environmentId, "worker-stop", progress.control);
      if (!result.ok) setStopState("failed");
    } catch {
      setStopState("failed");
    }
  }
  const [decision, setDecision] = useState<"pending" | "failed" | null>(null);
  async function decide(action: string) {
    if (!progress?.control || !environmentId || decision === "pending") return;
    setDecision("pending");
    try {
      const result = await postBrowserMirror<{ ok: boolean }>(environmentId, action, progress.control);
      setDecision(result.ok ? null : "failed");
    } catch { setDecision("failed"); }
  }
  const choices = [["worker-reconcile", "다시 확인"], ["worker-confirm-complete", "완료를 직접 확인했어요"], ["worker-end", "작업 종료"]] as const;
  const latestStep = steps.at(-1)?.summary ?? "";
  const elapsed = since && !isDone ? Math.max(0, Math.floor((now - since) / 1000)) : null;
  const firstTimeMs = steps[0]?.time ? Date.parse(steps[0].time) : null;
  const modelLabel = workCardModelLabel(progress?.model ?? null);
  const metaParts = [
    modelLabel,
    !modelLabel && inputTier ? inputTier : null,
    isDone
      ? progress?.uncertain ? "결과 확인 필요" : progress?.stopped ? "중단됨" : succeeded === false ? "실패" : "완료"
      : stopState === "pending" ? "중단 중" : progress?.approval ? "승인 대기" : "진행 중",
    elapsed === null ? null : elapsed + "초",
  ].filter(Boolean);

  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-border/70 bg-card text-foreground">
      {!isDone ? (
        <div className="h-[1.5px] w-full overflow-hidden bg-border/40">
          <div className="h-full w-1/3 animate-pulse bg-foreground/50" />
        </div>
      ) : null}
      <div
        role="button"
        tabIndex={0}
        onClick={() => steps.length > 0 && setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && steps.length > 0) {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className={cn(
          "flex items-center justify-between gap-3 px-3 py-2.5",
          steps.length > 0 && "cursor-pointer hover:bg-muted/40",
        )}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 shrink-0 text-muted-foreground">
            {isDone && succeeded === true ? (
              <Check className="size-3.5" />
            ) : isDone && succeeded === false ? (
              <XCircle className="size-3.5 text-destructive" />
            ) : isBrowser ? (
              <Globe className="size-3.5" />
            ) : (
              <Monitor className="size-3.5" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-1.5">
              <span className="text-[12.5px] font-semibold">
                {isBrowser ? "브라우저" : "컴퓨터 제어"}
              </span>
              {metaParts.length > 0 ? (
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {metaParts.join(" · ")}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
              {(progress?.receipt ? "실행 결과를 확인해 주세요" : progress?.workerError) || latestStep || snippet || (isBrowser ? "브라우저 작업 준비 중" : "화면 제어 준비 중")}
            </div>
          </div>
        </div>

        <div
          className="flex shrink-0 items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          {!isBrowser && progress?.control && !isDone ? (
            <button
              type="button"
              disabled={stopState === "pending"}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={() => void stopDesktop()}
              className="rounded border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-60"
            >
              {stopState === "failed" ? "중단 재시도" : "중단"}
            </button>
          ) : null}
          {isBrowser && !isDone ? (
            <button
              type="button"
              onClick={openBrowserMirrorOverlay}
              className="rounded px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              화면
            </button>
          ) : null}
          {steps.length > 0 ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span>단계 {steps.length}</span>
              {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </button>
          ) : null}
        </div>
      </div>

      {!isBrowser && environmentId && progress?.control && progress.approval ? (
        <ApprovalActions key={reviewKey(progress)} job={progress} environmentId={environmentId} />
      ) : null}
      {!isBrowser && progress?.control && progress.receipt ? (
        <div className="space-y-2 border-t border-border px-3 py-2 text-xs">
          <strong>결과 확인 필요</strong>
          <p>{progress.receipt.summary}</p>
          {progress.receipt ? <p>{progress.receipt.before} → {progress.receipt.after}. {progress.receipt.reason}</p> : null}
          <div className="flex flex-wrap gap-2">
            {choices.filter(([action]) => action !== "worker-reconcile" || progress?.receipt?.canReconcile).map(([action, label]) => (
              <button key={action} type="button" disabled={decision === "pending" || stopState === "pending"}
                className="rounded border border-border px-2 py-1 hover:bg-muted disabled:opacity-60"
                onClick={() => void decide(action)}>{label}</button>
            ))}
          </div>
          {decision === "failed" ? <p role="status">처리하지 못했어요. 현재 상태를 확인해 주세요.</p> : null}
        </div>
      ) : null}
      {progress?.resolution ? <p className="px-3 pb-2 text-xs">{progress.resolution === "user_confirmed" ? "직접 확인함" :
        progress.resolution === "ended" ? "확인 없이 종료함" : "화면에서 완료를 확인함"}</p> : null}
      {expanded && steps.length > 0 ? (
        <div className="border-t border-border/60 bg-muted/25 px-3.5 py-2.5">
          <div className="ml-1.5 flex flex-col gap-1.5 border-l border-border pl-3">
            {steps.map((step, idx) => (
              <div
                key={`${step.time ?? idx}-${idx}`}
                className={cn(
                  "flex items-baseline gap-2.5 text-[11.5px]",
                  idx === steps.length - 1 && !isDone ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                <span className="w-9 shrink-0 font-mono text-[10.5px] text-muted-foreground/70 tabular-nums">
                  {formatStepTime(step.time, firstTimeMs)}
                </span>
                <span className="min-w-0 truncate">{step.summary}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ApprovalActions({ job, environmentId }: { job: ActiveJob; environmentId: EnvironmentId }) {
  const [review, setReview] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { approval, control } = job;
  if (!approval || !control) return null;
  const severity = approval.severity ?? "consequential";
  const label = approvalLabels[severity];
  const highRisk = severity !== "reversible";
  const seconds = Math.max(0, Math.ceil((approval.expiresAt - now) / 1000));
  async function decide(action: string) {
    if (!approval || !control || (action === "worker-approve" && (pending || Date.now() >= approval.expiresAt))) return;
    setPending(true);
    try {
      const result = await postBrowserMirror<{ ok: boolean }>(environmentId, action, control);
      if (result.ok) return;
    } catch { /* the server still owns the decision */ }
    setPending(false);
    setFailed(true);
  }
  return <div className="space-y-2 border-t border-border px-3 py-2 text-sm">
    <strong className={highRisk ? "text-destructive" : undefined}>{label} · 승인 대기</strong>
    <p className="break-words">{approval.summary}</p>
    <p>{severity === "foreground" ? "동작 승인은 별도로 요청합니다." : "이번 동작 한 번만 허용합니다."}</p>
    <p>기다리는 동안 컴퓨터를 사용해도 돼요. 승인 만료까지 {seconds}초</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={() => void decide("worker-reject")}>거절</button>
      <button type="button" onClick={() => void decide("worker-stop")}>중단</button>
      <button key={review ? "confirm" : "review"} type="button" className="rounded border px-2 py-1"
        disabled={!seconds || pending}
        onKeyDown={event => {
          if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) event.preventDefault();
        }}
        onClick={event => {
          if (event.detail > 1 || Date.now() >= approval.expiresAt) return;
          if (highRisk && !review) setReview(true);
          else void decide("worker-approve");
        }}>{highRisk && !review ? "요청 검토" : severity === "financial" ? "결제 승인" : label}</button>
    </div>
    {failed ? <p role="status">처리하지 못했어요. 현재 상태를 확인해 주세요.</p> : null}
  </div>;
}

function reviewKey(job: ActiveJob) {
  return JSON.stringify([job.control, job.approval]);
}

type ActiveJob = Pick<WorkerProgressResponse, "approval" | "control">;
type ResidentJob = ActiveJob & {
  jobId: string; app: string; generation: number; phase: string; stopping: boolean;
};

// Root-owned: navigation, virtualized chat rows and a hidden window must not remove Stop.
export function DesktopWorkerHost() {
  const environmentId = useReadyEnvironmentId();
  const [pending, setPending] = useState<ResidentJob[]>([]);
  useEffect(() => {
    const bridge = window.desktopBridge?.desktopWorker;
    if (!environmentId || !bridge) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let live: ResidentJob[] = [];
    const notified = new Set<string>();
    const off = bridge.onStop((id, generation) => {
      const job = live.find(item => item.jobId === id && item.generation === generation);
      if (job?.control) void postBrowserMirror(environmentId, "worker-stop", job.control).catch(() => {});
    });
    const poll = async () => {
      try {
        const { jobs } = await postBrowserMirror<{ jobs: ResidentJob[] }>(environmentId, "worker-active", {}, AbortSignal.timeout(3500));
        if (disposed) return;
        live = jobs;
        void bridge.status(jobs.map(({ jobId, generation, app, phase, stopping }) => ({ jobId, generation, app, phase, stopping }))).catch(() => {});
        const waiting = jobs.filter(job => job.approval && job.control);
        if (waiting.length) setPending(waiting);
        else setPending(old => old.length ? [] : old);
        for (const job of waiting) {
          const key = `${job.jobId}:${job.generation}`;
          if (notified.has(key) || document.hasFocus() || !hasDesktopNotifications(getClientSettings().notificationMode) ||
              typeof Notification === "undefined" || Notification.permission !== "granted") continue;
          notified.add(key);
          if (notified.size > 64) notified.delete([...notified][0]!);
          const note = new Notification("Rubato에 승인이 필요해요", { body: "작업을 계속하려면 요청을 확인해 주세요.", tag: key });
          note.onclick = () => { void bridge.reveal(); note.close(); };
        }
      } catch { /* Short-lived server handles expire if the connection is lost. */ }
      if (!disposed) timer = setTimeout(() => void poll(), 1200);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); off(); setPending([]); };
  }, [environmentId]);
  if (!pending.length || !environmentId) return null;
  return <aside aria-label="컴퓨터 제어" className="fixed bottom-5 right-5 z-50 max-h-[70vh] w-80 overflow-auto rounded-xl border border-border bg-background p-4 shadow-lg">
    {pending.map(job => <ApprovalActions key={reviewKey(job)} job={job} environmentId={environmentId} />)}
  </aside>;
}
