// Mobile counterpart to Desktop's RubatoAutoCompactSettings (/rubato/auto-compact), designed to sit
// at the top of Settings › Sessions & Threads.
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import {
  AUTO_COMPACT_MAX_PERCENT,
  AUTO_COMPACT_MAX_TOKENS,
  AUTO_COMPACT_MIN_PERCENT,
  AUTO_COMPACT_MIN_TOKENS,
  DEFAULT_AUTO_COMPACT_SETTINGS,
  formatPreExpiryTokens,
  getAutoCompactSettings,
  setAutoCompactSettings,
  stepNudgePercent,
  stepPreExpiryTokens,
  type AutoCompactSettings,
} from "./autoCompactApi";

function HairlineDivider() {
  return (
    <View
      className="ml-4 bg-border-subtle"
      style={{ height: StyleSheet.hairlineWidth }}
    />
  );
}

function StepperRow(props: {
  readonly label: string;
  readonly description: string;
  readonly valueText: string;
  readonly decrementLabel: string;
  readonly incrementLabel: string;
  readonly canDecrement: boolean;
  readonly canIncrement: boolean;
  readonly disabled: boolean;
  readonly onDecrement: () => void;
  readonly onIncrement: () => void;
}) {
  const decDisabled = props.disabled || !props.canDecrement;
  const incDisabled = props.disabled || !props.canIncrement;
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
      <View className="min-w-[180px] flex-1 gap-1">
        <Text
          textRole="body"
          className={props.disabled ? "text-foreground-muted" : "text-foreground"}
        >
          {props.label}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {props.description}
        </Text>
      </View>
      <View className="ml-auto flex-row items-center rounded-full bg-subtle px-0.5">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.decrementLabel}
          accessibilityState={{ disabled: decDisabled }}
          disabled={decDisabled}
          onPress={props.onDecrement}
          className="size-11 items-center justify-center active:opacity-70"
          style={decDisabled ? { opacity: 0.4 } : undefined}
        >
          <View className="size-8 items-center justify-center rounded-full bg-grouped-card">
            <SymbolView
              name="minus"
              size={14}
              tintColorClassName="accent-foreground"
              type="monochrome"
              weight="semibold"
            />
          </View>
        </Pressable>
        <Text
          textRole="body"
          className="min-w-12 px-1 text-center font-t3-medium text-foreground"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {props.valueText}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.incrementLabel}
          accessibilityState={{ disabled: incDisabled }}
          disabled={incDisabled}
          onPress={props.onIncrement}
          className="size-11 items-center justify-center active:opacity-70"
          style={incDisabled ? { opacity: 0.4 } : undefined}
        >
          <View className="size-8 items-center justify-center rounded-full bg-grouped-card">
            <SymbolView
              name="plus"
              size={14}
              tintColorClassName="accent-foreground"
              type="monochrome"
              weight="semibold"
            />
          </View>
        </Pressable>
      </View>
    </View>
  );
}

export interface AutoCompactSettingsSectionProps {
  /** Optional explicit environment; defaults to the first selected connected environment. */
  readonly environmentId?: EnvironmentId | null | undefined;
}

export function AutoCompactSettingsSection(props: AutoCompactSettingsSectionProps) {
  const gt = useGT();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const resolvedEnvId =
    props.environmentId !== undefined
      ? props.environmentId
      : (selectedTargets[0]?.environmentId ?? null);

  const [settings, setSettings] = useState<AutoCompactSettings>(DEFAULT_AUTO_COMPACT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (resolvedEnvId === null) return;
      void getAutoCompactSettings(resolvedEnvId, { signal }).then(
        (next) => {
          if (signal?.aborted) return;
          setSettings(next);
          setLoaded(true);
          setError(null);
        },
        (cause: unknown) => {
          if (signal?.aborted) return;
          setError(
            cause instanceof Error ? cause.message : gt`Could not load auto-compact settings.`,
          );
        },
      );
    },
    [resolvedEnvId, gt],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false);
    setError(null);
    if (resolvedEnvId !== null) load(controller.signal);
    return () => controller.abort();
  }, [resolvedEnvId, load]);

  const save = (patch: Partial<AutoCompactSettings>) => {
    if (resolvedEnvId === null || saving) return;
    const previous = settings;
    setSettings({ ...settings, ...patch });
    setSaving(true);
    setError(null);
    void setAutoCompactSettings(resolvedEnvId, patch)
      .then((saved) => setSettings(saved))
      .catch((cause: unknown) => {
        setSettings(previous);
        setError(
          cause instanceof Error ? cause.message : gt`Could not save auto-compact settings.`,
        );
      })
      .finally(() => setSaving(false));
  };

  const disabled = resolvedEnvId === null || !loaded || saving;

  return (
    <SettingsSection
      title={gt`Auto-compact`}
      footer={
        resolvedEnvId === null
          ? gt`Connect an environment to change auto-compact defaults.`
          : undefined
      }
    >
      <ListToggleRow
        label={gt`Auto-compact by default`}
        description={gt`Applies to threads and companions unless changed individually.`}
        value={settings.enabled}
        disabled={disabled}
        onValueChange={(enabled) => save({ enabled })}
      />
      <HairlineDivider />
      <StepperRow
        label={gt`Compact threshold`}
        description={gt`Used when summarizing or when a model has no built-in limit.`}
        valueText={`${settings.nudgePercent}%`}
        decrementLabel={gt`Decrease auto-compact threshold`}
        incrementLabel={gt`Increase auto-compact threshold`}
        canDecrement={settings.nudgePercent > AUTO_COMPACT_MIN_PERCENT}
        canIncrement={settings.nudgePercent < AUTO_COMPACT_MAX_PERCENT}
        disabled={disabled}
        onDecrement={() => save({ nudgePercent: stepNudgePercent(settings.nudgePercent, -1) })}
        onIncrement={() => save({ nudgePercent: stepNudgePercent(settings.nudgePercent, 1) })}
      />
      <HairlineDivider />
      <StepperRow
        label={gt`Minimum size before idle`}
        description={gt`Above this size, Rubato saves notes before the conversation goes idle.`}
        valueText={formatPreExpiryTokens(settings.preExpiryMinTokens)}
        decrementLabel={gt`Decrease minimum size`}
        incrementLabel={gt`Increase minimum size`}
        canDecrement={settings.preExpiryMinTokens > AUTO_COMPACT_MIN_TOKENS}
        canIncrement={settings.preExpiryMinTokens < AUTO_COMPACT_MAX_TOKENS}
        disabled={disabled}
        onDecrement={() =>
          save({ preExpiryMinTokens: stepPreExpiryTokens(settings.preExpiryMinTokens, -1) })
        }
        onIncrement={() =>
          save({ preExpiryMinTokens: stepPreExpiryTokens(settings.preExpiryMinTokens, 1) })
        }
      />
      {error ? (
        <>
          <HairlineDivider />
          <View className="gap-2 px-4 py-3">
            <Text textRole="footnote" className="text-danger-foreground">
              {error}
            </Text>
            {!loaded && resolvedEnvId !== null ? (
              <Button
                size="compact"
                tone="secondary"
                label={gt`Try again`}
                onPress={() => void load()}
              />
            ) : null}
          </View>
        </>
      ) : null}
    </SettingsSection>
  );
}
