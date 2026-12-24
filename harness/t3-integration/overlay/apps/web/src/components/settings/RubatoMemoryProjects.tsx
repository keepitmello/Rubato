// One selected project. A note or a run replaces the list rather than opening a third pane.
import {
  ArrowRightIcon,
  DownloadIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { rubatoMemory, type MemoryFileCommit, type MemoryFileEntry, type MemoryStoreSummary } from "../../state/rubatoMemory";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { filterQuestions, questionTitle, type QuestionFilter } from "./RubatoMemoryPage.logic";
import type { MemoryPageData } from "./RubatoMemoryPage";
import {
  ActivityList,
  ActivityRow,
  ago,
  BackLink,
  confirmAction,
  DetailActions,
  DetailHero,
  Dots,
  ListRow,
  Loading,
  MemoryCard, MemoryHeader,
  MemoryList,
  MemoryRow,
  MemorySection,
  Muted,
  Quiet,
  reportError,
  RowTitle,
} from "./RubatoMemoryParts";
import { lastResult } from "./RubatoDreamControls";
import { RunView, DiffView, FileViewer, tildePath, useAskInChat } from "./RubatoMemorySettings";
import { RubatoFilterBar } from "./RubatoSettingsPatterns";

export type ProjectTarget = { readonly store: string; readonly file?: string };

// Kinds are plain words in the secondary text, not coloured tags.
const KIND_TAG: Record<"decision" | "reference" | "skill" | "other", { readonly label: string }> = {
  decision: { label: "Decision" },
  reference: { label: "Fact" },
  skill: { label: "Skill" },
  other: { label: "Note" },
};

const WRITER_LABEL = { dream: "Automatic", session: "Session", you: "You" } as const;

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
  if (data.storesError) return <Quiet error>{data.storesError}</Quiet>;
  if (data.stores === null) return <Loading />;
  const store = target ? data.stores.find((entry) => entry.store === target.store) : undefined;
  if (target && store) return <StoreDetail key={store.store} data={data} store={store} home={home} file={target.file ?? null} onTarget={onTarget} />;
  return <Quiet>{target ? "Could not open this memory." : "A project's memory appears the first time an agent saves something in it."}</Quiet>;
}

