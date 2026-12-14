// Rubato: automatically checks for a newer Android APK (GitHub Releases and any paired desktop),
// downloads it into the cache in the background, and guides the person through installing it.
// Nothing on the iPhone (TestFlight).
import * as Application from "expo-application";
import { useGT } from "gt-react-native";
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
  const gt = useGT();
  // Paired desktops may finish loading after launch; checking once they appear catches newer local builds too.
  const paired = useEnvironments().environments.map((environment) => environment.environmentId);
  const pairedKey = paired.join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks on launch, desktop load, and AppState foreground transitions
  useEffect(() => {
    if (Platform.OS !== "android" || !hasAndroidInstaller()) return;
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
        Alert.alert(gt`The update could not be installed`, cause instanceof Error ? cause.message : String(cause));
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
          gt`Rubato update ready`,
          gt`A new version of Rubato has been downloaded and is ready to install.`,
          [
            { text: gt`Later`, style: "cancel", onPress: dismiss },
            {
              text: gt`Install`,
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
        gt`Allow Rubato to install updates`,
        gt`A new version of Rubato has been downloaded. Turn on "Install unknown apps" for Rubato, then return here to install it.`,
        [
          { text: gt`Later`, style: "cancel", onPress: dismiss },
          {
            text: gt`Open settings`,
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
  }, [pairedKey]);
  return null;
}
