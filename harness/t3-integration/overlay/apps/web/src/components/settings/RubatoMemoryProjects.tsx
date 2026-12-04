// Projects: each store is a list of questions (one file = one question's current answer), searchable
// and filterable by kind; opening one shows its answer and how it changed, commit by commit with diffs.
import { ChevronLeftIcon, MessageSquareIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { rubatoMemory, type MemoryFileCommit, type MemoryFileEntry, type MemoryStoreSummary } from "../../state/rubatoMemory";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { filterQuestions, listedStores, questionTitle, type QuestionFilter } from "./RubatoMemoryPage.logic";
import type { MemoryPageData } from "./RubatoMemoryPage";
import { ago, confirmAction, Dots, MemoryCard, MemoryRow, Muted, reportError } from "./RubatoMemoryParts";
import { DiffView, FileViewer, tildePath, useAskInChat } from "./RubatoMemorySettings";
import { RubatoFilterBar, RubatoInactiveRow, RubatoInactiveSection } from "./RubatoSettingsPatterns";

export type ProjectTarget = { readonly store: string; readonly file?: string };

// Kinds are plain words in the secondary text, not coloured tags.
const KIND_TAG: Record<"decision" | "reference" | "skill" | "other", { readonly label: string }> = {
  decision: { label: "Decision" },
  reference: { label: "Fact" },
  skill: { label: "Skill" },
  other: { label: "Note" },
};

const WRITER_LABEL = { dream: "Dream", session: "Session", you: "You" } as const;

/** Where a store is used, as line parts: the words translate, the folders stay as they are. */
function where(store: MemoryStoreSummary, home: string | null): Array<string | { readonly keep: string; readonly lead: string }> {
  if (store.home) return ["Used in your home folder"];
  if (store.roots && store.roots.length > 0) return [{ lead: "Used in", keep: store.roots.map((root) => tildePath(root, home)).join(", ") }];
  return ["No project folder recorded yet"];
}

function homeOf(memoryRoot: string | null): string | null {
  return memoryRoot?.endsWith("/.rubato/memory") ? memoryRoot.slice(0, -"/.rubato/memory".length) : null;
}

export function ProjectsView({
  data,
  target,
  onTarget,
}: {
  data: MemoryPageData;
  target: ProjectTarget | null;
  onTarget: (target: ProjectTarget | null) => void;
}) {
  const home = homeOf(data.memoryRoot);
  if (data.storesError) return <p className="text-sm text-destructive-foreground">{data.storesError}</p>;
  if (data.stores === null)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-3.5" /> Loading
      </p>
    );
  const store = target ? data.stores.find((entry) => entry.store === target.store) : undefined;
  if (target && store) return <StoreQuestions key={store.store} data={data} store={store} home={home} file={target.file ?? null} onTarget={onTarget} />;
  const listed = listedStores(data.stores).toSorted((a, b) => String(b.lastChangeAt ?? "").localeCompare(String(a.lastChangeAt ?? "")));
  const empty = data.stores.filter((entry) => !listed.includes(entry)).toSorted((a, b) => a.store.localeCompare(b.store));
  return (
    <>
      <MemoryCard title="Projects" aside={<span>{`${listed.length} places`}</span>} footer="Each project keeps its own memory; only that project's lead reads it.">
        {listed.length === 0 ? (
          <MemoryRow>
            <span className="text-muted-foreground">A project's memory appears the first time an agent saves something in it.</span>
          </MemoryRow>
        ) : null}
        {listed.map((entry) => (
          <MemoryRow
            key={entry.store}
            chevron
            onClick={() => onTarget({ store: entry.store })}
            value={<Dots parts={[`${entry.files} questions`, entry.lastChangeAt ? ago(entry.lastChangeAt) : null]} />}
          >
            <div translate="no" className="truncate">{entry.store}</div>
            <Muted className="truncate">
              <Dots parts={[...where(entry, home), entry.enabled ? null : "Dream off"]} />
            </Muted>
          </MemoryRow>
        ))}
      </MemoryCard>
      {empty.length > 0 ? (
        <RubatoInactiveSection title="Empty stores" count={empty.length}>
          {empty.map((entry) => (
            <RubatoInactiveRow key={entry.store} title={<span translate="no">{entry.store}</span>} description={<Dots parts={where(entry, home)} />} trailing={<span className="text-xs">Nothing saved yet</span>} />
          ))}
        </RubatoInactiveSection>
      ) : null}
    </>
  );
}

