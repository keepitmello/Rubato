// Settings › Companions: what this phone calls each companion (user 3efe742c). A blank field goes
// back to the Korean default; the Mac and the desktop keep their own names. Below, for each
// companion that takes calls, its dedicated voice-call model and thinking effort; those are the
// Mac's settings, the same as the desktop's Settings › Companion.
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { Alert, StyleSheet, Switch, TextInput, View } from "react-native";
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
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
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
import { copyFor } from "./copy";
import { postRubato } from "./rubatoHttp";

const COMPANION_ROUTE = "/rubato/companion";

const ASK_FIRST_DEFAULT_KO = [
  "- 화면과 디자인: 화면, 문구, 사용자에게 보이는 내용",
  "- 되돌리기 힘든 변경: 결제, 데이터베이스 구조, 외부에 공개하는 API",
  "- 비용이나 시간이 크게 갈리는 갈림길",
  "- 기억해 둔 내 원칙과 부딪히는 것",
  "- 팀원이 4명 이상이거나 하루를 넘길 일",
].join("\n");

const ASK_FIRST_DEFAULT_EN = [
  "- Screens and design: screens, wording, anything users see",
  "- Hard-to-reverse changes: billing, database schema, or public APIs",
  "- Forks with a large difference in cost or time",
  "- Conflicts with my standing principles, as it remembers them",
  "- Four or more team members, or work that runs past a day",
].join("\n");

const EXTRA_COPY_KO = {
  lifeSection: "생활",
  reachOut: "먼저 말 걸기",
  reachOutDetail: "할 일이 있거나 챙길 것이 생기면 대화 사이에 먼저 말을 겁니다.",
  schedule: "일정 관리",
  scheduleEmpty: "아직 연결된 캘린더가 없습니다. 대화로 캘린더 위치를 알려주세요.",
  approvalSection: "승인 기준",
  approvalFooter: "대화에서 직접 요청해도 이 내용이 함께 바뀝니다.",
  alwaysAsksTitle: "외부로 나가는 일",
  alwaysAsksDetail: "메시지 전송, 배포, 결제, 삭제",
  alwaysAsksValue: "항상 확인",
  askFirstTitle: "미리 물어볼 일",
  askFirstDetail: "한 줄에 하나씩. 여기에 해당하는 변경을 승인하기 전에 먼저 물어봅니다.",
  askFirstCustom: "사용자 지정",
  askFirstDefaultLabel: "기본값",
  save: "저장하기",
  resetDefault: "기본값으로 되돌리기",
  reviewDefaults: "Rubato 기본값 검토 요청",
  reviewDefaultsDetail: "기본 프롬프트가 바뀌었을 때 내 설정과 비교해 제안을 받습니다.",
  reviewRequestedTitle: "검토를 요청했습니다",
  reviewRequestedDetail: "내 파일과 Rubato 기본값을 비교해 제안을 보냅니다. 직접 승인하기 전에는 바뀌지 않습니다.",
  reviewPending: "검토 중",
  reviewAction: "검토 요청",
};

const EXTRA_COPY_EN: typeof EXTRA_COPY_KO = {
  lifeSection: "Life",
  reachOut: "Reach out",
  reachOutDetail: "Checks in between chats when something comes up. Ask it to adjust timing or quiet hours.",
  schedule: "Keeping your schedule",
  scheduleEmpty: "No calendar yet. Tell it where yours is.",
  approvalSection: "What it approves for you",
  approvalFooter: "Asking it in conversation changes this text too.",
  alwaysAsksTitle: "Anything sent outside",
  alwaysAsksDetail: "Messages, releases, payments and deletions",
  alwaysAsksValue: "Always asks",
  askFirstTitle: "Ask me first",
  askFirstDetail: "One per line. The companion asks you before approving changes that touch these.",
  askFirstCustom: "Custom",
  askFirstDefaultLabel: "Default",
  save: "Save",
  resetDefault: "Back to default",
  reviewDefaults: "Review Rubato's defaults",
  reviewDefaultsDetail: "Compares Rubato's default prompts with yours and suggests updates without overwriting.",
  reviewRequestedTitle: "Review requested",
  reviewRequestedDetail: "It reads your file and Rubato's, then tells you what it recommends. Nothing changes until you say so.",
  reviewPending: "Reviewing",
  reviewAction: "Review",
};

