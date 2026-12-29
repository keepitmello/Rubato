import { workTarget } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { cn, randomUUID } from "../../lib/utils";
import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import { rubatoCompanion, useRubatoCompanion } from "../../state/rubatoCompanion";
import {
  MemoryRequestError,
  notifySkillProposalsChanged,
  rubatoMemory,
  subscribeSkillProposalsChanged,
  type SkillProposal,
  type SkillProposalDiffLine,
  type SkillProposalSummary,
} from "../../state/rubatoMemory";
import { useCompanionSender } from "../../state/rubatoSegnoMemory";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ago } from "./RubatoMemoryParts";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { RubatoStatusTag } from "./RubatoSettingsPatterns";

// Segno can publish or resolve an item while this window stays in the foreground.
function useProposals<T>(environmentId: EnvironmentId | null, load: (id: EnvironmentId) => Promise<T>) {
  const [snapshot, setSnapshot] = useState<{ id: EnvironmentId; value?: T; failed: boolean }>();
  useEffect(() => {
    if (!environmentId) return;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void load(environmentId).then(
        (value) => {
          if (generation === request) setSnapshot({ id: environmentId, value, failed: false });
        },
        () => {
          if (generation === request) setSnapshot({ id: environmentId, failed: true });
        },
      );
    };
    refresh();
    const unsubscribe = subscribeSkillProposalsChanged(refresh);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 60_000);
    return () => {
      generation++;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      unsubscribe();
    };
  }, [environmentId, load]);
  return snapshot?.id === environmentId ? snapshot : undefined;
}

export function useSkillProposalSummary(environmentId: EnvironmentId | null): SkillProposalSummary | null {
  return useProposals(environmentId, rubatoMemory.skillProposalsSummary)?.value ?? null;
}

function publicationKey(env: EnvironmentId, proposal: SkillProposal) {
  return JSON.stringify([env, proposal.id, proposal.publication?.revision ?? 0]);
}

function requestIdFor(key: string) {
  const name = `rubato.proposal.request.${key}`;
  const id = randomUUID();
  try {
    const saved = window.localStorage.getItem(name);
    if (saved) return saved;
    window.localStorage.setItem(name, id);
  } catch { /* The mounted card still keeps its request id. */ }
  return id;
}

function DiffPreview({ lines }: { lines: readonly SkillProposalDiffLine[] }) {
  if (!lines.length) return <p className="text-muted-foreground">{uiText("No changes to compare.")}</p>;
  return (
    <div translate="no" className="max-h-72 overflow-auto rounded-[var(--rb-radius-control)] bg-muted/40 font-mono text-xs leading-5">
      {lines.map((line, index) => (
        <div key={index} className={cn(
          "px-3 whitespace-pre-wrap [overflow-wrap:anywhere]",
          line.kind === "add" && "bg-success/12 text-foreground",
          line.kind === "remove" && "bg-destructive/12 text-foreground",
          line.kind === "hunk" && "text-center text-muted-foreground",
        )}>
          {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}{line.text}
        </div>
      ))}
    </div>
  );
}

