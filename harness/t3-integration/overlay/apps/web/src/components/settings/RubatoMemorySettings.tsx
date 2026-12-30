// Pieces of the memory page that other pages reuse or that predate its views: the ready
// environment, asking about a store in chat, one dream run's changes, a diff, a file viewer and
// editor, and the dream's model ladder (Settings › Agents › Titles and summaries edits its own with it).
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import * as Option from "effect/Option";
import { useEffect, useState, type ReactNode } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { uiText } from "../../rubatoI18n";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerProvidersAtom } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import {
  rubatoMemory,
  type DreamChange,
  type DreamModel,
  type DreamReasoning,
  type DreamRunDetail,
  type MemoryStoreStatus,
  type MemoryStoreSummary,
} from "../../state/rubatoMemory";
import ChatMarkdown from "../ChatMarkdown";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  addedContent,
  applyRecommendedSkillModel,
  chatPrompt,
  projectForStore,
  recommendedSkillModels,
  resolveDreamCatalogueSlug,
  type SkillModelStage,
} from "./RubatoMemorySettings.logic";
import { Loading, ListRow, MemoryFold, MemoryList, MemorySection, Quiet } from "./RubatoMemoryParts";
import { RubatoStatusTag, type RubatoStatusTone } from "./RubatoSettingsPatterns";
import { SettingsRow } from "./settingsLayout";

type EnvironmentId = ReturnType<typeof usePrimaryEnvironmentId>;

function reportError(title: string, error: unknown) {
  console.error(title, error);
  toastManager.add({
    type: "error",
    title,
    description: "Check your connection and try again.",
  });
}

/** The primary environment's id once its HTTP connection is ready; null until then. */
export function useReadyEnvironmentId(): EnvironmentId {
  const environmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(environmentId);
  return Option.isSome(prepared) ? environmentId : null;
}

/** A store from its directory, plus what the dream CLI knows once that answers. */
export type StoreView = MemoryStoreSummary & {
  readonly lastDreamAt?: string;
  readonly newSessions?: number;
  readonly due?: boolean;
  readonly lastGuiRun?: MemoryStoreStatus["lastGuiRun"];
};

export function tildePath(value: string, home: string | null): string {
  return home && (value === home || value.startsWith(`${home}/`)) ? `~${value.slice(home.length)}` : value;
}

type AskAbout = Parameters<typeof chatPrompt>[1];

/** Opens a new thread in the memory's project with where it is in the composer; the user picks a model and asks. */
export function useAskInChat(environmentId: EnvironmentId, store: StoreView, home: string | null) {
  const projects = useProjects();
  const newThread = useNewThreadHandler();
  return async (about: AskAbout = {}) => {
    const candidates = projects.filter((project) => project.environmentId === environmentId);
    const project = projectForStore(candidates, store.home && home ? [home] : store.roots);
    if (!project) {
      toastManager.add({
        type: "error",
        title: "No project for this memory",
        description: `Add ${store.roots?.[0] ? tildePath(store.roots[0], home) : "its folder"} as a project, then ask again.`,
      });
      return;
    }
    const opened = await newThread(scopeProjectRef(project.environmentId, project.id)).catch(() => null);
    if (!opened) {
      toastManager.add({ type: "error", title: "Could not open a thread", description: "Open one from the project, then ask again." });
      return;
    }
    useComposerDraftStore.getState().setPrompt(opened.draftId, chatPrompt(store, about));
  };
}

// A deleted memory file is the one change the person may need to catch; the rest read as plain kinds.
const CHANGE_LABEL: Record<DreamChange["change"], { label: string; tone: RubatoStatusTone }> = {
  added: { label: "New", tone: "success" },
  modified: { label: "Edited", tone: "neutral" },
  deleted: { label: "Deleted", tone: "error" },
  renamed: { label: "Moved", tone: "outline" },
};

const NOTE_LABEL: Record<DreamChange["notes"][number]["kind"], string> = {
  why: "Why",
  code: "Fixed to match the code",
  conflict: "Resolved",
};

const CARDS_SHOWN = 8;

/**
 * One dream run as a detail (DESIGN.md 2.6): the caller's hero (given the run once it is read), then
 * what the run says it did, each file it changed, the models it tried and its report.
 */
