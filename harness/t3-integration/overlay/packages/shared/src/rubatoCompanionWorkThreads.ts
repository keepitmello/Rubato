import * as DateTime from "effect/DateTime";

export interface WorkTarget<E extends string = string> {
  readonly environmentId: E;
  readonly threadId: string;
}

export type WorkLookup<E extends string = string> = {
  readonly threadId: string | null;
  readonly peer?: WorkTarget<E> | null;
};

export function workTarget<E extends string>(environmentId: E, answer: WorkLookup<E>): WorkTarget<E> | null {
  return answer.peer ?? (answer.threadId ? { environmentId, threadId: answer.threadId } : null);
}

interface DelegatedShell {
  readonly id: string;
  readonly environmentId: string;
  readonly delegatedFrom?: WorkTarget | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly settledOverride?: string | null | undefined;
}

/** Navigation hides delegates under their parents. Companion rooms have no parent row there. */
export function delegatedCompanionWork<T extends DelegatedShell>(
  shells: readonly T[], rooms: readonly (WorkTarget & { companionId: string })[],
): HiddenCompanionWork<T>[] {
  const work: HiddenCompanionWork<T>[] = [];
  for (const thread of shells) {
    const parent = thread.delegatedFrom;
    if (!parent || parent.environmentId === thread.environmentId || thread.deletedAt || thread.settledOverride === "settled") continue;
    const room = rooms.find((r) => r.environmentId === parent.environmentId && r.threadId === parent.threadId);
    if (room) work.push({ thread, companionId: room.companionId, ownerEnvironmentId: room.environmentId });
  }
  return work;
}

export type CompanionThreadPlacement =
  | { readonly mode: "ordinary"; readonly companionId: string | null; readonly updatedAt?: number }
  | { readonly mode: "companion"; readonly companionId: string; readonly updatedAt?: number };

export type CompanionThreadPlacements = Readonly<Record<string, CompanionThreadPlacement>>;

export function importedWorkSessionId(threadId: string): string | null {
  const index = threadId.lastIndexOf(":");
  return threadId.startsWith("import:") && index > "import".length
    ? threadId.slice(index + 1) || null
    : null;
}

export function resolveCompanionThreadState(
  sessionId: string | null,
  originCompanionId: string | null,
  placements?: CompanionThreadPlacements | null,
): {
  readonly isCompanionWork: boolean;
  readonly promoted: boolean;
  readonly companionId: string | null;
} {
  if (!sessionId) return { isCompanionWork: false, promoted: false, companionId: null };
  const placement = placements?.[sessionId];
  if (placement) {
    return {
      isCompanionWork: true,
      promoted: placement.mode === "ordinary",
      companionId: placement.companionId ?? originCompanionId,
    };
  }
  if (originCompanionId) {
    return { isCompanionWork: true, promoted: false, companionId: originCompanionId };
  }
  return { isCompanionWork: false, promoted: false, companionId: null };
}

export function withoutCompanionWorkThreads<T extends {
  readonly id: string;
  readonly environmentId: string;
}>(
  threads: readonly T[],
  launches: ReadonlyMap<string, ReadonlySet<string>>,
  show: boolean,
  placements?: ReadonlyMap<string, CompanionThreadPlacements>,
): readonly T[] {
  if (show || (launches.size === 0 && (!placements || placements.size === 0))) return threads;
  const visible = threads.filter(({ id, environmentId }) => {
    const sessionId = importedWorkSessionId(id);
    if (sessionId === null) return true;
    const placement = placements?.get(environmentId)?.[sessionId];
    if (placement?.mode === "ordinary") return true;
    if (placement?.mode === "companion") return false;
    return !launches.get(environmentId)?.has(sessionId);
  });
  return visible.length === threads.length ? threads : visible;
}

/** What the list knows about companion work in each environment: launched sessions, their companions, moves. */
export interface CompanionWorkStore {
  readonly launches: ReadonlyMap<string, ReadonlySet<string>>;
  readonly origins: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly placements: ReadonlyMap<string, CompanionThreadPlacements>;
}

/** A thread a companion started that the thread list leaves out, with the companion it belongs to. */
export interface HiddenCompanionWork<T> {
  readonly thread: T;
  readonly companionId: string;
  readonly ownerEnvironmentId?: string;
}

/**
 * The work threads the list leaves out (withoutCompanionWorkThreads), each with its companion, for
 * the Working section, which shows them under their companion while they run. Nothing when the
 * person shows companion work in the list itself; a companion's own rooms are never work.
 */
