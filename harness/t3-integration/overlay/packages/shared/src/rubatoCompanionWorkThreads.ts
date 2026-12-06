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
