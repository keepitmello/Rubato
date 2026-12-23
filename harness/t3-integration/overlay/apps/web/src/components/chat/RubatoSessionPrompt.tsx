import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronUpIcon, SparklesIcon, XIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import * as Option from "effect/Option";
import { postRubato } from "~/state/rubatoHttp";
import { usePreparedConnection } from "~/state/session";
import { environmentServerConfigsAtom, serverEnvironment } from "~/state/server";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { cn } from "~/lib/utils";
import { subscribeUiLanguage, uiLanguage, uiText } from "~/rubatoI18n";
import {
  Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useComposerMenuProps } from "./composerEventScope";

// A new conversation's system prompt. It is picked rarely, so it lives where a new conversation is
// set up anyway: a row at the bottom of the composer's model picker (RubatoSessionPromptFooter), and
// a slash item per registered prompt (`/헬레나`). Another prompt than Rubato's own shows as a chip
// above the input until the first message; a started thread keeps a badge in its header.
// Every new conversation starts on Rubato's own prompt.
// The chosen text is the conversation's whole system prompt for its whole life. The server half is
// /rubato/session-prompts (RubatoSessionPrompt.ts); the library is registered files on the Mac
// (session-prompts.mjs).

const ROUTE = "/rubato/session-prompts";
const WHAT = "system prompts";
const DEFAULT_VALUE = "default";
const SLASH_ID_PREFIX = "slash:prompt:";

export interface SessionPromptEntry {
  readonly id: string;
  readonly label: string;
  readonly source: string;
  /** The registered file is no longer there. */
  readonly missing?: true;
}
export interface SessionPromptSummary {
  readonly label?: string;
  readonly source?: string;
  readonly createdAt?: string;
}
export type SessionPromptChoice =
  | { readonly kind: "default" }
  | { readonly kind: "file"; readonly id: string; readonly label: string; readonly source: string };

const DEFAULT_CHOICE: SessionPromptChoice = { kind: "default" };

// One choice per draft, kept outside React so the send path and the slash menu read what the row shows.
const choices = new Map<string, SessionPromptChoice>();
// The registered prompts per Mac, loaded when a Rubato draft is open.
const libraries = new Map<string, ReadonlyArray<SessionPromptEntry>>();
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function sessionPromptChoice(draftKey: string | null): SessionPromptChoice {
  return (draftKey === null ? undefined : choices.get(draftKey)) ?? DEFAULT_CHOICE;
}
function setSessionPromptChoice(draftKey: string, choice: SessionPromptChoice) {
  if (choice.kind === "default") choices.delete(draftKey);
  else choices.set(draftKey, choice);
  notify();
}

const EMPTY_LIBRARY: ReadonlyArray<SessionPromptEntry> = [];
function libraryOf(environmentId: EnvironmentId): ReadonlyArray<SessionPromptEntry> {
  return libraries.get(environmentId) ?? EMPTY_LIBRARY;
}
function setLibrary(environmentId: EnvironmentId, prompts: ReadonlyArray<SessionPromptEntry>) {
  libraries.set(environmentId, prompts);
  notify();
}
/** The registered prompts the Mac lists; Settings › Prompts shares this list. */
export async function loadRubatoSessionPrompts(environmentId: EnvironmentId): Promise<ReadonlyArray<SessionPromptEntry>> {
  const { prompts } = await postRubato<{ prompts: ReadonlyArray<SessionPromptEntry> }>(environmentId, ROUTE, "list", {}, WHAT);
  setLibrary(environmentId, prompts);
  return prompts;
}
export async function registerRubatoSessionPrompt(environmentId: EnvironmentId, path: string): Promise<SessionPromptEntry> {
  const { prompt, prompts } = await postRubato<{ prompt: SessionPromptEntry; prompts: ReadonlyArray<SessionPromptEntry> }>(
    environmentId, ROUTE, "register", { path }, WHAT,
  );
  setLibrary(environmentId, prompts);
  return prompt;
}
export async function unregisterRubatoSessionPrompt(environmentId: EnvironmentId, id: string) {
  const { prompts } = await postRubato<{ prompts: ReadonlyArray<SessionPromptEntry> }>(environmentId, ROUTE, "unregister", { id }, WHAT);
  setLibrary(environmentId, prompts);
  for (const [draftKey, choice] of choices) if (choice.kind === "file" && choice.id === id) choices.delete(draftKey);
  notify();
  return prompts;
}
export async function renameRubatoSessionPrompt(environmentId: EnvironmentId, id: string, label: string) {
  const { prompts } = await postRubato<{ prompts: ReadonlyArray<SessionPromptEntry> }>(environmentId, ROUTE, "rename", { id, label }, WHAT);
  setLibrary(environmentId, prompts);
  const renamed = prompts.find((entry) => entry.id === id);
  if (renamed) for (const [draftKey, choice] of choices) if (choice.kind === "file" && choice.id === id) choices.set(draftKey, { kind: "file", ...renamed });
  notify();
  return prompts;
}
/** Live registered prompts for React; settings reads the missing ones too. */
export function useRubatoSessionPromptLibrary(environmentId: EnvironmentId | null): ReadonlyArray<SessionPromptEntry> {
  return useSyncExternalStore(subscribe, () => (environmentId === null ? EMPTY_LIBRARY : libraryOf(environmentId)));
}

