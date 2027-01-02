// What this phone calls each companion: the Mac's name, a localized default, or the person's own name for
// it from Settings › Companions (user 3efe742c). Only the phone changes; the Mac and the desktop
// keep their names. The renames live in the native module's app-group store
// (modules/rubato-call ios/CompanionIdentity.swift), where the system call screen and the
// notification service extension read them too.
import { useSyncExternalStore } from "react";

import { RubatoCall } from "../../../modules/rubato-call";
import { copy, copyFor } from "./copy";

/** The phone default for callers outside the app's locale provider. */
export const DEFAULT_COMPANION_NAMES: Readonly<Record<string, string>> = { segno: copy.segno };

let renames: Readonly<Record<string, string>> = readRenames();
const listeners = new Set<() => void>();

function readRenames(): Readonly<Record<string, string>> {
  try {
    return RubatoCall?.getCompanionRenames() ?? {};
  } catch {
    return {};
  }
}

/** Only localize the built-in name. A phone rename wins even if it spells the default. */
export function companionDisplayName(companionId: string, macTitle?: string | null, locale?: string): string {
  const renamed = renames[companionId];
  if (renamed) return renamed;
  const words = locale ? copyFor(locale) : copy;
  const name = macTitle?.trim();
  if (companionId === "segno" && (!name || name.toLowerCase() === "segno" || name === copyFor("ko").segno)) {
    return words.segno;
  }
  return name || (macTitle === null ? words.newCompanion : companionId);
}

/** The name the person gave, or null while the default stands. */
export function companionRename(companionId: string): string | null {
  return renames[companionId] ?? null;
}

/** A blank name goes back to the default. */
export function renameCompanion(companionId: string, name: string) {
  const trimmed = name.trim();
  const next = { ...renames };
  if (trimmed) next[companionId] = trimmed;
  else delete next[companionId];
  renames = next;
  RubatoCall?.setCompanionRename(companionId, trimmed || null);
  for (const listener of listeners) listener();
}

export function subscribeCompanionNames(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders when a name changes. */
export function useCompanionNames() {
  return useSyncExternalStore(subscribeCompanionNames, () => renames);
}

/** A data URL's bytes as base64, for the native store; null for anything else. */
export function dataUrlBase64(url: string | null): string | null {
  const match = url?.match(/^data:[^;,]+;base64,(.+)$/);
  return match?.[1] ?? null;
}
