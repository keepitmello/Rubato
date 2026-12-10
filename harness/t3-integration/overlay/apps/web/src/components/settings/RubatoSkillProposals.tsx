import type { EnvironmentId } from "@t3tools/contracts";
import { AlertTriangleIcon, CheckIcon, ChevronDownIcon, ShieldCheckIcon, SparklesIcon, WrenchIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  MemoryRequestError,
  notifySkillProposalsChanged,
  rubatoMemory,
  subscribeSkillProposalsChanged,
  type SkillProposal,
  type SkillProposalDiffLine,
  type SkillProposalSummary,
} from "../../state/rubatoMemory";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ago, MemoryCard, MemoryRow, Muted, reportError } from "./RubatoMemoryParts";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";

const DISMISSED_KEY = "rubato.skillProposals.noticeDismissed";

/** Shared lightweight hook used by the sidebar badge and the non-blocking app notice. */
export function useSkillProposalSummary(environmentId: EnvironmentId | null): SkillProposalSummary | null {
  const [summary, setSummary] = useState<SkillProposalSummary | null>(null);

  const load = useCallback(() => {
    if (environmentId === null) {
      setSummary(null);
      return;
    }
    let cancelled = false;
    rubatoMemory.skillProposalsSummary(environmentId).then(
      (res) => { if (!cancelled) setSummary(res); },
      () => {},
    );
    return () => { cancelled = true; };
  }, [environmentId]);

  useEffect(() => load(), [load]);

  useEffect(() => {
    if (environmentId === null) return;
    const onFocus = () => { void load(); };
    window.addEventListener("focus", onFocus);
    const unsub = subscribeSkillProposalsChanged(() => { void load(); });
    return () => {
      window.removeEventListener("focus", onFocus);
      unsub();
    };
  }, [environmentId, load]);

  return summary;
}

function evidenceBadgeLabel(proposal: SkillProposal): string {
  const hasVerifier = proposal.evidence.some((e) => e.kind === "verifier_pass" || e.kind === "intent_verified");
  if (hasVerifier) return "Verified PASS";
  const count = new Set(proposal.evidence.map((e) => e.sessionId)).size;
  return `Repeated (${Math.max(2, count)} sessions)`;
}

function kindBadge(proposal: SkillProposal): { label: string; className: string } {
  if (proposal.kind === "structural") {
    return { label: "Structural note", className: "text-warning-foreground" };
  }
  if (proposal.action === "update") {
    return { label: "Skill update", className: "text-primary" };
  }
  return { label: "New skill", className: "text-success-foreground" };
}

function DiffPreview({ lines }: { lines: readonly SkillProposalDiffLine[] }) {
  if (lines.length === 0) {
    return (
      <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        No line diff available.
      </div>
    );
  }
  return (
    <div className="max-h-72 overflow-auto rounded-md border border-border/70 bg-muted/30 font-mono text-[11.5px] leading-5">
      {lines.map((line, index) => (
        <div
          key={index}
          className={cn(
            "px-3 whitespace-pre-wrap break-words",
            line.kind === "add" && "bg-success/12 text-success-foreground",
            line.kind === "remove" && "bg-destructive/12 text-destructive-foreground",
            line.kind === "hunk" && "bg-muted/60 py-0.5 text-center text-muted-foreground",
            line.kind === "context" && "text-muted-foreground",
          )}
        >
          {line.kind === "add" ? `+ ${line.text}` : line.kind === "remove" ? `- ${line.text}` : line.kind === "hunk" ? line.text : `  ${line.text}`}
        </div>
      ))}
    </div>
  );
}

