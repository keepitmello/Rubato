// Client preference for which Rubato environment runs companions (local/primary or a connected
// linked environment). Live companion data stays on the chosen host; switching never deletes data
// on the previous host. A configured remote host that is offline returns null instead of falling
// back to local, preventing duplicate companion instances.

export interface CompanionHostCandidate {
  readonly id: string;
  readonly label?: string | null;
  readonly connected: boolean;
}

/**
 * Resolves the environment id that should serve companion requests.
 * - Unset, empty, or matching primaryEnvironmentId -> primaryEnvironmentId.
 * - Configured remote that is connected -> that remote environment id.
 * - Configured remote that is disconnected/missing -> null (never silently fall back to local).
 */
export function resolveCompanionHostEnvironmentId(
  configuredHostId: string | undefined | null,
  primaryEnvironmentId: string | null,
  connectedEnvironmentIds: ReadonlySet<string> | readonly string[],
): string | null {
  const trimmed = typeof configuredHostId === "string" ? configuredHostId.trim() : "";
  if (!trimmed || trimmed === "local" || (primaryEnvironmentId !== null && trimmed === primaryEnvironmentId)) {
    return primaryEnvironmentId;
  }
  const connected = connectedEnvironmentIds instanceof Set
    ? connectedEnvironmentIds.has(trimmed)
    : connectedEnvironmentIds.includes(trimmed);
  return connected ? trimmed : null;
}

/**
 * Normalizes a value to persist in ClientSettings.rubatoCompanionHostEnvironmentId.
 * Primary/local returns undefined so the default setting stays absent.
 */
export function normalizeCompanionHostSetting(
  targetEnvironmentId: string | undefined | null,
  primaryEnvironmentId: string | null,
): string | undefined {
  const trimmed = typeof targetEnvironmentId === "string" ? targetEnvironmentId.trim() : "";
  if (!trimmed || trimmed === "local" || (primaryEnvironmentId !== null && trimmed === primaryEnvironmentId)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Returns true when switching hosts requires disabling the previous host's active companion
 * so only one instance runs at a time.
 */
export function shouldDisablePreviousCompanionHost(
  previousEnvironmentId: string | null,
  nextEnvironmentId: string | null,
): boolean {
  return previousEnvironmentId !== null && nextEnvironmentId !== null && previousEnvironmentId !== nextEnvironmentId;
}

/** Picks a short human-readable label for a companion host environment. */
export function companionHostLabel(
  environmentId: string,
  primaryEnvironmentId: string | null,
  environments: readonly CompanionHostCandidate[],
  localFallbackLabel = "This device",
): string {
  if (primaryEnvironmentId !== null && environmentId === primaryEnvironmentId) return localFallbackLabel;
  const found = environments.find((env) => env.id === environmentId);
  const label = found?.label?.trim();
  return label || environmentId;
}
