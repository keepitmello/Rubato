// Settings › Models: promotes DefaultModelSettingsSection into its own dedicated screen and adds
// role-based agent model allocation (/rubato/models/*) plus title/summary model & language
// (/rubato/memory/{title-models,config}). Prompts settings are intentionally excluded.
import { AuthSettingsWriteScope, type EnvironmentId, type ServerSettingsPatch } from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { useEnvironmentServerConfig } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsProjectOverridesSection } from "../settings/components/SettingsProjectOverridesSection";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  type ScopedMobileSettingsTarget,
} from "../settings/settings-scoped-server";
import { useSettingsWriter } from "../settings/useSettingsWriter";
import { DefaultModelSettingsSection } from "./DefaultModelSettingsSection";
import {
  AUTO_LANGUAGE,
  EFFORT_LABELS,
  EMPTY_ALLOCATION,
  POOL_SEAT_IDS,
  addNote,
  addSeatModel,
  addTitleModel,
  adoptAllocationDefaults,
  dismissAllocationDefaultsUpdate,
  effortChoicesForModel,
  fetchAgentAllocationStatus,
  fetchTitleModelsStatus,
  filterDefaultTitleLadder,
  filterDefaultsToCatalogue,
  filterRecommendedToCatalogue,
  findAllocationModel,
  groupCatalogueByProvider,
  moveTitleModel,
  recommendedEntryForModel,
  removeSeatModel,
  removeTitleModel,
  replaceRule,
  resolveAllocationModelName,
  ruleSummary,
  saveTitleLanguage,
  saveTitleModels,
  seatLists,
  seatRecommendedEntries,
  seatSummary,
  seatUpstreamDefault,
  seatsMatch,
  setSeatModelEffort,
  setTitleModelReasoning,
  splitNotesAndRules,
  titleLanguageChoices,
  updateAgentAllocation,
  withSeat,
  type AgentAllocationStatus,
  type Allocation,
  type AllocationEffort,
  type AllocationEntry,
  type AllocationModelLike,
  type AllocationRule,
  type AllocationSeat,
  type DefaultsUpdateInfo,
  type PoolSeatId,
  type SeatId,
  type TitleModelEntry,
  type TitleModelsStatus,
} from "./modelsApi";

function useModelLabels() {
  const gt = useGT();
  const seatName = (seatId: SeatId): string => {
    switch (seatId) {
      case "leadMain":
        return gt`Deep models`;
      case "leadLight":
        return gt`Standard models`;
      case "owner":
        return gt`Team lead`;
      case "verifier":
        return gt`Reviewer`;
      case "subagentMain":
        return gt`Worker (deep)`;
      case "subagentLight":
        return gt`Worker (standard)`;
      case "workerMain":
        return gt`Research`;
      case "workerLight":
        return gt`Browser & Computer Use`;
    }
  };
  const poolDescription = (seatId: PoolSeatId): string => {
    switch (seatId) {
      case "leadMain":
        return gt`Unusually hard tasks where peak reasoning is worth the extra cost and latency.`;
      case "leadLight":
        return gt`Most work — design, implementation, investigation, and verification.`;
      case "workerMain":
        return gt`Multi-site research and synthesis in the built-in browser.`;
      case "workerLight":
        return gt`Quick lookups and automation in the built-in browser, plus desktop app control.`;
    }
  };
  const excludedFromLabel = (seatId: SeatId): string => {
    switch (seatId) {
      case "leadMain":
        return gt`Excluded from Deep models`;
      case "leadLight":
        return gt`Excluded from Standard models`;
      case "owner":
        return gt`Excluded from Team lead`;
      case "verifier":
        return gt`Excluded from Reviewer`;
      case "subagentMain":
        return gt`Excluded from Worker (deep)`;
      case "subagentLight":
        return gt`Excluded from Worker (standard)`;
      case "workerMain":
        return gt`Excluded from Research`;
      case "workerLight":
        return gt`Excluded from Browser & Computer Use`;
    }
  };
  const updateImpactText = (info: Pick<DefaultsUpdateInfo, "targets">): string => {
    if (!info.targets?.dream) return gt`Resets your model lists. Rules and notes stay.`;
    if (!info.targets.allocation) return gt`Resets your Memory (Dream) models. Other settings stay.`;
    return gt`Resets your model lists and Memory (Dream) models. Rules and notes stay.`;
  };
  const languageText = (language: string | null): string => {
    const value = language ?? AUTO_LANGUAGE;
    if (value === AUTO_LANGUAGE) return gt`Auto`;
    return titleLanguageChoices(language).find((entry) => entry.value === value)?.label ?? value;
  };
  return { seatName, poolDescription, excludedFromLabel, updateImpactText, languageText };
}

function HairlineDivider() {
  return (
    <View
      className="ml-4 bg-border-subtle"
      style={{ height: StyleSheet.hairlineWidth }}
    />
  );
}

function StatusTag(props: { readonly label: string; readonly tone?: "info" | "muted" }) {
  return (
    <View
      className={
        props.tone === "info"
          ? "rounded-full bg-adaptive-sky-500-a12-a16 px-2 py-0.5"
          : "rounded-full bg-subtle px-2 py-0.5"
      }
    >
      <Text
        textRole="caption"
        className={
          props.tone === "info"
            ? "font-t3-medium text-adaptive-sky-700-300"
            : "font-t3-medium text-foreground-muted"
        }
      >
        {props.label}
      </Text>
    </View>
  );
}