/** Localized copy for Companion settings driven by the active GT app locale (not device locale). */
export function companionSettingsCopyFor(locale: string) {
  const isKo = locale.toLowerCase().startsWith("ko");
  const c = copyFor(locale);
  const extra = isKo ? EXTRA_COPY_KO : EXTRA_COPY_EN;
  const askFirstDefault = isKo ? ASK_FIRST_DEFAULT_KO : ASK_FIRST_DEFAULT_EN;
  const effort: Record<CallEffort, { readonly label: string; readonly detail: string }> = {
    conversation: { label: c.callEffortConversation, detail: c.callEffortConversationDetail },
    low: { label: c.callEffortLow, detail: c.callEffortLowDetail },
    medium: { label: c.callEffortMedium, detail: c.callEffortMediumDetail },
    high: { label: c.callEffortHigh, detail: c.callEffortHighDetail },
  };
  return { isKo, copy: c, extra, askFirstDefault, effort };
}

type LocalizedCompanionCopy = ReturnType<typeof companionSettingsCopyFor>;

interface CompanionScheduleSource {
  readonly kind: "ics" | "markdown";
  readonly location: string;
  readonly name?: string;
}

interface RemoteCompanionDetail {
  readonly heartbeatEnabled: boolean;
  readonly scheduleSources: readonly CompanionScheduleSource[];
  readonly askFirst: string | null;
  readonly reviewSupported: boolean;
  readonly reviewPending: boolean;
}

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

