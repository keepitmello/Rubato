// Settings › Voice: realigned around Rubato's Mac live dictation as default (/rubato/voice/settings/*
// and phone microphone permission), folding upstream T3 on-device/cloud transcription overrides under
// a collapsed Advanced fallback section.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import * as Clipboard from "expo-clipboard";
import { useGT, useLocale } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { macVoiceFailureMessage } from "../rubato-voice/macVoiceFailures";
import { CloudVoiceChoice } from "../settings/CloudVoiceSection";
import { LocalModelChoice } from "../settings/VoiceModelSection";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import {
  chooseVoiceDestination,
  cloudVoiceConnectionAtom,
  hasEnvironmentVoiceCapture,
  voiceConnectionAtom,
  voiceGrantAtom,
} from "../voice-input/voiceDestination";
import type { VoiceGrant } from "../voice-input/voiceGrantStorage";
import { isRubatoRequestError } from "../companions/rubatoHttp";
import {
  VOICE_LIVE_PROVIDERS,
  fetchVoiceSettingsStatus,
  normalizeVoiceLanguagesDraft,
  rotateVoiceShortcutToken,
  saveVoiceElevenLabsKey,
  saveVoiceLanguages,
  saveVoiceLiveProvider,
  saveVoiceModel,
  saveVoiceOpenAiKey,
  toMicrophonePermission,
  voiceProviderLabel,
  voiceStatusBadge,
  type MicrophonePermission,
  type VoiceLiveProvider,
  type VoiceSettingsStatus,
} from "./voiceSettingsApi";

const readMicrophonePermission = () =>
  getRecordingPermissionsAsync().then(toMicrophonePermission, (): MicrophonePermission => "ask");

const microphonePermissionAtom = makePermissionStatusAtom<MicrophonePermission>({
  label: "rubato:microphone-permission",
  initial: "checking",
  read: readMicrophonePermission,
});

function HairlineDivider() {
  return (
    <View
      className="ml-4 bg-border-subtle"
      style={{ height: StyleSheet.hairlineWidth }}
    />
  );
}

function StatusPill(props: {
  readonly label: string;
  readonly tone: "success" | "warning" | "muted";
}) {
  const containerClass =
    props.tone === "success"
      ? "rounded-full bg-adaptive-emerald-500-a12-a16 px-2.5 py-0.5"
      : props.tone === "warning"
        ? "rounded-full bg-warning px-2.5 py-0.5"
        : "rounded-full bg-subtle px-2.5 py-0.5";
  const textClass =
    props.tone === "success"
      ? "font-t3-medium text-adaptive-emerald-700-300"
      : props.tone === "warning"
        ? "font-t3-medium text-warning-foreground"
        : "font-t3-medium text-foreground-muted";
  return (
    <View className={containerClass}>
      <Text textRole="caption" className={textClass}>
        {props.label}
      </Text>
    </View>
  );
}

