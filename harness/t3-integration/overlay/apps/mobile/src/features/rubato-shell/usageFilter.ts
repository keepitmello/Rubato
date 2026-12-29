import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

type Selection = ReadonlySet<EnvironmentId> | null;

// Null follows all environments, including new ones. An empty list selects none.
function selection(ids: readonly EnvironmentId[] | null | undefined): Selection {
  return ids == null ? null : new Set(ids);
}

export function useUsageEnvironmentFilter() {
  const ids = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.rubatoUsageEnvironmentIds ?? null)
      : undefined,
  );
  const save = useAtomCommand(saveMobilePreferences);
  const selectedEnvironmentIds = useMemo(() => selection(ids), [ids]);
  // Do not mount the unfiltered page or start its limits refresh during a cold launch.
  if (ids === undefined) return null;
  return {
    selectedEnvironmentIds,
    setSelectedEnvironmentIds: (change: Selection | ((current: Selection) => Selection)) =>
      save({
        transform: (current) => {
          const next =
            typeof change === "function"
              ? change(selection(current.rubatoUsageEnvironmentIds))
              : change;
          return { rubatoUsageEnvironmentIds: next === null ? null : [...next] };
        },
      }),
  };
}

// The server sends these statuses as text. Device and account labels vary.
export function showUsageNotice(notice: string): boolean {
  return (
    !/^(?:.+ · )?Cursor:/i.test(notice) &&
    !notice.endsWith(": Sign in with Google to see Antigravity limits.") &&
    !notice.endsWith(
      ": Grok refused the stored token. It renews the next time Rubato uses this account.",
    )
  );
}
