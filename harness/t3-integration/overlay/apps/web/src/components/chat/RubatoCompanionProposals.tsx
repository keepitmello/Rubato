import { roomList } from "../../state/rubatoRoomCache";
// Text proposals open for review. Pictures and icons keep their inline preview.
// While a new companion is still getting to know the person, chips at the top of its room show which
// topics are settled, which are open and which were left for later.
import { CheckIcon } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import { reviewCopy, type ProposalDecision } from "@t3tools/shared/rubatoProposal";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";

import { RubatoProposalReview } from "./RubatoProposalReview";
import { subscribeUiLanguage, uiLanguage, uiText, proposalText as t } from "../../rubatoI18n";
import {
  acceptCompanionAvatar,
  acceptCompanionIcon,
  rubatoCompanion,
  type CompanionOnboarding,
  type CompanionProposal,
} from "../../state/rubatoCompanion";
import { companionDraft, onboardingChips } from "../../state/rubatoCompanionModel";
import { isRubatoRequestError } from "../../state/rubatoHttp";
import { useComposerDraftStore } from "../../composerDraftStore";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { focusRoomComposer } from "./RubatoCompanionFace";

/** How often an open room looks for new proposals; the companion writes them during its turns. */
const PROPOSALS_POLL_MS = 5_000;

/** The companion's proposals, kept fresh while its room is open; `poke` asks again at once. */
export function useCompanionProposals(
  environmentId: EnvironmentId | null | undefined,
  companionId: string | undefined,
  poke: unknown,
) {
  const [waking, setWaking] = useState(false);
  const [proposals, setProposals] = useState<readonly CompanionProposal[]>([]);
  const visible = useRubatoRoomVisible(Boolean(environmentId && companionId));
  const [revision, bump] = useState(0);
  const refresh = useCallback(() => bump((v) => v + 1), []);
  useEffect(() => {
    if (!visible || !environmentId || !companionId) return;
    const cursor = roomList<CompanionProposal>("proposals");
    return startRoomPoll(PROPOSALS_POLL_MS, async (signal) => {
      const answer = await rubatoCompanion.roomProposals(environmentId, companionId, signal, cursor.revision);
      if (!signal.aborted) setWaking(answer?.waking === true);
      if (!signal.aborted) setProposals(cursor.accept(answer));
    });
  }, [visible, environmentId, companionId, poke, revision]);
  const update = useCallback((next: CompanionProposal) => {
    // Restart the poll so an older in-flight response cannot re-open a decided card.
    bump((v) => v + 1);
    setProposals((current) => current.map((item) => (item.id === next.id ? next : item)));
  }, []);
  return { proposals, refresh, update, waking };
}

