// One shelf at a time. Do not change the thread's provider, history, normal group,
// archive membership, or the user's auto-settle preference when shelving a thread.
export const LEGACY_WATCH_LATER_GROUP = "Watch Later";

export function watchLaterChange<Time>(
  thread: { readonly watchLater?: boolean | undefined },
  enabled: boolean | undefined,
  now: Time,
) {
  if (enabled === undefined || enabled === (thread.watchLater === true)) return {};
  return {
    watchLater: enabled,
    settledOverride: "active" as const,
    settledAt: null,
    unsettledAt: enabled ? null : now,
    activeOrderKey: null,
    activeOrderAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    snoozedUntil: null,
    snoozedAt: null,
  };
}

export function matchesLegacyGroup(
  group: { readonly id: string; readonly name: string } | null | undefined,
  expectedId: string,
) {
  return group?.id === expectedId && group.name === LEGACY_WATCH_LATER_GROUP;
}
