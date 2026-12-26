// New Rubato strings have no hash in T3's shipped English catalog. Read the same
// dictionary directly, using the app locale (not the device language).
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { useLocale } from "gt-react-native";

const labels = [
  "Watch Later", "Remove from Watch Later", "Later", "Projects shown", "Show all projects", "Working",
  "Settle", "Unsettle", "Select", "Pin", "Unpin", "Rename", "Archive",
] as const;

export type WatchLaterKey = (typeof labels)[number] | "Unsave";

export function watchLaterCopy(locale: string) {
  const ko = locale.startsWith("ko");
  return (key: WatchLaterKey) => {
    if (!ko) return key;
    if (key === "Unsave") return "꺼내기";
    return dictionary.exact[key];
  };
}

export function useWatchLaterCopy() {
  return watchLaterCopy(useLocale());
}