function RoleBadgeLabel(props: { readonly text: string; readonly recommended?: boolean }) {
  const gt = useGT();
  return (
    <View className="flex-row items-center gap-2">
      {props.recommended ? <StatusTag label={gt`Recommended`} tone="info" /> : null}
      <Text textRole="caption" className="text-foreground-muted">
        {props.text}
      </Text>
    </View>
  );
}

function SeatEditorSheet(props: {
  readonly seatId: PoolSeatId;
  readonly stored: Allocation;
  readonly defaults: Allocation;
  readonly recommendedModels: Readonly<Record<SeatId, readonly AllocationEntry[]>> | null;
  readonly catalogue: readonly AllocationModelLike[];
  readonly busy: boolean;
  readonly onSave: (next: Allocation) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { seatName, poolDescription } = useModelLabels();
  const { seatId, stored, defaults, recommendedModels, catalogue, busy } = props;
  const [effortTarget, setEffortTarget] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const seat = seatLists(stored, defaults, seatId);
  const recommended = seatUpstreamDefault(defaults, seatId);
  const recommendedEntries = seatRecommendedEntries(defaults, recommendedModels, seatId);
  const hasRecommended = recommended.models.length > 0;
  const matchesRecommended = hasRecommended && seatsMatch(seat, recommended);
  const taken = new Set(seat.models.map((entry) => entry.model));
  const addable = catalogue.filter((model) => !taken.has(model.slug));
  const groupedAddable = useMemo(() => groupCatalogueByProvider(addable), [addable]);
  const nameOf = (slug: string) => resolveAllocationModelName(slug, catalogue);

  const saveSeat = (next: AllocationSeat) => {
    let updated = withSeat(stored, seatId, next);
    if (seatId === "workerMain" && updated.seats.workerLight !== null) {
      updated = withSeat(updated, "workerLight", null);
    }
    props.onSave(updated);
  };

  const applyRecommended = () => {
    let updated = withSeat(stored, seatId, null);
    if (seatId === "workerMain" && updated.seats.workerLight !== null) {
      updated = withSeat(updated, "workerLight", null);
    }
    props.onSave(updated);
  };

  if (effortTarget !== null) {
    const entry = seat.models.find((item) => item.model === effortTarget);
    const levels = effortChoicesForModel(effortTarget, catalogue);
    const rec = recommendedEntryForModel(recommendedEntries, effortTarget);
    return (
      <Sheet title={nameOf(effortTarget)} onClose={() => setEffortTarget(null)}>
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
          <SettingsSection title={gt`Thinking effort`}>
            <ListChoiceRow
              label={gt`Default`}
              selected={(entry?.effort ?? null) === null}
              disabled={busy}
              onPress={() => {
                saveSeat(setSeatModelEffort(seat, effortTarget, null));
                setEffortTarget(null);
              }}
            />
            {levels.map((level) => (
              <ListChoiceRow
                key={level.id}
                label={EFFORT_LABELS[level.id] ?? level.label}
                meta={
                  rec?.effort === level.id ? <StatusTag label={gt`Recommended`} tone="info" /> : undefined
                }
                selected={entry?.effort === level.id}
                separated
                disabled={busy}
                onPress={() => {
                  saveSeat(setSeatModelEffort(seat, effortTarget, level.id));
                  setEffortTarget(null);
                }}
              />
            ))}
          </SettingsSection>
        </ScrollView>
      </Sheet>
    );
  }

  if (adding) {
    return (
      <Sheet title={gt`Add model`} onClose={() => setAdding(false)}>
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
          {groupedAddable.length === 0 ? (
            <Text textRole="footnote" className="px-2 text-foreground-muted">
              {gt`All available models are already in this pool.`}
            </Text>
          ) : (
            groupedAddable.map((group) => (
              <SettingsSection key={group.label} title={group.label}>
                {group.models.map((model, index) => {
                  const rec = recommendedEntryForModel(recommendedEntries, model.slug);
                  const recEffort = rec?.effort ? EFFORT_LABELS[rec.effort] : null;
                  return (
                    <ListChoiceRow
                      key={model.slug}
                      leading={<ProviderIcon provider="rubato-pi" model={model.slug} size={20} />}
                      label={model.name}
                      meta={
                        rec ? (
                          <RoleBadgeLabel
                            recommended
                            text={recEffort ?? ""}
                          />
                        ) : undefined
                      }
                      selected={false}
                      separated={index > 0}
                      disabled={busy}
                      onPress={() => {
                        saveSeat(addSeatModel(seat, { model: model.slug, effort: rec?.effort ?? null }));
                        setAdding(false);
                      }}
                    />
                  );
                })}
              </SettingsSection>
            ))
          )}
        </ScrollView>
      </Sheet>
    );
  }

  return (
    <Sheet title={seatName(seatId)} onClose={props.onClose}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          {poolDescription(seatId)}
        </Text>

        {hasRecommended ? (
          <SettingsSection title={gt`Rubato recommended`}>
            <View className="flex-row items-center justify-between gap-3 px-4 py-3">
              <Text textRole="footnote" className="min-w-0 flex-1 text-foreground">
                {recommended.models
                  .map((entry) => {
                    const name = nameOf(entry.model);
                    return entry.effort ? `${name} (${EFFORT_LABELS[entry.effort]})` : name;
                  })
                  .join(" · ")}
              </Text>
              {matchesRecommended ? (
                <StatusTag label={gt`In use`} tone="muted" />
              ) : (
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Apply`}
                  disabled={busy}
                  onPress={applyRecommended}
                />
              )}
            </View>
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={gt`Selected models`}
          footer={
            seat.models.length >= 2
              ? gt`Agents choose from these models based on the task, notes, and quota.`
              : undefined
          }
        >
          {seat.models.length === 0 ? (
            <View className="px-4 py-3">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`No models selected.`}
              </Text>
            </View>
          ) : (
            seat.models.map((entry, index) => {
              const known = findAllocationModel(entry.model, catalogue);
              const levels = effortChoicesForModel(entry.model, catalogue);
              const effortText = entry.effort
                ? (EFFORT_LABELS[entry.effort] ?? entry.effort)
                : gt`Default`;
              return (
                <View key={entry.model}>
                  {index > 0 ? <HairlineDivider /> : null}
                  <View className="flex-row items-center gap-2 pr-3">
                    <View className="min-w-0 flex-1">
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy || levels.length === 0}
                        onPress={() => setEffortTarget(entry.model)}
                        className="active:opacity-70"
                      >
                        <ListRowLayout
                          leading={<ProviderIcon provider="rubato-pi" model={entry.model} size={20} />}
                          label={known?.name ?? nameOf(entry.model)}
                          description={known ? undefined : gt`Not in the current model list`}
                          detail={levels.length > 0 ? effortText : undefined}
                        />
                      </Pressable>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${gt`Remove`} ${nameOf(entry.model)}`}
                      disabled={busy}
                      onPress={() => saveSeat(removeSeatModel(seat, entry.model))}
                      className="size-9 items-center justify-center rounded-full bg-subtle active:opacity-70"
                    >
                      <SymbolView
                        name="minus"
                        size={16}
                        tintColorClassName="accent-foreground-muted"
                        type="monochrome"
                        weight="semibold"
                      />
                    </Pressable>
                  </View>
                </View>
              );
            })
          )}
          {addable.length > 0 ? (
            <>
              <HairlineDivider />
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => setAdding(true)}
                className="flex-row items-center gap-2.5 px-4 py-3.5 active:opacity-70"
              >
                <SymbolView
                  name="plus"
                  size={16}
                  tintColorClassName="accent-primary-text"
                  type="monochrome"
                  weight="semibold"
                />
                <Text textRole="body" className="font-t3-medium text-primary-text">
                  {gt`Add model`}
                </Text>
              </Pressable>
            </>
          ) : null}
        </SettingsSection>
      </ScrollView>
    </Sheet>
  );
}

