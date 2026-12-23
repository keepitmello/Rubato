// The Mac sends the original and proposed passages; both room viewers compare them in rubatoProposal.

/** stale: the passage is no longer in the text as it was, so the Mac will not apply it. */
export type ProposalStatus = "open" | "applied" | "declined" | "superseded" | "stale";

export type Proposal =
  | {
      readonly kind: "piece";
      readonly id: string;
      readonly createdAt: number;
      readonly status: ProposalStatus;
      /** Where it is, in the person's language (e.g. "세뇨는 이런 애야 › 말투"). */
      readonly label: string;
      readonly piece: string | null;
      readonly before: string;
      readonly after: string;
    }
  | {
      readonly kind: "avatar" | "icon";
      readonly id: string;
      readonly createdAt: number;
      readonly status: ProposalStatus;
      readonly label: string;
      /** The drawn picture, as a URL the phone can show (a data URL from the Mac). */
      readonly image: string;
    };

const STATUSES: readonly ProposalStatus[] = ["open", "applied", "declined", "superseded", "stale"];

/**
 * One proposal from the Mac, or null for anything that does not read as one. A status this phone
 * does not know is left out: read as open it would offer to apply something the Mac closed.
 */
export function decodeProposal(value: unknown): Proposal | null {
  if (value === null || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || !item.id) return null;
  const createdAt = typeof item.createdAt === "number" ? item.createdAt : Date.parse(String(item.createdAt));
  if (!Number.isFinite(createdAt)) return null;
  const status = item.status === undefined ? "open" : STATUSES.includes(item.status as ProposalStatus) ? (item.status as ProposalStatus) : null;
  if (status === null) return null;
  const label = typeof item.label === "string" ? item.label : "";
  if (item.kind === "avatar" || item.kind === "icon") {
    const url = (item.image as { url?: unknown } | null | undefined)?.url;
    return typeof url === "string" && url ? { kind: item.kind, id: item.id, createdAt, status, label, image: url } : null;
  }
  if (typeof item.before !== "string" || typeof item.after !== "string") return null;
  return {
    kind: "piece",
    id: item.id,
    createdAt,
    status,
    label,
    piece: typeof item.piece === "string" ? item.piece : null,
    before: item.before,
    after: item.after,
  };
}

export function decodeProposals(value: unknown): Proposal[] {
  const list = (value as { proposals?: unknown } | null)?.proposals;
  return Array.isArray(list) ? list.flatMap((item) => decodeProposal(item) ?? []) : [];
}
