// Settings › Companions: what this phone calls each companion (user 3efe742c). A blank field goes
// back to the Korean default; the Mac and the desktop keep their own names. Below, for each
// companion that takes calls, its dedicated voice-call model and thinking effort; those are the
// Mac's settings, the same as the desktop's Settings › Companion.
import { useEffect, useState } from "react";
import { Alert, Switch, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ServerConfig } from "@t3tools/contracts";
import {
  AGY_CLI_ACCOUNT_LABEL,
  companionModelAccounts,
  isCompanionEngineModel,
  signedOutCompanionAccounts,
} from "@t3tools/shared/rubatoCompanionModelChoice";
import { agyUnifiedAccountAliases } from "@t3tools/shared/rubatoAgyAccounts";
import { rubatoProviderLabel } from "@t3tools/shared/rubatoProviderLabels";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { CompanionAvatar } from "./CompanionAvatar";
import { companionRename, DEFAULT_COMPANION_NAMES, renameCompanion, useCompanionNames } from "./companionNames";
import {
  CALL_EFFORTS,
  VOICE_MODEL_EFFORTS,
  saveAutoProposePromptUpdates,
  saveCallEffort,
  saveCallVoiceModel,
  useCompanions,
  type CallEffort,
  type CallVoiceModel,
  type CallVoiceModelOption,
  type CompanionEntry,
  type VoiceModelEffort,
} from "./companionsStore";
import { copy } from "./copy";

const EFFORT_COPY: Record<CallEffort, { readonly label: string; readonly detail: string }> = {
  conversation: { label: copy.callEffortConversation, detail: copy.callEffortConversationDetail },
  low: { label: copy.callEffortLow, detail: copy.callEffortLowDetail },
  medium: { label: copy.callEffortMedium, detail: copy.callEffortMediumDetail },
  high: { label: copy.callEffortHigh, detail: copy.callEffortHighDetail },
};

interface VoiceModelGroup {
  readonly label: string;
  readonly items: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
}

function voiceModelGroupLabel(slug: string, agyLabels?: ReadonlyMap<string, string | null>): string {
  const slash = slug.indexOf("/");
  const route = slash > 0 ? slug.slice(0, slash) : slug;
  if (route === "agy") {
    const parts = slug.split("/");
    const segment = parts.length >= 3 ? parts[1] : undefined;
    if (segment && segment !== "main" && segment !== "default") {
      const resolved = agyLabels?.get(segment);
      if (resolved === null) return "Antigravity";
      return `Antigravity · ${resolved ?? segment}`;
    }
    return "Antigravity";
  }
  return rubatoProviderLabel(route);
}

function buildMobileVoiceModelGroups(
  config: ServerConfig | null | undefined,
  fallbackModels: readonly CallVoiceModelOption[] | undefined,
  currentModel: string | null,
): { readonly groups: readonly VoiceModelGroup[]; readonly labelOf: (slug: string) => string } {
  const providers = config?.providers ?? [];
  const instances = config?.settings.providerInstances;
  const accountNames = config?.settings.rubatoAccountNames;
  const rubatoEngine = providers.find(
    (provider) =>
      provider.driver === "rubato-pi" &&
      provider.enabled &&
      provider.installed !== false &&
      provider.availability !== "unavailable",
  );
  const signedOut = signedOutCompanionAccounts(providers, instances, accountNames);
  const rubatoModels = (rubatoEngine?.models ?? []).filter((model) => isCompanionEngineModel(model.slug, signedOut));
  const geminiAccounts = companionModelAccounts(providers, instances, signedOut);
  const agyAliases = agyUnifiedAccountAliases(instances, accountNames);
  const agyLabels = new Map<string, string | null>();
  for (const route of agyAliases.values()) {
    agyLabels.set(route.alias, route.primary ? null : route.label);
    agyLabels.set(route.ownerInstanceId, route.primary ? null : route.label);
  }
  for (const account of geminiAccounts) {
    if (!agyLabels.has(account.instanceId)) {
      agyLabels.set(account.instanceId, account.label === AGY_CLI_ACCOUNT_LABEL ? null : account.label);
    }
  }

  const groups = new Map<string, Array<{ readonly slug: string; readonly name: string }>>();
  const names = new Map<string, string>();
  const add = (groupLabel: string, slug: string, name: string) => {
    if (names.has(slug)) return;
    names.set(slug, name);
    const list = groups.get(groupLabel) ?? [];
    list.push({ slug, name });
    groups.set(groupLabel, list);
  };

  for (const model of rubatoModels) {
    add(voiceModelGroupLabel(model.slug, agyLabels), model.slug, model.name);
  }
  for (const account of geminiAccounts) {
    const isPrimaryCli = account.label === AGY_CLI_ACCOUNT_LABEL;
    const aliasEntry = [...agyAliases.values()].find((entry) => entry.ownerInstanceId === account.instanceId);
    const displayLabel = aliasEntry ? (aliasEntry.primary ? null : aliasEntry.label) : (isPrimaryCli ? null : account.label);
    for (const model of account.models) {
      if (displayLabel === null) {
        const slug = `agy/${model.slug}`;
        if (names.has(`agy/main/${model.slug}`) || (aliasEntry && names.has(`agy/${aliasEntry.alias}/${model.slug}`))) continue;
        add("Antigravity", slug, model.name);
      } else {
        const slug = `agy/${account.instanceId}/${model.slug}`;
        if (names.has(`agy/${displayLabel}/${model.slug}`) || (aliasEntry && names.has(`agy/${aliasEntry.alias}/${model.slug}`))) continue;
        add(`Antigravity · ${displayLabel}`, slug, model.name);
      }
    }
  }
  if (groups.size === 0 && fallbackModels?.length) {
    for (const entry of fallbackModels) {
      add(entry.group ?? voiceModelGroupLabel(entry.model, agyLabels), entry.model, entry.name);
    }
  }
  if (currentModel && !names.has(currentModel)) {
    const shortName = currentModel.split("/").at(-1) ?? currentModel;
    add(voiceModelGroupLabel(currentModel, agyLabels), currentModel, shortName);
  }

  return {
    groups: [...groups.entries()].map(([label, items]) => ({ label, items })),
    labelOf: (slug: string) => names.get(slug) ?? slug,
  };
}