export function hiddenCompanionWork<T extends { readonly id: string; readonly environmentId: string }>(
  threads: readonly T[],
  store: CompanionWorkStore,
  show: boolean,
  roomThreadIds: ReadonlySet<string>,
): HiddenCompanionWork<T>[] {
  if (show) return [];
  const listed = new Set(withoutCompanionWorkThreads(threads, store.launches, false, store.placements));
  const hidden: HiddenCompanionWork<T>[] = [];
  for (const thread of threads) {
    if (listed.has(thread) || roomThreadIds.has(thread.id)) continue;
    const sessionId = importedWorkSessionId(thread.id);
    if (!sessionId) continue;
    const origin =
      store.origins.get(thread.environmentId)?.get(sessionId) ??
      (store.launches.get(thread.environmentId)?.has(sessionId) ? "segno" : null);
    const state = resolveCompanionThreadState(sessionId, origin, store.placements.get(thread.environmentId));
    if (state.isCompanionWork && !state.promoted && state.companionId) {
      hidden.push({ thread, companionId: state.companionId });
    }
  }
  return hidden;
}

/** The parts of a thread shell a companion lead's line reads. */
export interface CompanionLeadShell {
  readonly id: string;
  readonly environmentId: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
  readonly archivedAt: string | null;
  readonly runtime: { readonly status: string } | null;
  readonly latestRun: {
    readonly status: string;
    readonly startedAt?: string | null;
    readonly completedAt?: string | null;
  } | null;
  readonly source?: { readonly latestVisibleMessage?: { readonly role: string; readonly text: string } | null } | null;
}

export const COMPANION_IDLE_TTL_MS = 24 * 60 * 60 * 1000;
export const COMPANION_IDLE_VISIBLE_LIMIT = 3;

export type WorkingDismissedMap = Readonly<Record<string, number>>;

export type CompanionLeadEndStatus = "completed" | "failed" | "stopped";

export interface CompanionLead<T, A> {
  readonly thread: T;
  /** The first line of what the lead last said; null before it has said anything. */
  readonly said: string | null;
  readonly agents: readonly A[];
  /** True while the lead's own run or one of its agents is active. */
  readonly active: boolean;
  /** Last activity epoch ms (used for ordering idle leads, 24h TTL and dismiss comparison). */
  readonly activityAt: number;
}

/** A companion as the lists know it; `environmentId` names its Mac where a list spans several. */
export interface CompanionLeadOwner {
  readonly id: string;
  readonly title: string;
  readonly nameless?: boolean;
  readonly environmentId?: string;
}

export interface CompanionLeadGroup<T, A> {
  /** The companion and the environment that owns its room. */
  readonly companion: CompanionLeadOwner & { readonly environmentId: string };
  /** Active leads first, then all non-dismissed idle leads within the TTL window. */
  readonly leads: readonly CompanionLead<T, A>[];
  /** Active leads plus the first `idleVisibleLimit` idle leads shown before the fold row. */
  readonly visibleLeads: readonly CompanionLead<T, A>[];
  /** Remaining idle leads within the TTL window folded under a single summary row. */
  readonly overflowIdleLeads: readonly CompanionLead<T, A>[];
  /** Total idle leads in this group (visible + overflow). */
  readonly idleCount: number;
}

export interface CompanionLeadGroupsOptions {
  readonly now?: number;
  readonly idleTtlMs?: number;
  readonly idleVisibleLimit?: number;
  readonly dismissedByEnvironment?: ReadonlyMap<string, WorkingDismissedMap>;
}

const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** Whether the lead's own run is going: the same reading as the room's work cards. */
export function leadRunIsActive(thread: Pick<CompanionLeadShell, "runtime" | "latestRun">): boolean {
  return (
    (thread.runtime !== null && ACTIVE_RUN.has(thread.runtime.status)) ||
    (thread.latestRun !== null && ACTIVE_RUN.has(thread.latestRun.status))
  );
}

/** Last activity timestamp (epoch ms) for a companion lead. */
export function leadActivityAt(
  thread: Pick<CompanionLeadShell, "createdAt" | "updatedAt" | "latestRun">,
): number {
  let latest = Number.NaN;
  for (const candidate of [
    thread.latestRun?.completedAt,
    thread.latestRun?.startedAt,
    thread.updatedAt,
    thread.createdAt,
  ]) {
    if (!candidate) continue;
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed) && (!Number.isFinite(latest) || parsed > latest)) {
      latest = parsed;
    }
  }
  return latest;
}

/** End outcome for an idle companion lead. */
export function leadEndStatus(
  thread: Pick<CompanionLeadShell, "latestRun">,
): CompanionLeadEndStatus {
  const status = thread.latestRun?.status;
  if (status === "failed") return "failed";
  if (status === "interrupted" || status === "cancelled") return "stopped";
  return "completed";
}