function Disclosure({ label, children, open, onOpenChange, kind }: {
  label: string;
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind?: string;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger data-proposal-disclosure={kind} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
        <ChevronDownIcon className={cn("size-3.5", open && "rotate-180")} />{label}
      </CollapsibleTrigger>
      <CollapsiblePanel className="min-w-0 space-y-3 pt-2">
        {open && children}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ProposalDetails({ proposal: p }: { proposal: SkillProposal }) {
  const excerpts = p.evidence.map((source) => source.excerpt?.trim()).filter(Boolean);
  return (
    <>
      {p.kind === "structural" ? (
        <div translate="no" className="max-h-80 min-w-0 overflow-auto">
          <ChatMarkdown text={p.details?.draft || p.draftContent} cwd={undefined} />
        </div>
      ) : (
        <div className="min-w-0 space-y-1.5">
          {p.targetPath && <p translate="no" className="text-xs text-muted-foreground">{p.targetPath}</p>}
          <DiffPreview lines={p.diffLines} />
        </div>
      )}
      {[
        [uiText("What will change"), p.details?.change || p.behaviorChange],
        [uiText("What stays the same"), p.details?.guarantees || p.preservedGuarantees],
      ].map(([label, text]) => text && (
        <div key={label}><h4 className="font-medium">{label}</h4><p translate="no">{text}</p></div>
      ))}
      {excerpts.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="font-medium">{uiText("Proposal sources")}</h4>
          {excerpts.map((text, i) => <blockquote translate="no" key={i} className="whitespace-pre-wrap text-muted-foreground">{text}</blockquote>)}
        </div>
      )}
      {p.decision?.reason && <p translate="no">{p.decision.reason}</p>}
    </>
  );
}

const syncFailed = "The skill was applied, but Antigravity couldn’t sync it.";
type Action = "approve" | "reject" | "fixed" | "dispatch" | "discuss" | "progress";
const errors: Record<Action, string> = {
  approve: "Couldn’t confirm the skill was applied. Please try again.",
  reject: "Couldn’t reject this proposal. Please try again.",
  fixed: "Couldn’t mark this as fixed. Please try again.",
  dispatch: "Couldn’t confirm the work started. Try starting it again.",
  discuss: "Couldn’t send the question to Segno.",
  progress: "Couldn’t open the conversation. Please try again.",
};

function ProposalActions({ proposal: p, environmentId, onLater, onNavigate, onConflict }: {
  proposal: SkillProposal;
  environmentId: EnvironmentId;
  onLater: () => void;
  onNavigate?: (() => void) | undefined;
  onConflict: () => void;
}) {
  const navigate = useNavigate();
  const sender = useCompanionSender(environmentId, "segno");
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<"dispatch" | "reject" | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const request = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const structural = p.kind === "structural";
  const running = p.state === "in_progress";
  const { id, revision } = p;
  const cancel = () => {
    setPreview(null);
    setError("");
    opener.current?.focus();
  };
  const run = async (action: Action) => {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      if (action === "progress" || action === "discuss") {
        let target = sender.threadId ? { environmentId, threadId: sender.threadId as string } : null;
        if (action === "progress") {
          target = p.action?.sessionId ? workTarget(environmentId, await rubatoCompanion.thread(environmentId, p.action.sessionId)) : null;
          if (!target) {
            setError("The conversation isn’t ready yet. Try again in a moment.");
            notifySkillProposalsChanged();
            return;
          }
        } else {
          // Ask about this public record, not the workspace, draft or private evidence.
          await sender.send(`${uiText("Can we discuss this proposal before I decide?")} ${id}`);
        }
        if (mounted.current && target) {
          await navigate({ to: "/$environmentId/$threadId", params: target });
          onNavigate?.();
        }
        return;
      }
      const requestId = () => (request.current ??= p.action?.requestId || requestIdFor(publicationKey(environmentId, p)));
      let title: string;
      if (action === "dispatch") {
        await rubatoMemory.dispatchSkillProposal(environmentId, id, revision, requestId());
        title = "Work started";
      } else if (action === "approve") {
        const { proposal } = await rubatoMemory.approveSkillProposal(environmentId, id, revision, requestId());
        title = proposal.decision?.agySync === "failed" ? syncFailed : "Skill applied";
      } else if (action === "fixed") {
        await rubatoMemory.markSkillProposalFixed(environmentId, id, revision);
        title = "Marked as fixed";
      } else {
        await rubatoMemory.rejectSkillProposal(environmentId, id, revision, reason.trim());
        title = "Proposal rejected";
      }
      toastManager.add({ type: title === syncFailed ? "warning" : "success", title: uiText(title) });
      setPreview(null);
      notifySkillProposalsChanged();
    } catch (cause) {
      const code = cause instanceof MemoryRequestError ? cause.code : null;
      if (code === "conflict" && action === "approve") {
        onConflict();
      } else if (code === "stale-revision" || code === "already-decided" || code === "not-actionable") {
        setPreview(null);
        setError("The proposal changed. Check the latest version before deciding.");
        notifySkillProposalsChanged();
      } else {
        setError(errors[action]);
      }
    } finally {
      setBusy(null);
    }
  };
  const primary = running ? "progress" : structural ? "dispatch" : "approve";
  const previewReady = Boolean(p.origin?.workspacePath && p.brief?.action && p.target?.checkSpec);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <Button size="sm" variant={preview ? "outline" : "default"}
          data-proposal-action={primary}
          disabled={!!busy || p.conflict || (preview === "reject" && primary === "approve")}
          aria-expanded={primary === "dispatch" ? preview === "dispatch" : undefined}
          onClick={(event) => {
            if (primary !== "dispatch") return void run(primary);
            opener.current = event.currentTarget;
            setError("");
            setPreview(preview === "dispatch" ? null : "dispatch");
          }}>
          {busy === primary && <Spinner className="size-3.5" />}
          {uiText(running ? "View progress" : structural ? "Assign agent" : "Apply")}
        </Button>
        <div className="flex flex-wrap items-center gap-1">
          {structural ? (
            <Button size="sm" variant="ghost" data-proposal-action="fixed" disabled={!!busy || !!preview} onClick={() => void run("fixed")}>{uiText("Dismiss as fixed")}</Button>
          ) : (
            <Button size="sm" variant="ghost" data-proposal-action="later" disabled={!!busy} onClick={onLater}>{uiText("Later")}</Button>
          )}
          {!running && sender.ready && (
            <Button size="sm" variant="ghost" data-proposal-action="discuss" disabled={!!busy} onClick={() => void run("discuss")}>{uiText("Discuss with Segno")}</Button>
          )}
          <Button size="sm" variant="ghost" data-proposal-action="reject" disabled={!!busy} aria-expanded={preview === "reject"} onClick={(event) => {
            opener.current = event.currentTarget;
            setError("");
            setPreview(preview === "reject" ? null : "reject");
          }}>{uiText("Reject proposal")}</Button>
        </div>
      </div>
      {preview && (
        <form className="flex flex-wrap items-center gap-2 rounded-[var(--rb-radius-card)] border-[0.5px] border-[var(--rb-hairline-strong)] bg-card p-3"
          onSubmit={(event) => { event.preventDefault(); if (preview === "reject" || previewReady) void run(preview); }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              if (!busy) cancel();
            }
          }}>
          {preview === "reject" && running && (
            <p className="w-full text-muted-foreground">{uiText("Rejecting this proposal won’t stop the agent’s work.")}</p>
          )}
          {preview === "dispatch" ? (
            previewReady ? (
              <dl className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                <dt className="text-muted-foreground">{uiText("Work folder")}</dt><dd translate="no">{p.origin.workspacePath}</dd>
                <dt className="text-muted-foreground">{uiText("Task for the agent")}</dt><dd translate="no">{p.brief.action}</dd>
                <dt className="text-muted-foreground">{uiText("How to check completion")}</dt><dd translate="no">{p.target.checkSpec}</dd>
              </dl>
            ) : <p className="w-full">{uiText("The work details are incomplete. Work can’t start yet.")}</p>
          ) : (
            <Input autoFocus className="min-w-0 flex-[1_1_12rem]" maxLength={500} value={reason} disabled={!!busy}
              placeholder={uiText("Reason for rejecting (optional)")} aria-label={uiText("Reason for rejecting (optional)")}
              onChange={(event) => setReason(event.target.value)} />
          )}
          <Button autoFocus={preview === "dispatch"} type="submit" size="sm" data-proposal-confirm={preview} disabled={!!busy || (preview === "dispatch" && !previewReady)}>
            {uiText(preview === "dispatch" ? "Start" : "Reject")}
          </Button>
          <Button type="button" size="sm" variant="ghost" data-proposal-cancel="" disabled={!!busy} onClick={cancel}>{uiText("Cancel")}</Button>
        </form>
      )}
      {error && <p role="alert" className="text-xs text-destructive-foreground">{uiText(error)}</p>}
    </div>
  );
}

