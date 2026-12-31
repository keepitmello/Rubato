// Settings › Companion (intent companion-manage; mockup ~/.rubato/scratch/companion-ux/mock.html).
// Talking is the way to change a companion; this page is its view and fallback.
//
//   [face Segno] [face Roo]                                         + New companion
//   ┌ picture · name · what it calls you · since ·················· on ┐
//   Conversation model
//   ┌ sidebar icon ································ upload · ask to draw ┐
//   Who Segno is                                     Full text · Change by talking
//   ┌ label · its words ┐   (one column; each header sits outside its card, DESIGN.md)
//   What Segno knows about me · Life · Connections · Dream
//   ▸ Advanced: every prompt piece, tools, resident memory, Rubato's defaults
//
// The list always shows, even with one companion; "New companion" makes one (create) and opens its
// room once its first conversation is in the app. "Change by talking" opens the room with a short
// draft naming the card; the companion answers with a proposal card there, and only Apply saves.
// Advanced keeps every piece editor the page had: a saved piece reaches the companion when its
// conversation next crosses a compaction or a new window (prompt-rules role-prompt.mjs); the tools
// piece follows the product and only reads here.
//
// The Telegram part reads and writes the same files the engine's resident messenger reads
// (harness/companion/messenger/store.mjs): a request is a file, and the answer shows up here a
// second or two later, so it polls while the page is open. While the product runs no Telegram
// (store.mjs TELEGRAM_ENABLED) the server answers no status and those rows do not show; the
// Telegram row itself shows only for a profile that has Telegram.
import { MessageCircleIcon, PlugIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import type { EnvironmentId, ServerProvider, ServerSettings } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  AGY_CLI_ACCOUNT_LABEL,
  companionModelAccounts,
  companionGeminiStart,
  isCompanionEngineModel,
  signedOutCompanionAccounts,
} from "@t3tools/shared/rubatoCompanionModelChoice";
import { agyUnifiedAccountAliases } from "@t3tools/shared/rubatoAgyAccounts";
import { compareProposal } from "@t3tools/shared/rubatoProposal";
import { rubatoProviderLabel } from "@t3tools/shared/rubatoProviderLabels";
import { primaryServerProvidersAtom, primaryServerSettingsAtom } from "../../state/server";
import { companionHostLabel } from "@t3tools/client-runtime/state/rubatoCompanionHost";
import { useEnvironments } from "../../state/environments";

import { cn } from "../../lib/utils";
import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import { requestConfirmDialog } from "../../confirmDialog";
import {
  acceptCompanionStatus,
  companionModelSelectionForUi,
  createCompanion,
  deleteCompanion,
  rubatoCompanion,
  selectCompanion,
  switchCompanionHost,
  switchCompanionModelWithPrompt,
  useCompanionHost,
  useReadyEnvironmentId,
  useRubatoCompanion,
  useUiText,
  waitForCompanionRoom,
  type CallEffort,
  type CallVoiceModelOption,
  type CompanionChoice,
  type CompanionPiece,
  type CompanionPieceId,
  type CompanionSettings,
  type CompanionSettingsPatch,
  type CompanionSummaries,
  type TelegramHeldMessage,
  type TelegramStatus,
  type VoiceModelEffort,
} from "../../state/rubatoCompanion";
import {
  selectExternalCompanion,
  useRubatoExternalCompanions,
  type ExternalCompanion,
  type ExternalCompanionTokens,
} from "../../state/rubatoExternalCompanion";
import {
  companionDraft,
  companionLine,
  companionListLine,
  sinceLine,
  type CompanionDraft,
} from "../../state/rubatoCompanionModel";
import { RubatoCompanionFace, useOpenCompanionRoom } from "../chat/RubatoCompanionFace";
import { RubatoCompanionModelSwitchHost } from "../chat/RubatoCompanionModelSwitchDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { DreamLink } from "./RubatoDreamLink";
import { CompanionUpkeep } from "./RubatoCompanionUpkeep";
import { DreamNow, DreamStamp, useDreamCenter } from "./RubatoDreamControls";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { RubatoCompanionPicture } from "./RubatoCompanionPicture";
import { RubatoCompanionIconSetting } from "./RubatoCompanionIconSetting";
import { RubatoGroupedCard, RubatoInactiveRow, RubatoInactiveSection, RubatoStatusTag } from "./RubatoSettingsPatterns";
import {
  ExternalCompanionCreateForm,
  ExternalCompanionDetail,
} from "./RubatoExternalCompanionSettings";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

function reportError(title: string, error: unknown) {
  console.error("[RubatoCompanionSettings]", title, error);
  toastManager.add({
    type: "error",
    title: uiText(title),
    description: uiText("Check the connection and try again."),
  });
}

const CALL_EFFORT_LABELS: Record<CallEffort, string> = {
  conversation: "Same as chat",
  low: "Low reasoning",
  medium: "Medium reasoning",
  high: "High reasoning",
};

const VOICE_MODEL_EFFORT_LABELS: Record<VoiceModelEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

const DEFAULT_VOICE_MODEL_EFFORTS: readonly VoiceModelEffort[] = ["low", "medium", "high"];
const SAME_AS_CHAT_VOICE_MODEL = "__same_as_chat__";

/** The summary cards' row names (contract `summaries` keys); the text in them is the companion's. */
const WHO_ROWS: Record<string, string> = { line: "In a line", nature: "Nature", speech: "Speech", bond: "Between us" };
const ME_ROWS: Record<string, string> = { work: "What I do", now: "Right now", talk: "How to talk to me", trust: "Trusted with" };

/** The interface language, following a switch. */
function useLanguage(): "en" | "ko" {
  return useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage) === "ko" ? "ko" : "en";
}


