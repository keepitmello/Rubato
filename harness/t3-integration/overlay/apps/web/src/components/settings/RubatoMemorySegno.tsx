// Segno: what it holds for the person (status board), what it wants to ask, what it keeps about the
// two of them, its dated records and the people and companies it knows, each a browse list on the
// plain background (DESIGN.md 2.4). One record opens as a detail with how it changed (2.6, 2.3).
// Read-only: answering a question or asking for a change goes to Segno's conversation as the
// person's message.
import { BookOpenIcon, GitCommitHorizontalIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { uiText } from "../../rubatoI18n";
import {
  answerText,
  changeRequestText,
  rubatoSegnoMemory,
  useCompanionSender,
  type SegnoCommit,
  type SegnoLine,
  type SegnoMemoryView,
} from "../../state/rubatoSegnoMemory";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { oldestRef, recordName } from "./RubatoMemoryPage.logic";
import type { MemoryPageData } from "./RubatoMemoryPage";
import {
  ActivityList,
  ActivityRow,
  AnswerBox,
  ago,
  BackLink,
  DetailHero,
  Dots,
  ListRow,
  Loading,
  MemoryList,
  MemorySection,
  monthDay,
  Muted,
  namedInInterface,
  Quiet,
  RowTitle,
} from "./RubatoMemoryParts";
import { DiffView } from "./RubatoMemorySettings";
import { RubatoFilterBar } from "./RubatoSettingsPatterns";

export type SegnoTarget = { readonly path: string };

const RECORDS_SHOWN = 10;

export function SegnoView({
  data,
  target,
  onTarget,
}: {
  data: MemoryPageData;
  target: SegnoTarget | null;
  onTarget: (target: SegnoTarget | null) => void;
}) {
  const [companions, setCompanions] = useState<ReadonlyArray<{ id: string; title: string; hasMemory: boolean }>>([]);
  const [companionId, setCompanionId] = useState(data.segno?.id ?? "segno");
  const [other, setOther] = useState<SegnoMemoryView | null>(null);
  useEffect(() => {
    void rubatoSegnoMemory.companions(data.environmentId).then((result) => setCompanions(result.companions), () => undefined);
  }, [data.environmentId]);
  useEffect(() => {
    if (companionId === (data.segno?.id ?? "segno")) {
      setOther(null);
      return;
    }
    let cancelled = false;
    rubatoSegnoMemory.memory(data.environmentId, companionId).then(
      (view) => {
        if (!cancelled) setOther(namedInInterface(view));
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [companionId, data.environmentId, data.segno?.id]);
  const view = other ?? (companionId === (data.segno?.id ?? "segno") ? data.segno : null);
  const reload = other ? async () => setOther(namedInInterface(await rubatoSegnoMemory.memory(data.environmentId, companionId))) : data.reloadSegno;
  const choices = companions.filter((entry) => entry.hasMemory);

  if (data.segnoError && !view) return <Quiet error>{data.segnoError}</Quiet>;
  if (!view) return <Loading />;
  if (target) return <RecordDetail data={data} view={view} path={target.path} onClose={() => onTarget(null)} />;
  return (
    <>
      {choices.length > 1 ? (
        <div className="px-4">
          <RubatoFilterBar
            ariaLabel="Companion"
            options={choices.map((entry) => ({ value: entry.id, label: uiText(entry.title) }))}
            value={companionId}
            onValueChange={(id) => {
              setCompanionId(id);
              onTarget(null);
            }}
          />
        </div>
      ) : null}
      <SegnoBody data={data} view={view} onRead={(path) => onTarget({ path })} onChanged={reload} />
    </>
  );
}

function SegnoBody({
  data,
  view,
  onRead,
  onChanged,
}: {
  data: MemoryPageData;
  view: SegnoMemoryView;
  onRead: (path: string) => void;
  onChanged: () => Promise<void>;
}) {
  const sender = useCompanionSender(data.environmentId, view.id);
  const [showAll, setShowAll] = useState(false);
  const questions = view.questions?.items ?? [];
  const us = view.about.filter((line) => line.kind === "us");
  const diaries = view.records.filter((day) => day.diary).length;
  const records = showAll ? view.records : view.records.slice(0, RECORDS_SHOWN);
  const send = async (text: string, itemId: string) => {
    await sender.send(text, itemId);
    toastManager.add({ type: "success", title: `Sent to ${view.title}`, description: uiText(`${view.title} reads it in its conversation.`) });
    await onChanged();
  };
  return (
    <>
      {!sender.ready ? (
        <p className="-mb-3 px-4 text-xs text-muted-foreground">
          {`${view.title} is not in the app right now, so answers cannot be sent. Turn it on in Settings › Companion.`}
        </p>
      ) : null}

      {view.status?.sections.map((section, index) => (
        <MemorySection
          key={section.title}
          title={section.title ? <span translate="no">{section.title}</span> : "Status board"}
          aside={index === 0 && view.status?.updatedAt ? <span>{`Updated ${ago(view.status.updatedAt)}`}</span> : undefined}
        >
          <MemoryList>
            {section.items.map((item) => (
              <LineRow key={item.id} view={view} item={item} mode="change" canSend={sender.ready} onSend={send} />
            ))}
          </MemoryList>
        </MemorySection>
      ))}

      <MemorySection
        title="Questions for you"
        aside={<Dots parts={[`${questions.length} items`, oldestRef(questions) ? `Oldest from ${oldestRef(questions)}` : null]} />}
        footer={questions.length > 0 ? `Answers go to ${view.title}'s conversation as your message.` : undefined}
      >
        {questions.length === 0 ? <Quiet>{`${view.title} has nothing to ask.`}</Quiet> : null}
        {questions.length > 0 ? (
          <MemoryList>
            {questions.map((item) => (
              <LineRow key={item.id} view={view} item={item} mode="answer" proposal={item.proposal} canSend={sender.ready} onSend={send} />
            ))}
          </MemoryList>
        ) : null}
      </MemorySection>

      {us.length > 0 ? (
        <MemorySection title="Between the two of you">
          <MemoryList>
            {us.map((item) => (
              <LineRow key={item.id} view={view} item={item} mode="change" canSend={sender.ready} onSend={send} />
            ))}
          </MemoryList>
        </MemorySection>
      ) : null}

      <MemorySection title="Records" aside={<Dots parts={[`${view.records.length} days`, `${diaries} diary days`]} />}>
        {view.records.length === 0 ? <Quiet>No records yet.</Quiet> : null}
        {view.records.length > 0 ? (
          <MemoryList>
            {records.map((day) => (
              <ListRow
                key={day.date}
                data-record={day.date}
                onClick={() => onRead((day.daily ?? day.diary)!)}
                trailing={<span translate="no">{monthDay(day.date)}</span>}
                actions={
                  day.daily && day.diary ? (
                    <Button size="xs" variant="ghost" onClick={() => onRead(day.diary!)}>
                      <BookOpenIcon className="size-3" />
                      Diary
                    </Button>
                  ) : undefined
                }
              >
                <RowTitle clamp={2}>
                  <span translate="no">{day.headline || day.date}</span>
                </RowTitle>
                <Muted>
                  <Dots parts={[day.daily ? "Daily record" : null, day.diary ? "Diary" : null]} />
                </Muted>
              </ListRow>
            ))}
          </MemoryList>
        ) : null}
        {view.records.length > RECORDS_SHOWN ? (
          <div className="px-2.5">
            <Button size="xs" variant="ghost" className="text-muted-foreground" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? "Show fewer" : `All ${view.records.length} days`}
            </Button>
          </div>
        ) : null}
      </MemorySection>

      {view.weekly.length > 0 ? (
        <MemorySection title="Weekly look back" aside={<span>{`${view.weekly.length} weeks`}</span>}>
          <MemoryList>
            {view.weekly.map((week) => (
              <ListRow key={week.week} onClick={() => onRead(week.path)} trailing={<span translate="no">{week.week.replace(/^\d{4}-/, "")}</span>}>
                <RowTitle clamp={2}>
                  <span translate="no">{week.headline}</span>
                </RowTitle>
              </ListRow>
            ))}
          </MemoryList>
        </MemorySection>
      ) : null}

      <MemorySection title="People and companies" aside={<span>{view.entities.length}</span>}>
        {view.entities.length === 0 ? <Quiet>None yet.</Quiet> : null}
        {view.entities.length > 0 ? (
          <div role="list" className="grid grid-cols-1 gap-x-2 sm:grid-cols-2 xl:grid-cols-3">
            {view.entities.map((entity) => (
              <button
                key={entity.path}
                type="button"
                role="listitem"
                title={entity.summary ?? undefined}
                className="min-w-0 cursor-pointer rounded-[var(--rb-radius-menu)] px-4 py-2 text-left transition-colors hover:bg-[var(--rb-fill-quiet)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => onRead(entity.path)}
              >
                <span translate="no" className="block truncate text-[13px] text-foreground">
                  {entity.name}
                </span>
                {entity.summary ? (
                  <span translate="no" className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {entity.summary}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
      </MemorySection>
    </>
  );
}

/** One of the companion's lines with what the person can do about it: answer it, or ask for a change. */
function LineRow({
  view,
  item,
  mode,
  proposal = false,
  canSend,
  onSend,
}: {
  view: SegnoMemoryView;
  item: SegnoLine;
  mode: "answer" | "change";
  proposal?: boolean;
  canSend: boolean;
  onSend: (text: string, itemId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <ListRow
      data-segno-line={item.id}
      actions={
        open ? null : (
          <span data-row-hover-action={mode === "change" ? "" : undefined}>
            <Button size="xs" variant={mode === "answer" && !item.sent ? "outline" : "ghost"} disabled={!canSend} onClick={() => setOpen(true)}>
              {mode === "answer" ? (proposal ? "Reply" : "Answer") : `Ask ${view.title}`}
            </Button>
          </span>
        )
      }
    >
      <RowTitle clamp={2} className="whitespace-normal">
        <span translate="no">{item.text}</span>
      </RowTitle>
      {proposal || item.refs || item.sent ? (
        <Muted>
          <Dots parts={[proposal ? "Proposal" : null, item.refs ? { keep: item.refs } : null, item.sent ? `Sent to ${view.title}` : null, item.sent ? ago(item.sent) : null]} />
        </Muted>
      ) : null}
      {open ? (
        <AnswerBox
          companion={view.title}
          placeholder={mode === "answer" ? undefined : `What should ${view.title} change or know? It goes to ${view.title}'s conversation as your message.`}
          onCancel={() => setOpen(false)}
          onSend={async (text) => {
            await onSend(mode === "answer" ? answerText(item.text, text) : changeRequestText(item.text, text), item.id);
            setOpen(false);
          }}
        />
      ) : null}
    </ListRow>
  );
}

const RECORD_KIND = { daily: "Daily record", diary: "Diary", weekly: "Weekly look back", entity: null, other: null } as const;

/** One record of the companion's as a detail: its name, what it is, its text, and how it changed. */
function RecordDetail({ data, view, path, onClose }: { data: MemoryPageData; view: SegnoMemoryView; path: string; onClose: () => void }) {
  const companionId = view.id;
  const [file, setFile] = useState<{ content: string; updatedAt: string | null } | null>(null);
  const [commits, setCommits] = useState<readonly SegnoCommit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ sha: string; text: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    setFile(null);
    setCommits(null);
    setError(null);
    rubatoSegnoMemory.file(data.environmentId, path, companionId).then(
      (result) => {
        if (!cancelled) setFile({ content: result.content, updatedAt: result.updatedAt });
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    rubatoSegnoMemory.history(data.environmentId, path, companionId).then(
      (result) => {
        if (!cancelled) setCommits(result.commits);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [data.environmentId, path, companionId]);
  const showDiff = async (sha: string) => {
    if (diff?.sha === sha) return setDiff(null);
    setDiff({ sha, text: null });
    try {
      const result = await rubatoSegnoMemory.diff(data.environmentId, path, sha, companionId);
      setDiff({ sha, text: result.diff });
    } catch (cause) {
      setDiff({ sha, text: cause instanceof Error ? cause.message : String(cause) });
    }
  };
  const body = file?.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "") ?? "";
  const name = recordName(path);
  const day = view.records.find((entry) => entry.daily === path || entry.diary === path);
  const week = view.weekly.find((entry) => entry.path === path);
  const entity = view.entities.find((entry) => entry.path === path);
  const title = entity?.name ?? (name.kind === "daily" && day?.headline ? day.headline : week?.headline ?? name.label);
  const kind = RECORD_KIND[name.kind];
  return (
    <>
      <BackLink label={view.title} onClick={onClose} />
      <DetailHero
        title={<span translate="no">{title}</span>}
        line={
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            {kind ? <span>{kind}</span> : null}
            {kind && name.kind !== "entity" ? <span translate="no" className="tabular-nums">{name.label}</span> : null}
            {kind ? <span aria-hidden>·</span> : null}
            {file?.updatedAt ? <span>{`Updated ${ago(file.updatedAt)}`}</span> : null}
          </span>
        }
        note={
          <span translate="no" className="font-mono text-[11px]">
            {path}
          </span>
        }
      />
      <section className="px-4 text-[13px]">
        {error ? <p className="text-destructive-foreground">{error}</p> : null}
        {!file && !error ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" /> Loading
          </p>
        ) : null}
        {file ? <ChatMarkdown text={body} cwd={undefined} /> : null}
      </section>
      {commits && commits.length > 0 ? (
        <MemorySection title="How it changed" aside={<span>{`${commits.length} changes`}</span>}>
          <ActivityList label="How it changed">
            {commits.slice(0, 8).map((commit) => (
              <ActivityRow
                key={commit.sha}
                icon={GitCommitHorizontalIcon}
                verb={<span translate="no" className="text-foreground">{commit.subject}</span>}
                trailing={ago(commit.at)}
                open={diff?.sha === commit.sha}
                onToggle={() => void showDiff(commit.sha)}
              >
                {diff?.sha === commit.sha ? diff.text === null ? <Spinner className="size-3.5" /> : <DiffView diff={diff.text} /> : null}
              </ActivityRow>
            ))}
          </ActivityList>
        </MemorySection>
      ) : null}
    </>
  );
}