export function RunView({
  environmentId,
  store,
  runId,
  hero,
}: {
  environmentId: EnvironmentId;
  store: StoreView;
  runId: string;
  hero: (detail: DreamRunDetail | null) => ReactNode;
}) {
  const [detail, setDetail] = useState<DreamRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    rubatoMemory
      .run(environmentId, store.store, runId)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [environmentId, store.store, runId]);

  if (error)
    return (
      <>
        {hero(null)}
        <Quiet error>{error}</Quiet>
      </>
    );
  if (!detail)
    return (
      <>
        {hero(null)}
        <Loading />
      </>
    );

  const rows = showAll ? detail.changes : detail.changes.slice(0, CARDS_SHOWN);
  return (
    <>
      {hero(detail)}
      {detail.summary ? (
        <MemorySection title="What it did">
          <p translate="no" className="px-4 text-[13px] leading-5 text-foreground">
            {detail.summary}
          </p>
        </MemorySection>
      ) : null}

      <MemorySection title="Files it changed" aside={<span className="tabular-nums">{detail.changes.length}</span>}>
        {detail.changes.length === 0 ? (
          <Quiet>{detail.diffNote && detail.diffNote !== "truncated" ? `Could not read the changes: ${detail.diffNote}` : "No changes."}</Quiet>
        ) : (
          <MemoryList>
            {rows.map((change) => (
              <ChangeRow key={change.path} change={change} />
            ))}
          </MemoryList>
        )}
        {detail.changes.length > CARDS_SHOWN ? (
          <div className="px-2.5">
            <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setShowAll(!showAll)}>
              {showAll ? "Show fewer" : `Show all ${detail.changes.length} files`}
            </Button>
          </div>
        ) : null}
        {detail.diffNote === "truncated" ? <Quiet className="text-xs">The changes are too large to show in full.</Quiet> : null}
      </MemorySection>

      {detail.attempts.some((attempt) => !attempt.ok) ? (
        <MemorySection title="Models tried, in order">
          <ModelAttempts attempts={detail.attempts} />
        </MemorySection>
      ) : null}

      {detail.report ? (
        <MemoryFold title="The dream's report">
          <div className="px-4 pt-1 text-[13px]">
            <ChatMarkdown text={detail.report} cwd={undefined} />
          </div>
        </MemoryFold>
      ) : null}
    </>
  );
}

