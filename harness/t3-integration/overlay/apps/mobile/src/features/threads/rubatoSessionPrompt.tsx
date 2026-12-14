// A new conversation's system prompt on the phone (mobile/session-prompt-edits.mjs): a section at the
// top of a new task's thread settings sheet names the prompt the conversation opens with, and its
// choice page lists Rubato's own prompt and the files registered on the Mac. Registering a file is
// the Mac's: the phone cannot browse the Mac's disk. Every new task starts on Rubato's own prompt.
// The Mac's /rubato/session-prompts route (RubatoSessionPrompt.ts) lists the files and, just before
// the first message is queued, takes the choice for the thread the message will open.
import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Menu } from "../../components/ui/Menu";
import * as Haptics from "expo-haptics";
import { createContext, use, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Platform, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ROW_MIN_HEIGHT } from "../../components/ui/listMetrics";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { environmentServerConfigsAtom } from "../../state/server";
import { appAtomRegistry } from "../../state/atom-registry";
import { postRubato } from "../companions/rubatoHttp";

const ROUTE = "/rubato/session-prompts";
const DEFAULT_ID = "default";
export const RUBATO_SESSION_PROMPT_TITLE = "시스템 프롬프트";

export interface SessionPromptEntry {
  readonly id: string;
  readonly label: string;
  readonly source: string;
  readonly missing?: true;
}
type Choice = { readonly id: string; readonly label: string };

// One choice per new-task draft and the registered prompts per Mac, outside React so the send path reads them.
const choices = new Map<string, Choice>();
const libraries = new Map<string, ReadonlyArray<SessionPromptEntry>>();
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const EMPTY: ReadonlyArray<SessionPromptEntry> = [];

export function rubatoSessionPromptChoice(draftKey: string | null): Choice | null {
  return draftKey === null ? null : (choices.get(draftKey) ?? null);
}
function choose(draftKey: string, choice: Choice | null) {
  if (choice) choices.set(draftKey, choice);
  else choices.delete(draftKey);
  notify();
}

async function loadLibrary(environmentId: EnvironmentId) {
  const { prompts } = await postRubato<{ prompts: ReadonlyArray<SessionPromptEntry> }>(environmentId, ROUTE, "list", {});
  libraries.set(environmentId, prompts.filter((entry) => !entry.missing));
  notify();
}

/** Only a Rubato model can replace a conversation's whole system prompt. */
function opensOnPrompt(environmentId: EnvironmentId | null, instanceId: string | null | undefined) {
  if (!environmentId || !instanceId) return false;
  const providers = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.providers ?? [];
  return providers.some((provider) => provider.instanceId === instanceId && provider.driver === "rubato-pi");
}

/** The new task whose thread settings sheet is open; an existing thread's sheet has none. */
const DraftContext = createContext<string | null>(null);
export function RubatoSessionPromptDraft(props: { readonly draftKey: string | null; readonly children: ReactNode }) {
  return <DraftContext value={props.draftKey}>{props.children}</DraftContext>;
}

/** The sheet's section: the prompt the new conversation opens with. Nothing for an existing thread. */
export function RubatoSessionPromptSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly instanceId: string | null | undefined;
}) {
  const draftKey = use(DraftContext);
  useAtomValue(environmentServerConfigsAtom);
  const available = draftKey !== null && opensOnPrompt(props.environmentId, props.instanceId);
  const choice = useSyncExternalStore(subscribe, () => rubatoSessionPromptChoice(draftKey));
  const rows = useRubatoSessionPromptRows(available, props.environmentId, () => {});
  useEffect(() => {
    if (available && props.environmentId) void loadLibrary(props.environmentId).catch(() => {});
  }, [available, props.environmentId]);
  if (!available || !rows) return null;
  return (
    <View className="mb-3">
      <Text className="mb-1.5 pl-1.5 text-xs font-t3-semibold text-foreground-muted">{RUBATO_SESSION_PROMPT_TITLE}</Text>
      <View
        className="overflow-hidden bg-grouped-card"
        style={{ borderRadius: Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios }}
      >
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${RUBATO_SESSION_PROMPT_TITLE}: ${choice?.label ?? "Rubato 기본"}`}
          actions={rows.map((item) => ({
            id: item.id,
            title: item.label,
            ...(item.description ? { subtitle: item.description } : {}),
            state: item.selected ? "on" : "off",
            attributes: { disabled: !!item.disabled },
          }))}
          onPressAction={({ nativeEvent }) => {
            const row = rows.find((item) => item.id === nativeEvent.event);
            if (row && !row.disabled) row.onPress();
          }}
        >
          <View
            className="flex-row items-center gap-2 bg-grouped-card px-4 py-2"
            style={{ minHeight: ROW_MIN_HEIGHT.item }}
          >
            <Text className="text-sm font-t3-medium text-foreground">새 대화</Text>
            <View className="flex-1" />
            <Text className={choice ? "text-sm text-primary" : "text-sm text-foreground-muted"} numberOfLines={1}>
              {choice?.label ?? "Rubato 기본"}
            </Text>
            <SymbolView
              name={{ ios: "chevron.up.chevron.down", android: "keyboard_arrow_down" }}
              size={12}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </View>
        </Menu>
      </View>
    </View>
  );
}

/** The choice page's rows, or null when the page is about something else. */
export function useRubatoSessionPromptRows(active: boolean, environmentId: EnvironmentId | null, onSelected: () => void) {
  const draftKey = use(DraftContext);
  const choice = useSyncExternalStore(subscribe, () => rubatoSessionPromptChoice(draftKey));
  const library = useSyncExternalStore(subscribe, () => (environmentId ? (libraries.get(environmentId) ?? EMPTY) : EMPTY));
  if (!active || draftKey === null) return null;
  const pick = (next: Choice | null) => {
    void Haptics.selectionAsync();
    choose(draftKey, next);
    onSelected();
  };
  return [
    {
      id: DEFAULT_ID,
      label: "Rubato 기본",
      description: "레아 · 역할별 프롬프트",
      disabled: false,
      selected: choice === null,
      onPress: () => pick(null),
    },
    ...library.map((entry) => ({
      id: entry.id,
      label: entry.label,
      description: entry.source.replace(/^\/Users\/[^/]+/, "~"),
      disabled: false,
      selected: choice?.id === entry.id,
      onPress: () => pick({ id: entry.id, label: entry.label }),
    })),
  ];
}

/**
 * Just before a new task's first message is queued: the Mac takes the chosen prompt for the thread
 * that message opens. Answers false, after telling the person, when the Mac refused it; the message
 * then stays in the draft.
 */
export async function prepareRubatoSessionPromptOnPhone(input: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string | null;
  readonly threadId: string;
  readonly instanceId: string;
}): Promise<boolean> {
  const choice = rubatoSessionPromptChoice(input.draftKey);
  if (!choice || !opensOnPrompt(input.environmentId, input.instanceId)) return true;
  try {
    await postRubato(input.environmentId, ROUTE, "prepare", {
      instanceId: input.instanceId,
      threadId: input.threadId,
      id: choice.id,
    }, { waitForConnectionMs: 5_000 });
  } catch (cause) {
    Dialog.alert(
      "시스템 프롬프트를 맡기지 못했어",
      `${choice.label}: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    return false;
  }
  if (input.draftKey !== null) choose(input.draftKey, null);
  return true;
}