/** The desktop app knows where a picked file lives; a browser page does not, so it cannot register one. */
function pathOfPickedFile(file: File): string | null {
  try { return window.desktopBridge?.getPathForFile(file) || null; } catch { return null; }
}
export const canRegisterSessionPromptFiles = () => typeof window !== "undefined" && window.desktopBridge !== undefined;
// The input lives outside React: the menu that opens the dialog closes, and may unmount, before a file comes back.
function pickPromptFile(): Promise<File | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.markdown,.txt,text/plain,text/markdown";
    input.style.display = "none";
    const done = (file: File | undefined) => { input.remove(); resolve(file); };
    input.addEventListener("change", () => done(input.files?.[0]), { once: true });
    input.addEventListener("cancel", () => done(undefined), { once: true });
    document.body.append(input);
    input.click();
  });
}
/**
 * Opens the OS file dialog and registers the file picked there. Call it from the click itself;
 * answers the entry, or null when nothing was registered.
 */
export async function pickAndRegisterSessionPrompt(environmentId: EnvironmentId): Promise<SessionPromptEntry | null> {
  const file = await pickPromptFile();
  if (!file) return null;
  const path = pathOfPickedFile(file);
  if (!path) {
    toastManager.add({
      type: "error",
      title: uiText("Could not register the prompt"),
      description: uiText("Choose a file in the desktop app."),
    });
    return null;
  }
  try {
    return await registerRubatoSessionPrompt(environmentId, path);
  } catch (cause) {
    console.error("[RubatoSessionPrompt] register failed:", cause);
    toastManager.add({
      type: "error",
      title: uiText("Could not register the prompt"),
      description: uiText("Could not read the selected file. Check the file and try again."),
    });
    return null;
  }
}

/** Only Rubato and local agy instances can replace their entire system prompt. */
type ProviderConfigs = {
  get(environmentId: EnvironmentId): { readonly providers?: ReadonlyArray<{ readonly instanceId: string; readonly driver: string }> } | undefined;
};

export function supportsSessionPrompt(
  configs: ProviderConfigs,
  environmentId: EnvironmentId,
  instanceId: string | null,
  instances?: Readonly<Record<string, { readonly environment?: ReadonlyArray<{readonly name: string; readonly value: unknown}> }>>,
): boolean {
  if (instanceId === null) return false;
  const providers = configs.get(environmentId)?.providers ?? [];
  const driver = providers.find(provider => provider.instanceId === instanceId)?.driver;
  return driver === "rubato-pi" || (driver === "antigravity" && !!instances?.[instanceId]?.environment?.some(
    ({ name, value }) => name === "RUBATO_LOCAL_AGY_AGENT" && typeof value === "string" && value.trim(),
  ));
}

// What a started thread runs on, by environment and thread. A prepared prompt is put here before
// the thread's first message, so the badge needs no round trip for the thread just started.
const summaries = new Map<string, SessionPromptSummary | null>();
const summaryKey = (environmentId: string, threadId: string) => `${environmentId}\u0000${threadId}`;

/**
 * Just before a draft's first message: the thread's Rubato session opens with the draft's prompt.
 * Nothing to do for Rubato's own prompt or another provider. A failure stops the send.
 */
export async function prepareRubatoSessionPrompt(input: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string | null;
  readonly threadId: string;
  readonly instanceId: string;
}): Promise<void> {
  const choice = sessionPromptChoice(input.draftKey);
  if (choice.kind === "default") return;
  if (!rubatoSessionPromptAvailable(input.environmentId, input.draftKey, input.instanceId)) return;
  const { prompt } = await postRubato<{ prompt: SessionPromptSummary }>(
    input.environmentId, ROUTE, "prepare",
    { instanceId: input.instanceId, threadId: input.threadId, id: choice.id }, WHAT,
  );
  summaries.set(summaryKey(input.environmentId, input.threadId), { ...prompt, createdAt: new Date().toISOString() });
  if (input.draftKey !== null) choices.delete(input.draftKey);
}

const displayPath = (source: string) => source.replace(/^\/Users\/[^/]+/, "~");

/**
 * Whether the draft's selected instance can open on another prompt.
 * Read outside React because the composer builds its slash menu in a memo.
 */