/** The models a dream tried, in order: which answered and what the others said. */
export function ModelAttempts({ attempts }: { attempts: ReadonlyArray<{ readonly model: string; readonly ok: boolean; readonly error?: string }> }) {
  if (attempts.length === 0) return <Quiet className="text-xs">No model was tried.</Quiet>;
  return (
    <ol className="space-y-1 px-4 text-xs">
      {attempts.map((attempt, index) => (
        // The same model can sit on the ladder once; position is still the clearer key.
        <li key={index} className="flex gap-2">
          <span translate="no" className={cn("shrink-0 font-mono", attempt.ok ? "text-success-foreground" : "text-destructive-foreground")}>
            {attempt.ok ? "✓" : "✗"} {attempt.model}
          </span>
          {attempt.error ? (
            <span translate="no" className="min-w-0 break-words text-muted-foreground">
              {attempt.error}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** One file a dream changed: its kind, path and size of change; it opens the new text or the diff in place. */
function ChangeRow({ change }: { change: DreamChange }) {
  const [open, setOpen] = useState(false);
  const kind = CHANGE_LABEL[change.change];
  const preview = change.change === "added" && change.path.endsWith(".md") ? addedContent(change.diff) : null;
  return (
    <ListRow
      trailing={
        <span>
          {change.added > 0 ? `+${change.added}` : ""}
          {change.added > 0 && change.removed > 0 ? " " : ""}
          {change.removed > 0 ? `−${change.removed}` : ""}
        </span>
      }
    >
      <button type="button" className="flex w-full min-w-0 cursor-pointer items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        <RubatoStatusTag tone={kind.tone}>{kind.label}</RubatoStatusTag>
        <span translate="no" className="truncate font-mono text-xs text-foreground" title={change.path}>
          {change.path}
        </span>
      </button>
      <div className="ps-5.5">
        {change.description ? (
          <p translate="no" className="mt-1 text-[13px] text-foreground">
            {change.description}
          </p>
        ) : null}
        {change.from ? (
          <p className="text-xs text-muted-foreground">
            <span>Moved from</span> <span translate="no">{change.from}</span>
          </p>
        ) : null}
        {change.notes.length > 0 ? (
          <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
            {change.notes.map((note, index) => (
              // A report can say the same thing twice; position is the identity.
              <li key={index}>
                <span className="font-medium text-foreground/80">{NOTE_LABEL[note.kind]}:</span> <span translate="no">{note.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {open ? (
          <div className="mt-2">
            {preview ? (
              <div className="max-h-[28rem] overflow-y-auto rounded-[var(--rb-radius-control)] bg-muted/30 px-3 py-2 text-[13px]">
                <ChatMarkdown text={preview} cwd={undefined} />
              </div>
            ) : (
              <DiffView diff={change.diff} />
            )}
          </div>
        ) : null}
      </div>
    </ListRow>
  );
}

export function DiffView({ diff }: { diff: string }) {
  if (!diff) return <p className="text-sm text-muted-foreground">No changes.</p>;
  return (
    <div className="max-h-[28rem] overflow-auto rounded-md bg-muted/30">
      <pre className="min-w-max px-3 py-2 font-mono text-xs leading-5">
        {diff.split("\n").map((line, index) => (
          <div
            // Lines of a diff have no identity beyond their position.
            key={index}
            className={cn(
              line.startsWith("diff --git") && "font-semibold text-foreground",
              line.startsWith("@@") && "text-info-foreground",
              line.startsWith("+") && !line.startsWith("+++") && "bg-success/10 text-success-foreground",
              line.startsWith("-") && !line.startsWith("---") && "bg-destructive/10 text-destructive-foreground",
              (line.startsWith("+++") || line.startsWith("---") || line.startsWith("index ")) &&
                "text-muted-foreground",
            )}
          >
            {line || " "}
          </div>
        ))}
      </pre>
    </div>
  );
}

export function FileViewer({
  environmentId,
  store,
  path,
  onAsk,
  onSaved,
  withoutHeading = false,
  editing,
  onEditingChange,
  onEditable,
}: {
  environmentId: EnvironmentId;
  store: string;
  path: string;
  onAsk: () => void;
  onSaved: () => void;
  /** The page already shows the file's question above it: leave its first `# ` heading out of the body. */
  withoutHeading?: boolean;
  /** Editing started from the caller's own Edit action; with it the viewer shows no buttons of its own. */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  /** Whether the file can be edited here (false when it is too large). */
  onEditable?: (editable: boolean) => void;
}) {
  const [content, setContent] = useState<{ text: string; truncated: boolean; revision: string | undefined } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const controlled = onEditingChange !== undefined;
  useEffect(() => {
    if (content) onEditable?.(!content.truncated);
  }, [content, onEditable]);
  useEffect(() => {
    if (controlled && editing && content && !content.truncated && draft === null) setDraft(content.text);
  }, [controlled, editing, content, draft]);
  const stopEditing = () => {
    setDraft(null);
    onEditingChange?.(false);
  };
  useEffect(() => {
    let cancelled = false;
    rubatoMemory
      .file(environmentId, store, path)
      .then((result) => {
        if (!cancelled) setContent({ text: result.content, truncated: result.truncated, revision: result.revision });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [environmentId, store, path]);

  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try {
      const result = await rubatoMemory.saveFile(environmentId, store, path, draft, message.trim() || undefined, content?.revision);
      toastManager.add({ type: "success", title: result.commit ? `Saved ${path}` : `No changes to ${path}` });
      setContent({ text: result.content, truncated: false, revision: result.revision });
      stopEditing();
      setMessage("");
      onSaved();
    } catch (cause) {
      reportError(`Could not save ${path}`, cause);
    } finally {
      setSaving(false);
    }
  };

  if (error) return <p className="px-4 py-2.5 text-[13px] text-destructive-foreground">{error}</p>;
  if (!content)
    return (
      <div className="flex items-center gap-2 px-4 py-2.5 text-[13px] text-muted-foreground">
        <Spinner className="size-3.5" /> Loading
      </div>
    );
  if (draft !== null)
    return (
      <div className="space-y-2 px-4 pt-2.5 pb-3">
        <Textarea
          aria-label={`Edit ${path}`}
          className="font-mono text-xs"
          value={draft}
          readOnly={saving}
          onChange={(event) => setDraft(event.currentTarget.value)}
          rows={18}
        />
        <div className="flex items-center gap-2">
          <Input
            size="sm"
            className="flex-1"
            value={message}
            readOnly={saving}
            onChange={(event) => setMessage(event.currentTarget.value)}
            placeholder="What you changed (optional, kept in the history)"
            aria-label="Change note"
          />
          <Button size="xs" variant="ghost" disabled={saving} onClick={stopEditing}>
            Cancel
          </Button>
          <Button size="xs" disabled={saving || draft === content.text} onClick={() => void save()}>
            {saving ? <Spinner className="size-3" /> : null}
            Save
          </Button>
        </div>
      </div>
    );
  const stripped = path.endsWith(".md") ? content.text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "") : null;
  const body = stripped !== null && withoutHeading ? stripped.replace(/^\s*#\s+.*\r?\n/, "") : stripped;
  if (controlled)
    return (
      <div className="px-4 text-[13px]">
        {body !== null ? (
          <ChatMarkdown text={body} cwd={undefined} />
        ) : (
          <pre className="font-mono text-xs whitespace-pre-wrap">{content.text}</pre>
        )}
        {content.truncated ? <p className="mt-2 text-xs text-muted-foreground">Showing the first 1 MB.</p> : null}
      </div>
    );
  return (
    <div>
      <div className="flex justify-end gap-1 px-3 pt-2">
        <Button size="xs" variant="ghost" onClick={onAsk}>
          <MessageSquareIcon className="size-3" />
          Ask in chat
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={content.truncated}
          title={content.truncated ? "Too large to edit here" : undefined}
          onClick={() => setDraft(content.text)}
        >
          <PencilIcon className="size-3" />
          Edit
        </Button>
      </div>
      <div className="max-h-[32rem] overflow-auto px-4 pb-3">
        {body !== null ? (
          <ChatMarkdown text={body} cwd={undefined} />
        ) : (
          <pre className="font-mono text-xs whitespace-pre-wrap">{content.text}</pre>
        )}
        {content.truncated ? (
          <p className="mt-2 text-xs text-muted-foreground">Showing the first 1 MB.</p>
        ) : null}
      </div>
    </div>
  );
}

const REASONING_LEVELS: readonly DreamReasoning[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const REASONING_LABELS: Record<DreamReasoning, string> = {
  off: "Off", minimal: "Minimal", low: "Low", medium: "Medium",
  high: "High", xhigh: "Extra High", max: "Max",
};
const DEFAULT_REASONING = "__default__";

/** The Rubato instance's catalogue: every model a dream could run on. */
export function useRubatoModels(): ReadonlyArray<{ slug: string; name: string }> {
  const providers = useAtomValue(primaryServerProvidersAtom);
  return providers.find((provider) => provider.driver === "rubato-pi")?.models ?? [];
}

/** One-click per-provider recommended models shown under each skill-suggestion model setting. */
export function SkillModelRecommendations({
  stage,
  current,
  fallbackModels,
  onSelect,
}: {
  stage: SkillModelStage;
  current: readonly DreamModel[] | null | undefined;
  fallbackModels: readonly DreamModel[];
  onSelect: (next: readonly DreamModel[]) => void;
}) {
  const catalogue = useRubatoModels();
  const recs = recommendedSkillModels(catalogue, stage);
  if (recs.length === 0) return null;
  const active = current && current.length > 0 ? current[0] : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3 text-xs text-muted-foreground">
      <span>Recommended:</span>
      {recs.map((rec) => {
        const selected = active?.model === rec.model && active?.reasoning === rec.reasoning;
        return (
          <Button
            key={rec.model}
            size="xs"
            variant={selected ? "secondary" : "outline"}
            onClick={() => onSelect(applyRecommendedSkillModel(current ?? fallbackModels, rec))}
          >
            <ModelIcon slug={rec.model} />
            <span translate="no">{rec.name}</span>
            <span className="text-muted-foreground">({uiText(REASONING_LABELS[rec.reasoning])})</span>
          </Button>
        );
      })}
    </div>
  );
}

function ModelIcon({ slug }: { slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null;
}

export function DreamModelsEditor({
  models,
  onChange,
  title = "Models",
  description = "Memory (Dream) uses the first available model in this list.",
  subject = "Memory (Dream)",
}: {
  models: readonly DreamModel[];
  onChange: (next: readonly DreamModel[]) => void;
  title?: string;
  description?: ReactNode;
  /** Which task uses these models, for labels such as “Add a model to Memory (Dream)”. */
  subject?: string;
}) {
  const catalogue = useRubatoModels();
  const resolvedCatalogueMatch = (slug: string) => {
    const resolved = resolveDreamCatalogueSlug(slug, catalogue);
    return resolved ? catalogue.find((model) => model.slug === resolved) ?? null : null;
  };
  const nameOf = (slug: string) => resolvedCatalogueMatch(slug)?.name ?? slug;
  const addable = catalogue.filter(
    (model) => !models.some((entry) => resolveDreamCatalogueSlug(entry.model, catalogue) === model.slug || entry.model === model.slug),
  );
  const move = (index: number, by: -1 | 1) => {
    const next = [...models];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item!);
    onChange(next);
  };
  const update = (index: number, reasoning: DreamReasoning | null) =>
    onChange(models.map((entry, at) => (at === index ? { ...entry, reasoning } : entry)));
  const remove = (index: number) => onChange(models.filter((_, at) => at !== index));

  return (
    <SettingsRow title={title} description={description}>
      <ol className="mt-3 space-y-1.5">
        {models.map((entry, index) => (
          <li
            key={entry.model}
            className="flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-[var(--rb-radius-control)] border-[0.5px] border-[var(--rb-hairline)] bg-background px-2 py-1.5"
          >
            <span className="w-4 text-center text-xs text-muted-foreground tabular-nums">{index + 1}</span>
            <ModelIcon slug={entry.model} />
            <span className="min-w-0 flex-1 basis-28">
              <span className="block truncate text-[13px]" translate="no">{nameOf(entry.model)}</span>
              {catalogue.length > 0 && !resolvedCatalogueMatch(entry.model) ? (
                <span className="block text-xs text-warning-foreground">Not in the current model list</span>
              ) : null}
            </span>
            <Select
              value={entry.reasoning ?? DEFAULT_REASONING}
              onValueChange={(next) => {
                if (typeof next !== "string") return;
                update(index, next === DEFAULT_REASONING ? null : (next as DreamReasoning));
              }}
            >
              <SelectTrigger size="sm" className="w-28 max-w-full" aria-label={`Reasoning for ${nameOf(entry.model)}`}>
                <SelectValue>{entry.reasoning ? REASONING_LABELS[entry.reasoning] : "Default"}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value={DEFAULT_REASONING}>Default</SelectItem>
                {REASONING_LEVELS.map((level) => (
                  <SelectItem key={level} value={level}>
                    {REASONING_LABELS[level]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button size="icon-xs" variant="ghost" disabled={index === 0} aria-label="Move up" onClick={() => move(index, -1)}>
              <ArrowUpIcon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={index === models.length - 1}
              aria-label="Move down"
              onClick={() => move(index, 1)}
            >
              <ArrowDownIcon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={models.length === 1}
              aria-label={`Remove ${nameOf(entry.model)}`}
              title={models.length === 1 ? `${subject[0]!.toUpperCase()}${subject.slice(1)} needs at least one model` : undefined}
              onClick={() => remove(index)}
            >
              <XIcon />
            </Button>
          </li>
        ))}
      </ol>
      {addable.length > 0 && models.length < 8 ? (
        <div className="mt-2">
          <Select
            value=""
            onValueChange={(next) => {
              if (typeof next === "string" && next) onChange([...models, { model: next, reasoning: null }]);
            }}
          >
            <SelectTrigger size="sm" aria-label={`Add a model to ${subject}`}>
              <SelectValue>
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <PlusIcon className="size-3.5" /> Add model
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {addable.map((model) => (
                <SelectItem key={model.slug} value={model.slug}>
                  <span className="inline-flex items-center gap-2">
                    <ModelIcon slug={model.slug} />
                    {model.name}
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
    </SettingsRow>
  );
}