export function SkillProposalCard({
  environmentId,
  proposal,
  defaultExpanded = false,
  onChanged,
}: {
  environmentId: EnvironmentId | null;
  proposal: SkillProposal;
  defaultExpanded?: boolean;
  onChanged: () => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [current, setCurrent] = useState<SkillProposal>(proposal);
  const [needsConflictConfirm, setNeedsConflictConfirm] = useState(proposal.conflict);

  useEffect(() => {
    setCurrent(proposal);
    setNeedsConflictConfirm(proposal.conflict);
  }, [proposal]);

  const badge = kindBadge(current);
  const isPending = current.status === "pending";

  const approve = async (forceOverwriteOnConflict = false) => {
    if (environmentId === null || busy !== null) return;
    setBusy("approve");
    try {
      const res = await rubatoMemory.approveSkillProposal(environmentId, current.id, forceOverwriteOnConflict);
      toastManager.add({
        type: "success",
        title: current.kind === "structural" ? "Structural note acknowledged" : `Skill "${current.skillName}" applied`,
        description: res.appliedPath ? `Saved to ${res.appliedPath}` : undefined,
      });
      notifySkillProposalsChanged();
      onChanged();
    } catch (cause) {
      if (cause instanceof MemoryRequestError && cause.code === "conflict") {
        // Reload the latest diff from disk so the user inspects what changed before re-confirming.
        try {
          const refreshed = await rubatoMemory.skillProposalDiff(environmentId, current.id);
          setCurrent(refreshed);
          setNeedsConflictConfirm(true);
          setExpanded(true);
        } catch {
          setNeedsConflictConfirm(true);
        }
        toastManager.add({
          type: "warning",
          title: "Skill file changed since draft",
          description: "Review the refreshed diff and confirm again to apply.",
        });
      } else {
        reportError("Could not apply skill proposal", cause);
      }
    } finally {
      setBusy(null);
    }
  };

  const reject = async () => {
    if (environmentId === null || busy !== null) return;
    setBusy("reject");
    try {
      await rubatoMemory.rejectSkillProposal(environmentId, current.id);
      toastManager.add({
        type: "info",
        title: `Dismissed "${current.skillName}"`,
        description: "Similar proposals will be suppressed in future dreams.",
      });
      notifySkillProposalsChanged();
      onChanged();
    } catch (cause) {
      reportError("Could not reject skill proposal", cause);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3 px-4 py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
            <span className={cn("inline-flex items-center gap-1", badge.className)}>
              {current.kind === "structural" ? <WrenchIcon className="size-3" /> : <SparklesIcon className="size-3" />}
              {badge.label}
            </span>
            <span className="text-muted-foreground">·</span>
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <ShieldCheckIcon className="size-3" />
              {evidenceBadgeLabel(current)}
            </span>
            {current.bundled ? (
              <>
                <span className="text-muted-foreground">·</span>
                <span className="text-primary">Bundled skill (Author)</span>
              </>
            ) : null}
            {needsConflictConfirm && isPending ? (
              <>
                <span className="text-muted-foreground">·</span>
                <span className="inline-flex items-center gap-1 text-warning-foreground">
                  <AlertTriangleIcon className="size-3" />
                  Changed on disk
                </span>
              </>
            ) : null}
            <span className="text-muted-foreground">·</span>
            <span className="text-muted-foreground" translate="no">{current.skillName}</span>
            <span className="text-muted-foreground">· {ago(current.createdAt)}</span>
          </div>
          <div className="text-sm font-medium text-foreground">{current.title}</div>
          <Muted className="text-xs leading-relaxed">{current.summary}</Muted>
        </div>

        {isPending ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {needsConflictConfirm ? (
              <Button
                size="sm"
                variant="default"
                disabled={busy !== null}
                onClick={() => void approve(true)}
              >
                {busy === "approve" ? <Spinner className="size-3.5" /> : <CheckIcon className="size-3.5" />}
                Apply over latest
              </Button>
            ) : (
              <Button
                size="sm"
                variant="default"
                disabled={busy !== null}
                onClick={() => void approve(false)}
              >
                {busy === "approve" ? <Spinner className="size-3.5" /> : <CheckIcon className="size-3.5" />}
                {current.kind === "structural" ? "Acknowledge" : "Approve"}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void reject()}
            >
              {busy === "reject" ? <Spinner className="size-3.5" /> : <XIcon className="size-3.5" />}
              Reject
            </Button>
          </div>
        ) : (
          <span className="text-xs font-medium text-muted-foreground">
            {current.status === "approved" ? "Approved" : current.status === "rejected" ? "Rejected" : current.status}
          </span>
        )}
      </div>

      {/* Prompting-lab rationale: behavior change & preserved guarantees */}
      <div className="grid gap-1.5 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs">
        <div>
          <span className="font-medium text-foreground">Behavior change: </span>
          <span className="text-muted-foreground">{current.behaviorChange}</span>
        </div>
        <div>
          <span className="font-medium text-foreground">Preserved guarantees: </span>
          <span className="text-muted-foreground">{current.preservedGuarantees}</span>
        </div>
        <div className="text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground">Sources: </span>
          {current.evidence.slice(0, 3).map((ev, i) => (
            <span key={i} className="mr-2" translate="no">
              {ev.teamRunId ? `team ${ev.teamRunId.slice(0, 8)}` : `session ${ev.sessionId.slice(0, 8)}`}
              {ev.verdict ? ` (${ev.verdict})` : ""}
            </span>
          ))}
        </div>
      </div>

      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          <ChevronDownIcon className={cn("size-3.5 transition-transform", expanded && "rotate-180")} />
          {current.kind === "structural"
            ? (expanded ? "Hide structural memo" : "View structural memo")
            : (expanded ? "Hide before / after diff" : "View before / after diff")}
        </CollapsibleTrigger>
        <CollapsiblePanel className="pt-2">
          {current.kind === "structural" ? (
            <pre className="max-h-72 overflow-auto rounded-md border border-border/70 bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap text-foreground">
              {current.draftContent}
            </pre>
          ) : (
            <div className="space-y-1.5">
              {current.targetPath ? (
                <div className="text-[11px] text-muted-foreground" translate="no">Target: {current.targetPath}</div>
              ) : null}
              <DiffPreview lines={current.diffLines} />
            </div>
          )}
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

/** Section rendered inside the Dream tab of Settings > Memory. */
export function SkillProposalsSection({ environmentId }: { environmentId: EnvironmentId | null }) {
  const [proposals, setProposals] = useState<readonly SkillProposal[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const reload = useCallback(() => {
    if (environmentId === null) return;
    rubatoMemory.skillProposals(environmentId, "all").then(
      (res) => setProposals(res.proposals),
      () => setProposals([]),
    );
  }, [environmentId]);

  useEffect(() => {
    reload();
    return subscribeSkillProposalsChanged(reload);
  }, [reload]);

  if (proposals === null) return null;
  const pending = proposals.filter((p) => p.status === "pending");
  const history = proposals.filter((p) => p.status !== "pending").slice(0, 10);

  if (pending.length === 0 && history.length === 0) return null;

  return (
    <MemoryCard
      title="Skill proposals"
      aside={
        <span>
          {pending.length > 0 ? `${pending.length} waiting for approval` : "All caught up"}
        </span>
      }
      footer="Drafted by the dream from verified passes under claude-prompting-lab standards. Nothing applies until you approve."
    >
      {pending.length === 0 ? (
        <MemoryRow>
          <Muted>No skill proposals waiting for review.</Muted>
        </MemoryRow>
      ) : (
        pending.map((proposal) => (
          <SkillProposalCard
            key={proposal.id}
            environmentId={environmentId}
            proposal={proposal}
            onChanged={reload}
          />
        ))
      )}
      {history.length > 0 ? (
        <div className="px-4 py-2.5">
          <Collapsible open={showHistory} onOpenChange={setShowHistory}>
            <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              <ChevronDownIcon className={cn("size-3.5 transition-transform", showHistory && "rotate-180")} />
              Recent decisions ({history.length})
            </CollapsibleTrigger>
            <CollapsiblePanel className="mt-2 divide-y divide-border/60 rounded-lg border border-border/60">
              {history.map((proposal) => (
                <SkillProposalCard
                  key={proposal.id}
                  environmentId={environmentId}
                  proposal={proposal}
                  onChanged={reload}
                />
              ))}
            </CollapsiblePanel>
          </Collapsible>
        </div>
      ) : null}
    </MemoryCard>
  );
}

/** Compact banner shown at the top of Memory Overview only when pending proposals exist. */
export function SkillProposalsOverviewBanner({
  environmentId,
  onOpenDream,
}: {
  environmentId: EnvironmentId | null;
  onOpenDream: () => void;
}) {
  const summary = useSkillProposalSummary(environmentId);
  if (!summary || summary.pendingCount === 0) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/6 px-4 py-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <SparklesIcon className="size-4 shrink-0 text-primary" />
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            {summary.pendingCount === 1
              ? `1 skill proposal waiting for approval`
              : `${summary.pendingCount} skill proposals waiting for approval`}
          </div>
          {summary.newest ? (
            <div className="truncate text-xs text-muted-foreground">{summary.newest.title}</div>
          ) : null}
        </div>
      </div>
      <Button size="sm" variant="default" onClick={onOpenDream}>
        Review diff
      </Button>
    </div>
  );
}

/**
 * Non-blocking one-time floating notice shown at app entry when new pending skill proposals arrive.
 * Clicking "Review now" opens an inline approval sheet without leaving the current conversation.
 */
export function RubatoSkillProposalNotice() {
  const environmentId = useReadyEnvironmentId();
  const summary = useSkillProposalSummary(environmentId);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [proposals, setProposals] = useState<readonly SkillProposal[]>([]);
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string>(() => {
    try {
      return window.localStorage.getItem(DISMISSED_KEY) ?? "";
    } catch {
      return "";
    }
  });

  const pendingSignature = summary && summary.pendingCount > 0
    ? summary.pendingIds.slice().sort().join(",")
    : "";

  const loadPending = useCallback(() => {
    if (environmentId === null) return;
    setLoadingSheet(true);
    rubatoMemory.skillProposals(environmentId, "pending").then(
      (res) => setProposals(res.proposals),
      () => setProposals([]),
    ).finally(() => setLoadingSheet(false));
  }, [environmentId]);

  const openSheet = () => {
    setSheetOpen(true);
    loadPending();
  };

  const dismissNotice = () => {
    if (pendingSignature) {
      try {
        window.localStorage.setItem(DISMISSED_KEY, pendingSignature);
      } catch { /* ignore storage errors */ }
      setDismissedKey(pendingSignature);
    }
  };

  const showFloatingNotice = Boolean(pendingSignature && dismissedKey !== pendingSignature && !sheetOpen);

  return (
    <>
      {showFloatingNotice && summary ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-4 z-40 w-[min(360px,calc(100vw-2rem))] rounded-xl border border-border bg-popover/95 p-3.5 shadow-lg backdrop-blur-md"
        >
          <div className="flex items-start gap-2.5">
            <SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-xs font-semibold text-foreground">
                {summary.pendingCount === 1
                  ? "New verified skill proposal"
                  : `${summary.pendingCount} verified skill proposals`}
              </div>
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {summary.newest?.title ?? "Review before/after diff before anything changes."}
              </p>
              <div className="flex items-center gap-1.5 pt-1.5">
                <Button size="sm" variant="default" onClick={openSheet}>
                  Review now
                </Button>
                <Button size="sm" variant="ghost" onClick={dismissNotice}>
                  Later
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <Dialog open={sheetOpen} onOpenChange={(open) => { setSheetOpen(open); if (!open) dismissNotice(); }}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Skill proposals</DialogTitle>
            <DialogDescription>
              Drafted from verified passes under claude-prompting-lab standards. Nothing changes until you approve.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="max-h-[68vh] divide-y divide-border/60 overflow-y-auto px-0">
            {loadingSheet ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Spinner className="size-4" /> Loading proposals…
              </div>
            ) : proposals.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                All pending skill proposals have been handled.
              </div>
            ) : (
              proposals.map((proposal) => (
                <SkillProposalCard
                  key={proposal.id}
                  environmentId={environmentId}
                  proposal={proposal}
                  defaultExpanded={proposals.length === 1}
                  onChanged={() => {
                    loadPending();
                  }}
                />
              ))
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setSheetOpen(false); dismissNotice(); }}>
              Close
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