function FallbackEnvironmentChoice(props: {
  readonly environment: EnvironmentPresentation;
  readonly selected: boolean;
  readonly onCloudOnly: () => void;
  readonly onChoose: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { environment } = props;
  const local = useAtomValue(voiceConnectionAtom(environment.environmentId)) !== null;
  const cloud = useAtomValue(cloudVoiceConnectionAtom(environment.environmentId)) !== null;
  const usable = local || cloud;
  return (
    <ListChoiceRow
      label={environment.label}
      selected={props.selected}
      disabled={!usable}
      separated
      description={
        environment.connection.phase !== "connected"
          ? gt`Not connected`
          : !usable
            ? gt`Transcription unavailable`
            : (environment.displayUrl ?? gt`Send finished recordings to this environment.`)
      }
      onPress={() => {
        if (props.selected) return;
        if (!local) return props.onCloudOnly();
        props.onChoose(environment.environmentId);
      }}
    />
  );
}

function FallbackEnvironmentMethodSection(props: {
  readonly environment: EnvironmentPresentation;
  readonly grant: VoiceGrant | null;
  readonly cloudOpen: boolean;
  readonly onCloudOpenChange: (open: boolean) => void;
  readonly onSelectLocal: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const id = props.environment.environmentId;
  const destination = props.grant?.destination.environmentId === id ? props.grant.destination : null;
  const cloudCapable =
    props.environment.serverConfig?.environment.capabilities.cloudVoiceTranscription === true ||
    destination?.kind === "cloud";
  return (
    <SettingsSection title={gt`Method on ${{ environment: props.environment.label }}`}>
      <LocalModelChoice
        environmentId={id}
        label={props.environment.label}
        selected={destination?.kind === "environment"}
        onSelect={() => props.onSelectLocal(id)}
      />
      {cloudCapable ? (
        <CloudVoiceChoice
          environment={props.environment}
          active={destination?.kind === "cloud" ? destination : null}
          open={props.cloudOpen}
          onOpenChange={props.onCloudOpenChange}
        />
      ) : null}
    </SettingsSection>
  );
}

function ApiKeySheet(props: {
  readonly title: string;
  readonly placeholder: string;
  readonly hasSavedKey: boolean;
  readonly description: string;
  readonly busy: boolean;
  readonly onSave: (value: string | null) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim();
  return (
    <Sheet title={props.title} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-5 px-5 pt-2 pb-8"
      >
        <SettingsSection footer={props.description}>
          <View className="px-4 py-3">
            <TextInput
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              value={draft}
              onChangeText={setDraft}
              placeholder={props.placeholder}
              placeholderTextColorClassName="accent-foreground-muted"
              className="font-sans text-base text-foreground"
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
        {props.hasSavedKey ? (
          <Button
            label={gt`Remove`}
            tone="danger"
            fullWidth
            disabled={props.busy}
            onPress={() => {
              Dialog.confirm({
                title: props.title,
                message: gt`Remove the saved key from your Mac?`,
                confirmText: gt`Remove`,
                destructive: true,
                onConfirm: () => {
                  props.onSave(null);
                  props.onClose();
                },
              });
            }}
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

export function SettingsRubatoVoiceRouteScreen() {
  const gt = useGT();
  const locale = useLocale();
  const environmentMenu = useSettingsEnvironmentMenu();
  const insets = useSafeAreaInsets();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const environmentId = selectedTargets[0]?.environmentId ?? null;

  const permission = useAtomValue(microphonePermissionAtom);
  const setPermission = useAtomSet(microphonePermissionAtom);
  const requestPermission = () =>
    void requestRecordingPermissionsAsync()
      .then(toMicrophonePermission, readMicrophonePermission)
      .then(setPermission);

  const [status, setStatus] = useState<VoiceSettingsStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  const [providerSheetOpen, setProviderSheetOpen] = useState(false);
  const [languagesSheetOpen, setLanguagesSheetOpen] = useState(false);
  const [languagesDraft, setLanguagesDraft] = useState("");
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [modelDraft, setModelDraft] = useState("");
  const [keySheet, setKeySheet] = useState<"elevenlabs" | "openai" | null>(null);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const grant = useAtomValue(voiceGrantAtom);
  const { environments, isReady } = useEnvironments();
  const [cloudSheet, setCloudSheet] = useState<EnvironmentId | null>(null);
  const grantEnvironment = grant
    ? environments.find((env) => env.environmentId === grant.destination.environmentId)
    : undefined;
  const sheetEnvironment = environments.find(
    (env) =>
      env.environmentId === cloudSheet &&
      env.serverConfig?.environment.capabilities.cloudVoiceTranscription === true,
  );
  const methodEnvironment = sheetEnvironment ?? grantEnvironment;

  const saveFallbackDestination = (id: EnvironmentId | null) => {
    try {
      chooseVoiceDestination(id);
    } catch {
      Dialog.alert(
        gt`Could not save transcription choice`,
        gt`Dictation on an environment is off for this session. Save again before closing the app.`,
      );
    }
  };

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (environmentId === null) return;
      setLoading(true);
      void fetchVoiceSettingsStatus(environmentId, { signal })
        .then(
          (next) => {
            if (signal?.aborted) return;
            setStatus(next);
            setError(null);
          },
          (cause: unknown) => {
            if (signal?.aborted) return;
            if (isRubatoRequestError(cause)) {
              setError(
                macVoiceFailureMessage(cause.status === 0 ? null : cause.status, cause.code, locale),
              );
            } else {
              setError(gt`Could not connect to voice settings. Try refreshing.`);
            }
          },
        )
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        });
    },
    [environmentId, gt, locale],
  );

  useEffect(() => {
    const controller = new AbortController();
    setStatus(null);
    setError(null);
    if (environmentId !== null) load(controller.signal);
    return () => controller.abort();
  }, [environmentId, load]);

  const runUpdate = (title: string, action: () => Promise<VoiceSettingsStatus>) => {
    setBusy(true);
    void action()
      .then(
        (next) => {
          setStatus(next);
          setError(null);
        },
        (cause: unknown) => {
          Dialog.alert(
            title,
            cause instanceof Error ? cause.message : gt`Please try again.`,
          );
        },
      )
      .finally(() => setBusy(false));
  };

  const renderProviderLabel = (provider: VoiceLiveProvider | "elevenlabs" | "openai"): string => {
    if (provider === "auto") return gt`Auto`;
    return voiceProviderLabel(provider);
  };

  const renderStatusBadge = (
    current: VoiceSettingsStatus,
  ): { readonly label: string; readonly tone: "success" | "warning" | "muted" } => {
    const raw = voiceStatusBadge(current);
    if (raw.label === "Built-in") return { label: gt`Built-in`, tone: raw.tone };
    if (raw.label === "Ready") return { label: gt`Ready`, tone: raw.tone };
    if (raw.label === "Needs setup") return { label: gt`Needs setup`, tone: raw.tone };
    return { label: gt`Not set up`, tone: raw.tone };
  };

  const renderStatusDescription = (current: VoiceSettingsStatus): string => {
    if (current.mode === "gateway") {
      return gt`Built-in Rubato live dictation on your Mac. No personal API key is needed.`;
    }
    if (current.effectiveLiveProvider === "openai") {
      return gt`Live dictation uses OpenAI on your paired Mac.`;
    }
    return gt`Live dictation uses ElevenLabs on your paired Mac.`;
  };

  const renderKeySummary = (key: VoiceSettingsStatus["apiKey"] | undefined): string => {
    if (!key || key.source === null) return gt`Not set`;
    if (key.source === "settings") {
      return key.preview ? `${gt`Saved`} · ${key.preview}` : gt`Saved on Mac`;
    }
    if (key.source === "environment") {
      return key.preview ? `${gt`Environment`} · ${key.preview}` : gt`From environment`;
    }
    return gt`Local key file`;
  };

  const renderLanguagesValue = (current: VoiceSettingsStatus): string => {
    if (current.languagesSaved && current.languages.length > 0) {
      return current.languages.join(", ");
    }
    return current.defaultLanguages.length > 0
      ? `${current.defaultLanguages.join(", ")} (${gt`Auto`})`
      : gt`Auto`;
  };

  const badge = status ? renderStatusBadge(status) : null;

  return (
    <SettingsScreen title={gt`Voice`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection
          title={gt`Mac live dictation`}
          footer={
            gt`Rubato streams microphone audio through your paired Mac's live dictation by default. API keys stay on your Mac.`
          }
        >
          {environmentId === null ? (
            <View className="px-4 py-3">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Pair this phone with your Mac to use live dictation.`}
              </Text>
            </View>
          ) : error && !status ? (
            <View className="gap-3 px-4 py-3">
              <Text textRole="footnote" className="text-danger-foreground">
                {error}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                label={gt`Try again`}
                onPress={() => void load()}
              />
            </View>
          ) : loading && !status ? (
            <View className="flex-row items-center gap-3 px-4 py-3.5">
              <AppActivityIndicator colorClassName="accent-foreground-muted" />
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Reading the voice settings`}
              </Text>
            </View>
          ) : status ? (
            <>
              <ListRowLayout
                icon="mic"
                label={gt`Dictation`}
                description={
                  status.configError
                    ? gt`The voice settings file on your Mac is invalid.`
                    : renderStatusDescription(status)
                }
                accessory={badge ? <StatusPill label={badge.label} tone={badge.tone} /> : undefined}
              />
              <HairlineDivider />
              <ListRow
                label={gt`Live dictation provider`}
                description={gt`Auto uses ElevenLabs Scribe v3 Live first and falls back to OpenAI if unavailable.`}
                detail={renderProviderLabel(status.liveProvider ?? "auto")}
                disabled={busy}
                onPress={() => setProviderSheetOpen(true)}
              />
              <HairlineDivider />
              <ListRow
                label={gt`Dictation languages`}
                description={gt`Preferred languages (e.g., ko, en). Leave blank to match your Mac.`}
                detail={renderLanguagesValue(status)}
                disabled={busy}
                onPress={() => {
                  setLanguagesDraft(status.languagesSaved ? status.languages.join(", ") : "");
                  setLanguagesSheetOpen(true);
                }}
              />
              <HairlineDivider />
              <ListRow
                label={gt`Transcription model`}
                description={gt`Used for file and Shortcut transcription.`}
                detail={status.model ?? status.defaultModel}
                disabled={busy}
                onPress={() => {
                  setModelDraft(status.model ?? status.defaultModel);
                  setModelSheetOpen(true);
                }}
              />
            </>
          ) : null}
        </SettingsSection>

        {status && environmentId !== null ? (
          <SettingsSection title={gt`Provider keys`}>
            <ListRow
              label={gt`ElevenLabs API key`}
              description={gt`Used for live Scribe v3 dictation. Stays on your Mac.`}
              detail={renderKeySummary(status.elevenlabsApiKey)}
              disabled={busy}
              onPress={() => setKeySheet("elevenlabs")}
            />
            <HairlineDivider />
            <ListRow
              label={gt`OpenAI API key`}
              description={gt`Optional backup for live dictation and Shortcut audio. Stays on your Mac.`}
              detail={renderKeySummary(status.apiKey)}
              disabled={busy}
              onPress={() => setKeySheet("openai")}
            />
          </SettingsSection>
        ) : null}

        {status?.shortcutToken && environmentId !== null ? (
          <SettingsSection
            title={gt`iPhone Shortcut token`}
            footer={gt`The iPhone Shortcut sends recordings to your Mac with this token. A new token stops the old Shortcut.`}
          >
            <ListActionRow
              icon="doc.on.doc"
              label={copiedToken ? gt`Copied` : gt`Copy token`}
              onPress={() => {
                const token = status.shortcutToken;
                if (!token) return;
                void Clipboard.setStringAsync(token).then(() => {
                  setCopiedToken(true);
                  setTimeout(() => setCopiedToken(false), 1500);
                });
              }}
            />
            <HairlineDivider />
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`New token`}
              disabled={busy}
              onPress={() =>
                Dialog.confirm({
                  title: gt`New token`,
                  message: gt`Make a new Shortcut token? The Shortcut with the old one stops working.`,
                  confirmText: gt`Create`,
                  destructive: true,
                  onConfirm: () =>
                    void runUpdate(gt`Could not rotate the token`, () =>
                      rotateVoiceShortcutToken(environmentId),
                    ),
                })
              }
            />
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={gt`Microphone access`}
          footer={
            permission === "denied"
              ? gt`Turn on microphone access for Rubato in Settings to use voice input.`
              : permission === "ask"
                ? gt`Allow microphone access to dictate from this phone.`
                : undefined
          }
        >
          {permission === "granted" ? (
            <ListRowLayout
              icon="mic"
              label={gt`Microphone`}
              accessory={<StatusPill label={gt`Allowed`} tone="success" />}
            />
          ) : permission === "ask" ? (
            <ListActionRow
              icon="mic"
              label={gt`Allow microphone access`}
              onPress={requestPermission}
            />
          ) : permission === "denied" ? (
            <ListActionRow
              icon="mic"
              label={gt`Open Settings`}
              onPress={() => void Linking.openSettings()}
            />
          ) : (
            <View className="flex-row items-center gap-3 px-4 py-3.5">
              <AppActivityIndicator colorClassName="accent-foreground-muted" />
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Checking microphone access…`}
              </Text>
            </View>
          )}
        </SettingsSection>

        <SettingsSection
          title={gt`Advanced`}
          footer={gt`Fallback overrides for upstream device or cloud transcription. Rubato uses Mac live dictation by default.`}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: advancedOpen }}
            onPress={() => setAdvancedOpen((open) => !open)}
            className="active:opacity-70"
          >
            <ListRowLayout
              icon="slider.horizontal.3"
              label={gt`Fallback transcription overrides`}
              detail={grant ? gt`Custom` : gt`Default`}
              accessory={
                <SymbolView
                  name={advancedOpen ? "chevron.down" : "chevron.right"}
                  size={14}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                  weight="semibold"
                />
              }
            />
          </Pressable>
          {advancedOpen ? (
            <>
              <HairlineDivider />
              <ListChoiceRow
                label={gt`This device`}
                description={gt`On-device fallback when Mac live dictation is unavailable.`}
                selected={!grant && !sheetEnvironment}
                onPress={() => {
                  setCloudSheet(null);
                  saveFallbackDestination(null);
                }}
              />
              {hasEnvironmentVoiceCapture &&
                environments.map((env) => (
                  <FallbackEnvironmentChoice
                    key={env.environmentId}
                    environment={env}
                    selected={
                      sheetEnvironment
                        ? sheetEnvironment.environmentId === env.environmentId
                        : grant?.destination.environmentId === env.environmentId
                    }
                    onCloudOnly={() => setCloudSheet(env.environmentId)}
                    onChoose={(id) => saveFallbackDestination(id)}
                  />
                ))}
              {isReady && grant && !grantEnvironment ? (
                <ListChoiceRow
                  label={gt`Previously selected environment`}
                  description={gt`No longer paired`}
                  separated
                  selected
                  disabled
                  onPress={() => {}}
                />
              ) : null}
            </>
          ) : null}
        </SettingsSection>

        {advancedOpen && hasEnvironmentVoiceCapture && methodEnvironment ? (
          <FallbackEnvironmentMethodSection
            environment={methodEnvironment}
            grant={grant}
            cloudOpen={cloudSheet === methodEnvironment.environmentId}
            onCloudOpenChange={(open) =>
              setCloudSheet(open ? methodEnvironment.environmentId : null)
            }
            onSelectLocal={(id) => saveFallbackDestination(id)}
          />
        ) : null}
      </ScrollView>

      {providerSheetOpen && status && environmentId !== null ? (
        <Sheet title={gt`Live dictation provider`} onClose={() => setProviderSheetOpen(false)}>
          <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-5 pt-2 pb-8">
            <SettingsSection title={gt`Live dictation provider`}>
              {VOICE_LIVE_PROVIDERS.filter((provider) => provider !== "macos" || status.macosSpeech?.supported).map((provider, index) => (
                <ListChoiceRow
                  key={provider}
                  label={renderProviderLabel(provider)}
                  description={
                    provider === "auto"
                      ? gt`ElevenLabs Scribe v3 Live first, falling back to OpenAI.`
                      : provider === "elevenlabs"
                        ? gt`ElevenLabs Scribe v3 Live on your Mac.`
                        : provider === "macos"
                          ? gt`On-device macOS Speech for calls (composer dictation falls back to Auto).`
                          : gt`OpenAI live dictation on your Mac.`
                  }
                  selected={(status.liveProvider ?? "auto") === provider}
                  separated={index > 0}
                  disabled={busy}
                  onPress={() => {
                    setProviderSheetOpen(false);
                    if ((status.liveProvider ?? "auto") !== provider) {
                      void runUpdate(gt`Could not save the live provider`, () =>
                        saveVoiceLiveProvider(environmentId, provider as VoiceLiveProvider),
                      );
                    }
                  }}
                />
              ))}
            </SettingsSection>
          </ScrollView>
        </Sheet>
      ) : null}

      {languagesSheetOpen && status && environmentId !== null ? (
        <Sheet title={gt`Dictation languages`} onClose={() => setLanguagesSheetOpen(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-5 px-5 pt-2 pb-8"
          >
            <SettingsSection
              footer={gt`Enter language codes separated by commas (e.g., ko, en). Leave blank to match your Mac.`}
            >
              <View className="px-4 py-3">
                <TextInput
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={languagesDraft}
                  onChangeText={setLanguagesDraft}
                  placeholder={status.defaultLanguages.join(", ")}
                  placeholderTextColorClassName="accent-foreground-muted"
                  className="font-sans text-base text-foreground"
                />
              </View>
            </SettingsSection>
            <Button
              label={gt`Save`}
              tone="primary"
              fullWidth
              disabled={busy}
              onPress={() => {
                setLanguagesSheetOpen(false);
                void runUpdate(gt`Could not save the languages`, () =>
                  saveVoiceLanguages(environmentId, normalizeVoiceLanguagesDraft(languagesDraft)),
                );
              }}
            />
          </ScrollView>
        </Sheet>
      ) : null}

      {modelSheetOpen && status && environmentId !== null ? (
        <Sheet title={gt`Transcription model`} onClose={() => setModelSheetOpen(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-5 px-5 pt-2 pb-8"
          >
            <SettingsSection footer={gt`Default: ${{ model: status.defaultModel }}`}>
              <View className="px-4 py-3">
                <TextInput
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={modelDraft}
                  onChangeText={setModelDraft}
                  placeholder={status.defaultModel}
                  placeholderTextColorClassName="accent-foreground-muted"
                  className="font-sans text-base text-foreground"
                />
              </View>
            </SettingsSection>
            <Button
              label={gt`Save`}
              tone="primary"
              fullWidth
              disabled={busy || modelDraft.trim().length === 0}
              onPress={() => {
                setModelSheetOpen(false);
                void runUpdate(gt`Could not save the model`, () =>
                  saveVoiceModel(environmentId, modelDraft.trim()),
                );
              }}
            />
          </ScrollView>
        </Sheet>
      ) : null}

      {keySheet && status && environmentId !== null ? (
        <ApiKeySheet
          title={keySheet === "elevenlabs" ? gt`ElevenLabs API key` : gt`OpenAI API key`}
          placeholder={keySheet === "elevenlabs" ? "sk_…" : "sk-…"}
          hasSavedKey={
            keySheet === "elevenlabs"
              ? status.elevenlabsApiKey?.source === "settings"
              : status.apiKey.source === "settings"
          }
          description={
            keySheet === "elevenlabs"
              ? gt`Used for live Scribe v3 dictation. Stays on your Mac.`
              : gt`Optional backup for live dictation and Shortcut audio. Stays on your Mac.`
          }
          busy={busy}
          onSave={(value) => {
            if (keySheet === "elevenlabs") {
              void runUpdate(gt`Could not save the ElevenLabs API key`, () =>
                saveVoiceElevenLabsKey(environmentId, value),
              );
            } else {
              void runUpdate(gt`Could not save the API key`, () =>
                saveVoiceOpenAiKey(environmentId, value),
              );
            }
          }}
          onClose={() => setKeySheet(null)}
        />
      ) : null}
    </SettingsScreen>
  );
}