/** Rubato's changes base → new, and the person's copy beside the new default. Nothing merges here. */
function PieceCompare({ piece, busy, onAcknowledge }: { piece: CompanionPiece; busy: boolean; onAcknowledge?: (() => void) | undefined }) {
  const comparison = piece.baseText === undefined ? null : compareProposal(piece.baseText, piece.defaultText);
  const diffRows = comparison?.changes.filter((row) => row.kind !== "unchanged") ?? [];
  const updates = piece.pendingUpdates ?? [];
  return (
    <div className="mt-3 flex flex-col gap-3 rounded-md border border-border/60 p-3">
      {piece.overridesDefault ? (
        <p data-rubato-companion-override="" className="rounded bg-muted/60 px-2.5 py-2 text-xs text-foreground">
          This file overrides Rubato&apos;s built-in operational rules, so automatic product updates are paused. Move personal rules into work and reset this piece to resume automatic updates.
        </p>
      ) : null}
      {updates.length > 0 ? (
        <div data-rubato-companion-updates="" className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Pending upstream updates</span>
          <ul className="flex flex-col gap-1 text-xs text-foreground">
            {updates.map((update) => (
              <li key={update.id} className="flex flex-wrap items-baseline gap-1.5">
                <RubatoStatusTag tone={update.kind === "major" ? "warning" : "outline"}>
                  <span>{update.kind === "major" ? "Major" : "Minor"}</span>
                  {update.version ? <span translate="no">{` v${update.version}`}</span> : null}
                </RubatoStatusTag>
                <span>{update.note}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">What Rubato changed</span>
          {onAcknowledge && (piece.defaultChanged || piece.majorUpdate) ? (
            <Button size="xs" variant="outline" data-rubato-companion-ack={piece.id} disabled={busy} onClick={onAcknowledge}>
              Keep mine
            </Button>
          ) : null}
        </div>
        {piece.baseUnknown ? (
          <p className="text-xs text-muted-foreground">
            Rubato has no record of the default this copy came from, so only your version and the current
            default are compared.
          </p>
        ) : diffRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">Rubato&apos;s default has not changed since this copy.</p>
        ) : (
          <pre className="max-h-48 overflow-auto rounded bg-muted/40 p-2 text-xs whitespace-pre-wrap">
            {diffRows.map((row, index) => {
              if (row.kind === "removed") {
                return <div key={`r-${index}`} className="text-destructive-foreground">− {row.before.source}</div>;
              }
              if (row.kind === "added") {
                return <div key={`a-${index}`} className="text-success-foreground">+ {row.after.source}</div>;
              }
              if (row.kind === "modified") {
                return (
                  <div key={`m-${index}`}>
                    <div className="text-destructive-foreground">− {row.before.source}</div>
                    <div className="text-success-foreground">+ {row.after.source}</div>
                  </div>
                );
              }
              return null;
            })}
          </pre>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">Mine</span>
          <pre className="max-h-48 overflow-auto rounded bg-muted/40 p-2 text-xs whitespace-pre-wrap">
            {piece.personalText ?? ""}
          </pre>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">New default</span>
          <pre className="max-h-48 overflow-auto rounded bg-muted/40 p-2 text-xs whitespace-pre-wrap">
            {piece.defaultText}
          </pre>
        </div>
      </div>
    </div>
  );
}

function PieceEditor({
  piece,
  busy,
  initiallyOpen = false,
  onSave,
  onAcknowledge,
}: {
  piece: CompanionPiece;
  busy: boolean;
  /** "Full text" on a summary card opens its piece here. */
  initiallyOpen?: boolean;
  onSave: (text: string) => Promise<void>;
  onAcknowledge?: () => Promise<void>;
}) {
  const current = piece.personalText ?? piece.defaultText;
  const [open, setOpen] = useState(initiallyOpen);
  // The parent keys this editor by the saved text, so a save starts a fresh draft.
  const [draft, setDraft] = useState(current);
  const changed = draft.trim() !== current.trim();
  return (
    <SettingsRow
      id={`rubato-companion-piece-${piece.id}`}
      title={piece.title}
      description={piece.description}
      status={
        <span className="flex items-center gap-1">
          {piece.overridesDefault ? <RubatoStatusTag tone="warning">Overrides defaults</RubatoStatusTag> : null}
          {piece.majorUpdate ? (
            <RubatoStatusTag tone="warning">Major update</RubatoStatusTag>
          ) : piece.defaultChanged ? (
            <RubatoStatusTag tone="warning">Default update available</RubatoStatusTag>
          ) : null}
          {piece.personalText !== undefined ? <RubatoStatusTag tone="outline">Yours</RubatoStatusTag> : null}
        </span>
      }
      control={
        <Button size="sm" variant="outline" onClick={() => setOpen((value) => !value)}>
          {open ? "Close" : piece.editable ? "Edit" : "View"}
        </Button>
      }
    >
      {open ? (
        <div className="mt-3 flex flex-col gap-2">
          {piece.personalText !== undefined && (piece.defaultChanged === true || piece.baseUnknown === true || piece.overridesDefault === true || (piece.pendingUpdates?.length ?? 0) > 0) ? (
            <PieceCompare piece={piece} busy={busy} onAcknowledge={onAcknowledge ? () => void onAcknowledge() : undefined} />
          ) : null}
          <Textarea
            className="min-h-48"
            value={draft}
            readOnly={!piece.editable}
            aria-label={piece.title}
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
          />
          {piece.editable ? (
            <div className="flex justify-end gap-2">
              {piece.personalText !== undefined ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void onSave("")}>
                  <RotateCcwIcon className="size-3.5" />
                  Back to default
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || !changed}
                onClick={() => setDraft(current)}
              >
                Discard
              </Button>
              <Button size="sm" disabled={busy || !changed} onClick={() => void onSave(draft)}>
                {busy ? <Spinner className="size-3.5" /> : null}
                Save
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </SettingsRow>
  );
}



// ── Layout ────────────────────────────────────────────────────────────────────────────────────
// One grammar for the whole page (DESIGN.md): a section's header sits outside its card, the card
// holds plain rows on the 16px axis, and a long explanation moves to the caption under the card.

function Section({
  id,
  title,
  aside,
  footer,
  children,
}: {
  id?: string;
  title: ReactNode;
  aside?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="min-w-0 space-y-2.5">
      <div data-settings-scroll-target="" className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-foreground">{title}</h2>
        {aside ? <div className="flex shrink-0 items-center gap-1.5">{aside}</div> : null}
      </div>
      <SettingsGroup>{children}</SettingsGroup>
      {footer ? <p className="px-4 text-xs text-muted-foreground">{footer}</p> : null}
    </section>
  );
}

function Row({
  title,
  description,
  control,
  children,
  className,
  ...rest
}: Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
}) {
  return (
    <div {...rest} className={cn("px-4 py-2.5", className)}>
      <div className="flex min-h-5 items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[13px] leading-[18px] text-foreground">{title}</span>
          {description ? <span className="text-xs leading-normal text-muted-foreground">{description}</span> : null}
        </div>
        {control ? <div className="flex shrink-0 items-center gap-2">{control}</div> : null}
      </div>
      {children}
    </div>
  );
}

/** Inset 0.5px dividers between rows that sit in a card without being a settings group (Advanced). */
const INSET_DIVIDED =
  "*:not-first:relative *:not-first:before:pointer-events-none *:not-first:before:absolute *:not-first:before:inset-x-4 *:not-first:before:top-0 *:not-first:before:h-[0.5px] *:not-first:before:bg-border";

// ── The companions ────────────────────────────────────────────────────────────────────────────

const RUBATO_DEFAULT_ACCOUNT = "__rubato_default__";
const UNSELECTED_MODEL = "__none__";

/**
 * Every companion in one row above the page, the selected one on a raised thumb. Choosing a provider for a new companion opens as a card under the row.
 */
function CompanionStrip({
  companions,
  selected,
  externalCompanions,
  selectedExternal,
  onExternalCreated,
}: {
  companions: readonly CompanionChoice[];
  selected: CompanionChoice | undefined;
  externalCompanions: readonly ExternalCompanion[];
  selectedExternal: ExternalCompanion | null;
  onExternalCreated: (id: string, tokens: ExternalCompanionTokens | null) => void;
}) {
  const environmentId = useReadyEnvironmentId();
  const openRoom = useOpenCompanionRoom();
  const [creating, setCreating] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [addKind, setAddKind] = useState<"builtin" | "external">("builtin");
  const [accountId, setAccountId] = useState("");
  const [model, setModel] = useState("");
  const providers = useAtomValue(primaryServerProvidersAtom);
  const settings = useAtomValue(primaryServerSettingsAtom);
  const accounts = companionModelAccounts(providers ?? [], settings?.providerInstances);
  const account = accounts.find(item => item.instanceId === accountId);
  const selectedModel = account?.models.find(item => item.slug === model);
  const create = async () => {
    if (environmentId === null || creating) return;
    setCreating(true);
    try {
      const id = await createCompanion(environmentId, account && model ? { instanceId: account.instanceId, model } : null);
      selectExternalCompanion(null);
      setChoosing(false);
      const threadId = await waitForCompanionRoom(environmentId, id);
      if (threadId !== null) await openRoom(threadId);
      else
        toastManager.add({
          type: "info",
          title: "Still starting",
          description: "It shows in the list now; its room opens from Talk once it's ready.",
        });
    } catch (cause) {
      reportError("Could not make a new companion", cause);
    }
    setCreating(false);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <nav
          aria-label="My companions"
          data-rubato-companion-list=""
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {companions.map((item) => {
            const current = selectedExternal === null && item.id === selected?.id;
            return (
              <button
                key={item.id}
                type="button"
                data-rubato-companion-item={item.id}
                aria-current={current ? "true" : undefined}
                onClick={() => {
                  selectExternalCompanion(null);
                  selectCompanion(item.id);
                }}
                className={cn(
                  "flex h-8 max-w-52 cursor-pointer items-center gap-2 rounded-[7px] pr-3 pl-1 text-[13px] transition-colors",
                  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                  current
                    ? "bg-card font-medium text-foreground shadow-xs/5 ring-[0.5px] ring-border"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <RubatoCompanionFace companion={item} className="size-6 text-[11px]" />
                <span className="truncate">{item.title}</span>
              </button>
            );
          })}
          {externalCompanions.map((item) => {
            const current = selectedExternal?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-rubato-external-companion-item={item.id}
                aria-current={current ? "true" : undefined}
                onClick={() => selectExternalCompanion(item.id)}
                className={cn(
                  "flex h-8 max-w-52 cursor-pointer items-center gap-2 rounded-[7px] pr-3 pl-2 text-[13px] transition-colors",
                  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                  current
                    ? "bg-card font-medium text-foreground shadow-xs/5 ring-[0.5px] ring-border"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  !item.enabled && !current && "opacity-60",
                )}
              >
                <PlugIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{item.title}</span>
              </button>
            );
          })}
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-rubato-companion-new=""
            aria-expanded={choosing}
            disabled={creating || environmentId === null}
            onClick={() => setChoosing(!choosing)}
          >
            {creating ? <Spinner className="size-3.5" /> : <PlusIcon aria-hidden="true" className="size-3.5" />}
            <span>{creating ? "Starting…" : "New companion"}</span>
          </Button>
        </div>
      </div>
      {choosing ? (
        <SettingsGroup data-rubato-companion-new-choice="">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <div className="text-[13px] leading-4 text-foreground">Companion type</div>
              <p className="mt-0.5 text-[11px] leading-[14px] text-muted-foreground">
                Built-in runs inside Rubato. External connects other apps such as <span translate="no">Meta Muse</span> or <span translate="no">GrokBot</span>.
              </p>
            </div>
            <ToggleGroup
              value={[addKind]}
              disabled={creating}
              onValueChange={(next) => {
                const picked = next[0];
                if (picked === "builtin" || picked === "external") setAddKind(picked);
              }}
            >
              <Toggle value="builtin" data-rubato-add-kind="builtin">
                Built-in Companion
              </Toggle>
              <Toggle value="external" data-rubato-add-kind="external">
                External Companion
              </Toggle>
            </ToggleGroup>
          </div>
          {addKind === "builtin" ? (
            <>
              {accounts.length > 0 ? (
                <>
                  <Row
                    title="Provider"
                    control={
                      <Select
                        value={accountId || RUBATO_DEFAULT_ACCOUNT}
                        disabled={creating}
                        onValueChange={(value) => {
                          if (typeof value !== "string") return;
                          if (value === RUBATO_DEFAULT_ACCOUNT) {
                            setAccountId("");
                            setModel("");
                            return;
                          }
                          const start = value === "gemini" ? companionGeminiStart(accounts) : null;
                          const next = accounts.find((item) => item.instanceId === (start?.instanceId ?? value));
                          setAccountId(next?.instanceId ?? "");
                          setModel(next?.defaultModel ?? "");
                        }}
                      >
                        <SelectTrigger size="sm" aria-label="Provider" className="w-auto min-w-44 max-w-64" disabled={creating}>
                          <SelectValue>
                            {account ? <span translate="no">{`Gemini · ${account.label}`}</span> : "Rubato default"}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="end" alignItemWithTrigger={false}>
                          <SelectItem value={RUBATO_DEFAULT_ACCOUNT}>Rubato default</SelectItem>
                          {!accountId ? (
                            <SelectItem value="gemini">
                              <span translate="no">Gemini</span>
                            </SelectItem>
                          ) : null}
                          {accounts.map((item) => (
                            <SelectItem key={item.instanceId} value={item.instanceId}>
                              <span translate="no">{`Gemini · ${item.label}`}</span>
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    }
                  />
                  {account ? (
                    <Row
                      title="Model"
                      control={
                        <Select
                          value={model || UNSELECTED_MODEL}
                          disabled={creating}
                          onValueChange={(next) => {
                            if (typeof next === "string") setModel(next === UNSELECTED_MODEL ? "" : next);
                          }}
                        >
                          <SelectTrigger size="sm" aria-label="Model" className="w-auto min-w-44 max-w-64" disabled={creating}>
                            <SelectValue>
                              {selectedModel ? <span translate="no">{selectedModel.name}</span> : "Select a model"}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="end" alignItemWithTrigger={false}>
                            <SelectItem value={UNSELECTED_MODEL}>Select a model</SelectItem>
                            {account.models.map((item) => (
                              <SelectItem key={item.slug} value={item.slug}>
                                <span translate="no">{item.name}</span>
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      }
                    />
                  ) : null}
                </>
              ) : null}
              <div className="flex justify-end gap-2 px-4 py-2.5">
                <Button size="sm" variant="ghost" disabled={creating} onClick={() => setChoosing(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  data-rubato-builtin-create-submit=""
                  disabled={creating || (Boolean(accountId) && !account?.models.some((item) => item.slug === model))}
                  onClick={() => void create()}
                >
                  {creating ? <Spinner className="size-3.5" /> : null}
                  Create companion
                </Button>
              </div>
            </>
          ) : (
            <ExternalCompanionCreateForm
              onCancel={() => setChoosing(false)}
              onCreated={(id, tokens) => {
                setChoosing(false);
                onExternalCreated(id, tokens);
              }}
            />
          )}
        </SettingsGroup>
      ) : null}
    </div>
  );
}

// ── Model ─────────────────────────────────────────────────────────────────────────────────────

const COMPANION_AGY_EFFORTS = ["low", "medium", "high"] as const;
const COMPANION_AGY_XHIGH_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
const COMPANION_AGY_XHIGH_MODELS = new Set(["gemini-4-neon", "gemini-helium", "gemini-4-hydrogen"]);
const COMPANION_AGY_HIGH_DEFAULT_MODELS = new Set(["gemini-4-neon", "gemini-helium", "claude-opus-5-5", "claude-sonnet-5-5"]);

export function defaultCompanionAgyEffort(model: string): "medium" | "high" {
  const slug = model.trim().split("/").at(-1)?.toLowerCase() ?? "";
  return COMPANION_AGY_HIGH_DEFAULT_MODELS.has(slug) ? "high" : "medium";
}
const COMPANION_AGY_EFFORT_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
};

function CompanionModelSection({
  companion,
  environmentId,
  threadId,
}: {
  companion: CompanionChoice;
  environmentId: EnvironmentId | null;
  threadId: string | null;
}) {
  const providers = useAtomValue(primaryServerProvidersAtom);
  const settings = useAtomValue(primaryServerSettingsAtom);
  const [switching, setSwitching] = useState(false);
  const ko = useLanguage() === "ko";

  const rubatoEngine = (providers ?? []).find(
    (provider) =>
      provider.driver === "rubato-pi" &&
      provider.enabled &&
      provider.installed !== false &&
      provider.availability !== "unavailable",
  );
  const signedOut = signedOutCompanionAccounts(providers ?? [], settings?.providerInstances, settings?.rubatoAccountNames);
  const rubatoModels = (rubatoEngine?.models ?? []).filter((model) => isCompanionEngineModel(model.slug, signedOut));
  const geminiAccounts = companionModelAccounts(providers ?? [], settings?.providerInstances, signedOut);

  const active = companionModelSelectionForUi(companion.activeModelSelection);
  const activeBaseModel = active?.model ?? "";
  const effortValue = active?.options?.[0]?.value;
  const activeEffort = typeof effortValue === "string" ? effortValue : defaultCompanionAgyEffort(activeBaseModel);
  const activeValue = active ? `${active.instanceId}\u0000${activeBaseModel}` : "";
  const isActiveGemini = Boolean(
    active && (active.model.startsWith("agy/") || geminiAccounts.some((account) => account.instanceId === active.instanceId)),
  );
  const companionAgyEfforts = COMPANION_AGY_XHIGH_MODELS.has(activeBaseModel.split("/").at(-1)!)
    ? COMPANION_AGY_XHIGH_EFFORTS
    : COMPANION_AGY_EFFORTS;

  const switchTo = async (instanceId: string, model: string, effort?: string) => {
    if (environmentId === null || threadId === null || switching) return;
    setSwitching(true);
    try {
      const selection = effort
        ? { instanceId, model, options: [{ id: model.startsWith("agy/") ? "reasoningEffort" : "thought_level", value: effort }] }
        : { instanceId, model };
      await switchCompanionModelWithPrompt(environmentId, threadId, selection);
    } catch (cause) {
      reportError("The companion did not switch models", cause);
    } finally {
      setSwitching(false);
    }
  };

  const unavailable = threadId === null
    ? companion.settings.enabled
      ? (ko ? "대화방이 열리면 모델을 선택할 수 있습니다." : "You can choose a model once the room opens.")
      : (ko ? "모델을 선택하려면 먼저 컴패니언을 켜세요." : "Turn on the companion to choose a model.")
    : !rubatoModels.length && !geminiAccounts.length
      ? (ko ? "사용할 수 있는 모델이 없습니다. 계정 연결을 확인하세요." : "No models are available. Check your provider connection.")
      : null;
  const disabled = switching || environmentId === null || unavailable !== null;
  const activeModelLabel = (() => {
    if (!active) return null;
    if (rubatoEngine && active.instanceId === rubatoEngine.instanceId) {
      const found = rubatoModels.find((item) => item.slug === activeBaseModel);
      if (found) return found.name;
    }
    for (const account of geminiAccounts) {
      if (account.instanceId === active.instanceId) {
        const found = account.models.find((item) => item.slug === activeBaseModel);
        if (found) return found.name;
      }
    }
    return activeBaseModel || null;
  })();

  return (
    <Section
      id="rubato-companion-model"
      title="Model"
      footer={unavailable ?? "Choosing a new model asks whether to start fresh or continue this conversation."}
    >
      <Row
        title="Conversation model"
        control={
          <Select
            value={activeValue || null}
            disabled={disabled}
            onValueChange={(raw) => {
              if (typeof raw !== "string" || raw === activeValue) return;
              const sep = raw.indexOf("\u0000");
              if (sep < 1) return;
              const instanceId = raw.slice(0, sep);
              const model = raw.slice(sep + 1);
              const gemini = model.startsWith("agy/") || geminiAccounts.some((account) => account.instanceId === instanceId);
              const targetSlug = model.split("/").at(-1) ?? "";
              const defaultEffort = defaultCompanionAgyEffort(model);
              const nextEffort = gemini
                ? (isActiveGemini
                    ? (activeEffort === "xhigh" && !COMPANION_AGY_XHIGH_MODELS.has(targetSlug) ? "high" : activeEffort)
                    : defaultEffort)
                : undefined;
              void switchTo(instanceId, model, nextEffort);
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-auto min-w-44 max-w-64"
              aria-label="Conversation model"
              disabled={disabled}
            >
              <SelectValue>
                {activeModelLabel ? <span translate="no">{activeModelLabel}</span> : "Select a model"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {rubatoEngine && rubatoModels.length > 0 ? (
                <SelectGroup>
                  <SelectGroupLabel>
                    <span translate="no">Rubato</span>
                  </SelectGroupLabel>
                  {rubatoModels.map((model) => (
                    <SelectItem
                      key={`${rubatoEngine.instanceId}:${model.slug}`}
                      value={`${rubatoEngine.instanceId}\u0000${model.slug}`}
                    >
                      <span translate="no">{model.name}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
              {geminiAccounts.map((account) => (
                <SelectGroup key={account.instanceId}>
                  <SelectGroupLabel>
                    <span translate="no">{`Gemini · ${account.label}`}</span>
                  </SelectGroupLabel>
                  {account.models.map((model) => (
                    <SelectItem
                      key={`${account.instanceId}:${model.slug}`}
                      value={`${account.instanceId}\u0000${model.slug}`}
                    >
                      <span translate="no">{model.name}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {isActiveGemini && active ? (
        <Row
          title="Thinking effort"
          control={
            <Select
              value={activeEffort}
              disabled={disabled}
              onValueChange={(next) => {
                if (typeof next === "string" && next !== activeEffort) {
                  void switchTo(active.instanceId, activeBaseModel, next);
                }
              }}
            >
              <SelectTrigger size="sm" className="w-auto min-w-24" aria-label="Thinking effort" disabled={disabled}>
                <SelectValue>{COMPANION_AGY_EFFORT_LABELS[activeEffort] ?? activeEffort}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {companionAgyEfforts.map((level) => (
                  <SelectItem key={level} value={level}>
                    {COMPANION_AGY_EFFORT_LABELS[level] ?? level}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
    </Section>
  );
}

interface VoiceModelGroup {
  readonly label: string;
  readonly items: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
}

function voiceModelGroupLabel(slug: string, agyLabels?: ReadonlyMap<string, string | null>): string {
  const slash = slug.indexOf("/");
  const route = slash > 0 ? slug.slice(0, slash) : slug;
  if (route === "agy") {
    const parts = slug.split("/");
    const segment = parts.length >= 3 ? parts[1] : undefined;
    if (segment && segment !== "main" && segment !== "default") {
      const resolved = agyLabels?.get(segment);
      if (resolved === null) return "Antigravity";
      return `Antigravity · ${resolved ?? segment}`;
    }
    return "Antigravity";
  }
  return rubatoProviderLabel(route);
}

function buildCallVoiceModelGroups(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  settings: ServerSettings | null | undefined,
  fallbackModels: readonly CallVoiceModelOption[] | undefined,
  currentModel: string | null,
): { readonly groups: readonly VoiceModelGroup[]; readonly labelOf: (slug: string) => string } {
  const rubatoEngine = (providers ?? []).find(
    (provider) =>
      provider.driver === "rubato-pi" &&
      provider.enabled &&
      provider.installed !== false &&
      provider.availability !== "unavailable",
  );
  const signedOut = signedOutCompanionAccounts(providers ?? [], settings?.providerInstances, settings?.rubatoAccountNames);
  const rubatoModels = (rubatoEngine?.models ?? []).filter((model) => isCompanionEngineModel(model.slug, signedOut));
  const geminiAccounts = companionModelAccounts(providers ?? [], settings?.providerInstances, signedOut);
  const agyAliases = agyUnifiedAccountAliases(settings?.providerInstances, settings?.rubatoAccountNames);
  const agyLabels = new Map<string, string | null>();
  for (const route of agyAliases.values()) {
    agyLabels.set(route.alias, route.primary ? null : route.label);
    agyLabels.set(route.ownerInstanceId, route.primary ? null : route.label);
  }
  for (const account of geminiAccounts) {
    if (!agyLabels.has(account.instanceId)) {
      agyLabels.set(account.instanceId, account.label === AGY_CLI_ACCOUNT_LABEL ? null : account.label);
    }
  }

  const groups = new Map<string, Array<{ readonly slug: string; readonly name: string }>>();
  const names = new Map<string, string>();
  const add = (groupLabel: string, slug: string, name: string) => {
    if (names.has(slug)) return;
    names.set(slug, name);
    const list = groups.get(groupLabel) ?? [];
    list.push({ slug, name });
    groups.set(groupLabel, list);
  };

  for (const model of rubatoModels) {
    add(voiceModelGroupLabel(model.slug, agyLabels), model.slug, model.name);
  }
  for (const account of geminiAccounts) {
    const isPrimaryCli = account.label === AGY_CLI_ACCOUNT_LABEL;
    const aliasEntry = [...agyAliases.values()].find((entry) => entry.ownerInstanceId === account.instanceId);
    const displayLabel = aliasEntry ? (aliasEntry.primary ? null : aliasEntry.label) : (isPrimaryCli ? null : account.label);
    for (const model of account.models) {
      if (displayLabel === null) {
        const slug = `agy/${model.slug}`;
        if (names.has(`agy/main/${model.slug}`) || (aliasEntry && names.has(`agy/${aliasEntry.alias}/${model.slug}`))) continue;
        add("Antigravity", slug, model.name);
      } else {
        const slug = `agy/${account.instanceId}/${model.slug}`;
        if (names.has(`agy/${displayLabel}/${model.slug}`) || (aliasEntry && names.has(`agy/${aliasEntry.alias}/${model.slug}`))) continue;
        add(`Antigravity · ${displayLabel}`, slug, model.name);
      }
    }
  }
  if (groups.size === 0 && fallbackModels?.length) {
    for (const entry of fallbackModels) {
      add(entry.group ?? voiceModelGroupLabel(entry.model, agyLabels), entry.model, entry.name);
    }
  }
  if (currentModel && !names.has(currentModel)) {
    const shortName = currentModel.split("/").at(-1) ?? currentModel;
    add(voiceModelGroupLabel(currentModel, agyLabels), currentModel, shortName);
  }

  return {
    groups: [...groups.entries()].map(([label, items]) => ({ label, items })),
    labelOf: (slug: string) => names.get(slug) ?? slug,
  };
}

function CompanionCallSettingsSection({
  companion,
  busy,
  save,
}: {
  companion: CompanionChoice;
  busy: boolean;
  save: (patch: CompanionSettingsPatch) => Promise<boolean>;
}) {
  const providers = useAtomValue(primaryServerProvidersAtom);
  const serverSettings = useAtomValue(primaryServerSettingsAtom);
  const call = companion.settings.call;
  const voiceModel = call.voiceModel ?? null;
  const { groups, labelOf } = buildCallVoiceModelGroups(
    providers,
    serverSettings,
    companion.callVoiceModels,
    voiceModel?.model ?? null,
  );
  const voiceModelEfforts = companion.voiceModelEfforts ?? DEFAULT_VOICE_MODEL_EFFORTS;

  return (
    <Section
      id="rubato-companion-call"
      title="Voice calls"
      footer={
        voiceModel
          ? "Actions and heavy work still hand off to your main conversation seamlessly."
          : "A dedicated voice-call model answers faster without disturbing your main conversation."
      }
    >
      <Row
        id="rubato-companion-call-voice-model"
        title="Voice-call model"
        description={
          voiceModel
            ? "Handles live voice replies while keeping your main conversation untouched"
            : "Uses the conversation model during calls"
        }
        control={
          <Select
            value={voiceModel?.model ?? SAME_AS_CHAT_VOICE_MODEL}
            disabled={busy}
            onValueChange={(next) => {
              if (typeof next !== "string") return;
              if (next === SAME_AS_CHAT_VOICE_MODEL) {
                if (voiceModel !== null) void save({ call: { voiceModel: null } });
                return;
              }
              if (next === voiceModel?.model) return;
              void save({ call: { voiceModel: { model: next, effort: voiceModel?.effort ?? "medium" } } });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-auto min-w-44 max-w-64"
              aria-label="Voice-call model"
              disabled={busy}
            >
              <SelectValue>
                {voiceModel ? <span translate="no">{labelOf(voiceModel.model)}</span> : "Same as chat"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value={SAME_AS_CHAT_VOICE_MODEL}>Same as chat</SelectItem>
              {groups.map((group) => (
                <SelectGroup key={group.label}>
                  <SelectGroupLabel>
                    <span translate="no">{group.label}</span>
                  </SelectGroupLabel>
                  {group.items.map((item) => (
                    <SelectItem key={item.slug} value={item.slug}>
                      <span translate="no">{item.name}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {voiceModel ? (
        <Row
          id="rubato-companion-call-voice-effort"
          title="Voice-call thinking effort"
          description="Applies only to the voice-call model; your main conversation stays unchanged"
          control={
            <Select
              value={voiceModel.effort}
              disabled={busy}
              onValueChange={(next) => {
                if (typeof next === "string" && next !== voiceModel.effort) {
                  void save({ call: { voiceModel: { model: voiceModel.model, effort: next as VoiceModelEffort } } });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-28"
                aria-label="Voice-call thinking effort"
                disabled={busy}
              >
                <SelectValue>{VOICE_MODEL_EFFORT_LABELS[voiceModel.effort] ?? voiceModel.effort}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {voiceModelEfforts.map((effort) => (
                  <SelectItem key={effort} value={effort}>
                    {VOICE_MODEL_EFFORT_LABELS[effort] ?? effort}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ) : (
        <Row
          id="rubato-companion-call-effort"
          title="Thinking level on calls"
          description="Less thinking answers sooner"
          control={
            <Select
              value={call.effort}
              disabled={busy}
              onValueChange={(next) => {
                if (typeof next === "string") void save({ call: { effort: next as CallEffort } });
              }}
            >
              <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Thinking level on calls" disabled={busy}>
                <SelectValue>{CALL_EFFORT_LABELS[call.effort]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {(companion.callEfforts ?? (Object.keys(CALL_EFFORT_LABELS) as CallEffort[])).map((effort) => (
                  <SelectItem key={effort} value={effort}>
                    {CALL_EFFORT_LABELS[effort]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      )}
    </Section>
  );
}

// ── Who it is · what it knows ─────────────────────────────────────────────────────────────────

/** "Who it is" or "What it knows about me", in the companion's own words. */
function SummarySection({
  id,
  title,
  card,
  labels,
  loaded,
  waitingText,
  onTalk,
  onSumUp,
  onFullText,
  canTalk,
}: {
  id: string;
  title: string;
  card: CompanionSummaries["who"] | undefined;
  labels: Record<string, string>;
  loaded: boolean;
  waitingText: string;
  onTalk: () => void;
  onSumUp: () => void;
  onFullText: () => void;
  canTalk: boolean;
}) {
  if (!canTalk && !card?.rows.length) {
    return (
      <RubatoInactiveRow
        title={<span translate="no">{title}</span>}
        trailing={<Button size="xs" variant="ghost" onClick={onFullText}>Full text</Button>}
      />
    );
  }
  return (
    <Section
      id={id}
      title={<span translate="no">{title}</span>}
      aside={
        <>
          <Button size="xs" variant="ghost" onClick={onFullText}>
            Full text
          </Button>
          {loaded && !card ? (
            <Button size="xs" variant="outline" disabled={!canTalk} onClick={onSumUp}>
              <MessageCircleIcon aria-hidden="true" className="size-3.5" />
              Ask it to sum up
            </Button>
          ) : (
            <Button size="xs" variant="outline" disabled={!canTalk} onClick={onTalk}>
              <MessageCircleIcon aria-hidden="true" className="size-3.5" />
              Change by talking
            </Button>
          )}
        </>
      }
    >
      {!loaded ? (
        <div className="flex px-4 py-2.5">
          <Spinner className="size-4" />
        </div>
      ) : card && card.rows.length > 0 ? (
        card.rows.map((row) => (
          <div key={row.key} className="flex gap-4 px-4 py-2.5 text-[13px] leading-[18px]">
            <span className="w-28 shrink-0 text-muted-foreground">{labels[row.key] ?? row.key}</span>
            <span className="min-w-0 flex-1 text-foreground" translate="no">
              {row.text}
            </span>
          </div>
        ))
      ) : (
        <p className="px-4 py-2.5 text-[13px] text-muted-foreground">{waitingText}</p>
      )}
    </Section>
  );
}

/** The two cards' text; read once per visit and again every half minute while the page shows. */
function useSummaries(environmentId: EnvironmentId | null, companionId: string) {
  const [summaries, setSummaries] = useState<CompanionSummaries | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (environmentId === null) return;
    let alive = true;
    const load = async () => {
      try {
        const next = await rubatoCompanion.summaries(environmentId, companionId);
        if (alive) setSummaries(next);
      } catch {
        // A server without summaries shows the cards as not written yet.
      }
      if (alive) setLoaded(true);
    };
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [environmentId, companionId]);
  return { summaries, loaded };
}

// ── Connections ───────────────────────────────────────────────────────────────────────────────

const HELD_KIND = (message: TelegramHeldMessage): string =>
  message.target?.name ?? message.target?.chatId ?? "you";

/** The messenger's state for this companion, polled while the page is open; null while the product runs none. */
function useTelegram(environmentId: EnvironmentId | null) {
  const [telegram, setTelegram] = useState<TelegramStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const apply = useCallback((next: { telegram: TelegramStatus }) => {
    setTelegram(next.telegram);
    setError(null);
  }, []);
  useEffect(() => {
    if (environmentId === null) return;
    let alive = true;
    let timer: number | undefined;
    const load = async () => {
      try {
        const next = await rubatoCompanion.telegram(environmentId);
        if (!alive) return;
        if (next.telegram === null) {
          setOff(true);
          window.clearInterval(timer);
          return;
        }
        apply({ telegram: next.telegram });
      } catch (cause) {
        console.error("[RubatoCompanionSettings] load telegram status failed", cause);
        if (alive) {
          setError(uiText("Could not load Telegram status. Try again in a moment."));
        }
      }
    };
    void load();
    timer = window.setInterval(() => void load(), 3_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [environmentId, apply]);
  useEffect(() => {
    if (telegram?.handoff.error) {
      console.error("[RubatoCompanionSettings] Telegram error", telegram.handoff.error);
    }
  }, [telegram?.handoff.error]);
  const run = async (work: () => Promise<{ telegram: TelegramStatus }>) => {
    setBusy(true);
    try {
      apply(await work());
    } catch (cause) {
      reportError("Could not change the Telegram connection", cause);
    }
    setBusy(false);
  };
  return { telegram, busy, error, off, run };
}

/** Telegram's own rows, opened in place under the Telegram row of the same card. */
function TelegramDetails({
  environmentId,
  title,
  botName,
  telegram,
  busy,
  run,
}: {
  environmentId: EnvironmentId | null;
  /** The name as the page shows it. */
  title: string;
  /** The companion's own name, which its new bot takes. */
  botName: string;
  telegram: TelegramStatus;
  busy: boolean;
  run: (work: () => Promise<{ telegram: TelegramStatus }>) => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const made = telegram.bot.token != null;
  const paired = telegram.pairing.status === "paired";
  const waiting = telegram.pairing.status === "pending";
  return (
    <>
      <Row
        id="rubato-companion-telegram-enabled"
        data-rubato-companion-telegram=""
        title="Telegram"
        description={`Talk to ${title} from your own Telegram chat. Anything ${title} writes to someone else waits here for you.`}
        control={
          <Switch
            aria-label="Telegram"
            checked={telegram.settings.enabled}
            disabled={busy}
            onCheckedChange={(next) => void run(() => rubatoCompanion.saveTelegramSettings(environmentId, { enabled: next }))}
          />
        }
      />
      {!made ? (
        <>
          <Row
            id="rubato-companion-telegram-token"
            title="Paste the token @BotFather gave you"
            description="In Telegram, open @BotFather, send /newbot, answer its two questions, and paste the token it sends back here."
          >
            <div className="mt-2 flex items-center gap-2">
              <Input
                aria-label="Telegram bot token"
                className="h-8 flex-1"
                placeholder="123456789:AA…"
                value={token}
                disabled={busy}
                onChange={(event) => setToken(event.target.value)}
              />
              <Button size="sm" disabled={busy || token.trim() === ""}
                onClick={() => void run(() => rubatoCompanion.setTelegramToken(environmentId, token.trim()))}>
                {busy ? <Spinner className="size-3.5" /> : null}
                Save
              </Button>
            </div>
          </Row>
          {telegram.botCreation?.available ? (
            <Row
              id="rubato-companion-telegram-create"
              title="Or let Rubato make it"
              description="Rubato asks @BotFather from your own Telegram account and keeps the token. Nothing for you to do in Telegram."
              control={
                <Button size="sm" variant="outline" disabled={busy}
                  onClick={() => void run(() => rubatoCompanion.createTelegramBot(environmentId, botName))}>
                  {busy ? <Spinner className="size-3.5" /> : null}
                  Create the bot
                </Button>
              }
            />
          ) : null}
        </>
      ) : (
        <Row
          id="rubato-companion-telegram-bot"
          title={telegram.bot.name ?? `${title}'s bot`}
          description={telegram.bot.username ? `@${telegram.bot.username}` : `The bot Rubato made for ${title}.`}
          control={
            telegram.bot.token ? (
              <span className="text-xs text-muted-foreground tabular-nums" translate="no">
                {telegram.bot.token}
              </span>
            ) : null
          }
        />
      )}
      {telegram.handoff.error ? (
        <Row
          id="rubato-companion-telegram-error"
          title={<span className="text-destructive-foreground">The last Telegram request failed</span>}
          description={uiText("Could not connect Telegram. Check your bot token and try again.")}
        />
      ) : null}
      {made && !paired ? (
        <Row
          id="rubato-companion-telegram-pair"
          title="Pair your chat"
          description={
            waiting
              ? "Open the bot in Telegram and send it this code. Send it before the code is replaced."
              : "Only the chat that sends this code becomes yours; nothing else counts as you."
          }
          control={
            <>
              {waiting && telegram.pairing.code ? (
                <RubatoStatusTag tone="outline" className="tabular-nums">
                  <span translate="no">{telegram.pairing.code}</span>
                </RubatoStatusTag>
              ) : null}
              <Button size="sm" disabled={busy} onClick={() => void run(() => rubatoCompanion.pairTelegram(environmentId))}>
                {waiting ? "New code" : "Pair"}
              </Button>
            </>
          }
        />
      ) : null}
      {paired ? (
        <Row
          id="rubato-companion-telegram-chat"
          title="Your chat"
          description={telegram.pairing.chat?.name ?? telegram.pairing.chat?.chatId ?? ""}
          control={
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void run(() => rubatoCompanion.unpairTelegram(environmentId))}>
              Unpair
            </Button>
          }
        />
      ) : null}
      <Row
        id="rubato-companion-telegram-approval"
        title="Hold messages to others"
        description={`Anything ${title} writes to someone other than you waits here, and in your Telegram chat, until you approve it.`}
        control={
          <Switch
            aria-label="Hold messages to others"
            checked={telegram.settings.approvalRequired}
            disabled={busy}
            onCheckedChange={(next) => void run(() => rubatoCompanion.saveTelegramSettings(environmentId, { approvalRequired: next }))}
          />
        }
      />
    </>
  );
}

/**
 * Example lines shown as a placeholder when `approval.askFirst` is blank (the default in
 * companion.mjs `DEFAULT_ASK_FIRST`). The field starts empty; users can add their own rules anytime.
 */
const ASK_FIRST_PLACEHOLDER: Record<"en" | "ko", string> = {
  en: [
    "Optional — leave blank to only ask before outbound actions. Examples:",
    "- Screens and design: screens, wording, anything users see",
    "- Hard-to-reverse changes: billing, database schema, or public APIs",
    "- Forks with a large difference in cost or time",
  ].join("\n"),
  ko: [
    "비워두면 바깥으로 나가는 일만 먼저 묻습니다. 예:",
    "- 화면과 디자인: 화면, 문구, 사용자에게 보이는 내용",
    "- 되돌리기 힘든 변경: 결제, 데이터베이스 구조, 외부에 공개하는 API",
    "- 비용이나 시간이 크게 갈리는 갈림길",
  ].join("\n"),
};

/** What the companion approves for the person, and what it asks first (settings approval.askFirst; intent segno-lead-depth). */
function AskFirstSection({
  settings,
  busy,
  language,
  save,
}: {
  settings: CompanionSettings;
  busy: boolean;
  language: "en" | "ko";
  save: (patch: CompanionSettingsPatch) => Promise<boolean>;
}) {
  const own = settings.approval?.askFirst ?? null;
  const current = own ?? "";
  const [draft, setDraft] = useState(current);
  useEffect(() => setDraft(current), [current]);
  const changed = draft.trim() !== current.trim();
  const hasCustom = own !== null && own.trim() !== "";
  const store = (text: string | null) =>
    save({ approval: { askFirst: text === null || text.trim() === "" ? null : text } });
  return (
    <Section
      id="rubato-companion-ask-first"
      title="What it approves for you"
      footer="Asking it in conversation changes this text too."
    >
      <Row
        id="rubato-companion-ask-first-outside"
        title="Anything sent outside"
        description="Messages, releases, payments and deletions"
        control={<span className="text-[13px] text-muted-foreground">Always asks</span>}
      />
      <Row
        id="rubato-companion-ask-first-list"
        title="Ask me first"
        description="One per line. The companion asks you before approving changes that touch these."
      >
        <div className="mt-3 flex flex-col gap-2">
          <Textarea
            className="min-h-36"
            value={draft}
            placeholder={ASK_FIRST_PLACEHOLDER[language]}
            aria-label="Ask me first"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            {hasCustom ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void store(null)}>
                <RotateCcwIcon className="size-3.5" />
                Back to default
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" disabled={busy || !changed} onClick={() => setDraft(current)}>
              Discard
            </Button>
            <Button size="sm" disabled={busy || !changed} onClick={() => void store(draft)}>
              Save
            </Button>
          </div>
        </div>
      </Row>
    </Section>
  );
}

function telegramState(telegram: TelegramStatus): string {
  if (telegram.bot.token == null) return "No bot yet";
  if (telegram.pairing.status === "paired") return telegram.settings.enabled ? "Connected" : "Off";
  if (telegram.pairing.status === "pending") return "Waiting for the code";
  return "Not paired";
}

function ConnectionsSection({ companion, title }: { companion: CompanionChoice; title: string }) {
  const environmentId = useReadyEnvironmentId();
  const { telegram, busy, error, off, run } = useTelegram(environmentId);
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceKey, setVoiceKey] = useState("");
  const showTelegram = companion.telegram === true && telegram !== null;
  const showVoice = telegram !== null;
  const waiting = telegram?.waiting ?? [];
  return (
    <Section id="rubato-companion-connections" title="Connections">
      {error && !off ? (
        <Row title={<span className="text-destructive-foreground">Could not read the Telegram connection</span>} description={error} />
      ) : null}
      {showTelegram ? (
        <Row
          id="rubato-companion-telegram"
          title="Telegram"
          description={telegramState(telegram)}
          control={
            <>
              {waiting.length > 0 ? (
                <RubatoStatusTag tone="warning" className="tabular-nums">
                  {waiting.length}
                </RubatoStatusTag>
              ) : null}
              <Button size="xs" variant="outline" aria-expanded={telegramOpen} onClick={() => setTelegramOpen((value) => !value)}>
                {telegramOpen ? "Close" : telegram.bot.token == null ? "Connect" : "Manage"}
              </Button>
            </>
          }
        />
      ) : null}
      {showTelegram && telegramOpen ? (
        <TelegramDetails environmentId={environmentId} title={title} botName={companion.title} telegram={telegram} busy={busy} run={run} />
      ) : null}
      {showVoice ? (
        <Row
          id="rubato-companion-voice"
          title="Its voice"
          description={
            <>
              Fish Audio · <span translate={telegram.settings.voice?.voiceId ? "no" : undefined}>{telegram.settings.voice?.voiceId ?? "Not chosen"}</span>
            </>
          }
          control={
            <Button size="xs" variant="outline" aria-expanded={voiceOpen} onClick={() => setVoiceOpen((value) => !value)}>
              {voiceOpen ? "Close" : "Change"}
            </Button>
          }
        />
      ) : null}
      {showVoice && voiceOpen ? (
        <Row
          data-rubato-companion-voice=""
          title="Fish Audio key"
          description={`Voice replies speak in this Fish Audio voice. Ask ${title} to pick or change it.`}
          control={
            <span className="text-xs text-muted-foreground">
              {telegram.fishKey ? <span translate="no">{telegram.fishKey}</span> : "Not set"}
            </span>
          }
        >
          <div className="mt-2 flex items-center gap-2">
            <Input
              aria-label="Fish Audio API key"
              className="h-8 flex-1"
              value={voiceKey}
              disabled={busy}
              onChange={(event) => setVoiceKey(event.target.value)}
            />
            <Button size="sm" disabled={busy || voiceKey.trim() === ""}
              onClick={() => void run(async () => {
                const next = await rubatoCompanion.setVoiceKey(environmentId, voiceKey.trim());
                setVoiceKey("");
                return next;
              })}>
              Save
            </Button>
          </div>
        </Row>
      ) : null}
      {companion.calls ? (
        <Row
          id="rubato-companion-calls"
          title="Calls"
          description="Takes calls on your phone"
          control={<span className="text-[13px] text-muted-foreground">On</span>}
        />
      ) : null}
      {!showTelegram && !showVoice && !companion.calls ? (
        <p className="px-4 py-2.5 text-[13px] text-muted-foreground">Nothing connected yet.</p>
      ) : null}
      {/* Messages to other people wait here until the person decides, whether or not the rows are open. */}
      {waiting.map((message) => (
        <Row
          key={message.id}
          id={`rubato-companion-telegram-held-${message.id}`}
          title={`For ${HELD_KIND(message)}`}
          description={message.text}
          control={
            <>
              <Button size="xs" variant="outline" disabled={busy}
                onClick={() => void run(() => rubatoCompanion.decideTelegram(environmentId, message.id, "reject"))}>
                Reject
              </Button>
              <Button size="xs" disabled={busy}
                onClick={() => void run(() => rubatoCompanion.decideTelegram(environmentId, message.id, "approve"))}>
                Approve
              </Button>
            </>
          }
        />
      ))}
    </Section>
  );
}

// ── The page ──────────────────────────────────────────────────────────────────────────────────

function CompanionHostSection() {
  const environments = useEnvironments();
  const { primaryEnvironmentId, configuredHostId, resolvedHostId, remoteOffline } = useCompanionHost();
  const [switching, setSwitching] = useState(false);
  const candidates = environments.map((env) => ({
    id: env.id,
    label: env.label ?? env.descriptor?.label ?? null,
    connected: env.connection?.phase === "connected",
  }));
  if (candidates.length <= 1 && configuredHostId === null) return null;
  const selectedValue = configuredHostId ?? primaryEnvironmentId ?? "";
  const handleChange = async (value: string | null) => {
    if (!value || value === selectedValue || switching) return;
    setSwitching(true);
    try {
      await switchCompanionHost(value as EnvironmentId, primaryEnvironmentId, resolvedHostId);
      const label = companionHostLabel(value, primaryEnvironmentId, candidates, uiText("This device"));
      toastManager.add({
        type: "success",
        title: uiText("Companion host updated"),
        description: label,
      });
    } catch (cause) {
      reportError("Could not switch companion host", cause);
    } finally {
      setSwitching(false);
    }
  };
  return (
    <RubatoGroupedCard data-rubato-companion-host="">
      <SettingsRow
        title={uiText("Execution host")}
        description={
          remoteOffline
            ? uiText("Selected remote host is offline. Companion stays paused here until it reconnects.")
            : uiText("Live companion data stays on the selected host. Switching pauses the previous host without deleting data.")
        }
        control={
          <Select value={selectedValue} onValueChange={(next) => void handleChange(next)} disabled={switching}>
            <SelectTrigger size="sm" className="min-w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {candidates.map((env) => (
                <SelectItem key={env.id} value={env.id} disabled={!env.connected && env.id !== selectedValue}>
                  <span>{companionHostLabel(env.id, primaryEnvironmentId, candidates, uiText("This device"))}</span>
                  {!env.connected ? <span className="ml-2 text-xs text-muted-foreground">{uiText("Offline")}</span> : null}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </RubatoGroupedCard>
  );
}

export function RubatoCompanionSettingsPanel() {
  const { companions, selectedId } = useRubatoCompanion();
  const { companions: externalCompanions, selectedId: externalSelectedId } =
    useRubatoExternalCompanions();
  const [oneTimeTokens, setOneTimeTokens] = useState<{
    readonly companionId: string;
    readonly tokens: ExternalCompanionTokens;
  } | null>(null);
  const selected = companions.find((item) => item.id === selectedId) ?? companions[0];
  const selectedExternal =
    externalCompanions.find((item) => item.id === externalSelectedId) ?? null;
  const activeTokens =
    selectedExternal !== null && oneTimeTokens?.companionId === selectedExternal.id
      ? oneTimeTokens.tokens
      : null;
  return (
    // One column across the settings pane: the companions above, the selected one's sections below.
    <div id="rubato-companion" data-rubato-companion-page="" className="flex min-w-0 flex-col gap-5">
      <CompanionHostSection />
      <CompanionStrip
        companions={companions}
        selected={selected}
        externalCompanions={externalCompanions}
        selectedExternal={selectedExternal}
        onExternalCreated={(id, tokens) =>
          setOneTimeTokens(tokens ? { companionId: id, tokens } : null)
        }
      />
      {selectedExternal ? (
        <ExternalCompanionDetail
          key={selectedExternal.id}
          companion={selectedExternal}
          oneTimeTokens={activeTokens}
          onTokensChange={(tokens) =>
            setOneTimeTokens(tokens ? { companionId: selectedExternal.id, tokens } : null)
          }
        />
      ) : selected ? (
        <CompanionDetail key={selected.id} companion={selected} />
      ) : (
        <div className="flex items-center gap-2 px-4 py-6 text-muted-foreground text-sm">
          <Spinner className="size-4" />
          <span>Reading the companion</span>
        </div>
      )}
    </div>
  );
}

/** The built-in companion stays; every other one can leave the list from here. */
const DEFAULT_COMPANION_ID = "segno";

function DeleteCompanionCard({ companion, name }: { companion: CompanionChoice; name: string }) {
  const environmentId = useReadyEnvironmentId();
  const [deleting, setDeleting] = useState(false);
  const madeInApp = companion.madeInApp === true;
  const remove = async () => {
    if (environmentId === null || deleting) return;
    const message = madeInApp
      ? uiText(`Delete ${name}? It leaves your companions and its app folder is deleted, with its memory and records.`)
      : uiText(`Remove ${name} from Rubato? It leaves your companions; its own folder stays on disk as it is.`);
    const answer = requestConfirmDialog(message, { variant: "destructive" });
    const confirmed = answer ? await answer : window.confirm(message);
    if (!confirmed) return;
    setDeleting(true);
    try {
      const result = await deleteCompanion(environmentId, companion.id);
      toastManager.add({
        type: "success",
        title: madeInApp ? `Deleted ${name}` : `Removed ${name}`,
        ...(result.removedHome ? { description: uiText("Its app folder was deleted too.") } : {}),
      });
    } catch (cause) {
      reportError(`Could not delete ${name}`, cause);
      setDeleting(false);
    }
  };
  return (
    <RubatoGroupedCard data-rubato-companion-delete="">
      <SettingsRow
        id="rubato-companion-delete"
        title={madeInApp ? "Delete companion" : "Remove from Rubato"}
        description={madeInApp ? "Removes it from the list and deletes its app folder." : "Removes it from the list; its folder on disk stays untouched."}
        control={
          <Button size="sm" variant="outline" className="text-destructive-foreground" disabled={deleting || environmentId === null} onClick={() => void remove()}>
            {deleting ? <Spinner className="size-3.5" /> : null}
            {madeInApp ? "Delete…" : "Remove…"}
          </Button>
        }
      />
    </RubatoGroupedCard>
  );
}

export function CompanionDreamSettings({ companion }: { companion: CompanionChoice }) {
  const environmentId = useReadyEnvironmentId();
  const state = useDreamCenter(environmentId);
  const target = state.center?.targets.find((item) => item.kind === "companion" && item.companionId === companion.id);
  return (
    <Section id="rubato-companion-dream" title="Memory (Dream)" aside={<DreamLink />}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        {state.centerFailed ? <span>Could not read dream status</span> : <DreamStamp target={target} />}
        <DreamNow environmentId={environmentId} state={state} companionId={companion.id} />
      </div>
      <CompanionUpkeep key={companion.id} companion={companion} state={state} />
    </Section>
  );
}

function CompanionDetail({ companion }: { companion: CompanionChoice }) {
  const environmentId = useReadyEnvironmentId();
  const language = useLanguage();
  const openRoom = useOpenCompanionRoom();
  // Its name as the page shows it ("New companion" in the interface's language), for phrases built here.
  const name = useUiText(companion.title);
  const threadId = companion.settings.enabled && environmentId !== null ? companion.threadId : null;
  const [pieces, setPieces] = useState<CompanionPiece[] | null>(null);
  const [reviewSupported, setReviewSupported] = useState<boolean>(companion.id === DEFAULT_COMPANION_ID || companion.madeInApp === true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewPending, setReviewPending] = useState(false);
  const reviewPollsRef = useRef(0);
  const [hasServerReviewStatus, setHasServerReviewStatus] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  // "Full text" opens Advanced at the card's piece.
  const [focusPiece, setFocusPiece] = useState<{ id: CompanionPieceId; at: number } | null>(null);
  const { summaries, loaded } = useSummaries(environmentId, companion.id);

  const loadPieces = useCallback(async () => {
    if (environmentId === null) return;
    try {
      const response = await rubatoCompanion.pieces(environmentId);
      setPieces(response.pieces);
      if (typeof response.reviewSupported === "boolean") {
        setReviewSupported(response.reviewSupported);
      }
      if (response.reviewRequested !== undefined) {
        setHasServerReviewStatus(true);
        setReviewPending(response.reviewRequested !== null);
        if (response.reviewRequested === null) reviewPollsRef.current = 0;
      }
      setError(null);
    } catch (cause) {
      console.error("[RubatoCompanionSettings] load companion notes failed", cause);
      setError(uiText("Could not load companion notes. Try again in a moment."));
    }
  }, [environmentId]);
  useEffect(() => {
    void loadPieces();
  }, [loadPieces]);

  /** Resolves true when the engine kept the change, false when it refused it (the toast says why). */
  const save = async (patch: CompanionSettingsPatch): Promise<boolean> => {
    setBusy(true);
    let kept = false;
    try {
      acceptCompanionStatus(await rubatoCompanion.saveSettings(environmentId, patch));
      kept = true;
    } catch (cause) {
      reportError("Could not save the companion settings", cause);
    }
    setBusy(false);
    return kept;
  };
  const savePiece = async (id: CompanionPieceId, text: string) => {
    setBusy(true);
    try {
      setPieces((await rubatoCompanion.savePiece(environmentId, id, text)).pieces);
    } catch (cause) {
      reportError("Could not save the piece", cause);
    }
    setBusy(false);
  };
  const acknowledgePiece = async (id: CompanionPieceId) => {
    setBusy(true);
    try {
      setPieces((await rubatoCompanion.acknowledgeUpdate(environmentId, id)).pieces);
    } catch (cause) {
      reportError("Could not keep the current piece", cause);
    }
    setBusy(false);
  };
  const reviewPersona = async () => {
    setBusy(true);
    try {
      const next = await rubatoCompanion.reviewPersona(environmentId);
      setPieces(next.pieces);
      setReviewPending(true);
      reviewPollsRef.current = 0;
      toastManager.add({
        type: "info",
        title: `${name} will look at it`,
        description: "It reads your file and Rubato's, then tells you what it recommends. Nothing changes until you say so.",
      });
    } catch (cause) {
      reportError(`Could not ask ${name} to review`, cause);
    }
    setBusy(false);
  };

  // While a review is on its way, read the pieces again until the companion has seen the new default.
  useEffect(() => {
    if (!reviewPending) return;
    const timer = window.setInterval(() => {
      reviewPollsRef.current += 1;
      if (!hasServerReviewStatus && reviewPollsRef.current >= 10) {
        setReviewPending(false);
        return;
      }
      void loadPieces();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [reviewPending, hasServerReviewStatus, loadPieces]);
  useEffect(() => {
    if (focusPiece === null) return;
    const frame = window.requestAnimationFrame(() =>
      document.getElementById(`rubato-companion-piece-${focusPiece.id}`)?.scrollIntoView?.({ behavior: "smooth", block: "start" }),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [focusPiece, pieces]);

  const talk = (draft?: CompanionDraft) => void openRoom(threadId, draft === undefined ? undefined : companionDraft(draft, language));
  const fullText = (id: CompanionPieceId) => {
    setAdvanced(true);
    setFocusPiece({ id, at: Date.now() });
  };

  const settings = companion.settings;
  const enabled = settings.enabled === true;
  const enableLabel = language === "ko" ? `${name} 켜기` : `Turn ${name} on`;
  const meta = [
    companion.profile?.callsUser ? companionLine("calls-user", companion.profile.callsUser, language) : null,
    sinceLine(companion.profile?.since, language),
  ].filter((part): part is string => part !== null);

  return (
    <div data-rubato-companion-detail={companion.id} className="flex min-w-0 flex-col gap-7">
      <div className="flex min-w-0 flex-col gap-2.5">
        <SettingsGroup data-rubato-companion-profile="">
          <div className="flex flex-wrap items-center gap-4 px-[var(--rb-card-inset)] py-[var(--rb-row-pad-y)]">
            <RubatoCompanionPicture
              companion={companion}
              environmentId={environmentId}
              size="compact"
              onAskToDraw={() => talk("draw")}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span translate="no" className="truncate font-semibold text-[17px] leading-6 text-foreground">{name}</span>
                {threadId !== null ? (
                  <Button size="sm" variant="outline" onClick={() => talk()}>
                    <MessageCircleIcon aria-hidden="true" className="size-3.5" />
                    Talk
                  </Button>
                ) : enabled ? <Spinner className="size-3.5" /> : null}
              </div>
              {meta.length > 0 ? (
                <p className="truncate text-muted-foreground text-xs" translate="no">
                  {meta.join(" · ")}
                </p>
              ) : companion.onboarding ? (
                <p className="truncate text-muted-foreground text-xs">Getting to know you</p>
              ) : null}
            </div>
            <label className="flex min-w-0 max-w-full items-center gap-2 text-[13px] leading-[18px]">
              <span translate="no" className="truncate">{enableLabel}</span>
              <Switch
                aria-label={enableLabel}
                checked={enabled}
                disabled={busy}
                onCheckedChange={(next) => void save({ enabled: next })}
              />
            </label>
          </div>
        </SettingsGroup>
        <CompanionModelSection companion={companion} environmentId={environmentId} threadId={threadId} />
        <RubatoCompanionIconSetting key={companion.id} companion={companion} environmentId={environmentId}
          onAsk={threadId === null ? undefined : () => talk("draw-icon")} />
      </div>

      <SummarySection
        id="rubato-companion-who"
        title={companionLine("who-title", name, language)}
        card={summaries?.who}
        labels={WHO_ROWS}
        loaded={loaded}
        waitingText="No summary yet."
        canTalk={threadId !== null}
        onTalk={() => talk("who")}
        onSumUp={() => talk("sum-up-who")}
        onFullText={() => fullText("soul")}
      />
      <SummarySection
        id="rubato-companion-me"
        title={companionLine("me-title", name, language)}
        card={summaries?.me}
        labels={ME_ROWS}
        loaded={loaded}
        waitingText="No summary yet."
        canTalk={threadId !== null}
        onTalk={() => talk("me")}
        onSumUp={() => talk("sum-up-me")}
        onFullText={() => fullText("user")}
      />

      {companion.calls ? <CompanionCallSettingsSection companion={companion} busy={busy} save={save} /> : null}

      <AskFirstSection settings={settings} busy={busy} language={language} save={save} />

      <Section id="rubato-companion-life" title="Life">
        <Row
          id="rubato-companion-reach-out"
          title="Reach out"
          description="Checks in between chats when something comes up. Ask it to adjust timing or quiet hours."
          control={
            <Switch
              aria-label="Reach out"
              checked={settings.heartbeat.enabled}
              disabled={busy}
              onCheckedChange={(next) => void save({ heartbeat: { enabled: next } })}
            />
          }
        />
        <Row
          id="rubato-companion-schedule"
          title="Keeping your schedule"
          description={
            settings.schedule.sources.length === 0 ? (
              "No calendar yet. Tell it where yours is."
            ) : (
              <span translate="no">{settings.schedule.sources.map((source) => source.name ?? source.location).join(", ")}</span>
            )
          }
        />
      </Section>

      <ConnectionsSection companion={companion} title={name} />

      {settings.dream ? <CompanionDreamSettings key={companion.id} companion={companion} /> : null}

      <section data-rubato-companion-advanced="">
        <RubatoInactiveSection
          title="Advanced"
          open={advanced}
          onOpenChange={setAdvanced}
        >
          <div id="rubato-companion-prompt" className={INSET_DIVIDED}>
            {error ? (
              <SettingsRow title={<span className="text-destructive-foreground">Could not read the companion</span>} description={error} />
            ) : null}
            {pieces === null && !error ? (
              <SettingsRow title="Reading the prompt" control={<Spinner className="size-4" />} />
            ) : null}
            {reviewSupported ? (
              <>
                <SettingsRow
                  id="rubato-companion-auto-prompt-updates"
                  title="Automatic prompt update proposals"
                  description="Automatically propose updates when Rubato's default prompts change. You can still request a review manually anytime."
                  control={
                    <Switch
                      aria-label="Automatic prompt update proposals"
                      checked={settings.prompts?.autoProposeUpdates !== false}
                      disabled={busy}
                      onCheckedChange={(next) => void save({ prompts: { autoProposeUpdates: next } })}
                    />
                  }
                />
                <SettingsRow
                  id="rubato-companion-review"
                  title="Rubato's defaults"
                  description={`When Rubato changes who ${name} is by default, ${name} compares it with your own file and tells you what it recommends. Nothing is merged without you.`}
                  status={
                    pieces?.some((piece) => piece.majorUpdate) ? (
                      <RubatoStatusTag tone="warning">Major update</RubatoStatusTag>
                    ) : pieces?.some((piece) => piece.defaultChanged) ? (
                      <RubatoStatusTag tone="warning">Default update available</RubatoStatusTag>
                    ) : reviewPending ? (
                      <RubatoStatusTag tone="outline">Reviewing</RubatoStatusTag>
                    ) : null
                  }
                  control={
                    <Button size="sm" variant="outline" disabled={busy || pieces === null} onClick={() => void reviewPersona()}>
                      {`Have ${name} review it`}
                    </Button>
                  }
                />
              </>
            ) : null}
            {pieces?.map((piece) => (
              <PieceEditor
                key={`${piece.id}:${piece.personalText ?? ""}:${focusPiece?.id === piece.id ? focusPiece.at : 0}`}
                piece={piece}
                busy={busy}
                initiallyOpen={focusPiece?.id === piece.id}
                onSave={(text) => savePiece(piece.id, text)}
                onAcknowledge={() => acknowledgePiece(piece.id)}
              />
            ))}
          </div>
        </RubatoInactiveSection>
      </section>
      {companion.id === DEFAULT_COMPANION_ID ? null : <DeleteCompanionCard companion={companion} name={name} />}
      <RubatoCompanionModelSwitchHost />
    </div>
  );
}
