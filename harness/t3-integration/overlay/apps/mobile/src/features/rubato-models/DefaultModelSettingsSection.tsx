import type { ModelSelection, ProviderOptionSelection, ServerSettingsPatch } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { Platform, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import {
  buildModelOptions,
  groupByProvider,
  resolveDefaultableModelSelection,
} from "../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { SettingsSection } from "../settings/components/SettingsSection";
import type { ScopedMobileSettingsTarget } from "../settings/settings-scoped-server";
import { hasMultipleDefaultModelEnvironments } from "./defaultModelScope";

function selectionSignature(selection: ModelSelection | null | undefined): string {
  if (!selection) return "null";
  const options = selection.options
    ? [...selection.options]
        .map((entry) => `${entry.id}:${String(entry.value)}`)
        .sort()
        .join(",")
    : "";
  return `${selection.instanceId}::${selection.model}::${options}`;
}

export function DefaultModelSettingsSection(props: {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly projectSelected: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly footer?: string | undefined;
  readonly onWrite: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const [sheetOpen, setSheetOpen] = useState(false);
  const reference = props.targets[0] ?? null;
  const multipleEnvironments = useMemo(
    () => hasMultipleDefaultModelEnvironments(props.targets),
    [props.targets],
  );

  const isMixed = useMemo(() => {
    if (!reference) return false;
    const first = selectionSignature(reference.settings.defaultModelSelection);
    return props.targets.some(
      (target) => selectionSignature(target.settings.defaultModelSelection) !== first,
    );
  }, [props.targets, reference]);

  const config = useEnvironmentServerConfig(reference?.environment.environmentId ?? null);
  const projectId = props.projectSelected ? (reference?.projectId ?? null) : null;
  const storedSelection = isMixed ? null : (reference?.settings.defaultModelSelection ?? null);
  const effectiveSelection = useMemo(() => {
    if (isMixed || !config) return null;
    return resolveDefaultableModelSelection(config, storedSelection, projectId);
  }, [config, isMixed, projectId, storedSelection]);

  const models = useMemo(() => {
    if (!config) return [];
    return buildModelOptions(config, effectiveSelection, undefined, projectId).filter(
      (option) => !option.isHidden && !option.isUnavailable,
    );
  }, [config, effectiveSelection, projectId]);

  const providerGroups = useMemo(() => groupByProvider(models), [models]);

  const selectedOption = useMemo(
    () =>
      effectiveSelection
        ? models.find(
            (option) =>
              option.selection.instanceId === effectiveSelection.instanceId &&
              option.selection.model === effectiveSelection.model,
          )
        : undefined,
    [effectiveSelection, models],
  );

  const optionDescriptors = useMemo(
    () =>
      resolveProviderOptionDescriptors({
        capabilities: selectedOption?.capabilities,
        selections: effectiveSelection?.options,
      }),
    [effectiveSelection?.options, selectedOption?.capabilities],
  );

  const effortDescriptor = useMemo(
    () =>
      optionDescriptors.find(
        (descriptor) => descriptor.type === "select" && descriptor.options.length > 0,
      ) ?? null,
    [optionDescriptors],
  );

  if (!reference) return null;

  const activeEffortLabel =
    effortDescriptor && effortDescriptor.type === "select"
      ? (effortDescriptor.options.find((opt) => opt.id === effortDescriptor.currentValue)?.label ??
          null)
      : null;
  const baseModelLabel = selectedOption
    ? selectedOption.shortName || selectedOption.label
    : (effectiveSelection?.model ?? gt`Automatic`);
  const detailLabel = isMixed
    ? gt`Mixed`
    : activeEffortLabel && storedSelection !== null
      ? `${baseModelLabel} · ${activeEffortLabel}`
      : baseModelLabel;

  const effectiveDisabled = props.disabled || multipleEnvironments;
  const sheetVisible = sheetOpen && !multipleEnvironments;

  const description = multipleEnvironments
    ? gt`Select a single environment to change the default model.`
    : props.projectSelected
      ? gt`Model for new threads in this project.`
      : storedSelection === null && !isMixed
        ? gt`Selected automatically. Projects can override it.`
        : gt`Default model for new threads. Projects can override it.`;

  const handleSelectModel = (selection: ModelSelection) => {
    if (multipleEnvironments) return;
    props.onWrite({ defaultModelSelection: selection });
    setSheetOpen(false);
  };

  const handleSelectOption = (change: ProviderOptionSelection) => {
    if (multipleEnvironments || !effectiveSelection) return;
    const nextOptions = applyProviderOptionSelection(optionDescriptors, change);
    if (!nextOptions) return;
    props.onWrite({
      defaultModelSelection: {
        instanceId: effectiveSelection.instanceId,
        model: effectiveSelection.model,
        options: nextOptions,
      },
    });
  };

  const handleReset = () => {
    if (multipleEnvironments) return;
    props.onWrite({ defaultModelSelection: null });
    setSheetOpen(false);
  };

  const canReset = !effectiveDisabled && (storedSelection !== null || isMixed);

  return (
    <>
      <SettingsSection title={gt`New conversations`} footer={props.footer}>
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={[gt`Default model`, detailLabel].join(", ")}
          accessibilityState={{ disabled: effectiveDisabled }}
          disabled={effectiveDisabled}
          onPress={() => {
            if (!multipleEnvironments) setSheetOpen(true);
          }}
          className="bg-grouped-card"
        >
          <ListRowLayout
            leading={
              <ProviderIcon
                provider={selectedOption?.providerDriver ?? "rubato-pi"}
                iconUrl={selectedOption?.providerIconUrl}
                model={effectiveSelection?.model}
                size={20}
              />
            }
            label={gt`Default model`}
            description={description}
            detail={detailLabel}
            disabled={effectiveDisabled}
            accessory={
              <SymbolView
                name="chevron.right"
                size={Platform.OS === "android" ? 18 : 13}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
                weight="semibold"
              />
            }
          />
        </RowPressable>
      </SettingsSection>

      {sheetVisible ? (
        <Sheet title={gt`Default model`} onClose={() => setSheetOpen(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-5 px-5 pt-2 pb-8"
          >
            {canReset ? (
              <View className="rounded-full bg-grouped-card">
                <Button
                  label={gt`Reset to automatic`}
                  tone="text"
                  fullWidth
                  disabled={props.disabled || props.pending}
                  onPress={handleReset}
                />
              </View>
            ) : null}

            {effortDescriptor && effortDescriptor.type === "select" ? (
              <SettingsSection title={effortDescriptor.label}>
                {effortDescriptor.options.map((opt, index) => (
                  <ListChoiceRow
                    key={opt.id}
                    label={opt.label}
                    selected={effortDescriptor.currentValue === opt.id}
                    separated={index > 0}
                    disabled={props.disabled || props.pending}
                    onPress={() =>
                      handleSelectOption({ id: effortDescriptor.id, value: opt.id })
                    }
                  />
                ))}
              </SettingsSection>
            ) : null}

            {providerGroups.map((group) => (
              <SettingsSection key={group.providerKey} title={group.providerLabel}>
                {group.models.map((option, index) => {
                  const selected =
                    !isMixed &&
                    effectiveSelection?.instanceId === option.selection.instanceId &&
                    effectiveSelection?.model === option.selection.model;
                  return (
                    <ListChoiceRow
                      key={option.key}
                      leading={
                        <ProviderIcon
                          provider={option.providerDriver}
                          iconUrl={option.providerIconUrl}
                          model={option.selection.model}
                          size={20}
                        />
                      }
                      label={option.label}
                      description={option.subtitle || undefined}
                      selected={selected}
                      separated={index > 0}
                      disabled={props.disabled || props.pending}
                      onPress={() => handleSelectModel(option.selection)}
                    />
                  );
                })}
              </SettingsSection>
            ))}
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
