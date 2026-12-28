/**
 * Rubato: manual capacity multipliers and custom account names on the phone Usage page.
 * Reads and writes the same ServerSettings fields as the desktop so both stay in sync.
 */
import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import {
  applyAccountNamesToLimits,
  applyUsageWeights,
  formatUsageWeight,
  normalizeUsageWeight,
  poolColumnFlexWeights,
  resolveUsageWeight,
  USAGE_WEIGHT_PRESETS,
  usageWeightKey,
  type AccountNameSettingsSlice,
} from "@t3tools/shared/rubatoAccountPrefs";
import type { LimitAccount, LimitPool } from "@t3tools/shared/usageLimits";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function useRubatoUsageAccountPrefs() {
  const configs = useAtomValue(environmentServerConfigsAtom);
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "usage weight update",
    reportFailure: true,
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

  const flexWeights = useCallback(
    (columns: ReadonlyArray<{ readonly account: LimitAccount }>) =>
      poolColumnFlexWeights(columns, weights),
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

  return { weights, applyAccounts, applyPools, flexWeights, weightOf, targetEnvOf, setWeight };
}

export function MobileUsageWeightPicker({
  account,
  weight,
  environmentId,
  onChange,
}: {
  readonly account: LimitAccount;
  readonly weight: number;
  readonly environmentId: EnvironmentId | null;
  readonly onChange: (account: LimitAccount, weight: number) => void;
}) {
  const ko = useLocale().startsWith("ko");
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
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
    <View
      className="gap-3 border-continuous bg-grouped-card p-4"
      style={{ borderRadius: Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios }}
    >
      <View className="flex-row items-center justify-between">
        <Text className="text-sm font-t3-medium text-foreground">{ko ? "할당량" : "Capacity"}</Text>
        <Text className="text-sm font-t3-medium tabular-nums text-foreground-muted">
          {formatUsageWeight(weight)}
        </Text>
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        {USAGE_WEIGHT_PRESETS.map((preset) => {
          const active = weight === preset;
          return (
            <Pressable
              key={preset}
              accessibilityRole="button"
              accessibilityState={{ selected: active, disabled: !canWrite }}
              disabled={!canWrite}
              onPress={() => onChange(account, preset)}
              className={cn(
                "min-h-11 min-w-11 grow items-center justify-center rounded-xl px-2 border-[0.5px] active:opacity-60",
                active ? "border-focus bg-focus/15" : "border-border-subtle bg-transparent",
              )}
            >
              <Text
                className={cn(
                  "text-sm font-t3-medium tabular-nums",
                  active ? "text-foreground" : "text-foreground-muted",
                )}
              >
                {preset}x
              </Text>
            </Pressable>
          );
        })}
        <TextInput
          editable={canWrite}
          keyboardType="decimal-pad"
          value={draft}
          onChangeText={setDraft}
          onBlur={commitDraft}
          onSubmitEditing={commitDraft}
          placeholder="x"
          accessibilityLabel={ko ? "할당량 배율" : "Custom capacity multiplier"}
          className="min-h-11 min-w-16 grow rounded-xl border-[0.5px] border-border-subtle px-2 text-center text-sm tabular-nums text-foreground"
        />
      </View>
    </View>
  );
}
