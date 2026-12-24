// A review sends the exact item IDs seen by the user. Older flat proposals keep their original routes.
import type { ProposalDecision } from "@t3tools/shared/rubatoProposal";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { phoneLocale } from "./copy";
import { startRoomPoll } from "./roomPoll";

import { decodeProposal, decodeProposals, type Proposal } from "./proposalModel";
import { isRubatoRequestError, postRubato } from "./rubatoHttp";

const ROUTE = "/rubato/companion";
const POLL_MS = 15_000;

const byRoom = new Map<string, readonly Proposal[]>();
const serializedByRoom = new Map<string, string>();
const listeners = new Set<() => void>();
const NONE: readonly Proposal[] = Object.freeze([]);
const roomKey = (environmentId: string, companionId: string) => `${environmentId}:${companionId}`;

function put(key: string, proposals: readonly Proposal[]) {
  const nextJson = JSON.stringify(proposals);
  if (serializedByRoom.get(key) === nextJson) return;
  serializedByRoom.set(key, nextJson);
  byRoom.set(key, proposals);
  for (const listener of listeners) listener();
}

function merge(key: string, proposal: Proposal) {
  const list = byRoom.get(key) ?? NONE;
  put(key, list.some((item) => item.id === proposal.id) ? list.map((item) => (item.id === proposal.id ? proposal : item)) : [...list, proposal]);
}

async function load(environmentId: EnvironmentId, companionId: string, signal?: AbortSignal) {
  const key = roomKey(environmentId, companionId);
  const before = byRoom.get(key);
  const roomOpen = signal && companionId === "segno";
  const answer = await postRubato<{ waking?: boolean }>(environmentId, ROUTE, "proposals",
    { companionId, ...(roomOpen && { roomOpen: true, language: phoneLocale().startsWith("ko") ? "ko" : "en" }) }, signal ? { signal } : {});
  if (!signal?.aborted && byRoom.get(key) === before) put(key, decodeProposals(answer));
  return answer?.waking === true;
}

/** The Mac would not apply it: the text changed since the companion proposed this. */
export const isStaleProposal = (error: unknown) => isRubatoRequestError(error) && error.code === "stale";

async function decide(environmentId: EnvironmentId, companionId: string, proposalId: string, action: "apply-proposal" | "decline-proposal" | "decide-proposal",
  details: ProposalDecision | { reason?: string } = {}) {
  const answer = await postRubato<{ proposal?: unknown; feedbackFailed?: boolean }>(environmentId, ROUTE, action,
    { companionId, proposalId, language: phoneLocale().startsWith("ko") ? "ko" : "en", ...details }).catch(
    async (error: unknown) => {
      // Stale or already closed (on the desktop, say): the card shows what the Mac now holds.
      if (isRubatoRequestError(error) && error.status === 409) await load(environmentId, companionId).catch(() => undefined);
      throw error;
    },
  );
  const proposal = decodeProposal(answer.proposal);
  if (proposal) merge(roomKey(environmentId, companionId), proposal);
  return { proposal, feedbackFailed: answer.feedbackFailed };
}

export const isRevisedProposal = (error: unknown) => isRubatoRequestError(error) && error.code === "changed";
export const isClosedProposal = (error: unknown) => isRubatoRequestError(error) && error.code === "closed";

export const proposalActions = {
  apply: (environmentId: EnvironmentId, companionId: string, proposalId: string) =>
    decide(environmentId, companionId, proposalId, "apply-proposal"),
  decline: (environmentId: EnvironmentId, companionId: string, proposalId: string, reason = "") =>
    decide(environmentId, companionId, proposalId, "decline-proposal", { reason }),
  review: (environmentId: EnvironmentId, companionId: string, proposalId: string, decision: ProposalDecision, bundle: boolean) => {
    if (bundle || decision.confirmResetCompanionIds?.length) return decide(environmentId, companionId, proposalId, "decide-proposal", decision);
    return decision.applyIds.length ? decide(environmentId, companionId, proposalId, "apply-proposal")
      : decide(environmentId, companionId, proposalId, "decline-proposal", { reason: decision.reasons[proposalId] ?? "" });
  },
};

/** A companion's proposals while its room is open; a Mac without the action leaves the list empty. */
export function useProposals(environmentId: EnvironmentId | null, companionId: string, visible: boolean) {
  const [waking, setWaking] = useState(false);
  const key = environmentId === null ? null : roomKey(environmentId, companionId);
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, []);
  const proposals = useSyncExternalStore(subscribe, () => (key === null ? NONE : (byRoom.get(key) ?? NONE)));
  useEffect(() => {
    if (!visible || environmentId === null) return;
    return startRoomPoll(POLL_MS, async (signal) => {
      const pending = await load(environmentId, companionId, signal);
      if (!signal.aborted) setWaking(pending);
    });
  }, [environmentId, companionId, visible]);
  return { proposals, waking };
}