export function RubatoProposalCard({
  proposal,
  name,
  companionId,
  environmentId,
  threadId,
  onUpdate,
  onRefresh,
}: {
  proposal: CompanionProposal;
  name?: string | undefined;
  companionId: string;
  environmentId: EnvironmentId | null | undefined;
  threadId: string | null | undefined;
  onUpdate: (next: CompanionProposal) => void;
  onRefresh: () => void;
}) {
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"closed" | "changed" | "apply" | "save" | null>(null);
  const [reason, setReason] = useState("");
  const words = reviewCopy(language, name);
  const disabled = !environmentId || error === "closed";
  const failure = error === "closed" ? t("This proposal is closed.") : error === "changed" ? words.changed
    : error === "apply" ? t("Could not apply the change") : error === "save" ? t("Could not save the change") : null;
  if (proposal.status === "superseded") return null;
  const decide = async (decision: ProposalDecision) => {
    if (!environmentId || busy || disabled) return false;
    setBusy(true);
    setError(null);
    try {
      const args = [environmentId, companionId, proposal.id] as const;
      const needsConfirm = Boolean(decision.confirmResetCompanionIds?.length) || Boolean(proposal.items);
      const answer = needsConfirm ? await rubatoCompanion.decideProposal(...args, decision)
        : decision.applyIds.length ? await rubatoCompanion.applyProposal(...args)
        : await rubatoCompanion.declineProposal(...args, decision.reasons[proposal.id]);
      const next = answer.proposal;
      onUpdate(next);
      if ("feedbackFailed" in answer && answer.feedbackFailed) toastManager.add({ type: "error", title: words.failed });
      if (next.status === "applied" && next.kind === "avatar") {
        const result = await rubatoCompanion.avatar(environmentId, companionId).catch(() => null);
        if (result) acceptCompanionAvatar(companionId, result.avatar, true);
      } else if (next.status === "applied" && next.kind === "icon") {
        const result = await rubatoCompanion.icon(environmentId, companionId).catch(() => null);
        if (result) acceptCompanionIcon(companionId, result.icon);
      }
      return next.status !== "stale";
    } catch (cause) {
      if (isRubatoRequestError(cause) && cause.code === "stale") onUpdate({ ...proposal, status: "stale" });
      else if (isRubatoRequestError(cause) && (cause.code === "closed" || cause.code === "changed")) {
        setError(cause.code);
        onRefresh();
      } else setError(decision.applyIds.length ? "apply" : "save");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const askAgain = () => {
    if (environmentId && threadId)
      useComposerDraftStore
        .getState()
        .setPrompt(scopeThreadRef(environmentId, ThreadId.make(threadId)), companionDraft("again", language));
    focusRoomComposer();
  };
  return (
    <div data-rubato-segno-row="" data-side="segno" data-rubato-proposal-row="">
      {proposal.kind === "piece" ? <RubatoProposalReview proposal={proposal} words={words} busy={busy}
        disabled={disabled} failure={failure} decide={decide} askAgain={askAgain} /> : (
        <section data-rubato-proposal="" data-kind={proposal.kind} data-status={proposal.status} aria-label={uiText("Proposed change")}>
          <header data-rubato-proposal-label="" translate="no">{proposal.label}</header>
          {proposal.kind === "avatar" && proposal.image ? (
            <img data-rubato-proposal-image="" src={proposal.image.url} alt="" draggable={false} />
          ) : null}
          {proposal.kind === "icon" && proposal.image ? (
            <div className="grid size-9 place-items-center rounded-md bg-muted" aria-label={t("Sidebar icon preview")}>
              <img src={proposal.image.url} alt="" draggable={false} className="size-6 object-contain" />
            </div>
          ) : null}
          {proposal.status === "open" ? <>
            <textarea data-rubato-proposal-reason="" rows={1} aria-label={`${t("Keep current")} · ${words.reason}`}
              placeholder={words.reason} disabled={busy || disabled} value={reason} onChange={event => setReason(event.target.value)} />
            <div data-rubato-proposal-actions="" aria-busy={busy}>
              {failure && <span className="w-full text-destructive" role="alert">{failure}</span>}
              <Button size="xs" variant="ghost" data-proposal-action="keep" disabled={busy || disabled} onClick={() => void decide({ applyIds: [],
                declineIds: [proposal.id], reasons: reason.trim() ? { [proposal.id]: reason.trim() } : {} })}>{t("Keep current")}</Button>
              <Button size="xs" variant="outline" data-proposal-action="refine" disabled={busy} onClick={() => focusRoomComposer()}>{uiText("Ask for changes")}</Button>
              <Button size="xs" data-proposal-action="apply" disabled={busy || disabled} onClick={() => void decide({ applyIds: [proposal.id], declineIds: [], reasons: {} })}>{t("Apply")}</Button>
            </div>
          </> : <div data-rubato-proposal-done="" role="status">
            {proposal.status === "applied" ? <><CheckIcon aria-hidden className="size-3.5" />{uiText("Applied")}</> : t("Kept as is")}
            {proposal.reason && <span translate="no"> · {proposal.reason}</span>}
          </div>}
        </section>
      )}
    </div>
  );
}

/** The onboarding's topics at the top of a new companion's room: set ✓, open, or left for later. */
export function RubatoOnboardingChips({ onboarding }: { onboarding: CompanionOnboarding | null | undefined }) {
  const chips = onboardingChips(onboarding);
  if (chips.length === 0) return null;
  return (
    <div data-rubato-companion-onboarding="" className="pointer-events-none absolute inset-x-0 top-12 z-20 flex justify-center px-4">
      <ul aria-label="Getting to know each other" className="pointer-events-auto chat-content-lane flex flex-wrap gap-1.5">
        {chips.map((chip) => (
          <li
            key={chip.key}
            data-rubato-onboarding-chip={chip.key}
            data-state={chip.state}
            data-required={chip.required ? "" : undefined}
            title={chip.value}
          >
            <span>{chip.label}</span>
            {chip.state === "set" ? <CheckIcon aria-hidden="true" className="size-3" /> : null}
            {chip.state === "deferred" ? <small>Later</small> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