function NoteEditorSheet(props: {
  readonly initialText: string;
  readonly isNew: boolean;
  readonly busy: boolean;
  readonly onSave: (text: string) => void;
  readonly onRemove?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.initialText);
  const trimmed = draft.trim();
  return (
    <Sheet title={props.isNew ? gt`Add note` : gt`Edit note`} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-5 px-5 pt-2 pb-8"
      >
        <SettingsSection footer={gt`Tell Rubato your model preferences in chat or save them here.`}>
          <View className="px-4 py-3">
            <TextInput
              autoFocus
              multiline
              value={draft}
              onChangeText={setDraft}
              placeholder={gt`Write a standing model preference…`}
              placeholderTextColorClassName="accent-foreground-muted"
              className="min-h-24 font-sans text-base text-foreground"
            />
          </View>
        </SettingsSection>
        <Button
          label={gt`Save`}
          tone="primary"
          fullWidth
          disabled={props.busy || trimmed.length === 0}
          onPress={() => {
            props.onSave(trimmed);
            props.onClose();
          }}
        />
        {!props.isNew && props.onRemove ? (
          <Button
            label={gt`Remove note`}
            tone="danger"
            fullWidth
            disabled={props.busy}
            onPress={() => {
              props.onRemove?.();
              props.onClose();
            }}
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

function RulesSheet(props: {
  readonly stored: Allocation;
  readonly catalogue: readonly AllocationModelLike[];
  readonly busy: boolean;
  readonly onSave: (next: Allocation) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { excludedFromLabel } = useModelLabels();
  const { stored, catalogue, busy } = props;
  const { exceptionRules } = splitNotesAndRules(stored.rules);
  const nameOf = (slug: string) => resolveAllocationModelName(slug, catalogue);
  const effortLabel = (effort: string) => EFFORT_LABELS[effort as AllocationEffort] ?? effort;

  const ruleTitle = (rule: AllocationRule): string => {
    if (rule.kind === "fixed") return rule.work;
    if (rule.kind === "avoid") return excludedFromLabel(rule.seat);
    if (rule.kind === "approval") return gt`Only with permission`;
    return gt`Model notes`;
  };

  const confirmRemove = (index: number, title: string) => {
    Dialog.confirm({
      title: gt`Remove rule`,
      message: title,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => props.onSave(replaceRule(stored, index, null)),
    });
  };

  return (
    <Sheet title={gt`Exception rules`} onClose={props.onClose}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
        <SettingsSection footer={gt`A model you name in a request still takes priority.`}>
          {exceptionRules.length === 0 ? (
            <View className="px-4 py-3">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`No exception rules configured.`}
              </Text>
            </View>
          ) : (
            exceptionRules.map(({ index, rule }, rowIndex) => {
              const title = ruleTitle(rule);
              return (
                <View key={`${rule.kind}-${index}`}>
                  {rowIndex > 0 ? <HairlineDivider /> : null}
                  <View className="flex-row items-center gap-2 pr-3">
                    <View className="min-w-0 flex-1">
                      <ListRowLayout
                        label={title}
                        description={ruleSummary(rule, nameOf, effortLabel)}
                      />
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${gt`Remove`} ${title}`}
                      disabled={busy}
                      onPress={() => confirmRemove(index, title)}
                      className="size-9 items-center justify-center rounded-full bg-subtle active:opacity-70"
                    >
                      <SymbolView
                        name="trash"
                        size={16}
                        tintColorClassName="accent-danger-foreground"
                        type="monochrome"
                      />
                    </Pressable>
                  </View>
                </View>
              );
            })
          )}
        </SettingsSection>
      </ScrollView>
    </Sheet>
  );
}

function TitleModelsEditorSheet(props: {
  readonly models: readonly TitleModelEntry[];
  readonly custom: boolean;
  readonly catalogue: readonly AllocationModelLike[];
  readonly busy: boolean;
  readonly onSave: (next: readonly TitleModelEntry[] | null) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { width, fontScale } = useWindowDimensions();
  const stackActions = width < 560 || fontScale >= 1.3;
  const { models, custom, catalogue, busy } = props;
  const [adding, setAdding] = useState(false);
  const [effortIndex, setEffortIndex] = useState<number | null>(null);
  const nameOf = (slug: string) => resolveAllocationModelName(slug, catalogue);
  const taken = new Set(models.map((entry) => entry.model));
  const addable = catalogue.filter((model) => !taken.has(model.slug));
  const groupedAddable = useMemo(() => groupCatalogueByProvider(addable), [addable]);

  if (effortIndex !== null && models[effortIndex]) {
    const entry = models[effortIndex]!;
    const levels = effortChoicesForModel(entry.model, catalogue);
    return (
      <Sheet title={nameOf(entry.model)} onClose={() => setEffortIndex(null)}>
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
          <SettingsSection title={gt`Thinking effort`}>
            <ListChoiceRow
              label={gt`Default`}
              selected={entry.reasoning === null}
              disabled={busy}
              onPress={() => {
                props.onSave(setTitleModelReasoning(models, effortIndex, null));
                setEffortIndex(null);
              }}
            />
            {levels.map((level) => (
              <ListChoiceRow
                key={level.id}
                label={EFFORT_LABELS[level.id] ?? level.label}
                selected={entry.reasoning === level.id}
                separated
                disabled={busy}
                onPress={() => {
                  props.onSave(setTitleModelReasoning(models, effortIndex, level.id));
                  setEffortIndex(null);
                }}
              />
            ))}
          </SettingsSection>
        </ScrollView>
      </Sheet>
    );
  }

  if (adding) {
    return (
      <Sheet title={gt`Add model`} onClose={() => setAdding(false)}>
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
          {groupedAddable.length === 0 ? (
            <Text textRole="footnote" className="px-2 text-foreground-muted">
              {gt`All available models are already in this list.`}
            </Text>
          ) : (
            groupedAddable.map((group) => (
              <SettingsSection key={group.label} title={group.label}>
                {group.models.map((model, index) => (
                  <ListChoiceRow
                    key={model.slug}
                    leading={<ProviderIcon provider="rubato-pi" model={model.slug} size={20} />}
                    label={model.name}
                    selected={false}
                    separated={index > 0}
                    disabled={busy}
                    onPress={() => {
                      props.onSave(addTitleModel(models, model.slug, null));
                      setAdding(false);
                    }}
                  />
                ))}
              </SettingsSection>
            ))
          )}
        </ScrollView>
      </Sheet>
    );
  }

  return (
    <Sheet title={gt`Titles and summaries`} onClose={props.onClose}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
        <SettingsSection
          title={gt`Models`}
          footer={gt`Used for conversation titles and Stats highlights. Falls back to the next model if unavailable.`}
        >
          {models.map((entry, index) => {
            const levels = effortChoicesForModel(entry.model, catalogue);
            const effortText = entry.reasoning ? EFFORT_LABELS[entry.reasoning] : gt`Default`;
            const actionButtons = (
              <View className={stackActions ? "flex-row items-center justify-end px-2 pb-1.5" : "flex-row items-center pr-1.5"}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Move up`}
                  disabled={busy || index === 0}
                  onPress={() => props.onSave(moveTitleModel(models, index, "up"))}
                  className="size-11 items-center justify-center active:opacity-70"
                  style={index === 0 ? { opacity: 0.35 } : undefined}
                >
                  <View className="size-8 items-center justify-center rounded-full bg-subtle">
                    <SymbolView name="chevron.up" size={14} tintColorClassName="accent-foreground-muted" />
                  </View>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Move down`}
                  disabled={busy || index === models.length - 1}
                  onPress={() => props.onSave(moveTitleModel(models, index, "down"))}
                  className="size-11 items-center justify-center active:opacity-70"
                  style={index === models.length - 1 ? { opacity: 0.35 } : undefined}
                >
                  <View className="size-8 items-center justify-center rounded-full bg-subtle">
                    <SymbolView name="chevron.down" size={14} tintColorClassName="accent-foreground-muted" />
                  </View>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Remove`}
                  disabled={busy || models.length <= 1}
                  onPress={() => props.onSave(removeTitleModel(models, index))}
                  className="size-11 items-center justify-center active:opacity-70"
                  style={models.length <= 1 ? { opacity: 0.35 } : undefined}
                >
                  <View className="size-8 items-center justify-center rounded-full bg-subtle">
                    <SymbolView name="minus" size={14} tintColorClassName="accent-foreground-muted" />
                  </View>
                </Pressable>
              </View>
            );
            return (
              <View key={`${entry.model}-${index}`}>
                {index > 0 ? <HairlineDivider /> : null}
                <View className={stackActions ? "" : "flex-row items-center"}>
                  <View className="min-w-0 flex-1">
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy || levels.length === 0}
                      onPress={() => setEffortIndex(index)}
                      className="active:opacity-70"
                    >
                      <ListRowLayout
                        leading={<ProviderIcon provider="rubato-pi" model={entry.model} size={20} />}
                        label={nameOf(entry.model)}
                        description={`${index + 1}.`}
                        detail={levels.length > 0 ? effortText : undefined}
                      />
                    </Pressable>
                  </View>
                  {actionButtons}
                </View>
              </View>
            );
          })}
          {addable.length > 0 && models.length < 8 ? (
            <>
              <HairlineDivider />
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => setAdding(true)}
                className="flex-row items-center gap-2.5 px-4 py-3.5 active:opacity-70"
              >
                <SymbolView
                  name="plus"
                  size={16}
                  tintColorClassName="accent-primary-text"
                  type="monochrome"
                  weight="semibold"
                />
                <Text textRole="body" className="font-t3-medium text-primary-text">
                  {gt`Add model`}
                </Text>
              </Pressable>
            </>
          ) : null}
        </SettingsSection>
        {custom ? (
          <Button
            label={gt`Use defaults`}
            tone="secondary"
            fullWidth
            disabled={busy}
            onPress={() => props.onSave(null)}
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

export function RubatoModelsAllocationSections(props: { readonly environmentId: EnvironmentId; readonly browserOnly?: boolean }) {
  const browserOnly = props.browserOnly === true;
  const ko = useLocale().startsWith("ko");
  const gt = useGT();
  const { seatName, poolDescription, updateImpactText, languageText } = useModelLabels();
  const { environmentId } = props;
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const catalogue = useMemo<readonly AllocationModelLike[]>(
    () =>
      serverConfig?.providers.find((provider) => provider.driver === "rubato-pi")?.models ?? [],
    [serverConfig],
  );

  const [allocationStatus, setAllocationStatus] = useState<AgentAllocationStatus | null>(null);
  const [stored, setStored] = useState<Allocation | null>(null);
  const [allocationError, setAllocationError] = useState<string | null>(null);
  const [allocationBusy, setAllocationBusy] = useState(false);

  const [titleStatus, setTitleStatus] = useState<TitleModelsStatus | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [titleBusy, setTitleBusy] = useState(false);

  const [editingSeat, setEditingSeat] = useState<PoolSeatId | null>(null);
  const [editingNote, setEditingNote] = useState<{ readonly index: number | null; readonly text: string } | null>(
    null,
  );
  const [rulesOpen, setRulesOpen] = useState(false);
  const [languageSheetOpen, setLanguageSheetOpen] = useState(false);
  const [titleModelsOpen, setTitleModelsOpen] = useState(false);

  const loadAllocation = useCallback(
    (signal?: AbortSignal) => {
      void fetchAgentAllocationStatus(environmentId, { signal }).then(
        (next) => {
          if (signal?.aborted) return;
          setAllocationStatus(next);
          setStored(next.stored ?? EMPTY_ALLOCATION);
          setAllocationError(null);
        },
        () => {
          if (signal?.aborted) return;
          setAllocationError(gt`Could not load model assignments`);
        },
      );
    },
    [environmentId, gt],
  );

  const loadTitles = useCallback(
    (signal?: AbortSignal) => {
      void fetchTitleModelsStatus(environmentId, { signal }).then(
        (next) => {
          if (signal?.aborted) return;
          setTitleStatus(next);
          setTitleError(null);
        },
        (error: unknown) => {
          if (signal?.aborted) return;
          setTitleError(
            error instanceof Error ? error.message : gt`Could not read the title models`,
          );
        },
      );
    },
    [environmentId, gt],
  );

  useEffect(() => {
    const controller = new AbortController();
    setAllocationStatus(null);
    setStored(null);
    setAllocationError(null);
    setTitleStatus(null);
    setTitleError(null);
    loadAllocation(controller.signal);
    if (!browserOnly) loadTitles(controller.signal);
    return () => controller.abort();
  }, [browserOnly, loadAllocation, loadTitles]);

  const saveAllocation = (next: Allocation) => {
    const previous = stored;
    setStored(next);
    setAllocationBusy(true);
    void updateAgentAllocation(environmentId, next)
      .then(
        (saved) => {
          setAllocationStatus(saved);
          setStored(saved.stored ?? EMPTY_ALLOCATION);
          setAllocationError(null);
        },
        () => {
          setStored(previous);
          Dialog.alert(
            gt`Could not save model assignments`,
            gt`Check your connection and try again.`,
          );
        },
      )
      .finally(() => setAllocationBusy(false));
  };

  const handleAdoptDefaults = () => {
    setAllocationBusy(true);
    void adoptAllocationDefaults(environmentId)
      .then(
        (saved) => {
          setAllocationStatus(saved);
          setStored(saved.stored ?? EMPTY_ALLOCATION);
          setAllocationError(null);
        },
        (error: unknown) => {
          Dialog.alert(
            gt`Could not apply recommended defaults`,
            error instanceof Error ? error.message : gt`Check your connection and try again.`,
          );
        },
      )
      .finally(() => setAllocationBusy(false));
  };

  const handleDismissDefaults = () => {
    setAllocationBusy(true);
    void dismissAllocationDefaultsUpdate(environmentId)
      .then(
        (saved) => {
          setAllocationStatus(saved);
          setStored(saved.stored ?? EMPTY_ALLOCATION);
        },
        (error: unknown) => {
          Dialog.alert(
            gt`Could not save your choice`,
            error instanceof Error ? error.message : gt`Check your connection and try again.`,
          );
        },
      )
      .finally(() => setAllocationBusy(false));
  };

  const handleSaveTitleModels = (next: readonly TitleModelEntry[] | null) => {
    const previous = titleStatus;
    if (next && previous) setTitleStatus({ ...previous, models: next, custom: true });
    setTitleBusy(true);
    void saveTitleModels(environmentId, next)
      .then(
        () => {
          if (next === null) void loadTitles();
          setTitleError(null);
        },
        (error: unknown) => {
          setTitleStatus(previous);
          Dialog.alert(
            gt`Could not save the title models`,
            error instanceof Error ? error.message : gt`Check your connection and try again.`,
          );
        },
      )
      .finally(() => setTitleBusy(false));
  };

  const handleSaveTitleLanguage = (nextLanguage: string) => {
    const previous = titleStatus;
    if (previous) {
      setTitleStatus({ ...previous, language: nextLanguage === AUTO_LANGUAGE ? null : nextLanguage });
    }
    setTitleBusy(true);
    void saveTitleLanguage(environmentId, nextLanguage)
      .then(
        () => {
          setTitleError(null);
        },
        (error: unknown) => {
          setTitleStatus(previous);
          Dialog.alert(
            gt`Could not save the language`,
            error instanceof Error ? error.message : gt`Check your connection and try again.`,
          );
        },
      )
      .finally(() => setTitleBusy(false));
  };

  const availableDefaults = useMemo(
    () => filterDefaultsToCatalogue(allocationStatus?.defaults ?? EMPTY_ALLOCATION, catalogue),
    [allocationStatus?.defaults, catalogue],
  );
  const availableRecommended = useMemo(
    () => filterRecommendedToCatalogue(allocationStatus?.recommendedModels, catalogue),
    [allocationStatus?.recommendedModels, catalogue],
  );
  const nameOf = (slug: string) => resolveAllocationModelName(slug, catalogue);

  const { notes, exceptionRules } = splitNotesAndRules(stored?.rules ?? []);
  const rulesSummaryText =
    exceptionRules.length === 0
      ? gt`None`
      : exceptionRules.length === 1
        ? gt`1 rule`
        : `${exceptionRules.length} ${gt`rules`}`;

  const effectiveTitleModels = useMemo(
    () =>
      titleStatus
        ? titleStatus.custom
          ? titleStatus.models
          : filterDefaultTitleLadder(titleStatus.models, catalogue)
        : [],
    [titleStatus, catalogue],
  );
  const titleSummaryText = effectiveTitleModels.map((entry) => nameOf(entry.model)).join(" → ");
  const languageChoices = titleLanguageChoices(titleStatus?.language ?? null);

  return (
    <>
      {!browserOnly && allocationStatus?.defaultsUpdate?.available ? (
        <SettingsSection title={gt`New recommended defaults available`}>
          <View className="gap-3 px-4 py-3">
            {allocationStatus.defaultsUpdate.summary ? (
              <Text textRole="body" className="text-foreground">
                {allocationStatus.defaultsUpdate.summary}
              </Text>
            ) : null}
            <Text textRole="footnote" className="text-foreground-muted">
              {updateImpactText(allocationStatus.defaultsUpdate)}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="primary"
                label={gt`Use recommended defaults`}
                disabled={allocationBusy}
                onPress={() => void handleAdoptDefaults()}
              />
              <Button
                size="compact"
                tone="secondary"
                label={gt`Keep current settings`}
                disabled={allocationBusy}
                onPress={() => void handleDismissDefaults()}
              />
            </View>
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={browserOnly ? ko ? "ego (lite) 모델" : "ego (lite) models" : gt`Agent allocation`}
        footer={
          allocationStatus?.configError
            ? gt`Could not load saved model assignments, so defaults are in use. Saving here creates a new file.`
            : undefined
        }
      >
        {allocationError ? (
          <View className="gap-2 px-4 py-3">
            <Text textRole="footnote" className="text-danger-foreground">
              {allocationError}
            </Text>
            <Button
              size="compact"
              tone="secondary"
              label={gt`Try again`}
              onPress={() => void loadAllocation()}
            />
          </View>
        ) : !allocationStatus || !stored ? (
          <View className="flex-row items-center gap-3 px-4 py-3.5">
            <AppActivityIndicator colorClassName="accent-foreground-muted" />
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`Loading model assignments…`}
            </Text>
          </View>
        ) : (
          <>
            {POOL_SEAT_IDS.filter((seat) => !browserOnly || seat === "workerMain" || seat === "workerLight").map((seatId, index) => {
              const effective = seatLists(stored, availableDefaults, seatId);
              return (
                <View key={seatId}>
                  {index > 0 ? <HairlineDivider /> : null}
                  <ListRow
                    label={seatName(seatId)}
                    description={browserOnly ? undefined : poolDescription(seatId)}
                    detail={seatSummary(effective, nameOf) || gt`None`}
                    disabled={allocationBusy}
                    onPress={() => setEditingSeat(seatId)}
                  />
                </View>
              );
            })}
            {!browserOnly ? (
              <>
                <HairlineDivider />
                <ListToggleRow
                  label={gt`Consider quota when picking models`}
                  description={gt`Off by default to balance usage evenly. Turn on to prefer models with more quota left.`}
                  value={stored.considerQuota === true}
                  disabled={allocationBusy}
                  onValueChange={(considerQuota) => void saveAllocation({ ...stored, considerQuota })}
                />
                <HairlineDivider />
                <ListRow
                  label={gt`Exception rules`}
                  detail={rulesSummaryText}
                  disabled={allocationBusy}
                  onPress={() => setRulesOpen(true)}
                />
                {allocationStatus.hasCustomSeats && !allocationStatus.defaultsUpdate?.available ? (
                  <>
                    <HairlineDivider />
                    <Pressable
                      accessibilityRole="button"
                      disabled={allocationBusy}
                      onPress={() => void handleAdoptDefaults()}
                      className="px-4 py-3.5 active:opacity-70"
                    >
                      <Text textRole="body" className="text-center font-t3-medium text-primary-text">
                        {gt`Reset to defaults`}
                      </Text>
                    </Pressable>
                  </>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </SettingsSection>

      {!browserOnly && stored ? (
        <SettingsSection
          title={gt`Model notes`}
          footer={gt`Tell Rubato your model preferences in chat (including role or task rules) and they collect here.`}
        >
          {notes.length === 0 ? (
            <View className="px-4 py-3">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`No notes yet. Tell Rubato your model preferences in chat or add one here.`}
              </Text>
            </View>
          ) : (
            notes.map(({ index, rule }, rowIndex) => (
              <View key={`note-${index}`}>
                {rowIndex > 0 ? <HairlineDivider /> : null}
                <ListRow
                  label={rule.text}
                  disabled={allocationBusy}
                  onPress={() => setEditingNote({ index, text: rule.text })}
                />
              </View>
            ))
          )}
          <HairlineDivider />
          <Pressable
            accessibilityRole="button"
            disabled={allocationBusy}
            onPress={() => setEditingNote({ index: null, text: "" })}
            className="flex-row items-center gap-2.5 px-4 py-3.5 active:opacity-70"
          >
            <SymbolView
              name="plus"
              size={16}
              tintColorClassName="accent-primary-text"
              type="monochrome"
              weight="semibold"
            />
            <Text textRole="body" className="font-t3-medium text-primary-text">
              {gt`Add note`}
            </Text>
          </Pressable>
        </SettingsSection>
      ) : null}

      {!browserOnly ? (
        <SettingsSection title={gt`Titles and summaries`}>
          {titleError ? (
            <View className="gap-2 px-4 py-3">
              <Text textRole="footnote" className="text-danger-foreground">
                {titleError}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                label={gt`Try again`}
                onPress={() => void loadTitles()}
              />
            </View>
          ) : !titleStatus ? (
            <View className="flex-row items-center gap-3 px-4 py-3.5">
              <AppActivityIndicator colorClassName="accent-foreground-muted" />
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Reading the title models`}
              </Text>
            </View>
          ) : (
            <>
              <ListRow
                label={gt`Language`}
                description={gt`Conversation titles and summaries use this language. Auto follows each conversation.`}
                detail={languageText(titleStatus.language)}
                disabled={titleBusy}
                onPress={() => setLanguageSheetOpen(true)}
              />
              <HairlineDivider />
              <ListRow
                label={gt`Models`}
                description={gt`Used for conversation titles and Stats highlights. Falls back to the next model if unavailable.`}
                detail={titleSummaryText || gt`None`}
                disabled={titleBusy}
                onPress={() => setTitleModelsOpen(true)}
              />
            </>
          )}
        </SettingsSection>
      ) : null}

      {editingSeat && stored ? (
        <SeatEditorSheet
          seatId={editingSeat}
          stored={stored}
          defaults={availableDefaults}
          recommendedModels={availableRecommended}
          catalogue={catalogue}
          busy={allocationBusy}
          onSave={(next) => void saveAllocation(next)}
          onClose={() => setEditingSeat(null)}
        />
      ) : null}

      {editingNote && stored ? (
        <NoteEditorSheet
          initialText={editingNote.text}
          isNew={editingNote.index === null}
          busy={allocationBusy}
          onSave={(text) => {
            if (editingNote.index === null) {
              void saveAllocation(addNote(stored, text));
            } else {
              void saveAllocation(replaceRule(stored, editingNote.index, { kind: "note", text }));
            }
          }}
          onRemove={
            editingNote.index !== null
              ? () => void saveAllocation(replaceRule(stored, editingNote.index!, null))
              : undefined
          }
          onClose={() => setEditingNote(null)}
        />
      ) : null}

      {rulesOpen && stored ? (
        <RulesSheet
          stored={stored}
          catalogue={catalogue}
          busy={allocationBusy}
          onSave={(next) => void saveAllocation(next)}
          onClose={() => setRulesOpen(false)}
        />
      ) : null}

      {languageSheetOpen && titleStatus ? (
        <Sheet title={gt`Title language`} onClose={() => setLanguageSheetOpen(false)}>
          <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
            <SettingsSection title={gt`Language`}>
              {languageChoices.map((choice, index) => (
                <ListChoiceRow
                  key={choice.value}
                  label={choice.value === AUTO_LANGUAGE ? gt`Auto` : choice.label}
                  selected={(titleStatus.language ?? AUTO_LANGUAGE) === choice.value}
                  separated={index > 0}
                  disabled={titleBusy}
                  onPress={() => {
                    void handleSaveTitleLanguage(choice.value);
                    setLanguageSheetOpen(false);
                  }}
                />
              ))}
            </SettingsSection>
          </ScrollView>
        </Sheet>
      ) : null}

      {titleModelsOpen && titleStatus ? (
        <TitleModelsEditorSheet
          models={effectiveTitleModels}
          custom={titleStatus.custom}
          catalogue={catalogue}
          busy={titleBusy}
          onSave={(next) => void handleSaveTitleModels(next)}
          onClose={() => setTitleModelsOpen(false)}
        />
      ) : null}
    </>
  );
}

export function SettingsModelsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const environmentMenu = useSettingsEnvironmentMenu();
  const insets = useSafeAreaInsets();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const [pendingWrites, setPendingWrites] = useState(0);
  const writeInFlight = useRef(false);
  const queuedPatch = useRef<{ key: string; patch: ServerSettingsPatch } | null>(null);
  const [pendingTargets, setPendingTargets] = useState<
    readonly ScopedMobileSettingsTarget[] | null
  >(null);
  const targetsKey = targets
    .map((target) => `${target.environment.environmentId}:${target.projectId}`)
    .join(",");
  const displayTargets = pendingWrites > 0 && pendingTargets !== null ? pendingTargets : targets;
  const canWriteSettings =
    targets.length > 0 &&
    targets.every((target) => writableEnvironments.has(target.environment.environmentId));
  const writeSettings = useSettingsWriter();

  const write = (patch: ServerSettingsPatch) => {
    if (writeInFlight.current) {
      const queued = queuedPatch.current;
      queuedPatch.current = {
        key: targetsKey,
        patch: queued?.key === targetsKey ? { ...queued.patch, ...patch } : patch,
      };
      return;
    }
    if (
      targets.length === 0 ||
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return;
    }
    const writes = planMobileScopedSettingsPatch(targets, projectSelected, patch);
    if (writes.length === 0) return;
    writeInFlight.current = true;
    setPendingTargets(targets);
    setPendingWrites((count) => count + 1);
    void writeSettings(targets, writes).finally(() => {
      writeInFlight.current = false;
      setPendingTargets(null);
      setPendingWrites((count) => count - 1);
      const queued = queuedPatch.current;
      queuedPatch.current = null;
      if (queued?.key === targetsKey) write({ ...patch, ...queued.patch });
    });
  };

  const clearProjectOverrides = () => {
    if (
      writeInFlight.current ||
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return;
    }
    const writes = planMobileScopedSettingsClear(targets, ["defaultModelSelection"]);
    if (writes.length === 0) return;
    writeInFlight.current = true;
    setPendingTargets(targets);
    setPendingWrites((count) => count + 1);
    void writeSettings(targets, writes).finally(() => {
      writeInFlight.current = false;
      queuedPatch.current = null;
      setPendingTargets(null);
      setPendingWrites((count) => count - 1);
    });
  };

  const managed = managedSettingReason(targets, ["defaultModelSelection"], m);
  const defaultModelDisabled = !canWriteSettings || pendingWrites > 0 || managed !== undefined;
  const primaryEnvId = selectedTargets[0]?.environmentId ?? null;

  return (
    <SettingsScreen title={gt`Models`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {targets.length === 0 ? (
          <Text className="px-2 text-base text-foreground-muted">
            {projectSelected
              ? gt`Select a project with a checkout on a connected environment.`
              : gt`Use the filter above to select a connected environment.`}
          </Text>
        ) : (
          <>
            {projectSelected ? (
              <SettingsProjectOverridesSection
                projectLabel={selectedProject?.label ?? gt`Unavailable project`}
                hasOverrides={targets.some(
                  (target) => target.sources.defaultModelSelection === "project",
                )}
                pending={pendingWrites > 0}
                disabled={!canWriteSettings}
                onClear={clearProjectOverrides}
              />
            ) : null}
            <DefaultModelSettingsSection
              targets={displayTargets}
              projectSelected={projectSelected}
              disabled={defaultModelDisabled}
              pending={pendingWrites > 0}
              footer={managed}
              onWrite={write}
            />
            {primaryEnvId ? <RubatoModelsAllocationSections key={primaryEnvId} environmentId={primaryEnvId} /> : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
