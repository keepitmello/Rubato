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
  readonly archivedAt: string | null;
  readonly runtime: { readonly status: string } | null;
  readonly latestRun: { readonly status: string } | null;
  readonly source?: { readonly latestVisibleMessage?: { readonly role: string; readonly text: string } | null } | null;
}

export interface CompanionLead<T, A> {
  readonly thread: T;
  /** The first line of what the lead last said; null before it has said anything. */
  readonly said: string | null;
  readonly agents: readonly A[];
}

export interface CompanionLeadGroup<T, A> {
  readonly companion: { readonly id: string; readonly title: string; readonly nameless?: boolean };
  readonly leads: readonly CompanionLead<T, A>[];
}

const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** Whether the lead's own run is going: the same reading as the room's work cards. */
export function leadRunIsActive(thread: Pick<CompanionLeadShell, "runtime" | "latestRun">): boolean {
  return (
    (thread.runtime !== null && ACTIVE_RUN.has(thread.runtime.status)) ||
    (thread.latestRun !== null && ACTIVE_RUN.has(thread.latestRun.status))
  );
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
 * The companions' leads at work, grouped by companion in the companions' order, each group's
 * newest lead first. A lead is at work while its run is or while an agent it started is, as a
 * thread of the person's own stays in Working. A companion no longer listed keeps its id as name.
 */
export function companionLeadGroups<T extends CompanionLeadShell, A>(
  work: readonly HiddenCompanionWork<T>[],
  agentsOf: (thread: T) => readonly A[],
  companions: readonly { readonly id: string; readonly title: string; readonly nameless?: boolean }[],
): CompanionLeadGroup<T, A>[] {
  const byCompanion = new Map<string, CompanionLead<T, A>[]>();
  for (const { thread, companionId } of work) {
    if (thread.archivedAt !== null) continue;
    const agents = agentsOf(thread);
    if (!leadRunIsActive(thread) && agents.length === 0) continue;
    const lead: CompanionLead<T, A> = { thread, said: leadSaid(thread), agents };
    const list = byCompanion.get(companionId);
    if (list) list.push(lead);
    else byCompanion.set(companionId, [lead]);
  }
  const rank = (id: string) => {
    const at = companions.findIndex((companion) => companion.id === id);
    return at === -1 ? companions.length : at;
  };
  return [...byCompanion.entries()]
    .toSorted(([left], [right]) => rank(left) - rank(right))
    .map(([id, leads]) => {
      const known = companions.find((companion) => companion.id === id);
      return {
        companion: known ? { id, title: known.title, ...(known.nameless ? { nameless: true } : {}) } : { id, title: id },
        leads: leads.toSorted((left, right) => right.thread.createdAt.localeCompare(left.thread.createdAt)),
      };
    });
}