export function rubatoSessionPromptAvailable(
  environmentId: EnvironmentId,
  draftKey: string | null,
  instanceId: string | null,
): boolean {
  return draftKey !== null && supportsSessionPrompt(appAtomRegistry.get(environmentServerConfigsAtom), environmentId, instanceId,
    appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.providerInstances);
}

/** One slash item per registered prompt of a Rubato draft: `/헬레나` opens the conversation on it. */
export function rubatoSessionPromptSlashItems(
  environmentId: EnvironmentId,
  draftKey: string | null,
  instanceId: string | null,
) {
  if (!rubatoSessionPromptAvailable(environmentId, draftKey, instanceId)) return [];
  return libraryOf(environmentId).filter((entry) => !entry.missing).map((entry) => ({
    id: `${SLASH_ID_PREFIX}${entry.id}`,
    type: "slash-command" as const,
    command: `prompt:${entry.label}` as const,
    label: `/${entry.label}`,
    description: uiText("Start a new conversation with this system prompt"),
  }));
}

/** A slash item chose a prompt for the draft it was typed in. */
export function chooseRubatoSessionPromptFromSlash(environmentId: EnvironmentId, draftKey: string | null, itemId: string) {
  if (draftKey === null || !itemId.startsWith(SLASH_ID_PREFIX)) return;
  const entry = libraryOf(environmentId).find((item) => item.id === itemId.slice(SLASH_ID_PREFIX.length));
  if (entry) setSessionPromptChoice(draftKey, { kind: "file", ...entry });
}

function useSessionPromptDraft(environmentId: EnvironmentId, draftKey: string | null, instanceId: string | null) {
  const configs = useAtomValue(environmentServerConfigsAtom);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const rubato = draftKey !== null && supportsSessionPrompt(configs, environmentId, instanceId, settings?.providerInstances);
  const choice = useSyncExternalStore(subscribe, () => sessionPromptChoice(draftKey));
  const library = useRubatoSessionPromptLibrary(rubato ? environmentId : null);
  return { rubato, choice, library };
}

/**
 * Above the composer input of a Rubato draft: a chip naming the prompt the conversation will open
 * with, only when it is not Rubato's own; ✕ goes back to it. Mounted with the composer, it also
 * loads the registered prompts the slash items and the picker row list.
 */
export function RubatoSessionPromptChip(props: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string | null;
  readonly instanceId: string | null;
  /** Where focus goes once the chip is cleared: the composer input. */
  readonly onReturnFocus?: () => void;
}) {
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const { environmentId, draftKey, instanceId, onReturnFocus } = props;
  const { rubato, choice } = useSessionPromptDraft(environmentId, draftKey, instanceId);
  // The library loads once the Mac's connection is up; a new draft can open before it is.
  const connected = Option.isSome(usePreparedConnection(environmentId));
  useEffect(() => {
    if (!rubato || !connected) return;
    void loadRubatoSessionPrompts(environmentId).catch(() => {});
  }, [rubato, connected, environmentId]);

  if (!rubato || draftKey === null || choice.kind === "default") return null;
  return (
    <div className="mb-2 flex items-center gap-1 text-xs" data-rubato-session-prompt="">
      <span
        title={displayPath(choice.source)}
        className="inline-flex h-6 max-w-72 items-center gap-1.5 rounded-full border border-primary/45 bg-primary/10 pr-1 pl-2.5 text-primary"
      >
        <SparklesIcon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{choice.label}</span>
        <button
          type="button"
          data-session-prompt-action="reset"
          aria-label={uiText("Reset to Rubato default prompt")}
          className="inline-grid size-4.5 place-items-center rounded-full outline-none hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => { setSessionPromptChoice(draftKey, DEFAULT_CHOICE); onReturnFocus?.(); }}
        >
          <XIcon aria-hidden className="size-3" />
        </button>
      </span>
    </div>
  );
}

/**
 * The bottom row of a Rubato draft's model picker: which system prompt the conversation opens
 * with, and a menu of Rubato's own, the registered files, registering another and managing them.
 */