function CallSettingsSection(props: { readonly companion: CompanionEntry; readonly titled: boolean }) {
  const { companion } = props;
  const config = useRemoteEnvironmentRuntime(companion.environmentId)?.serverConfig;
  const [sheet, setSheet] = useState<"model" | "effort" | null>(null);
  const voiceModel = companion.callVoiceModel;
  const { groups, labelOf } = buildMobileVoiceModelGroups(
    config,
    companion.callVoiceModels,
    voiceModel?.model ?? null,
  );

  const persistVoiceModel = (next: CallVoiceModel | null) => {
    setSheet(null);
    if (
      (next === null && voiceModel === null) ||
      (next !== null && voiceModel !== null && next.model === voiceModel.model && next.effort === voiceModel.effort)
    ) {
      return;
    }
    saveCallVoiceModel(companion, next).catch((error: unknown) => {
      console.warn("[CompanionNamesSettingsScreen] saveCallVoiceModel failed:", error);
      Alert.alert(copy.saveFailed, copy.retryHint);
    });
  };

  const chooseCallEffort = (effort: CallEffort) => {
    setSheet(null);
    if (effort === companion.callEffort) return;
    saveCallEffort(companion, effort).catch((error: unknown) => {
      console.warn("[CompanionNamesSettingsScreen] saveCallEffort failed:", error);
      Alert.alert(copy.saveFailed, copy.retryHint);
    });
  };

  const chooseVoiceEffort = (effort: VoiceModelEffort) => {
    if (!voiceModel) return;
    persistVoiceModel({ model: voiceModel.model, effort });
  };

  return (
    <>
      <SettingsSection
        title={props.titled ? `${companion.title} · ${copy.voiceCall}` : copy.voiceCall}
        footer={voiceModel ? copy.callVoiceModelOnFooter : copy.callVoiceModelOffFooter}
      >
        <ListRow
          label={copy.callVoiceModel}
          description={voiceModel ? copy.callVoiceModelActiveDetail : copy.callVoiceModelSameDetail}
          detail={voiceModel ? labelOf(voiceModel.model) : copy.callEffortConversation}
          onPress={() => setSheet("model")}
        />
        <View className="ml-4 h-[0.5px] bg-border" />
        <ListRow
          label={voiceModel ? copy.callVoiceEffort : copy.callThinking}
          description={voiceModel ? copy.callVoiceEffortDetail : EFFORT_COPY[companion.callEffort].detail}
          detail={voiceModel ? EFFORT_COPY[voiceModel.effort].label : EFFORT_COPY[companion.callEffort].label}
          onPress={() => setSheet("effort")}
        />
      </SettingsSection>
      {sheet === "model" ? (
        <Sheet title={copy.callVoiceModel} onClose={() => setSheet(null)}>
          <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-4 pt-2 pb-8">
            <ListSection>
              <ListChoiceRow
                label={copy.callEffortConversation}
                description={copy.callVoiceModelSameDetail}
                selected={voiceModel === null}
                onPress={() => persistVoiceModel(null)}
              />
            </ListSection>
            {groups.length > 0 ? (
              groups.map((group) => (
                <ListSection key={group.label} title={group.label}>
                  {group.items.map((item, index) => (
                    <ListChoiceRow
                      key={item.slug}
                      label={item.name}
                      selected={voiceModel?.model === item.slug}
                      separated={index > 0}
                      onPress={() => persistVoiceModel({ model: item.slug, effort: voiceModel?.effort ?? "medium" })}
                    />
                  ))}
                </ListSection>
              ))
            ) : (
              <Text textRole="footnote" className="px-4 text-foreground-muted">
                {copy.callVoiceNoModels}
              </Text>
            )}
          </ScrollView>
        </Sheet>
      ) : null}
      {sheet === "effort" ? (
        <Sheet title={voiceModel ? copy.callVoiceEffort : copy.callThinking} onClose={() => setSheet(null)}>
          <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-4 pt-2 pb-8">
            <ListSection footer={voiceModel ? copy.callVoiceEffortDetail : copy.callThinkingFooter}>
              {voiceModel
                ? VOICE_MODEL_EFFORTS.map((effort, index) => (
                    <ListChoiceRow
                      key={effort}
                      label={EFFORT_COPY[effort].label}
                      description={EFFORT_COPY[effort].detail}
                      selected={voiceModel.effort === effort}
                      separated={index > 0}
                      onPress={() => chooseVoiceEffort(effort)}
                    />
                  ))
                : CALL_EFFORTS.map((effort, index) => (
                    <ListChoiceRow
                      key={effort}
                      label={EFFORT_COPY[effort].label}
                      description={EFFORT_COPY[effort].detail}
                      selected={companion.callEffort === effort}
                      separated={index > 0}
                      onPress={() => chooseCallEffort(effort)}
                    />
                  ))}
            </ListSection>
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

function PromptUpdatesSection(props: { readonly companions: readonly CompanionEntry[] }) {
  const { companions } = props;
  if (companions.length === 0) return null;
  const multi = companions.length > 1;
  const toggle = (companion: CompanionEntry, enabled: boolean) => {
    if (enabled === (companion.autoProposePromptUpdates !== false)) return;
    saveAutoProposePromptUpdates(companion, enabled).catch((error: unknown) => {
      console.warn("[CompanionNamesSettingsScreen] saveAutoProposePromptUpdates failed:", error);
      Alert.alert(copy.saveFailed, copy.retryHint);
    });
  };
  return (
    <SettingsSection
      title={multi ? copy.autoProposePromptUpdates : copy.promptUpdatesSection}
      footer={copy.autoProposePromptUpdatesFooter}
    >
      {companions.map((companion, index) => (
        <View key={`prompt-updates:${companion.environmentId}:${companion.id}`}>
          {index > 0 ? <View className="ml-4 h-[0.5px] bg-border" /> : null}
          <View className="flex-row items-center justify-between gap-3 px-4 py-3">
            <View className="min-w-0 flex-1">
              <Text className="text-[15px] text-foreground">
                {multi ? companion.title : copy.autoProposePromptUpdates}
              </Text>
            </View>
            <Switch
              accessibilityLabel={multi ? `${companion.title} ${copy.autoProposePromptUpdates}` : copy.autoProposePromptUpdates}
              value={companion.autoProposePromptUpdates !== false}
              onValueChange={(enabled) => toggle(companion, enabled)}
            />
          </View>
        </View>
      ))}
    </SettingsSection>
  );
}

function NameRow(props: { readonly companion: CompanionEntry; readonly separated: boolean }) {
  const { companion } = props;
  const names = useCompanionNames();
  const [draft, setDraft] = useState(companionRename(companion.id) ?? "");
  // A rename made elsewhere (another row's save does not touch this one) shows here.
  useEffect(() => setDraft(companionRename(companion.id) ?? ""), [names, companion.id]);
  const macName = companion.macTitle ?? companion.title;
  const fallback = DEFAULT_COMPANION_NAMES[companion.id] ?? macName;
  return (
    <View>
      {/* iOS's inset separator: a hairline from where the name starts (16 inset + 40 avatar + 12 gap). */}
      {props.separated ? <View className="h-[0.5px] bg-border" style={{ marginLeft: 68 }} /> : null}
      <View className="flex-row items-center gap-3 px-4 py-3">
        <CompanionAvatar companionId={companion.id} art={companion.art} title={companion.title} size={40} />
        <View className="min-w-0 flex-1">
          <TextInput
            accessibilityLabel={`${macName} ${copy.nameLabel}`}
            value={draft}
            onChangeText={setDraft}
            onEndEditing={() => renameCompanion(companion.id, draft)}
            onSubmitEditing={() => renameCompanion(companion.id, draft)}
            placeholder={fallback}
            placeholderTextColorClassName="accent-foreground-muted"
            returnKeyType="done"
            autoCorrect={false}
            className="font-sans text-base text-foreground"
          />
          <Text className="mt-0.5 text-xs text-foreground-muted">
            {copy.onTheMac} {macName}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function CompanionNamesSettingsScreen() {
  const insets = useSafeAreaInsets();
  const { companions } = useCompanions();
  const callers = companions.filter((companion) => companion.calls);
  const productCompanions = companions.filter((companion) => companion.id === "segno" || companion.madeInApp === true);
  return (
    <SettingsScreen title={copy.companionsSettings}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {/* SettingsSection is T3's grouped card already; the rows sit on it directly. */}
        <SettingsSection title={copy.names} footer={copy.namesFooter}>
          {companions.map((companion, index) => (
            <NameRow key={`${companion.environmentId}:${companion.id}`} companion={companion} separated={index > 0} />
          ))}
        </SettingsSection>
        {callers.map((companion) => (
          <CallSettingsSection
            key={`call:${companion.environmentId}:${companion.id}`}
            companion={companion}
            titled={callers.length > 1 || companions.length > 1}
          />
        ))}
        <PromptUpdatesSection companions={productCompanions} />
      </ScrollView>
    </SettingsScreen>
  );
}
