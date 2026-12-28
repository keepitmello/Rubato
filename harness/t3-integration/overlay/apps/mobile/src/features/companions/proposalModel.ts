import type { ProposalEdit, ProposalStatus } from "@t3tools/shared/rubatoProposal";
export type { ProposalStatus } from "@t3tools/shared/rubatoProposal";

export type Proposal =
  | {
      readonly kind: "piece";
      readonly id: string;
      readonly createdAt: number;
      readonly status: ProposalStatus;
      /** Where it is, in the person's language (e.g. "세뇨는 이런 애야 › 말투"). */
      readonly label: string;
      readonly piece?: string | null;
      readonly before?: string;
      readonly after?: string;
      readonly items?: readonly ProposalEdit[];
      readonly reason?: string;
      readonly mode?: "patch" | "rewrite";
      readonly summary?: string;
      readonly updateIds?: readonly string[];
      readonly resetCompanion?: boolean;
      readonly companionBefore?: string;
    }
  | {
      readonly kind: "avatar" | "icon";
      readonly id: string;
      readonly createdAt: number;
      readonly status: ProposalStatus;
      readonly label: string;
      /** The drawn picture, as a URL the phone can show (a data URL from the Mac). */
      readonly image: string | null;
      readonly reason?: string;
    };

const STATUSES: readonly ProposalStatus[] = ["open", "applied", "declined", "superseded", "stale"];

function optionalEditMeta(raw: Record<string, unknown>) {
  const mode: "patch" | "rewrite" | undefined = raw.mode === "patch" || raw.mode === "rewrite" ? raw.mode : undefined;
  const summary = typeof raw.summary === "string" && raw.summary.trim() ? raw.summary : undefined;
  const updateIds = Array.isArray(raw.updateIds) && raw.updateIds.every((uid) => typeof uid === "string")
    ? (raw.updateIds as string[])
    : undefined;
  const resetCompanion = raw.resetCompanion === true ? true : undefined;
  const companionBefore = typeof raw.companionBefore === "string" ? raw.companionBefore : undefined;
  return {
    ...(mode ? { mode } : {}),
    ...(summary ? { summary } : {}),
    ...(updateIds ? { updateIds } : {}),
    ...(resetCompanion ? { resetCompanion } : {}),
    ...(companionBefore !== undefined ? { companionBefore } : {}),
  };
}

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
  const note = typeof item.reason === "string" ? { reason: item.reason } : {};
  if (item.kind === "avatar" || item.kind === "icon") {
    const url = (item.image as { url?: unknown } | null | undefined)?.url;
    if (status === "open" && (typeof url !== "string" || !url)) return null;
    return { kind: item.kind, id: item.id, createdAt, status, label, image: status === "open" ? url as string : null, ...note };
  }
  if (item.kind === "piece" && item.items !== undefined) {
    // Reject an incomplete revision rather than silently omitting choices from the decision.
    const items = item.items;
    if (!Array.isArray(items) || !items.length || !items.every(edit => edit && typeof edit.id === "string" && edit.id &&
      typeof edit.piece === "string" && typeof edit.label === "string" && typeof edit.before === "string" &&
      typeof edit.after === "string" && (edit.reason === undefined || typeof edit.reason === "string") &&
      (status === "open" ? edit.status === "open" : status === "superseded" || ["applied", "declined", "stale"].includes(edit.status))) ||
      new Set(items.map(edit => edit.id)).size !== items.length) return null;
    return {
      kind: "piece",
      id: item.id,
      createdAt,
      status,
      label,
      items: items.map((edit) => {
        const meta = optionalEditMeta(edit as Record<string, unknown>);
        return {
          id: edit.id,
          status: edit.status,
          piece: edit.piece,
          label: edit.label,
          before: edit.before,
          after: edit.after,
          ...(edit.reason !== undefined ? { reason: edit.reason } : {}),
          ...meta,
        };
      }),
    };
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
    ...note,
    ...optionalEditMeta(item),
  };
}

export function decodeProposals(value: unknown): Proposal[] {
  const list = Array.isArray(value) ? value : (value as { proposals?: unknown } | null)?.proposals;
  return Array.isArray(list) ? list.flatMap((item) => decodeProposal(item) ?? []) : [];
}