export function RubatoSessionPromptFooter(props: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string | null;
  readonly instanceId: string | null;
}) {
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const { environmentId, draftKey, instanceId } = props;
  const { rubato, choice, library } = useSessionPromptDraft(environmentId, draftKey, instanceId);
  const menuProps = useComposerMenuProps();
  const navigate = useNavigate();
  if (!rubato || draftKey === null) return null;

  const available = library.filter((entry) => !entry.missing);
  const current = choice.kind === "default" ? uiText("Rubato default") : choice.label;
  const choose = (value: string) => {
    if (value === DEFAULT_VALUE) return setSessionPromptChoice(draftKey, DEFAULT_CHOICE);
    const entry = available.find((item) => item.id === value);
    if (entry) setSessionPromptChoice(draftKey, { kind: "file", ...entry });
  };

  return (
    <div
      data-rubato-session-prompt-row=""
      className="flex items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-1.5 text-muted-foreground text-xs"
    >
      <SparklesIcon aria-hidden className="size-3.5 shrink-0" />
      <span>{uiText("System prompt")}</span>
      <Menu
        onOpenChange={(open) => { if (open) void loadRubatoSessionPrompts(environmentId).catch(() => {}); }}
      >
        <MenuTrigger
          render={
            <button
              type="button"
              data-session-prompt-trigger=""
              aria-label={uiText(`System prompt: ${current}`)}
              className={cn(
                "ms-auto flex h-7 min-w-0 max-w-56 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/[0.09] data-popup-open:text-foreground",
                choice.kind !== "default" && "text-primary hover:text-primary",
              )}
            />
          }
        >
          <span className="min-w-0 truncate">{current}</span>
          <ChevronUpIcon aria-hidden className="size-3 shrink-0" />
        </MenuTrigger>
        <MenuPopup side="top" align="end" className="max-h-96 w-72 overflow-y-auto" {...menuProps}>
          <MenuRadioGroup value={choice.kind === "default" ? DEFAULT_VALUE : choice.id} onValueChange={(value) => choose(String(value))}>
            <MenuRadioItem value={DEFAULT_VALUE} data-session-prompt-option="default" closeOnClick>
              <span className="grid gap-0.5 py-0.5">
                <span>{uiText("Rubato default")}</span>
                <span className="text-muted-foreground text-xs">{uiText("Lea · Role-based prompts")}</span>
              </span>
            </MenuRadioItem>
            {available.map((entry) => (
              <MenuRadioItem key={entry.id} value={entry.id} data-session-prompt-option={entry.id} closeOnClick>
                <span className="grid min-w-0 gap-0.5 py-0.5">
                  <span className="truncate">{entry.label}</span>
                  <span className="truncate font-mono text-muted-foreground text-xs">{displayPath(entry.source)}</span>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          {canRegisterSessionPromptFiles() ? (
            <MenuItem
              data-session-prompt-action="register-file"
              onClick={() => {
                void pickAndRegisterSessionPrompt(environmentId).then((entry) => {
                  if (entry) setSessionPromptChoice(draftKey, { kind: "file", ...entry });
                });
              }}
            >
              {uiText("Add from file…")}
            </MenuItem>
          ) : null}
          <MenuItem data-session-prompt-action="manage" onClick={() => void navigate({ to: "/settings/prompts" })}>{uiText("Manage…")}</MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

const formatWhen = (iso: string | undefined) => {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  if (uiLanguage() === "ko") {
    return `${date.getMonth() + 1}월 ${date.getDate()}일 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
};

/** The header badge of a thread whose Rubato session runs on its own prompt. Nothing otherwise. */
export function RubatoSessionPromptBadge(props: { readonly environmentId: EnvironmentId; readonly threadId: string }) {
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const { environmentId, threadId } = props;
  const key = summaryKey(environmentId, threadId);
  const [summary, setSummary] = useState<SessionPromptSummary | null>(() => summaries.get(key) ?? null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const known = summaries.get(key);
    setSummary(known ?? null);
    if (known !== undefined) return;
    // The first message binds the session a moment after the thread appears; ask until it has.
    const ask = async (attempt: number) => {
      try {
        const answer = await postRubato<{ prompt: SessionPromptSummary | null; started: boolean }>(
          environmentId, ROUTE, "thread", { threadId }, WHAT,
        );
        if (cancelled) return;
        if (!answer.started && attempt < 20) { timer = setTimeout(() => void ask(attempt + 1), 1500); return; }
        summaries.set(key, answer.prompt);
        setSummary(answer.prompt);
      } catch {
        // An older Mac without the route, or no connection: no badge.
      }
    };
    void ask(0);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [environmentId, threadId, key]);

  if (!summary) return null;
  const label = summary.label ?? uiText("Custom prompt");
  const when = formatWhen(summary.createdAt);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-rubato-session-prompt-badge=""
            className="inline-flex max-w-40 shrink-0 items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-primary text-xs"
          />
        }
      >
        <SparklesIcon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
      </TooltipTrigger>
      <TooltipPopup side="bottom" className="max-w-sm">
        <div className="grid gap-1 text-xs leading-5">
          <span className="font-medium">{uiText(`Started with the ${label} prompt`)}</span>
          {summary.source || when ? (
            <span className="text-muted-foreground">
              {[summary.source ? displayPath(summary.source) : null, when ? uiText(`Snapshot from ${when}`) : null].filter(Boolean).join(" · ")}
            </span>
          ) : null}
          <span className="text-muted-foreground">
            {summary.source ? `${uiText("Editing the file does not change this conversation.")} ` : ""}{uiText("Forked conversations keep the same prompt.")}
          </span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
