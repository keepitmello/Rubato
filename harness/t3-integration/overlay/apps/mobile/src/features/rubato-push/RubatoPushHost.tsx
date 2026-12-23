import { useEffect, useMemo, useRef } from "react";
import { AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import * as Notifications from "expo-notifications";

import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { liveActivityDeps, liveActivitySupported, macConnections, rubatoPushDeps } from "./deps";
import { onLiveActivitySyncRequest, syncLiveActivities } from "./liveActivity";
import { librarySounds } from "./soundFolder";
import { syncNotificationSounds } from "./sounds";
import { syncRubatoPush, type MacConnection } from "./sync";
import { createPushSyncQueue, foregroundPushRefresh } from "./syncQueue";

// Mounted once in App.tsx. Keeps the relay and every paired Mac in line with this phone's push tokens
// (sync.ts) at start, on pairing, on a new token and on coming to the front. The iPhone also keeps the
// Macs' chimes (sounds.ts) and Live Activity cards (liveActivity.ts); Android has its FCM token and
// alerts only, on the app's own channel.

/** companion-ui's CallKit module (modules/rubato-call): the PushKit VoIP token and its changes. */
interface RubatoCallModule {
  getVoipToken(): string | null | Promise<string | null>;
  addListener(event: "voipToken", listener: (event: { token?: string | null }) => void): { remove(): void };
}
const rubatoCall = requireOptionalNativeModule<RubatoCallModule>("RubatoCall");
const ios = Platform.OS === "ios";
const pushes = ios || Platform.OS === "android";
/** The Android channel FCM alerts arrive on (harness/push-relay src/fcm.mjs ANDROID_CHANNEL). */
const ANDROID_CHANNEL = "rubato";

async function alertToken(): Promise<string | null> {
  if (!ios) {
    await Notifications.setNotificationChannelAsync(`${ANDROID_CHANNEL}-silent`, {
      name: "Rubato (silent)", importance: Notifications.AndroidImportance.LOW, sound: null, enableVibrate: false,
    });
    await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
      name: "Rubato",
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && permission.canAskAgain) await Notifications.requestPermissionsAsync();
  // iOS hands out the token even without alert permission; a ring needs no permission at all.
  const token = await Notifications.getDevicePushTokenAsync();
  return typeof token.data === "string" ? token.data : null;
}

async function voipToken(): Promise<string | null> {
  return (await rubatoCall?.getVoipToken()) ?? null;
}

export function RubatoPushHost(): null {
  const { savedConnectionsById } = useSavedRemoteConnections();
  const connections = useRef<ReadonlyArray<MacConnection>>([]);
  const tokens = useRef<{ apns: string | null; voip: string | null; fcm: string | null }>({ apns: null, voip: null, fcm: null });
  const resume = useMemo(() => foregroundPushRefresh(AppState.currentState ?? null), []);
  const sync = useMemo(() => createPushSyncQueue(async () => {
    try {
      await syncRubatoPush(rubatoPushDeps(), {
        apnsToken: tokens.current.apns,
        voipToken: tokens.current.voip,
        fcmToken: tokens.current.fcm,
        connections: connections.current,
      });
    } catch (error) {
      console.warn("rubato push: sync failed", error);
    }
    if (!ios) return;
    await syncNotificationSounds({ folder: librarySounds(), fetch: globalThis.fetch }, connections.current).catch(() => {});
  }, async () => {
    if (!ios) return;
    if (AppState.currentState !== "active") resume.missedCard();
    else if (liveActivitySupported()) {
      await syncLiveActivities(liveActivityDeps(), connections.current).catch((error: unknown) =>
        console.warn("rubato push: live activity sync failed", error),
      );
    }
  }), [resume]);

  useEffect(() => {
    connections.current = macConnections(Object.values(savedConnectionsById));
    if (pushes) void sync("full");
  }, [savedConnectionsById, sync]);

  useEffect(() => {
    if (!pushes) return;
    let live = true;
    void Promise.all([alertToken().catch(() => null), ios ? voipToken().catch(() => null) : null]).then(([alert, voip]) => {
      if (!live) return;
      tokens.current = ios ? { apns: alert, voip, fcm: null } : { apns: null, voip: null, fcm: alert };
      void sync("full");
    });
    const apnsChanged = Notifications.addPushTokenListener((token) => {
      const value = typeof token.data === "string" ? token.data : null;
      tokens.current = ios ? { ...tokens.current, apns: value } : { ...tokens.current, fcm: value };
      void sync("full");
    });
    const voipChanged = rubatoCall?.addListener("voipToken", (event) => {
      tokens.current = { ...tokens.current, voip: event.token ?? null };
      void sync("full");
    });
    const foreground = AppState.addEventListener("change", (next) => {
      const scope = resume.change(next);
      if (scope) void sync(scope);
    });
    const workStarted = onLiveActivitySyncRequest(() => { void sync("card"); });
    return () => {
      live = false;
      workStarted();
      apnsChanged.remove();
      voipChanged?.remove();
      foreground.remove();
    };
  }, [sync, resume]);

  return null;
}
