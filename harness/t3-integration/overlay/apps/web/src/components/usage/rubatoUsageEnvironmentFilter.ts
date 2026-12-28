import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "../../hooks/useLocalStorage";

export const RUBATO_USAGE_ENVIRONMENTS_KEY = "rubato.usage.selectedEnvironments";

const SavedUsageEnvironmentsSchema = Schema.Array(EnvironmentId);

export function readSavedUsageEnvironmentIds(): ReadonlySet<EnvironmentId> | null {
  try {
    const saved = getLocalStorageItem(RUBATO_USAGE_ENVIRONMENTS_KEY, SavedUsageEnvironmentsSchema);
    return saved === null ? null : new Set(saved);
  } catch (error) {
    console.error("Could not read saved Usage environment filter.", error);
    return null;
  }
}

export function saveUsageEnvironmentIds(ids: ReadonlySet<EnvironmentId> | null): void {
  try {
    if (ids === null) {
      removeLocalStorageItem(RUBATO_USAGE_ENVIRONMENTS_KEY);
      return;
    }
    setLocalStorageItem(RUBATO_USAGE_ENVIRONMENTS_KEY, [...ids], SavedUsageEnvironmentsSchema);
  } catch (error) {
    console.error("Could not save Usage environment filter.", error);
  }
}
