import * as Notifications from "expo-notifications";
import { useLocale } from "gt-react-native";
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

type SoundRowKey = "companionMessageSound" | "threadSound";

function soundChoices(ko: boolean): ReadonlyArray<{ readonly id: PushSoundChoice; readonly label: string }> {
  return [
    { id: "mac", label: ko ? "데스크톱 설정 따르기" : "Follow desktop settings" },
    { id: "default", label: ko ? "시스템 기본음" : "System default" },
    { id: "builtin:completion", label: ko ? "완료 알림음" : "Completion chime" },
    { id: "builtin:input", label: ko ? "입력 요청 알림음" : "Input chime" },
  ];
}

function soundRows(ko: boolean): ReadonlyArray<{ readonly key: SoundRowKey; readonly label: string }> {
  return [
    { key: "companionMessageSound", label: ko ? "컴패니언 메시지 소리" : "Companion message sound" },
    { key: "threadSound", label: ko ? "스레드 소리" : "Thread sound" },
  ];
}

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
  const ko = useLocale().startsWith("ko");
  const l = (korean: string, english: string) => (ko ? korean : english);
  const choices = soundChoices(ko);
  const rows = soundRows(ko);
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
  const cancelLabel = l("취소하기", "Cancel");
  const chooseSound = (key: SoundRowKey, label: string) => {
    if (Platform.OS === "ios" && Platform.isPad) {
      Alert.alert(label, undefined, [
        ...choices.map((choice) => ({ text: choice.label, onPress: () => changePreference(key, choice.id) })),
        { text: cancelLabel, style: "cancel" },
      ]);
      return;
    }
    ActionSheetIOS.showActionSheetWithOptions(
      { title: label, options: [...choices.map((choice) => choice.label), cancelLabel], cancelButtonIndex: choices.length },
      (index) => {
        const choice = choices[index];
        if (choice) changePreference(key, choice.id);
      },
    );
  };
  return (
    <SettingsScreen title={l("알림", "Notifications")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={l("이 기기", "This device")}>
          <SettingsSwitchRow
            icon="bell.badge"
            label={l("알림 허용", "Allow notifications")}
            subtitle={
              permission === "off"
                ? l("iOS 설정에서 알림이 꺼져 있습니다. 컴패니언 전화는 계속 울립니다.", "Turned off in iOS Settings. Companion calls still ring.")
                : l("잠금 화면에 메시지와 스레드 알림을 표시합니다. 전화는 설정과 관계없이 울립니다.", "Show messages and thread alerts on the lock screen. Calls always ring.")
            }
            disabled={permission === "checking"}
            value={permission === "granted"}
            onValueChange={changePermission}
          />
        </SettingsSection>
        {Platform.OS === "ios" ? (
          <SettingsSection title={l("알림 소리", "Notification sounds")}>
            {rows.map(({ key, label }) => (
              <SettingsRow
                key={key}
                icon="bell.badge"
                label={label}
                value={choices.find((choice) => choice.id === preferences[key])?.label ?? choices[0]!.label}
                disabled={!registered}
                onPress={() => chooseSound(key, label)}
              />
            ))}
          </SettingsSection>
        ) : null}
        <SettingsSection title={l("알림 받을 항목", "Notify me about")}>
          <SettingsSwitchRow
            icon="text.bubble"
            label={l("컴패니언 메시지", "Companion messages")}
            subtitle={l("컴패니언 이름과 메시지 내용을 표시합니다.", "Shows companion name and message.")}
            disabled={!registered}
            value={preferences.companionMessages}
            onValueChange={(on) => changePreference("companionMessages", on)}
          />
          <SettingsSwitchRow
            icon={{ ios: "phone", android: "smartphone" }}
            label={l("컴패니언 전화", "Companion calls")}
            subtitle={l("컴패니언이 전화를 걸면 이 기기에서도 울립니다.", "Ring this device for incoming calls.")}
            disabled={!registered}
            value={preferences.companionCalls}
            onValueChange={(on) => changePreference("companionCalls", on)}
          />
          <SettingsSwitchRow
            icon="checkmark.circle"
            label={l("스레드", "Threads")}
            subtitle={l("스레드가 끝나거나 실패할 때, 또는 입력이나 승인이 필요할 때 알립니다.", "When a thread finishes, fails, or needs input or approval.")}
            disabled={!registered}
            value={preferences.threads}
            onValueChange={(on) => changePreference("threads", on)}
          />
          <SettingsSwitchRow
            icon="checkmark.circle"
            label={l("컴패니언이 시작한 스레드", "Companion-created threads")}
            subtitle={l("컴패니언이 시작한 작업이 끝나거나 실패할 때 알립니다.", "When a companion-started run finishes or fails.")}
            disabled={!registered}
            value={preferences.companionThreads}
            onValueChange={(on) => changePreference("companionThreads", on)}
          />
          {liveActivitySupported() ? (
            <SettingsSwitchRow
              icon="timer"
              label={l("실시간 현황", "Live Activity")}
              subtitle={l("작업 중인 스레드를 잠금 화면과 Dynamic Island에 표시합니다.", "Show running threads on the lock screen and Dynamic Island.")}
              disabled={!registered}
              value={preferences.liveActivity}
              onValueChange={(on) => changePreference("liveActivity", on)}
            />
          ) : null}
          <SettingsSwitchRow
            icon={{ ios: "lock", android: "lock" }}
            label={l("스레드 이름 표시", "Show thread names")}
            subtitle={l("끄면 잠금 화면에 스레드 이름 없이 상태만 표시합니다.", "Hide thread names on the lock screen when turned off.")}
            disabled={status === null || !(preferences.threads || preferences.companionThreads)}
            value={status?.preview !== "generic"}
            onValueChange={changeShowNames}
          />
          <SettingsSwitchRow
            icon="desktopcomputer"
            label={l("데스크톱 사용 중 휴대폰 알림 끄기", "Mute while desktop is focused")}
            subtitle={l("컴퓨터에서 Rubato를 사용하는 동안 휴대폰 알림을 보내지 않습니다.", "Skip phone alerts while Rubato is focused on your computer.")}
            disabled={status === null}
            value={status?.suppressMobileWhenDesktopFocused !== false}
            onValueChange={changeMuteOnDesktopFocus}
          />
        </SettingsSection>
        {status?.telegram ? (
          <SettingsSection title="Telegram">
            <SettingsSwitchRow
              icon={{ ios: "paperplane", android: "chat" }}
              label={l("컴패니언 메시지를 Telegram으로 보내기", "Send companion messages to Telegram")}
              subtitle={l("컴패니언 메시지를 Telegram에도 함께 보냅니다. 통화 중에는 보내지 않습니다.", "Mirror companion messages to Telegram. Paused during calls.")}
              value={status.telegram.enabled}
              onValueChange={changeTelegram}
            />
          </SettingsSection>
        ) : null}
        <SettingsSection title={l("연결된 컴퓨터", "Computers")}>
          {saved.length === 0 ? (
            <SettingsRow icon="desktopcomputer" label={l("아직 페어링한 컴퓨터가 없습니다", "No computer paired yet")} />
          ) : (
            saved.map((connection) => (
              <SettingsRow
                key={connection.environmentId}
                icon="desktopcomputer"
                label={connection.environmentLabel}
                value={state?.grants[connection.environmentId] ? l("알림 가능", "Can notify") : l("연결 중…", "Connecting…")}
              />
            ))
          )}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