function CallSettingsSection(props: {
  readonly companion: CompanionEntry;
  readonly titled: boolean;
  readonly localized: LocalizedCompanionCopy;
}) {
  const { companion, localized } = props;
  const { copy: c, effort: effortCopy } = localized;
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
      Alert.alert(c.saveFailed, c.retryHint);
    });
  };

  const chooseCallEffort = (effort: CallEffort) => {
    setSheet(null);
    if (effort === companion.callEffort) return;
    saveCallEffort(companion, effort).catch((error: unknown) => {
      console.warn("[CompanionNamesSettingsScreen] saveCallEffort failed:", error);
      Alert.alert(c.saveFailed, c.retryHint);
    });
  };

  const chooseVoiceEffort = (effort: VoiceModelEffort) => {
    if (!voiceModel) return;
    persistVoiceModel({ model: voiceModel.model, effort });
  };

  return (
    <>
      <SettingsSection
        title={props.titled ? `${companion.title} · ${c.voiceCall}` : c.voiceCall}
        footer={voiceModel ? c.callVoiceModelOnFooter : c.callVoiceModelOffFooter}
      >
        <ListRow
          label={c.callVoiceModel}
          description={voiceModel ? c.callVoiceModelActiveDetail : c.callVoiceModelSameDetail}
          detail={voiceModel ? labelOf(voiceModel.model) : c.callEffortConversation}
          onPress={() => setSheet("model")}
        />
        <View className="ml-4 bg-border" style={{ height: StyleSheet.hairlineWidth }} />
        <ListRow
          label={voiceModel ? c.callVoiceEffort : c.callThinking}
          description={voiceModel ? c.callVoiceEffortDetail : effortCopy[companion.callEffort].detail}
          detail={voiceModel ? effortCopy[voiceModel.effort].label : effortCopy[companion.callEffort].label}
          onPress={() => setSheet("effort")}
        />
      </SettingsSection>
      {sheet === "model" ? (
        <Sheet title={c.callVoiceModel} onClose={() => setSheet(null)}>
          <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-4 pt-2 pb-8">
            <ListSection>
              <ListChoiceRow
                label={c.callEffortConversation}
                description={c.callVoiceModelSameDetail}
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
                {c.callVoiceNoModels}
              </Text>
            )}
          </ScrollView>
        </Sheet>
      ) : null}
      {sheet === "effort" ? (
        <Sheet title={voiceModel ? c.callVoiceEffort : c.callThinking} onClose={() => setSheet(null)}>
          <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-4 pt-2 pb-8">
            <ListSection footer={voiceModel ? c.callVoiceEffortDetail : c.callThinkingFooter}>
              {voiceModel
                ? VOICE_MODEL_EFFORTS.map((effort, index) => (
                    <ListChoiceRow
                      key={effort}
                      label={effortCopy[effort].label}
                      description={effortCopy[effort].detail}
                      selected={voiceModel.effort === effort}
                      separated={index > 0}
                      onPress={() => chooseVoiceEffort(effort)}
                    />
                  ))
                : CALL_EFFORTS.map((effort, index) => (
                    <ListChoiceRow
                      key={effort}
                      label={effortCopy[effort].label}
                      description={effortCopy[effort].detail}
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

function PromptUpdatesSection(props: {
  readonly companions: readonly CompanionEntry[];
  readonly localized: LocalizedCompanionCopy;
}) {
  const { companions, localized } = props;
  const { copy: c } = localized;
  if (companions.length === 0) return null;
  const multi = companions.length > 1;
  const toggle = (companion: CompanionEntry, enabled: boolean) => {
    if (enabled === (companion.autoProposePromptUpdates !== false)) return;
    saveAutoProposePromptUpdates(companion, enabled).catch((error: unknown) => {
      console.warn("[CompanionNamesSettingsScreen] saveAutoProposePromptUpdates failed:", error);
      Alert.alert(c.saveFailed, c.retryHint);
    });
  };
  return (
    <SettingsSection
      title={multi ? c.autoProposePromptUpdates : c.promptUpdatesSection}
      footer={c.autoProposePromptUpdatesFooter}
    >
      {companions.map((companion, index) => (
        <View key={`prompt-updates:${companion.environmentId}:${companion.id}`}>
          {index > 0 ? <View className="ml-4 bg-border" style={{ height: StyleSheet.hairlineWidth }} /> : null}
          <View className="flex-row items-center justify-between gap-3 px-4 py-3">
            <View className="min-w-0 flex-1">
              <Text className="text-[15px] text-foreground">
                {multi ? companion.title : c.autoProposePromptUpdates}
              </Text>
            </View>
            <Switch
              accessibilityLabel={multi ? `${companion.title} ${c.autoProposePromptUpdates}` : c.autoProposePromptUpdates}
              value={companion.autoProposePromptUpdates !== false}
              onValueChange={(enabled) => toggle(companion, enabled)}
            />
          </View>
        </View>
      ))}
    </SettingsSection>
  );
}

function DesktopSyncedCompanionSection(props: {
  readonly companion: CompanionEntry;
  readonly titled: boolean;
  readonly localized: LocalizedCompanionCopy;
}) {
  const { companion, localized } = props;
  const { copy: c, extra, askFirstDefault } = localized;
  const [detail, setDetail] = useState<RemoteCompanionDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [askFirstOpen, setAskFirstOpen] = useState(false);
  const [askFirstDraft, setAskFirstDraft] = useState(askFirstDefault);
  const isProduct = companion.id === "segno" || companion.madeInApp === true;

  const loadDetail = useCallback(() => {
    void Promise.all([
      postRubato<{
        readonly settings?: {
          readonly heartbeat?: { readonly enabled?: boolean };
          readonly schedule?: { readonly sources?: readonly CompanionScheduleSource[] };
          readonly approval?: { readonly askFirst?: string | null };
        };
      }>(companion.environmentId, COMPANION_ROUTE, "status", { companionId: companion.id }, { waitForConnectionMs: 10_000 }),
      isProduct
        ? postRubato<{
            readonly reviewSupported?: boolean;
            readonly reviewRequested?: string | null;
          }>(companion.environmentId, COMPANION_ROUTE, "pieces", { companionId: companion.id }, { waitForConnectionMs: 10_000 }).catch(() => null)
        : Promise.resolve(null),
    ]).then(
      ([status, pieces]) => {
        const askFirst = status.settings?.approval?.askFirst ?? null;
        setDetail({
          heartbeatEnabled: status.settings?.heartbeat?.enabled === true,
          scheduleSources: Array.isArray(status.settings?.schedule?.sources) ? status.settings.schedule.sources : [],
          askFirst,
          reviewSupported: pieces?.reviewSupported === true || isProduct,
          reviewPending: pieces?.reviewRequested != null,
        });
        setAskFirstDraft(askFirst ?? askFirstDefault);
      },
      () => {
        // Keep the screen responsive when the Mac is unreachable; core local settings still work.
      },
    );
  }, [companion.environmentId, companion.id, isProduct, askFirstDefault]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  if (!detail) return null;

  const savePatch = (patch: Record<string, unknown>, applyOptimistic: () => void, revert: () => void) => {
    setBusy(true);
    applyOptimistic();
    void postRubato(
      companion.environmentId,
      COMPANION_ROUTE,
      "save-settings",
      { companionId: companion.id, patch },
      { waitForConnectionMs: 10_000 },
    )
      .catch((error: unknown) => {
        revert();
        console.warn("[CompanionNamesSettingsScreen] save desktop setting failed:", error);
        Alert.alert(c.saveFailed, c.retryHint);
      })
      .finally(() => setBusy(false));
  };

  const toggleHeartbeat = (enabled: boolean) => {
    const prev = detail.heartbeatEnabled;
    savePatch(
      { heartbeat: { enabled } },
      () => setDetail((current) => (current ? { ...current, heartbeatEnabled: enabled } : current)),
      () => setDetail((current) => (current ? { ...current, heartbeatEnabled: prev } : current)),
    );
  };

  const saveAskFirst = (raw: string | null) => {
    const trimmed = raw?.trim() ?? "";
    const normalized =
      raw === null ||
      trimmed === "" ||
      trimmed === ASK_FIRST_DEFAULT_KO.trim() ||
      trimmed === ASK_FIRST_DEFAULT_EN.trim()
        ? null
        : raw;
    const prev = detail.askFirst;
    setAskFirstOpen(false);
    savePatch(
      { approval: { askFirst: normalized } },
      () => setDetail((current) => (current ? { ...current, askFirst: normalized } : current)),
      () => setDetail((current) => (current ? { ...current, askFirst: prev } : current)),
    );
  };

  const requestReview = () => {
    if (busy) return;
    setBusy(true);
    void postRubato(
      companion.environmentId,
      COMPANION_ROUTE,
      "review-persona",
      { companionId: companion.id },
      { waitForConnectionMs: 10_000 },
    )
      .then(
        () => {
          setDetail((current) => (current ? { ...current, reviewPending: true } : current));
          Alert.alert(extra.reviewRequestedTitle, extra.reviewRequestedDetail);
        },
        (error: unknown) => {
          console.warn("[CompanionNamesSettingsScreen] review-persona failed:", error);
          Alert.alert(c.saveFailed, c.retryHint);
        },
      )
      .finally(() => setBusy(false));
  };

  const scheduleLabel =
    detail.scheduleSources.length === 0
      ? extra.scheduleEmpty
      : detail.scheduleSources.map((source) => source.name ?? source.location).join(", ");

  return (
    <>
      <SettingsSection title={props.titled ? `${companion.title} · ${extra.lifeSection}` : extra.lifeSection}>
        <View className="flex-row items-center justify-between gap-3 px-4 py-3">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-[15px] text-foreground">{extra.reachOut}</Text>
            <Text className="text-xs text-foreground-muted">{extra.reachOutDetail}</Text>
          </View>
          <Switch
            accessibilityLabel={props.titled ? `${companion.title} ${extra.reachOut}` : extra.reachOut}
            value={detail.heartbeatEnabled}
            disabled={busy}
            onValueChange={toggleHeartbeat}
          />
        </View>
        <View className="ml-4 bg-border" style={{ height: StyleSheet.hairlineWidth }} />
        <ListRowLayout label={extra.schedule} description={scheduleLabel} />
        {detail.reviewSupported ? (
          <>
            <View className="ml-4 bg-border" style={{ height: StyleSheet.hairlineWidth }} />
            <ListRow
              label={extra.reviewDefaults}
              description={extra.reviewDefaultsDetail}
              detail={detail.reviewPending ? extra.reviewPending : extra.reviewAction}
              disabled={busy || detail.reviewPending}
              onPress={requestReview}
            />
          </>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={props.titled ? `${companion.title} · ${extra.approvalSection}` : extra.approvalSection}
        footer={extra.approvalFooter}
      >
        <ListRowLayout
          label={extra.alwaysAsksTitle}
          description={extra.alwaysAsksDetail}
          detail={extra.alwaysAsksValue}
        />
        <View className="ml-4 bg-border" style={{ height: StyleSheet.hairlineWidth }} />
        <ListRow
          label={extra.askFirstTitle}
          description={extra.askFirstDetail}
          detail={detail.askFirst !== null ? extra.askFirstCustom : extra.askFirstDefaultLabel}
          disabled={busy}
          onPress={() => {
            setAskFirstDraft(detail.askFirst ?? askFirstDefault);
            setAskFirstOpen(true);
          }}
        />
      </SettingsSection>

      {askFirstOpen ? (
        <Sheet title={extra.askFirstTitle} onClose={() => setAskFirstOpen(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-5 px-5 pt-2 pb-8"
          >
            <SettingsSection footer={extra.askFirstDetail}>
              <View className="px-4 py-3">
                <TextInput
                  multiline
                  value={askFirstDraft}
                  onChangeText={setAskFirstDraft}
                  placeholder={askFirstDefault}
                  placeholderTextColorClassName="accent-foreground-muted"
                  className="min-h-36 font-sans text-base text-foreground"
                />
              </View>
            </SettingsSection>
            <Button
              label={extra.save}
              tone="primary"
              fullWidth
              disabled={busy}
              onPress={() => saveAskFirst(askFirstDraft)}
            />
            {detail.askFirst !== null ? (
              <Button
                label={extra.resetDefault}
                tone="secondary"
                fullWidth
                disabled={busy}
                onPress={() => saveAskFirst(null)}
              />
            ) : null}
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

function NameRow(props: {
  readonly companion: CompanionEntry;
  readonly separated: boolean;
  readonly localized: LocalizedCompanionCopy;
}) {
  const { companion, localized } = props;
  const { copy: c } = localized;
  const names = useCompanionNames();
  const [draft, setDraft] = useState(companionRename(companion.id) ?? "");
  // A rename made elsewhere (another row's save does not touch this one) shows here.
  useEffect(() => setDraft(companionRename(companion.id) ?? ""), [names, companion.id]);
  const macName = companion.macTitle ?? companion.title;
  const fallback = DEFAULT_COMPANION_NAMES[companion.id] ?? macName;
  return (
    <View>
      {/* iOS's inset separator: a hairline from where the name starts (16 inset + 40 avatar + 12 gap). */}
      {props.separated ? <View className="bg-border" style={{ marginLeft: 68, height: StyleSheet.hairlineWidth }} /> : null}
      <View className="flex-row items-center gap-3 px-4 py-3">
        <CompanionAvatar companionId={companion.id} art={companion.art} title={companion.title} size={40} />
        <View className="min-w-0 flex-1">
          <TextInput
            accessibilityLabel={`${macName} ${c.nameLabel}`}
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
            {c.onTheMac} {macName}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function CompanionNamesSettingsScreen() {
  const insets = useSafeAreaInsets();
  const locale = useLocale();
  const localized = companionSettingsCopyFor(locale);
  const { companions } = useCompanions();
  const callers = companions.filter((companion) => companion.calls);
  const productCompanions = companions.filter((companion) => companion.id === "segno" || companion.madeInApp === true);
  return (
    <SettingsScreen title={localized.copy.companionsSettings}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {/* SettingsSection is T3's grouped card already; the rows sit on it directly. */}
        <SettingsSection title={localized.copy.names} footer={localized.copy.namesFooter}>
          {companions.map((companion, index) => (
            <NameRow
              key={`${companion.environmentId}:${companion.id}`}
              companion={companion}
              separated={index > 0}
              localized={localized}
            />
          ))}
        </SettingsSection>
        {callers.map((companion) => (
          <CallSettingsSection
            key={`call:${companion.environmentId}:${companion.id}`}
            companion={companion}
            titled={callers.length > 1 || companions.length > 1}
            localized={localized}
          />
        ))}
        {companions.map((companion) => (
          <DesktopSyncedCompanionSection
            key={`synced:${companion.environmentId}:${companion.id}`}
            companion={companion}
            titled={companions.length > 1}
            localized={localized}
          />
        ))}
        <PromptUpdatesSection companions={productCompanions} localized={localized} />
      </ScrollView>
    </SettingsScreen>
  );
}
