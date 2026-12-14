/**
 * Rubato: manual capacity multipliers and custom account names on the desktop Usage page.
 * Both live in ServerSettings so desktop and phone agree immediately.
 */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  applyAccountNamesToLimits,
  applyUsageWeights,
  formatUsageWeight,
  normalizeAccountName,
  normalizeUsageWeight,
  poolColumnGridTemplate,
  resolveAccountNameKey,
  resolveUsageWeight,
  USAGE_WEIGHT_PRESETS,
  usageWeightKey,
  type AccountNameSettingsSlice,
} from "@t3tools/shared/rubatoAccountPrefs";
import type { LimitAccount, LimitPool } from "@t3tools/shared/usageLimits";
import { CheckIcon, PencilIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export function useRubatoUsageAccountPrefs() {
  const configs = useAtomValue(environmentServerConfigsAtom);
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "usage account preferences update",
    reportFailure: true,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const { weights, settingsByEnv, defaultEnvironmentId } = useMemo(() => {
    const mergedWeights: Record<string, number> = {};
    const byEnv = new Map<string, AccountNameSettingsSlice | null | undefined>();
    let firstEnv: EnvironmentId | null = null;
    for (const [envId, config] of configs) {
      if (!firstEnv) firstEnv = envId;
      byEnv.set(String(envId), config.settings);
      const envWeights = config.settings?.rubatoUsageWeights;
      if (envWeights) {
        for (const [key, value] of Object.entries(envWeights)) {
          const normalized = normalizeUsageWeight(value);
          if (normalized !== null) mergedWeights[key] = normalized;
        }
      }
    }
    return { weights: mergedWeights, settingsByEnv: byEnv, defaultEnvironmentId: firstEnv };
  }, [configs]);

  const applyAccounts = useCallback(
    (accounts: readonly LimitAccount[]) => applyAccountNamesToLimits(accounts, settingsByEnv),
    [settingsByEnv],
  );

  const applyPools = useCallback(
    (pools: readonly LimitPool[], now: number) => applyUsageWeights(pools, weights, now),
    [weights],
  );

  const gridTemplate = useCallback(
    (columns: ReadonlyArray<{ readonly account: LimitAccount }>) =>
      poolColumnGridTemplate(columns, weights),
    [weights],
  );

  const weightOf = useCallback(
    (account: LimitAccount) => resolveUsageWeight(account, weights),
    [weights],
  );

  const targetEnvOf = useCallback(
    (account: LimitAccount) =>
      account.redeem?.environmentId ??
      account.environments[0]?.environmentId ??
      defaultEnvironmentId,
    [defaultEnvironmentId],
  );

  const setWeight = useCallback(
    (account: LimitAccount, rawWeight: number) => {
      const normalized = normalizeUsageWeight(rawWeight);
      if (normalized === null) return;
      const targetEnv = targetEnvOf(account);
      if (!targetEnv) return;
      const key = usageWeightKey(account);
      const patchValue = normalized === 1 ? null : normalized;
      void update({
        environmentId: targetEnv,
        input: { patch: { rubatoUsageWeights: { [key]: patchValue } } },
      });
    },
    [targetEnvOf, update],
  );

  const setAccountName = useCallback(
    (account: LimitAccount, rawName: string) => {
      const targetEnv = targetEnvOf(account);
      if (!targetEnv) return;
      const nameKey = resolveAccountNameKey(account, settingsByEnv);
      const normalized = normalizeAccountName(rawName);
      void Promise.resolve(update({
        environmentId: targetEnv,
        input: { patch: { rubatoAccountNames: { [nameKey]: normalized } } },
      })).then(() => {
        if (account.driver === "antigravity") {
          void refreshProviders({ environmentId: targetEnv, input: { refreshModels: true } });
        }
      });
    },
    [refreshProviders, settingsByEnv, targetEnvOf, update],
  );

  return { weights, applyAccounts, applyPools, gridTemplate, weightOf, setWeight, setAccountName };
}

export function UsageAccountNameControl({
  account,
  fallback,
  onRename,
}: {
  readonly account: LimitAccount;
  readonly fallback: string;
  readonly onRename: (account: LimitAccount, rawName: string) => void;
}) {
  const current = account.displayName ?? fallback;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(current);

  useEffect(() => {
    setDraft(current);
    setEditing(false);
  }, [account.key, current]);

  const commit = () => {
    onRename(account, draft);
    setEditing(false);
  };

  if (!editing) {
    return (
      <span className="inline-flex min-w-0 flex-1 items-center gap-1">
        <span className="truncate">{current}</span>
        <button
          type="button"
          onClick={() => {
            setDraft(current);
            setEditing(true);
          }}
          aria-label={`Rename ${current}`}
          title={`Rename ${current}`}
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <PencilIcon className="size-3" />
        </button>
      </span>
    );
  }

  return (
    <span className="inline-flex min-w-0 flex-1 items-center gap-1">
      <input
        type="text"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={fallback}
        autoFocus
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
          }
        }}
        className="h-6 min-w-0 flex-1 rounded-md border border-border/70 bg-background px-2 text-xs font-normal text-foreground outline-none focus-visible:border-ring"
      />
      <button
        type="button"
        onClick={commit}
        aria-label="Save name"
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <CheckIcon className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={() => setEditing(false)}
        aria-label="Cancel rename"
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <XIcon className="size-3.5" />
      </button>
    </span>
  );
}

export function UsageWeightControl({
  account,
  weight,
  onChange,
}: {
  readonly account: LimitAccount;
  readonly weight: number;
  readonly onChange: (account: LimitAccount, weight: number) => void;
}) {
  const isPreset = (USAGE_WEIGHT_PRESETS as readonly number[]).includes(weight);
  const [draft, setDraft] = useState(isPreset ? "" : String(weight));

  useEffect(() => {
    setDraft((USAGE_WEIGHT_PRESETS as readonly number[]).includes(weight) ? "" : String(weight));
  }, [weight, account.key]);

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    const parsed = normalizeUsageWeight(trimmed);
    if (parsed !== null && parsed !== weight) {
      onChange(account, parsed);
    } else {
      setDraft((USAGE_WEIGHT_PRESETS as readonly number[]).includes(weight) ? "" : String(weight));
    }
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">Capacity</span>
        <span className="font-medium text-foreground tabular-nums">{formatUsageWeight(weight)}</span>
      </div>
      <div className="flex items-center gap-1">
        {USAGE_WEIGHT_PRESETS.map((preset) => {
          const active = weight === preset;
          return (
            <button
              key={preset}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(account, preset)}
              className={cn(
                "flex-1 cursor-pointer rounded-md border px-1.5 py-1 text-2xs font-medium tabular-nums transition-colors",
                active
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-border/70 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {preset}x
            </button>
          );
        })}
        <input
          type="text"
          inputMode="decimal"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitDraft}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitDraft();
            }
          }}
          placeholder="x"
          aria-label="Custom capacity multiplier"
          className="h-6 w-12 shrink-0 rounded-md border border-border/70 bg-background px-1.5 text-center text-2xs text-foreground tabular-nums outline-none focus-visible:border-ring"
        />
      </div>
    </div>
  );
}
