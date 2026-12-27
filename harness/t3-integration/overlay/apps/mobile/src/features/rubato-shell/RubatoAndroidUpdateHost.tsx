// Rubato: automatically checks for a newer Android APK (GitHub Releases and any paired desktop),
// downloads it into the cache in the background, and guides the person through installing it.
// Nothing on the iPhone (TestFlight).
import * as Application from "expo-application";
import { useLocale } from "gt-react-native";
import { useEffect } from "react";
import { Alert, AppState, Platform } from "react-native";

import { useEnvironments } from "../../state/environments";
import {
  canInstallAndroidUpdate,
  downloadAndroidOffer,
  findAndroidOffer,
  hasAndroidInstaller,
  launchAndroidInstaller,
  openAndroidInstallSetting,
  type DownloadedAndroidUpdate,
} from "./androidUpdate";

const CHECK_EVERY_MS = 30 * 60_000;
// One app process asks once per half hour, and once per build the person put off.
let checkedAt = 0;
let busy = false;
let promptOpen = false;
let seenPairedDesktops = false;
let pendingPermissionInstall: DownloadedAndroidUpdate | null = null;
const declined = new Set<number>();

export function RubatoAndroidUpdateHost() {
  const ko = useLocale().startsWith("ko");
  const l = (korean: string, english: string) => (ko ? korean : english);
  // Paired desktops may finish loading after launch; checking once they appear catches newer local builds too.
  const catalog = useEnvironments();
  const { isReady } = catalog;
  const paired = catalog.environments.map((environment) => environment.environmentId);
  const pairedKey = paired.join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks on launch, desktop load, and AppState foreground transitions
  useEffect(() => {
    // The empty catalog before restore is not an unpaired phone. Starting that check
    // can download an older release and suppress the check for the paired build.
    if (Platform.OS !== "android" || !hasAndroidInstaller() || !isReady) return;
    const environments = pairedKey === "" ? [] : (pairedKey.split("\n") as typeof paired);
    const desktopsJustLoaded = pairedKey !== "" && !seenPairedDesktops;
    if (pairedKey !== "") seenPairedDesktops = true;

    const runInstaller = (ready: DownloadedAndroidUpdate) => {
      try {
        const result = launchAndroidInstaller(ready.fileUri);
        if (result === "needs-permission") {
          pendingPermissionInstall = ready;
        }
      } catch (cause) {
        console.warn("[RubatoAndroidUpdateHost] launchAndroidInstaller failed:", cause);
        Alert.alert(
          l("업데이트를 설치할 수 없습니다", "Could not install the update"),
          l("다시 시도하거나 기기 설정을 확인하세요.", "Try again or check your device settings."),
        );
      }
    };

    const promptInstall = (ready: DownloadedAndroidUpdate) => {
      const { versionCode } = ready.offer.build;
      if (promptOpen || declined.has(versionCode)) return;
      promptOpen = true;
      const dismiss = () => {
        promptOpen = false;
        declined.add(versionCode);
      };
      if (canInstallAndroidUpdate()) {
        Alert.alert(
          l("Rubato 업데이트 준비 완료", "Rubato update ready"),
          l("새 버전의 Rubato를 다운로드했습니다. 지금 설치할 수 있습니다.", "A new version of Rubato has been downloaded and is ready to install."),
          [
            { text: l("나중에", "Later"), style: "cancel", onPress: dismiss },
            {
              text: l("설치하기", "Install"),
              onPress: () => {
                promptOpen = false;
                runInstaller(ready);
              },
            },
          ],
          { cancelable: true, onDismiss: () => { promptOpen = false; } },
        );
        return;
      }
      Alert.alert(
        l("Rubato 업데이트 설치 권한 허용", "Allow Rubato to install updates"),
        l("새 버전의 Rubato를 다운로드했습니다. Rubato에 대해 '알 수 없는 앱 설치'를 켠 뒤 돌아와 설치하세요.", "A new version of Rubato has been downloaded. Turn on \"Install unknown apps\" for Rubato, then return here to install it."),
        [
          { text: l("나중에", "Later"), style: "cancel", onPress: dismiss },
          {
            text: l("설정 열기", "Open settings"),
            onPress: () => {
              promptOpen = false;
              pendingPermissionInstall = ready;
              openAndroidInstallSetting();
            },
          },
        ],
        { cancelable: true, onDismiss: () => { promptOpen = false; } },
      );
    };

    const check = async (force = false) => {
      if (busy || (!force && Date.now() - checkedAt < CHECK_EVERY_MS)) return;
      busy = true;
      checkedAt = Date.now();
      try {
        const offer = await findAndroidOffer(Application.nativeBuildVersion, { environments });
        if (offer) {
          if (!declined.has(offer.build.versionCode)) {
            const ready = await downloadAndroidOffer(offer);
            promptInstall(ready);
          }
        }
      } catch {
        // Background check/download failure stays quiet and retries on the next check window.
      }
      busy = false;
    };

    void check(desktopsJustLoaded);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      if (pendingPermissionInstall) {
        const pending = pendingPermissionInstall;
        pendingPermissionInstall = null;
        if (canInstallAndroidUpdate()) {
          runInstaller(pending);
          return;
        }
      }
      void check();
    });
    return () => subscription.remove();
  }, [isReady, pairedKey]);
  return null;
}
