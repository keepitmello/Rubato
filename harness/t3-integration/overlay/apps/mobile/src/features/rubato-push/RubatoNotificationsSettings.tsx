import * as Notifications from "expo-notifications";
import { useCallback, useEffect, useState } from "react";
import { ActionSheetIOS, Alert, AppState, Linking, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { liveActivityDeps, liveActivitySupported, macConnections, rubatoPushDeps } from "./deps";
import { syncLiveActivities } from "./liveActivity";
import { loadPushState } from "./storage";
import {
  macFetch,
  pushPreferences,
  setRubatoPushPreferences,
  type MacConnection,
  type PushPreferences,
  type PushSoundChoice,
  type PushState,
} from "./sync";

// Settings > Notifications in the Rubato app. Each kind (companion messages, companion calls,
// threads, the Live Activity card) is turned off on the Macs themselves, so nothing of it leaves
// them (sync.ts tells them).
// Whether the lock screen shows thread names, and whether companions' words also go to Telegram,
// live on each Mac too (/rubato/push/settings, /rubato/push/telegram).

type Permission = "checking" | "granted" | "ask" | "off";

const SOUND_CHOICES = [
  { id: "mac", label: "Follow Desktop Settings" },
  { id: "default", label: "System Default" },
  { id: "builtin:completion", label: "Completion Chime" },
  { id: "builtin:input", label: "Input Chime" },
] as const satisfies ReadonlyArray<{ id: PushSoundChoice; label: string }>;

const SOUND_ROWS = [
  { key: "companionMessageSound", label: "Companion Message Sound" },
  { key: "threadSound", label: "Thread Sound" },
] as const;

interface MacStatus {
  readonly preview?: "full" | "generic";
  readonly suppressMobileWhenDesktopFocused?: boolean;
  readonly telegram?: { readonly enabled: boolean } | null;
}

async function readPermission(): Promise<Permission> {
  const permission = await Notifications.getPermissionsAsync();
  return permission.granted ? "granted" : permission.canAskAgain ? "ask" : "off";
}

async function macRequest(connection: MacConnection, action: string, body: unknown = {}): Promise<unknown> {
  const response = await macFetch(fetch, connection, `${connection.httpBaseUrl.replace(/\/+$/, "")}/rubato/push/${action}`, {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok ? response.json() : null;
}

export function RubatoNotificationsSettings() {
  const insets = useSafeAreaInsets();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const saved = Object.values(savedConnectionsById);
  const connections = macConnections(saved);
  const [permission, setPermission] = useState<Permission>("checking");
  const [state, setState] = useState<PushState | null>(null);
  const [status, setStatus] = useState<MacStatus | null>(null);

  const refresh = useCallback(() => {
    void readPermission().then(setPermission, () => setPermission("off"));
    void loadPushState().then(setState, () => setState(null));
  }, []);

  useEffect(() => {
    refresh();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  const first = connections[0];
  const firstId = first?.environmentId;
  useEffect(() => {
    if (!first) return;
    void macRequest(first, "status")
      .then((value) => setStatus((value as MacStatus | null) ?? null))
      .catch(() => setStatus(null));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one status read per Mac shown; the connection object changes identity on every render.
  }, [firstId]);

  const preferences = pushPreferences(state);
  const changePreference = <K extends keyof PushPreferences>(kind: K, value: PushPreferences[K]) => {
    const next = { ...preferences, [kind]: value };
    setState((current) => (current ? { ...current, preferences: next } : current));
    void setRubatoPushPreferences(rubatoPushDeps(), connections, next)
      .then((saved) => saved && setState(saved))
      // The card opens or closes at once.
      .then(() => (kind === "liveActivity" ? syncLiveActivities(liveActivityDeps(), connections) : undefined))
      .catch(() => {});
  };

  const changePermission = (on: boolean) => {
    if (on && permission === "ask") {
      void Notifications.requestPermissionsAsync().then(refresh);
      return;
    }
    // iOS only turns alerts off, or back on after a refusal, in its own Settings.
    void Linking.openSettings();
  };

  const changeShowNames = (on: boolean) => {
    setStatus((current) => ({ ...current, preview: on ? "full" : "generic" }));
    void Promise.all(connections.map((connection) => macRequest(connection, "settings", { preview: on ? "full" : "generic" }).catch(() => null)));
  };

  const changeMuteOnDesktopFocus = (on: boolean) => {
    setStatus((current) => ({ ...current, suppressMobileWhenDesktopFocused: on }));
    void Promise.all(connections.map((connection) => macRequest(connection, "settings", { suppressMobileWhenDesktopFocused: on }).catch(() => null)));
  };

  const changeTelegram = (on: boolean) => {
    setStatus((current) => ({ ...current, telegram: { enabled: on } }));
    void Promise.all(connections.map((connection) => macRequest(connection, "telegram", { enabled: on }).catch(() => null)));
  };

  const registered = state !== null;
  const chooseSound = (key: (typeof SOUND_ROWS)[number]["key"], label: string) => {
    if (Platform.OS === "ios" && Platform.isPad) {
      Alert.alert(label, undefined, [
        ...SOUND_CHOICES.map(choice => ({ text: choice.label, onPress: () => changePreference(key, choice.id) })),
        { text: "Cancel", style: "cancel" },
      ]);
      return;
    }
    ActionSheetIOS.showActionSheetWithOptions(
      { title: label, options: [...SOUND_CHOICES.map((choice) => choice.label), "Cancel"], cancelButtonIndex: SOUND_CHOICES.length },
      (index) => {
        const choice = SOUND_CHOICES[index];
        if (choice) changePreference(key, choice.id);
      },
    );
  };
  return (
    <SettingsScreen title="Notifications">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title="This device">
          <SettingsSwitchRow
            icon="bell.badge"
            label="Allow Notifications"
            subtitle={
              permission === "off"
                ? "Turned off in iOS Settings. Companion calls still ring."
                : "Messages and thread updates on the lock screen. Calls ring either way."
            }
            disabled={permission === "checking"}
            value={permission === "granted"}
            onValueChange={changePermission}
          />
        </SettingsSection>
        {Platform.OS === "ios" ? (
          <SettingsSection title="Notification Sounds">
            {SOUND_ROWS.map(({ key, label }) => (
              <SettingsRow
                key={key}
                icon="bell.badge"
                label={label}
                value={SOUND_CHOICES.find((choice) => choice.id === preferences[key])?.label ?? SOUND_CHOICES[0].label}
                disabled={!registered}
                onPress={() => chooseSound(key, label)}
              />
            ))}
          </SettingsSection>
        ) : null}
        <SettingsSection title="Notify Me About">
          <SettingsSwitchRow
            icon="text.bubble"
            label="Companion Messages"
            subtitle="What a companion sends you, with its name and words."
            disabled={!registered}
            value={preferences.companionMessages}
            onValueChange={(on) => changePreference("companionMessages", on)}
          />
          <SettingsSwitchRow
            icon={{ ios: "phone", android: "smartphone" }}
            label="Companion Calls"
            subtitle="A companion calling rings this device. Off: only the computer rings."
            disabled={!registered}
            value={preferences.companionCalls}
            onValueChange={(on) => changePreference("companionCalls", on)}
          />
          <SettingsSwitchRow
            icon="checkmark.circle"
            label="Threads"
            subtitle="Your threads finish or fail, or any thread needs your input or approval."
            disabled={!registered}
            value={preferences.threads}
            onValueChange={(on) => changePreference("threads", on)}
          />
          <SettingsSwitchRow
            icon="checkmark.circle"
            label="Companion-Created Threads"
            subtitle="A run started by a companion finished or failed."
            disabled={!registered}
            value={preferences.companionThreads}
            onValueChange={(on) => changePreference("companionThreads", on)}
          />
          {liveActivitySupported() ? (
            <SettingsSwitchRow
              icon="timer"
              label="Live Activity"
              subtitle="Running threads on the lock screen and in the Dynamic Island while the computer works."
              disabled={!registered}
              value={preferences.liveActivity}
              onValueChange={(on) => changePreference("liveActivity", on)}
            />
          ) : null}
          <SettingsSwitchRow
            icon={{ ios: "lock", android: "lock" }}
            label="Show Thread Names"
            subtitle="Off: the lock screen only says that a thread finished or needs you."
            disabled={status === null || !(preferences.threads || preferences.companionThreads)}
            value={status?.preview !== "generic"}
            onValueChange={changeShowNames}
          />
          <SettingsSwitchRow
            icon="desktopcomputer"
            label="Mute While Desktop Focused"
            subtitle="Skip phone alerts while the Rubato app on your computer is focused."
            disabled={status === null}
            value={status?.suppressMobileWhenDesktopFocused !== false}
            onValueChange={changeMuteOnDesktopFocus}
          />
        </SettingsSection>
        {status?.telegram ? (
          <SettingsSection title="Telegram">
            <SettingsSwitchRow
              icon={{ ios: "paperplane", android: "chat" }}
              label="Send Companion Messages to Telegram"
              subtitle="Off: companions write to you only here. Messages you send them on Telegram still arrive. During a call nothing goes to Telegram."
              value={status.telegram.enabled}
              onValueChange={changeTelegram}
            />
          </SettingsSection>
        ) : null}
        <SettingsSection title="Computers">
          {saved.length === 0 ? (
            <SettingsRow icon="desktopcomputer" label="No computer paired yet" />
          ) : (
            saved.map((connection) => (
              <SettingsRow
                key={connection.environmentId}
                icon="desktopcomputer"
                label={connection.environmentLabel}
                value={state?.grants[connection.environmentId] ? "Can notify" : "Connecting…"}
              />
            ))
          )}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