function StoreQuestions({
  data,
  store,
  home,
  file,
  onTarget,
}: {
  data: MemoryPageData;
  store: MemoryStoreSummary;
  home: string | null;
  file: string | null;
  onTarget: (target: ProjectTarget | null) => void;
}) {
  const environmentId = data.environmentId;
  const [files, setFiles] = useState<MemoryFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<QuestionFilter>("all");
  const [query, setQuery] = useState("");
  const [signal, setSignal] = useState(0);
  const ask = useAskInChat(environmentId, store, home);

  useEffect(() => {
    let cancelled = false;
    rubatoMemory.files(environmentId, store.store).then(
      (result) => {
        if (!cancelled) setFiles(result.files);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, store.store, signal]);

  const shown = useMemo(() => (files ? filterQuestions(files, filter, query) : []), [files, filter, query]);
  const counts = useMemo(
    () => ({
      decision: files?.filter((entry) => entry.kind === "decision").length ?? 0,
      reference: files?.filter((entry) => entry.kind === "reference").length ?? 0,
    }),
    [files],
  );
  // The question open on the right: the one asked for, else the newest.
  const open = file && files?.some((entry) => entry.path === file) ? file : (shown[0]?.path ?? null);
  const openEntry = files?.find((entry) => entry.path === open) ?? null;

  const setEnabled = async (enabled: boolean) => {
    const previous = data.stores;
    data.setStores(previous?.map((entry) => (entry.store === store.store ? { ...entry, enabled } : entry)) ?? null);
    try {
      await rubatoMemory.config(environmentId, { store: store.store, enabled });
    } catch (cause) {
      data.setStores(previous ? [...previous] : null);
      reportError("Could not save the setting", cause);
    }
  };
  const runNow = async () => {
    try {
      await rubatoMemory.dream(environmentId, store.store);
      toastManager.add({ type: "info", title: `Dream started for ${store.store}`, description: "This can take several minutes." });
      await data.reloadStores();
    } catch (cause) {
      reportError("Could not start the dream", cause);
    }
  };
  const removeStore = async () => {
    const ok = await confirmAction(
      `Delete the memory of "${store.store}"? It is archived to ~/.rubato/backups first. If an agent saves memory in this project again, a new empty one is created.`,
      true,
    );
    if (!ok) return;
    try {
      const result = await rubatoMemory.deleteStore(environmentId, store.store);
      toastManager.add({ type: "success", title: `Deleted ${store.store}`, description: `Archived to ${tildePath(result.archive, home)}` });
      onTarget(null);
      await data.reloadStores();
    } catch (cause) {
      reportError("Could not delete the memory", cause);
    }
  };

  return (
    <>
      <div className="-mb-3">
        <Button size="xs" variant="ghost" className="-ms-1.5 text-muted-foreground" onClick={() => onTarget(null)}>
          <ChevronLeftIcon className="size-3.5" />
          Projects
        </Button>
      </div>
      <MemoryCard
        title={<span translate="no">{store.store}</span>}
        aside={
          <Button size="xs" variant="outline" onClick={() => void ask()}>
            <MessageSquareIcon className="size-3" />
            Ask in chat
          </Button>
        }
        footer="One file is one question's current answer. They show as questions here, not folders."
      >
        <MemoryRow value={<Dots parts={where(store, home)} />}>
          <span>{`${store.files} questions`}</span>
        </MemoryRow>
        <MemoryRow actions={<Switch aria-label={`Daily dream for ${store.store}`} checked={store.enabled} onCheckedChange={(enabled) => void setEnabled(enabled)} />}>
          <span>Daily dream</span>
        </MemoryRow>
        <MemoryRow
          value={store.lastChangeAt ? `Updated ${ago(store.lastChangeAt)}` : undefined}
          actions={
            <Button size="xs" variant="outline" disabled={store.running !== null} onClick={() => void runNow()}>
              {store.running ? <Spinner className="size-3" /> : <PlayIcon className="size-3" />}
              {store.running ? "Dreaming" : "Dream now"}
            </Button>
          }
        >
          <span>Dream</span>
        </MemoryRow>
        <MemoryRow
          actions={
            <Button size="xs" variant="ghost" className="text-destructive-foreground" aria-label={`Delete the memory of ${store.store}`} disabled={store.running !== null} onClick={() => void removeStore()}>
              <Trash2Icon className="size-3" />
              Delete
            </Button>
          }
        >
          <span>Delete this memory</span>
        </MemoryRow>
      </MemoryCard>

      <RubatoFilterBar<QuestionFilter>
        ariaLabel="Show questions"
        options={[
          { value: "all", label: `All ${files?.length ?? ""}`.trim() },
          { value: "decision", label: `Decisions ${counts.decision}` },
          { value: "reference", label: `Facts ${counts.reference}` },
          { value: "recent", label: "Changed this week" },
        ]}
        value={filter}
        onValueChange={setFilter}
        search={query}
        onSearchChange={setQuery}
        searchPlaceholder="Find in this project"
      />

      {error ? <p className="text-sm text-destructive-foreground">{error}</p> : null}
      {files === null && !error ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-3.5" /> Loading
        </p>
      ) : null}
      {files ? (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-4">
          <MemoryCard title={`${shown.length} questions`} className="max-h-[calc(100dvh-16rem)] overflow-y-auto">
            {shown.length === 0 ? (
              <MemoryRow>
                <span className="text-muted-foreground">No question matches.</span>
              </MemoryRow>
            ) : null}
            {shown.map((entry) => {
              const kind = KIND_TAG[entry.kind ?? "other"];
              return (
                <MemoryRow key={entry.path} data-file={entry.path} selected={entry.path === open} onClick={() => onTarget({ store: store.store, file: entry.path })}>
                  <div translate="no" className="line-clamp-2 min-w-0">
                    {questionTitle(entry)}
                  </div>
                  <Muted className="truncate">
                    <Dots parts={[kind.label, entry.changedAt ? ago(entry.changedAt) : null, entry.writer ? WRITER_LABEL[entry.writer] : null]} />
                  </Muted>
                </MemoryRow>
              );
            })}
          </MemoryCard>
          {openEntry ? (
            <QuestionDetail
              key={`${openEntry.path}:${signal}`}
              data={data}
              store={store}
              entry={openEntry}
              onAsk={() => void ask({ file: openEntry.path })}
              onChanged={() => {
                setSignal((value) => value + 1);
                void data.reloadStores();
              }}
              onDeleted={() => {
                onTarget({ store: store.store });
                setSignal((value) => value + 1);
                void data.reloadStores();
              }}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function QuestionDetail({
  data,
  store,
  entry,
  onAsk,
  onChanged,
  onDeleted,
}: {
  data: MemoryPageData;
  store: MemoryStoreSummary;
  entry: MemoryFileEntry;
  onAsk: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const kind = KIND_TAG[entry.kind ?? "other"];
  const remove = async () => {
    const ok = await confirmAction(`Delete ${entry.path} from ${store.store}? The deletion is committed, so the history keeps the old version.`, true);
    if (!ok) return;
    try {
      await rubatoMemory.deleteFile(data.environmentId, store.store, entry.path);
      toastManager.add({ type: "success", title: `Deleted ${entry.path}` });
      onDeleted();
    } catch (cause) {
      reportError(`Could not delete ${entry.path}`, cause);
    }
  };
  return (
    <div className="min-w-0 space-y-6">
      <MemoryCard
        title={<span translate="no">{questionTitle(entry)}</span>}
        aside={
          <Button size="xs" variant="ghost" onClick={() => void remove()}>
            <Trash2Icon className="size-3" />
            Delete
          </Button>
        }
      >
        <MemoryRow value={kind.label}>
          {entry.description && entry.title ? (
            <div translate="no" className="text-muted-foreground">
              {entry.description}
            </div>
          ) : null}
          <div translate="no" className="truncate font-mono text-[11px] text-muted-foreground">
            {entry.path}
          </div>
        </MemoryRow>
        <div>
          <FileViewer environmentId={data.environmentId} store={store.store} path={entry.path} onAsk={onAsk} onSaved={onChanged} withoutHeading />
        </div>
      </MemoryCard>
      <FileHistory data={data} store={store.store} path={entry.path} />
    </div>
  );
}

function FileHistory({ data, store, path }: { data: MemoryPageData; store: string; path: string }) {
  const [commits, setCommits] = useState<MemoryFileCommit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    rubatoMemory.fileHistory(data.environmentId, store, path).then(
      (result) => {
        if (!cancelled) setCommits(result.commits);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [data.environmentId, store, path]);
  return (
    <MemoryCard title="How this answer changed" aside={commits ? <span>{`${commits.length} changes`}</span> : undefined}>
      {error ? (
        <MemoryRow>
          <span className="text-destructive-foreground">{error}</span>
        </MemoryRow>
      ) : null}
      {commits === null && !error ? (
        <MemoryRow>
          <span className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" /> Loading
          </span>
        </MemoryRow>
      ) : null}
      {commits?.map((commit) => (
        <div key={commit.sha}>
          <MemoryRow
            data-commit={commit.sha}
            value={ago(commit.at)}
            actions={
              <Button size="xs" variant={open === commit.sha ? "secondary" : "ghost"} aria-expanded={open === commit.sha} onClick={() => setOpen(open === commit.sha ? null : commit.sha)}>
                {open === commit.sha ? "Hide changes" : "Show changes"}
              </Button>
            }
          >
            {commit.adopted ? (
              <div>Took in an edit a session made outside the memory tools</div>
            ) : commit.text ? (
              <div translate="no">{commit.text}</div>
            ) : (
              <div className="text-muted-foreground">Saved without a reason</div>
            )}
            <Muted>
              <Dots
                parts={[
                  WRITER_LABEL[commit.writer],
                  commit.change === "added" ? "Created" : commit.change === "deleted" ? "Deleted" : commit.change === "renamed" ? "Moved" : null,
                  commit.from ? { keep: commit.from } : null,
                ]}
              />
            </Muted>
          </MemoryRow>
          {open === commit.sha ? (
            <div className="px-4 pb-3">
              <CommitDiff data={data} store={store} path={commit.path} sha={commit.sha} />
            </div>
          ) : null}
        </div>
      ))}
    </MemoryCard>
  );
}

function CommitDiff({ data, store, path, sha }: { data: MemoryPageData; store: string; path: string; sha: string }) {
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    rubatoMemory.fileDiff(data.environmentId, store, path, sha).then(
      (result) => {
        if (!cancelled) setDiff(result.diff);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [data.environmentId, store, path, sha]);
  if (error) return <p className="text-sm text-destructive-foreground">{error}</p>;
  if (diff === null)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-3.5" /> Loading
      </p>
    );
  return <DiffView diff={diff} />;
}