function StoreDetail({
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
  const openEntry = files?.find((entry) => entry.path === file);
  const [run, setRun] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const last = store.lastRun;

  const setEnabled = async (enabled: boolean) => {
    setBusy(true);
    const previous = data.stores;
    data.setStores(previous?.map((entry) => (entry.store === store.store ? { ...entry, enabled } : entry)) ?? null);
    try {
      await rubatoMemory.config(environmentId, { store: store.store, enabled });
    } catch (cause) {
      data.setStores(previous ? [...previous] : null);
      reportError("Could not save the setting", cause);
    }
    setBusy(false);
  };
  const runNow = async () => {
    setBusy(true);
    try {
      await rubatoMemory.dream(environmentId, store.store);
      toastManager.add({ type: "info", title: `Dream started for ${store.store}`, description: "This can take several minutes." });
      await data.reloadStores();
    } catch (cause) {
      reportError("Could not start the dream", cause);
    }
    setBusy(false);
  };
  const removeStore = async () => {
    const ok = await confirmAction(
      `Delete memory for "${store.store}"? A backup is saved first. New notes will start fresh.`,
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

  if (run) return <>
    <BackLink label={<span translate="no">{store.store}</span>} onClick={() => setRun(null)} />
    <RunView environmentId={environmentId} store={store} runId={run} hero={(detail) => <MemoryHeader title="What it changed"
      subtitle={<span translate="no">{store.store}</span>}
      actions={<Button variant="outline" size="sm" disabled={!detail} onClick={() => detail && void ask({ run: detail })}>Ask in chat</Button>} />} />
  </>;
  if (file) return <>
    <BackLink label={<span translate="no">{store.store}</span>} onClick={() => onTarget({ store: store.store })} />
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
    ) : files || error ? <Quiet error>Could not open this memory.</Quiet> : <Loading />}
  </>;
  return (
    <>
      <MemoryHeader title={<span translate="no">{store.store}</span>}
        subtitle={<Dots parts={[store.files === 1 ? "1 note" : `${store.files} notes`,
          store.running ? "Dreaming" : last ? "Last dream" : "No dream has run yet",
          last && !store.running ? ago(last.finishedAt ?? last.startedAt) : null,
          last && !store.running ? lastResult(last.status) : null]} />}
        actions={<>
          <span>Daily dream</span>
          <Switch aria-label={`Daily dream for ${store.store}`} checked={store.enabled} disabled={busy} onCheckedChange={(enabled) => void setEnabled(enabled)} />
          <Button size="sm" variant="outline" disabled={busy || Boolean(store.running)} onClick={() => void runNow()}>Dream now</Button>
          {last?.landed && last.changed ? <Button size="sm" variant="ghost" onClick={() => setRun(last.runId)}>What it changed</Button> : null}
        </>} />
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4">
          <Button size="xs" variant="ghost" onClick={() => void ask()}><MessageSquareIcon className="size-3" />Ask in chat</Button>
          <RubatoFilterBar<QuestionFilter>
            className="max-w-full flex-wrap [&>div:last-child]:min-w-44 [&_[data-slot=toggle-group]]:flex-wrap"
            ariaLabel="Filter notes"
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
        </div>

        {error ? <Quiet error>{error}</Quiet> : null}
        {files === null && !error ? <Loading /> : null}
        {files ? (
          <div className="min-w-0">
              {shown.length === 0 ? <Quiet>No matching notes.</Quiet> : null}
              <MemoryList label={shown.length === 1 ? "1 note" : `${shown.length} notes`}>
                {shown.map((entry) => {
                  const kind = KIND_TAG[entry.kind ?? "other"];
                  return (
                    <ListRow
                      key={entry.path}
                      data-file={entry.path}
                      onClick={() => onTarget({ store: store.store, file: entry.path })}
                    >
                      <RowTitle clamp={2}>
                        <span translate="no">{questionTitle(entry)}</span>
                      </RowTitle>
                      <Muted className="truncate">
                        <Dots parts={[kind.label, entry.changedAt ? ago(entry.changedAt) : null, entry.writer ? WRITER_LABEL[entry.writer] : null]} />
                      </Muted>
                    </ListRow>
                  );
                })}
              </MemoryList>
            </div>
        ) : null}
      </div>

      {!store.shared && <MemoryCard title="This memory">
        <MemoryRow
          actions={
            <Button size="xs" variant="ghost" className="text-destructive-foreground" aria-label={`Delete the memory of ${store.store}`} disabled={store.running !== null} onClick={() => void removeStore()}>
              <Trash2Icon className="size-3" />
              Delete
            </Button>
          }
        >
          <span>Delete this memory</span>
          <Muted>A backup copy is saved before deleting.</Muted>
        </MemoryRow>
      </MemoryCard>}
    </>
  );
}

/** One question open beside the list: its title, what it is, its actions, its answer, how it changed. */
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
  const [editing, setEditing] = useState(false);
  const [editable, setEditable] = useState<boolean | null>(null);
  const remove = async () => {
    const ok = await confirmAction(`Delete "${entry.path}" from ${store.store}? You can restore it from history.`, true);
    if (!ok) return;
    try {
      await rubatoMemory.deleteFile(data.environmentId, store.store, entry.path, entry.revision);
      toastManager.add({ type: "success", title: `Deleted ${entry.path}` });
      onDeleted();
    } catch (cause) {
      reportError(`Could not delete ${entry.path}`, cause);
    }
  };
  return (
    <article data-question-detail="" className="min-w-0 space-y-5 wrap-anywhere">
      <DetailHero
        size="pane"
        title={<span translate="no">{questionTitle(entry)}</span>}
        line={
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <span>{kind.label}</span>
            <span aria-hidden>·</span>
            <span translate="no" className="truncate font-mono text-[11px]">
              {entry.path}
            </span>
          </span>
        }
        note={entry.description && entry.title ? <span translate="no">{entry.description}</span> : undefined}
        actions={
          <DetailActions
            compact
            actions={[
              { label: "Ask in chat", icon: MessageSquareIcon, onClick: onAsk },
              {
                label: "Edit",
                icon: PencilIcon,
                onClick: () => setEditing(true),
                disabled: editing || editable === false,
                title: editable === false ? "Too large to edit here" : undefined,
              },
              { label: "Delete", icon: Trash2Icon, onClick: () => void remove(), destructive: true, ariaLabel: `Delete ${entry.path}` },
            ]}
          />
        }
      />
      <FileViewer
        environmentId={data.environmentId}
        store={store.store}
        path={entry.path}
        onAsk={onAsk}
        onSaved={onChanged}
        withoutHeading
        editing={editing}
        onEditingChange={setEditing}
        onEditable={setEditable}
      />
      <FileHistory data={data} store={store.store} path={entry.path} />
    </article>
  );
}

const CHANGE_ICON = { added: PlusIcon, modified: PencilIcon, deleted: Trash2Icon, renamed: ArrowRightIcon } as const;
const CHANGE_VERB = { added: "Created", modified: "Changed", deleted: "Deleted", renamed: "Moved" } as const;

/** How the answer changed: one plain chronological list, newest first; a row opens its diff in place. */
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
    <section className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 px-4">
        <h3 className="text-[13px] font-semibold text-foreground">How this answer changed</h3>
        {commits ? <span className="text-xs text-muted-foreground tabular-nums">{commits.length === 1 ? "1 change" : `${commits.length} changes`}</span> : null}
      </div>
      {error ? <Quiet error>{error}</Quiet> : null}
      {commits === null && !error ? <Loading /> : null}
      {commits ? (
        <ActivityList label="How this answer changed">
          {commits.map((commit) => (
            <ActivityRow
              key={commit.sha}
              data-commit={commit.sha}
              icon={commit.adopted ? DownloadIcon : CHANGE_ICON[commit.change]}
              verb={commit.adopted ? "Imported a direct file edit" : CHANGE_VERB[commit.change]}
              target={commit.adopted ? undefined : commit.text ? <span translate="no">{commit.text}</span> : <span className="text-muted-foreground">Saved without a reason</span>}
              second={<Dots parts={[WRITER_LABEL[commit.writer], commit.from ? { lead: "from", keep: commit.from } : null]} />}
              trailing={ago(commit.at)}
              open={open === commit.sha}
              onToggle={() => setOpen(open === commit.sha ? null : commit.sha)}
            >
              <CommitDiff data={data} store={store} path={commit.path} sha={commit.sha} />
            </ActivityRow>
          ))}
        </ActivityList>
      ) : null}
    </section>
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
