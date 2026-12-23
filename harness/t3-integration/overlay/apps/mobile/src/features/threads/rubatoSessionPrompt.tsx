// A new conversation's system prompt on the phone (mobile/session-prompt-edits.mjs): a compact menu
// trigger on the Options header row of a new task's thread settings sheet names the prompt the
// conversation opens with, listing Rubato's own prompt and the files registered on the Mac. Registering a file is
// the Mac's: the phone cannot browse the Mac's disk. Every new task starts on Rubato's own prompt.
// The Mac's /rubato/session-prompts route (RubatoSessionPrompt.ts) lists the files and, just before
// the first message is queued, takes the choice for the thread the message will open.
import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { formatReadToolLabel } from "@t3tools/shared/toolActivityCopy";
import { Menu } from "../../components/ui/Menu";
import * as Haptics from "expo-haptics";
import { useLocale } from "gt-react-native";
import { createContext, use, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { m } from "../../i18n/messages";
import { environmentServerConfigsAtom } from "../../state/server";
import { appAtomRegistry } from "../../state/atom-registry";
import { postRubato } from "../companions/rubatoHttp";

const ROUTE = "/rubato/session-prompts";
const DEFAULT_ID = "default";
export const RUBATO_SESSION_PROMPT_TITLE = "System prompt";
const isActiveKorean = () => /[\uac00-\ud7a3]/u.test(formatReadToolLabel("x", 0, m));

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

/** Compact menu trigger for a new conversation's system prompt. Nothing for an existing thread. */
export function RubatoSessionPromptSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly instanceId: string | null | undefined;
  readonly standalone?: boolean;
}) {
  const ko = useLocale().startsWith("ko");
  const title = ko ? "시스템 프롬프트" : "System prompt";
  const defaultLabel = ko ? "Rubato 기본" : "Rubato default";
  const draftKey = use(DraftContext);
  useAtomValue(environmentServerConfigsAtom);
  const available = draftKey !== null && opensOnPrompt(props.environmentId, props.instanceId);
  const choice = useSyncExternalStore(subscribe, () => rubatoSessionPromptChoice(draftKey));
  const rows = useRubatoSessionPromptRows(available, props.environmentId, () => {});
  useEffect(() => {
    if (available && props.environmentId) void loadLibrary(props.environmentId).catch(() => {});
  }, [available, props.environmentId]);
  if (!available || !rows) return null;
  const label = choice
    ? ko
      ? `프롬프트 · ${choice.label}`
      : `Prompt · ${choice.label}`
    : ko
      ? "프롬프트 · 기본"
      : "Prompt · Default";
  const trigger = (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={`${title}: ${choice?.label ?? defaultLabel}`}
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
        className={
          choice
            ? "max-w-[180px] flex-row items-center gap-1 rounded-full bg-primary/15 px-2.5 py-1"
            : "max-w-[180px] flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1"
        }
      >
        <Text
          className={choice ? "shrink text-xs font-t3-medium text-primary" : "shrink text-xs font-t3-medium text-foreground-muted"}
          numberOfLines={1}
        >
          {label}
        </Text>
        <SymbolView
          name={{ ios: "chevron.up.chevron.down", android: "keyboard_arrow_down" }}
          size={10}
          tintColorClassName={choice ? "accent-primary" : "accent-icon-subtle"}
          type="monochrome"
        />
      </View>
    </Menu>
  );
  if (!props.standalone) return trigger;
  return (
    <View className="mb-1 flex-row items-center justify-between pl-1.5">
      <Text className="text-xs font-t3-semibold text-foreground-muted">{title}</Text>
      {trigger}
    </View>
  );
}

/** The choice page's rows, or null when the page is about something else. */
export function useRubatoSessionPromptRows(active: boolean, environmentId: EnvironmentId | null, onSelected: () => void) {
  const ko = useLocale().startsWith("ko");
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
      label: ko ? "Rubato 기본" : "Rubato default",
      description: ko ? "레아 · 역할별 프롬프트" : "Lea · role-based prompt",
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
    console.warn("[rubatoSessionPrompt] prepare failed:", cause);
    const ko = isActiveKorean();
    Dialog.alert(
      ko ? "시스템 프롬프트를 적용할 수 없습니다" : "Could not apply system prompt",
      ko
        ? `${choice.label} 프롬프트를 적용할 수 없습니다. 연결을 확인하고 다시 시도하세요.`
        : `Could not apply "${choice.label}". Check your connection and try again.`,
    );
    return false;
  }
  if (input.draftKey !== null) choose(input.draftKey, null);
  return true;
}
