import { samePayload } from "../../lib/rubatoPollSnapshot";
// A companion as this phone knows it, and the copy of the list the phone keeps between launches.
// The list is the app's first tab and a room needs its thread id before it can show anything, so
// waiting for the Mac on every launch left the room on "loading" until the connection, the list
// and each companion's thread lookup had all answered. The kept copy opens both at once; the Mac's
// answer replaces it when it comes (companionsStore.ts). No native module here, so tests read it.
import type { EnvironmentId } from "@t3tools/contracts";
import type { CompanionModelSelection } from "@t3tools/shared/rubatoCompanionModelChoice";

import type { CallableCompanion } from "./callStore";
import { decodeOnboarding, type Onboarding } from "./onboardingModel";

/** The companion conversation's effort while a call is open (harness/companion/companion.mjs CALL_EFFORTS). */
export type CallEffort = "conversation" | "low" | "medium" | "high";
export const CALL_EFFORTS: readonly CallEffort[] = ["conversation", "low", "medium", "high"];

/** Dedicated voice-call model effort levels (harness/companion/companion.mjs VOICE_MODEL_EFFORTS). */
export type VoiceModelEffort = "low" | "medium" | "high";
export const VOICE_MODEL_EFFORTS: readonly VoiceModelEffort[] = ["low", "medium", "high"];

/** Normalized dedicated voice-call model setting (`settings.call.voiceModel`). */
export interface CallVoiceModel {
  readonly model: string;
  readonly effort: VoiceModelEffort;
}

/** One selectable voice-call model returned by the Mac companion service. */
export interface CallVoiceModelOption {
  readonly model: string;
  readonly name: string;
  readonly provider: string;
  readonly group?: string;
}

export interface CompanionEntry {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  /** The name this phone shows (companionNames.ts: a rename, or 루/세뇨; "새 컴패니언" while nameless). */
  readonly title: string;
  /** The name the Mac knows it by, or null while it has none (a new companion before onboarding names it). */
  readonly macTitle: string | null;
  readonly sessionId: string | null;
  /** The T3 thread that is its room; null until the Mac's app picked its conversation up. */
  readonly threadId: string | null;
  /** Its picture as a data URL, or null. */
  readonly art: string | null;
  /** The Mac's picture version (its file time); a new one means the picture changed on some device. */
  readonly avatarVersion: number | null;
  /** Explicitly picked in the app, rather than the Mac's default art. */
  readonly pictureSet?: boolean;
  /** What it calls the person, and since when they are together. */
  readonly callsUser: string | null;
  readonly since: string | null;
  /** Its first conversation while it learns who it is; null once that settled. */
  readonly onboarding: Onboarding | null;
  readonly callable: CallableCompanion | null;
  /** Whether it takes voice calls, and how much it thinks on one. */
  readonly calls: boolean;
  readonly callEffort: CallEffort;
  /** Optional dedicated voice-call model; null keeps live calls on the main companion session. */
  readonly callVoiceModel: CallVoiceModel | null;
  /** Selectable models for the voice-call model picker, refreshed live from the Mac. */
  readonly callVoiceModels?: readonly CallVoiceModelOption[];
  /** The active model selection persisted on the companion's session, when set. */
  readonly activeModelSelection?: CompanionModelSelection | null;
  /** Made from the app's list rather than hand-registered as a private companion. */
  readonly madeInApp?: boolean;
  /** Whether Rubato automatically wakes this companion to propose upstream default prompt updates (default true). */
  readonly autoProposePromptUpdates?: boolean;
}

export const COMPANIONS_CACHE_KEY = "rubato.companions.v1";

/**
 * The list as kept. Whether a call can go through now is left out: it changes with the Mac's
 * state and only a fresh answer may say yes.
 */
export function encodeCompanions(companions: readonly CompanionEntry[]): string {
  return JSON.stringify(companions.map(({ callable: _callable, callVoiceModels: _callVoiceModels, ...entry }) => entry));
}

/** Faces can be megabytes of base64. Compare their strings directly without copying them
 * into two JSON buffers every time the Mac reports an unchanged roster. */
export function sameCompanionsSnapshot(a: readonly CompanionEntry[], b: readonly CompanionEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => samePayload(entry, b[index]));
}

export function shareCompanions(previous: readonly CompanionEntry[], next: readonly CompanionEntry[]) {
  const byKey = new Map(previous.map(item => [`${item.environmentId}:${item.id}`, item]));
  return next.map(item => {
    const old = byKey.get(`${item.environmentId}:${item.id}`);
    return old && samePayload(old, item) ? old : item;
  });
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const textOrNull = (value: unknown): string | null => (text(value) ? value : null);

/** Decodes a normalized `{ model, effort }` voice-call model, or null when absent or invalid. */
export function decodeCallVoiceModel(value: unknown): CallVoiceModel | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const model = typeof record.model === "string" ? record.model.trim() : "";
  if (!model || !model.includes("/") || model.startsWith("rubato-companion-acp")) return null;
  const rawEffort = record.effort;
  if (rawEffort !== undefined && !VOICE_MODEL_EFFORTS.includes(rawEffort as VoiceModelEffort)) return null;
  return { model, effort: (rawEffort as VoiceModelEffort | undefined) ?? "medium" };
}

/** The kept list, without any entry that does not read as one; empty for anything else. */
export function decodeCompanions(stored: string | null): CompanionEntry[] {
  if (stored === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: Record<string, unknown> | null): CompanionEntry[] => {
    if (item === null || typeof item !== "object" || !text(item.environmentId) || !text(item.id)) return [];
    // A list kept before nameless companions existed always had a name; null is kept as null.
    const macTitle = item.macTitle === null ? null : (textOrNull(item.macTitle) ?? item.id);
    return [{
      environmentId: item.environmentId as EnvironmentId,
      id: item.id,
      title: textOrNull(item.title) ?? macTitle ?? item.id,
      macTitle,
      sessionId: textOrNull(item.sessionId),
      threadId: textOrNull(item.threadId),
      art: textOrNull(item.art),
      avatarVersion: typeof item.avatarVersion === "number" && Number.isFinite(item.avatarVersion) ? item.avatarVersion : null,
      pictureSet: item.pictureSet === true,
      callsUser: textOrNull(item.callsUser),
      since: textOrNull(item.since),
      onboarding: decodeOnboarding(item.onboarding),
      callable: null,
      calls: item.calls === true,
      callEffort: CALL_EFFORTS.includes(item.callEffort as CallEffort) ? (item.callEffort as CallEffort) : "medium",
      callVoiceModel: decodeCallVoiceModel(item.callVoiceModel),
      ...(item.madeInApp === true ? { madeInApp: true } : {}),
      ...(typeof item.autoProposePromptUpdates === "boolean" ? { autoProposePromptUpdates: item.autoProposePromptUpdates } : {}),
    }];
  });
}

/**
 * The room's thread when the Mac did not say which one it is now (it was slow or unreachable): the
 * one this phone last knew for the same conversation, so the room, its preview and the Threads
 * tab's filter keep working. A new conversation (another session) has no known thread yet.
 */
export function knownThreadId(
  companions: readonly CompanionEntry[],
  environmentId: string,
  companionId: string,
  sessionId: string | null,
): string | null {
  const known = companions.find((item) => item.environmentId === environmentId && item.id === companionId);
  return known && known.sessionId === sessionId ? known.threadId : null;
}