/** The first line of the lead's latest reply, without Markdown marks. */
export function leadSaid(thread: Pick<CompanionLeadShell, "source">): string | null {
  const message = thread.source?.latestVisibleMessage;
  if (!message || message.role !== "assistant") return null;
  for (const raw of message.text.split("\n")) {
    const line = raw.replace(/^[\s#>*\-+]+/, "").replaceAll("**", "").replaceAll("`", "").trim();
    if (line) return line;
  }
  return null;
}

/**
 * The companions' leads for the Working section, grouped by companion in the companions' order.
 * Active leads (own run active or any agent working) always show first; recently idle leads stay
 * visible for `idleTtlMs` (default 24h) unless manually dismissed, with the first
 * `idleVisibleLimit` (default 3) shown directly and the rest in `overflowIdleLeads`.
 */
export function companionLeadGroups<T extends CompanionLeadShell, A>(
  work: readonly HiddenCompanionWork<T>[],
  agentsOf: (thread: T) => readonly A[],
  companions: readonly CompanionLeadOwner[],
  options?: CompanionLeadGroupsOptions,
): CompanionLeadGroup<T, A>[] {
  const now = options?.now ?? DateTime.toEpochMillis(DateTime.nowUnsafe());
  const idleTtlMs = options?.idleTtlMs ?? COMPANION_IDLE_TTL_MS;
  const idleVisibleLimit = Math.max(0, options?.idleVisibleLimit ?? COMPANION_IDLE_VISIBLE_LIMIT);
  const dismissedByEnvironment = options?.dismissedByEnvironment;
  const groups = new Map<
    string,
    { companionId: string; environmentId: string; active: CompanionLead<T, A>[]; idle: CompanionLead<T, A>[] }
  >();
  for (const { thread, companionId, ownerEnvironmentId = thread.environmentId } of work) {
    if (thread.archivedAt !== null) continue;
    const agents = agentsOf(thread);
    const active = leadRunIsActive(thread) || agents.length > 0;
    const activityAt = leadActivityAt(thread);
    if (!active) {
      if (idleTtlMs <= 0 || !Number.isFinite(activityAt) || now - activityAt > idleTtlMs) continue;
      const sessionId = importedWorkSessionId(thread.id) ?? thread.id;
      const dismissedAt = dismissedByEnvironment?.get(thread.environmentId)?.[sessionId];
      if (typeof dismissedAt === "number" && Number.isFinite(dismissedAt) && activityAt <= dismissedAt) {
        continue;
      }
    }
    const lead: CompanionLead<T, A> = {
      thread,
      said: leadSaid(thread),
      agents,
      active,
      activityAt: Number.isFinite(activityAt) ? activityAt : 0,
    };
    const key = `${ownerEnvironmentId}\u0000${companionId}`;
    const group = groups.get(key);
    if (group) (active ? group.active : group.idle).push(lead);
    else {
      groups.set(key, {
        companionId,
        environmentId: ownerEnvironmentId,
        active: active ? [lead] : [],
        idle: active ? [] : [lead],
      });
    }
  }
  const indexOf = (companionId: string, environmentId: string) =>
    companions.findIndex(
      (companion) =>
        companion.id === companionId && (companion.environmentId === undefined || companion.environmentId === environmentId),
    );
  const rank = (group: { companionId: string; environmentId: string }) => {
    const at = indexOf(group.companionId, group.environmentId);
    return at === -1 ? companions.length : at;
  };
  return [...groups.values()]
    .sort((left, right) => rank(left) - rank(right))
    .map((group) => {
      const known = companions[indexOf(group.companionId, group.environmentId)];
      const activeLeads = [...group.active].sort((left, right) => right.thread.createdAt.localeCompare(left.thread.createdAt));
      const idleLeads = [...group.idle].sort((left, right) => {
        const byActivity = right.activityAt - left.activityAt;
        return byActivity !== 0 ? byActivity : right.thread.createdAt.localeCompare(left.thread.createdAt);
      });
      const visibleIdleLeads = idleLeads.slice(0, idleVisibleLimit);
      const overflowIdleLeads = idleLeads.slice(idleVisibleLimit);
      return {
        companion: {
          id: group.companionId,
          title: known?.title ?? group.companionId,
          ...(known?.nameless ? { nameless: true } : {}),
          environmentId: group.environmentId,
        },
        leads: [...activeLeads, ...idleLeads],
        visibleLeads: [...activeLeads, ...visibleIdleLeads],
        overflowIdleLeads,
        idleCount: idleLeads.length,
      };
    });
}