function SkillProposalCard({ environmentId, proposal, originName, onLater, onNavigate }: {
  environmentId: EnvironmentId;
  proposal: SkillProposal;
  originName: string;
  onLater: () => void;
  onNavigate?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(proposal.conflict);
  const [comparison, setComparison] = useState<SkillProposal>();
  const [blocked, setBlocked] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const p = comparison && comparison.revision >= proposal.revision ? comparison : proposal;
  const pending = p.state === "ready_for_user" || p.state === "in_progress";
  const structural = p.kind === "structural";
  const conflict = pending && (blocked || p.conflict);
  const verdict = p.review?.recommendation?.trim() || p.review?.summary?.trim();
  const title = p.brief?.action || p.title || p.brief?.problem;
  const summary = [p.brief?.problem || p.summary, p.brief?.effect].filter((text, i, items) =>
    text && text !== title && text !== verdict && items.indexOf(text) === i).join(" ");
  const refreshConflict = async () => {
    setRefreshing(true);
    setBlocked(true);
    setExpanded(true);
    try {
      const refreshed = await rubatoMemory.showSkillProposal(environmentId, p.id);
      setComparison(refreshed);
      setFailed(false);
      setBlocked(refreshed.conflict);
    } catch {
      setFailed(true);
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <article data-proposal-id={p.id} data-proposal-state={p.state} data-proposal-kind={p.kind} data-proposal-operation={p.operation} className="min-w-0 space-y-3 py-4 text-[13px] leading-5 [overflow-wrap:anywhere] text-foreground">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <RubatoStatusTag>{uiText(structural ? "Something to fix" : p.operation === "update" ? "Improve a skill" : "New skill")}</RubatoStatusTag>
          {originName && <span translate="no">{originName}</span>}
          <time className="tabular-nums" dateTime={p.createdAt}>{ago(p.createdAt)}</time>
        </div>
        <h3 translate="no" className="text-[15px] font-semibold">{title}</h3>
        {summary && <p translate="no">{summary}</p>}
      </div>
      {verdict && (
        <p className="rounded-[var(--rb-radius-control)] bg-primary/8 px-3 py-2">
          <span className="font-medium text-primary">{uiText("Segno’s review")} · </span><span translate="no">{verdict}</span>
        </p>
      )}
      {conflict && (
        <p role="alert" className="text-warning-foreground">
          {uiText("This skill has changed. Compare the latest version below. It won’t be overwritten.")}
        </p>
      )}
      {pending ? (
        <ProposalActions key={p.state} proposal={conflict ? { ...p, conflict } : p} environmentId={environmentId}
          onLater={onLater} onNavigate={onNavigate} onConflict={() => void refreshConflict()} />
      ) : (
        <p data-proposal-outcome={p.state === "rejected" ? "rejected" : p.decision?.kind === "fixed" ? "fixed" : structural ? "reviewed" : "applied"} className="text-xs font-medium text-muted-foreground">
          {uiText(p.state === "rejected" ? "Proposal rejected" : p.decision?.kind === "fixed" ? "Marked as fixed" : structural ? "Reviewed" : "Skill applied")}
        </p>
      )}
      {p.decision?.agySync === "failed" && <p role="status" className="text-warning-foreground">{uiText(syncFailed)}</p>}
      <Disclosure kind="details" open={expanded} onOpenChange={setExpanded} label={uiText(structural ? "View details" : "Proposed changes")}>
        {refreshing ? <Spinner className="size-4" /> : failed ? (
          <div role="alert">{uiText("Couldn’t load the latest changes.")} <Button size="sm" variant="ghost" onClick={() => void refreshConflict()}>{uiText("Try again")}</Button></div>
        ) : <ProposalDetails proposal={p} />}
      </Disclosure>
    </article>
  );
}

const seenInWindow = new Set<string>();
function seen(key: string) {
  if (seenInWindow.has(key)) return true;
  try { return window.localStorage.getItem(`rubato.proposal.seen.${key}`) === "1"; }
  catch { return false; }
}
function remember(key: string) {
  seenInWindow.add(key);
  try { window.localStorage.setItem(`rubato.proposal.seen.${key}`, "1"); }
  catch { /* Keep the in-memory dismissal when storage is unavailable. */ }
}

function ProposalList({ environmentId, rows, close }: {
  environmentId: EnvironmentId;
  rows: readonly SkillProposal[];
  close?: () => void;
}) {
  const { companions } = useRubatoCompanion();
  const [later, setLater] = useState<string[]>([]);
  return (
    <div className="min-w-0 divide-y-[0.5px] divide-[var(--rb-hairline)]">
      {rows.map((p) => {
        const key = publicationKey(environmentId, p);
        const companionId = p.origin?.companionId;
        const name = companionId ? companions.find((item) => item.id === companionId)?.title : null;
        const originName = companionId ? (name && name !== "Segno" ? name : uiText(companionId === "segno" ? "Segno" : "Companion"))
          : p.origin?.store || p.store || p.origin?.projectId || "";
        if (later.includes(key) && p.state === "ready_for_user") {
          return (
            <div className="flex min-w-0 items-center gap-2 py-3 text-[13px]" key={key}>
              <span translate="no" className="min-w-0 flex-1 truncate">{p.brief?.action || p.title}</span>
              <Button size="sm" variant="ghost" data-proposal-action="review" onClick={() => setLater((items) => items.filter((item) => item !== key))}>{uiText("Review now")}</Button>
            </div>
          );
        }
        return <SkillProposalCard key={key} proposal={p} environmentId={environmentId} originName={originName} onNavigate={close}
          onLater={() => {
            remember(key);
            if (close && rows.length === 1) close();
            else setLater((items) => [...items, key]);
            notifySkillProposalsChanged();
          }} />;
      })}
    </div>
  );
}

function LoadError() {
  return <div role="alert" className="text-[13px]">{uiText("Couldn’t load proposals.")} <Button size="sm" variant="ghost" onClick={notifySkillProposalsChanged}>{uiText("Try again")}</Button></div>;
}

export function SkillProposalsSection({ environmentId }: { environmentId: EnvironmentId | null }) {
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const snapshot = useProposals(environmentId, rubatoMemory.skillProposals);
  const [historyOpen, setHistoryOpen] = useState(false);
  if (!environmentId || !snapshot) return null;
  if (!snapshot.value) return <LoadError />;
  const pending = snapshot.value.proposals.filter((p) => p.state === "ready_for_user" || p.state === "in_progress");
  const history = snapshot.value.proposals.filter((p) => p.state === "approved" || p.state === "rejected").slice(0, 10);
  return (
    <>
      <div className="min-w-0 px-4">
        {pending.length ? <ProposalList environmentId={environmentId} rows={pending} /> : <p className="text-[13px] text-muted-foreground">No pending suggestions.</p>}
        {history.length > 0 && (
          <Disclosure kind="history" open={historyOpen} onOpenChange={setHistoryOpen} label={uiText("Recent decisions")}>
            <ProposalList environmentId={environmentId} rows={history} />
          </Disclosure>
        )}
      </div>
    </>
  );
}

function loadPending(environmentId: EnvironmentId) {
  return rubatoMemory.skillProposals(environmentId, "pending");
}

function ProposalNotice({ environmentId }: { environmentId: EnvironmentId }) {
  const summary = useSkillProposalSummary(environmentId);
  const [open, setOpen] = useState(false);
  const [, setDismissed] = useState(0);
  // Only the newest publication revision travels in the summary. Resolve the whole
  // batch before dismissing it so resolving its first item never re-alerts the rest.
  const snapshot = useProposals(open || summary?.pendingCount ? environmentId : null, loadPending);
  const rows = snapshot?.value?.proposals.filter((p) => p.state === "ready_for_user" || p.state === "in_progress") ?? [];
  const fresh = rows.filter((p) => p.state === "ready_for_user" && !seen(publicationKey(environmentId, p)));
  const first = fresh[0];
  const dismiss = () => {
    fresh.forEach((p) => remember(publicationKey(environmentId, p)));
    setDismissed((n) => n + 1);
  };
  const close = () => { dismiss(); setOpen(false); };
  return (
    <>
      {first && !open && (
        <div role="status" className="fixed right-4 bottom-4 z-40 w-[min(360px,calc(100vw-2rem))] space-y-1 rounded-[var(--rb-radius-card)] border-[0.5px] border-[var(--rb-hairline-strong)] bg-popover/95 p-4 text-[13px] text-popover-foreground shadow-lg backdrop-blur-md">
          <div className="font-semibold">{uiText("Improvement proposals")} <span className="tabular-nums">{fresh.length}</span></div>
          <p translate="no" className="line-clamp-2 [overflow-wrap:anywhere]">{first.brief?.action || first.title}</p>
          <div className="flex items-center gap-3 pt-2">
            <Button size="sm" data-proposal-action="review" onClick={() => { dismiss(); setOpen(true); }}>{uiText("Review now")}</Button>
            <Button size="sm" variant="ghost" data-proposal-action="later" onClick={dismiss}>{uiText("Later")}</Button>
          </div>
        </div>
      )}
      <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader><DialogTitle className="text-[15px] font-semibold">{uiText("Improvement proposals")}</DialogTitle></DialogHeader>
          <DialogPanel className="max-h-[68vh] min-w-0 overflow-y-auto bg-card">
            {open && (snapshot?.failed ? <LoadError /> : !snapshot?.value ? <Spinner className="size-4" /> : rows.length ? (
              <ProposalList environmentId={environmentId} rows={rows} close={close} />
            ) : <p className="py-6 text-center text-[13px] text-muted-foreground">{uiText("No proposals left to review.")}</p>)}
          </DialogPanel>
          <DialogFooter><Button size="sm" variant="outline" onClick={close}>{uiText("Close")}</Button></DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function RubatoSkillProposalNotice() {
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const environmentId = useReadyEnvironmentId();
  return environmentId ? <ProposalNotice key={environmentId} environmentId={environmentId} /> : null;
}
