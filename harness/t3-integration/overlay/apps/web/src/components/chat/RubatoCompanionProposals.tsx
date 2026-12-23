// Text proposals open for review. Pictures and icons keep their inline preview.
// While a new companion is still getting to know the person, chips at the top of its room show which
// topics are settled, which are open and which were left for later.
import { CheckIcon } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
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
    return startRoomPoll(PROPOSALS_POLL_MS, async (signal) => {
      const answer = await rubatoCompanion.proposals(environmentId, companionId, signal, companionId === "segno");
      if (!signal.aborted) setWaking(answer?.waking === true);
      if (!signal.aborted) setProposals(Array.isArray(answer?.proposals) ? answer.proposals : []);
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
  companionId,
  environmentId,
  threadId,
  onUpdate,
  onRefresh,
}: {
  proposal: CompanionProposal;
  companionId: string;
  environmentId: EnvironmentId | null | undefined;
  threadId: string | null | undefined;
  onUpdate: (next: CompanionProposal) => void;
  onRefresh: () => void;
}) {
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"apply" | "decline" | "closed" | null>(null);
  const decide = async (apply: boolean) => {
    if (!environmentId || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const action = apply ? rubatoCompanion.applyProposal : rubatoCompanion.declineProposal;
      const { proposal: next } = await action(environmentId, companionId, proposal.id);
      onUpdate(next);
      if (!apply) return;
      // An applied picture is the companion's picture now, everywhere.
      if (next.kind === "avatar") {
        const answer = await rubatoCompanion.avatar(environmentId, companionId).catch(() => null);
        if (answer) acceptCompanionAvatar(companionId, answer.avatar, true);
      } else if (next.kind === "icon") {
        const answer = await rubatoCompanion.icon(environmentId, companionId).catch(() => null);
        if (answer) acceptCompanionIcon(companionId, answer.icon);
      }
    } catch (cause) {
      if (isRubatoRequestError(cause) && cause.code === "stale") onUpdate({ ...proposal, status: "stale" });
      else if (isRubatoRequestError(cause) && cause.code === "closed") {
        setFailure("closed");
        onRefresh();
      } else {
        if (proposal.kind === "piece") setFailure(apply ? "apply" : "decline");
        else toastManager.add({ type: "error", title: uiText("Could not apply the change") });
      }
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
  const actions = (returnToComposer: (focus: () => void) => void) => {
    if (proposal.status === "stale") return (
      <div data-rubato-proposal-actions="" data-rubato-proposal-stale="">
        <span>{uiText("The text changed since this was written.")}</span>
        <Button size="sm" variant="outline" onClick={() => returnToComposer(askAgain)}>{t("Ask again")}</Button>
      </div>
    );
    if (proposal.status !== "open") return (
      <div data-rubato-proposal-done="" role="status">
        {proposal.status === "applied" && <CheckIcon aria-hidden="true" className="size-3.5" />}
        <span>{uiText(proposal.status === "applied" ? "Applied" : "Not applied")}</span>
      </div>
    );
    if (failure === "closed") return <div data-rubato-proposal-done="" role="status">{t("This proposal is closed.")}</div>;
    const piece = proposal.kind === "piece";
    const apply = <Button size={piece ? "sm" : "xs"} disabled={busy || !environmentId} onClick={() => void decide(true)}>{t("Apply")}</Button>;
    return (
      <div data-rubato-proposal-actions="" aria-busy={busy}>
        {failure && (
          <span className="w-full text-destructive" role="alert">
            {t(failure === "apply" ? "Could not apply the change" : "Could not save the change")}
          </span>
        )}
        {piece ? (
          <Button size="sm" className="me-auto" variant="ghost" disabled={busy || !environmentId} onClick={() => void decide(false)}>
            {t("Keep as is")}
          </Button>
        ) : apply}
        <Button size={piece ? "sm" : "xs"} variant="outline" disabled={busy} onClick={() => returnToComposer(focusRoomComposer)}>
          {uiText("Rewrite more")}
        </Button>
        {piece && apply}
      </div>
    );
  };
  return (
    <div data-rubato-segno-row="" data-side="segno" data-rubato-proposal-row="">
      {proposal.kind === "piece" ? <RubatoProposalReview proposal={proposal} actions={actions} /> : (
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
          {actions((focus) => focus())}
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
