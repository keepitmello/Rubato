// Rubato: asks about a newer Android build from the paired desktop when the app opens, comes back, or
// its desktops load, at most every half hour (androidUpdate.ts). Nothing on the iPhone (TestFlight).
import * as Application from "expo-application";
import { useGT } from "gt-react-native";
import { useEffect } from "react";
import { Alert, AppState, Platform } from "react-native";

import { useEnvironments } from "../../state/environments";
import { findAndroidOffer, installAndroidOffer, type AndroidOffer } from "./androidUpdate";

const CHECK_EVERY_MS = 30 * 60_000;
// One app process asks once per half hour, and once per build the person put off.
let checkedAt = 0;
let busy = false;
const declined = new Set<number>();

export function RubatoAndroidUpdateHost() {
  const gt = useGT();
  // The paired desktops load after launch; asking before they are there would wait half an hour.
  const paired = useEnvironments().environments.map((environment) => environment.environmentId);
  const pairedKey = paired.join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the paired desktops when they load and when the app comes back (AppState)
  useEffect(() => {
    if (Platform.OS !== "android" || pairedKey === "") return;
    const environments = pairedKey.split("\n") as typeof paired;
    const install = async (offer: AndroidOffer) => {
      try {
        // Back from the install setting, the app asks again at once.
        if ((await installAndroidOffer(offer)) === "needs-permission") checkedAt = 0;
      } catch (cause) {
        Alert.alert(gt("The update could not be installed"), cause instanceof Error ? cause.message : String(cause));
      }
    };
    const check = async () => {
      if (busy || Date.now() - checkedAt < CHECK_EVERY_MS) return;
      busy = true;
      checkedAt = Date.now();
      try {
        const offer = await findAndroidOffer(Application.nativeBuildVersion, undefined, environments);
        if (!offer || declined.has(offer.build.versionCode)) return;
        Alert.alert(
          gt("A new version of Rubato"),
          gt("Your desktop has a newer build of this app. It downloads, then Android asks you to install it."),
          [
            { text: gt("Later"), style: "cancel", onPress: () => declined.add(offer.build.versionCode) },
            { text: gt("Update"), onPress: () => void install(offer) },
          ],
        );
      } finally {
        busy = false;
      }
    };
    void check();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => subscription.remove();
  }, [pairedKey]);
  return null;
}
