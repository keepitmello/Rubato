import type { ScopedMobileSettingsTarget } from "../settings/settings-scoped-server";

export function hasMultipleDefaultModelEnvironments(
  targets: readonly Pick<ScopedMobileSettingsTarget, "environment">[],
): boolean {
  const ids = new Set<string>();
  for (const target of targets) {
    ids.add(target.environment.environmentId);
    if (ids.size > 1) return true;
  }
  return false;
}
