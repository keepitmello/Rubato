// Segno: what it holds for the person (status board), what it wants to ask, what it keeps about the
// two of them, its dated records and the people and companies it knows, each a browse list on the
// plain background (DESIGN.md 2.4). One record opens as a detail with how it changed (2.6, 2.3).
// Read-only: answering a question or asking for a change goes to Segno's conversation as the
// person's message.
import { BookOpenIcon, GitCommitHorizontalIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { rubatoMemory, type MePage } from "../../state/rubatoMemory";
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
import { isMemoryTopic, recordName } from "./RubatoMemoryPage.logic";
import type { MemoryPageData } from "./RubatoMemoryPage";
import {
  ActivityList,
  ActivityRow,
  AnswerBox,
  ago,
  BackLink,
  DetailHero,
  Dots,
  InlineText,
  ListRow,
  Loading,
  MemoryList,
  MemorySection,
  monthDay,
  Muted,
  MemoryCard, MemoryHeader, MemoryFold,
  NoteLines,
  Quiet,
  RowTitle,
} from "./RubatoMemoryParts";
import { MePages } from "./RubatoMePages";
import { CompanionUpkeep } from "./RubatoCompanionUpkeep";
import { DreamNow, DreamStamp } from "./RubatoDreamControls";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { DiffView } from "./RubatoMemorySettings";
import { RubatoFilterBar } from "./RubatoSettingsPatterns";

export type SegnoTarget = { readonly path: string; readonly companionId?: string; readonly settings?: "dream" };

type Topic = Pick<MePage, "path" | "title" | "description">;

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
  const companionId = target?.companionId ?? "segno";
  const { environmentId } = data;
  const companion = useRubatoCompanion().companions.find((entry) => entry.id === companionId);
  const [retry, setRetry] = useState(0);
  const [topics, setTopics] = useState<ReadonlyMap<string, Topic[]> | null>(null);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const returning = useRef<string | null>(null);
  const topicList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    setTopicsFailed(false);
    void rubatoMemory.mePages(environmentId).then((result) => {
      if (cancelled) return;
      setTopics(new Map(result.companions.map((entry) => [entry.id, entry.pages
        .filter((page) => isMemoryTopic(page.path))
        .map(({ path, title, description }) => ({ path, title, description }))])));
    }, () => { if (!cancelled) setTopicsFailed(true); });
    return () => { cancelled = true; };
  }, [environmentId, retry]);
  useEffect(() => {
    if (target?.path || !returning.current || !topicList.current) return;
    const row = [...topicList.current.querySelectorAll<HTMLElement>("[data-topic]")].find((item) => item.dataset.topic === returning.current);
    row?.focus();
    returning.current = null;
  }, [target, topics]);
  const view = data.records.get(companionId);
  const reload = () => data.reloadRecord(companionId);
  const profile = data.center?.targets.find((entry) => entry.kind === "companion" && entry.companionId === companionId);
  const name = view?.title ?? uiText(companion?.title ?? profile?.title ?? companionId);
  const selected = topics?.get(companionId) ?? [];
  const back = () => onTarget(companionId === "segno" ? null : { companionId, path: "" });
  if (target?.path && view) return (
    <RecordDetail
      key={`${companionId}:${target.path}`}
      data={data}
      view={view}
      path={target.path}
      topic={selected.find((page) => page.path === target.path)}
      onClose={back}
    />
  );
  const topicsSection = (
    <div ref={topicList}>
      <MemorySection title="Topics" aside={topics ? <span className="tabular-nums">{selected.length}</span> : undefined}>
        {topicsFailed ? (
          <Quiet error>
            <span>Could not load topics.</span>
            <Button size="xs" variant="outline" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
          </Quiet>
        ) : !topics ? <Loading /> : !selected.length ? <Quiet>None yet.</Quiet> : (
          <MemoryList>
            {selected.map((page) => (
              <ListRow key={page.path} data-topic={page.path} onClick={() => {
                returning.current = page.path;
                onTarget({ companionId, path: page.path });
              }}>
                <RowTitle className="font-medium"><InlineText text={page.title} /></RowTitle>
                {page.description && page.description !== page.title ? (
                  <Muted className="line-clamp-2"><InlineText text={page.description} /></Muted>
                ) : null}
              </ListRow>
            ))}
          </MemoryList>
        )}
      </MemorySection>
    </div>
  );
  return (
    <>
      <MemoryHeader title={<span translate="no">{name}</span>}
        subtitle={data.centerFailed ? "Could not read dream status" : <DreamStamp target={profile} />}
        actions={<DreamNow environmentId={environmentId} state={data} companionId={companionId} />} />
      <div className="px-4">
        <RubatoFilterBar<"memory" | "dream">
          ariaLabel="Companion"
          options={[{ value: "memory", label: uiText("Memory notes") }, { value: "dream", label: "Dream settings" }]}
          value={target?.settings ?? "memory"}
          onValueChange={(value) => onTarget({ companionId, path: "", ...(value === "dream" ? { settings: "dream" } : {}) })}
        />
      </div>
      {target?.settings === "dream" ? companion?.settings.dream ? (
        <MemoryCard><CompanionUpkeep companion={companion} state={data} /></MemoryCard>
      ) : <Quiet>Could not load dream settings</Quiet> : view ? (
        <SegnoBody key={view.id} data={data} view={view} topics={topicsSection} onRead={(path) => onTarget({ companionId, path })} onChanged={reload} />
      ) : data.failedRecords.has(companionId) ? (
        <Quiet error>
          <span>Could not load this companion’s memory.</span>
          <Button size="xs" variant="outline" onClick={() => void reload()}>Try again</Button>
        </Quiet>
      ) : <Loading />}
    </>
  );
}

// The section labels come from each companion’s own Markdown; keep custom headings intact.
function statusHeading(title: string, index: number) {
  if (/^(열린 것|open( items)?|진행 중인 일)$/i.test(title.trim())) return "Ongoing work";
  if (/^(지금 이 순간|지금|now|current|right now|현재 상태)$/i.test(title.trim())) return "Current status";
  if (/^(이야기|stories)$/i.test(title.trim())) return "Topics";
  return title || (index ? "Current status" : "Ongoing work");
}

function SegnoBody({
  data,
  view,
  onRead,
  topics,
  onChanged,
}: {
  data: MemoryPageData;
  view: SegnoMemoryView;
  onRead: (path: string) => void;
  topics: ReactNode;
  onChanged: () => Promise<void>;
}) {
  const sender = useCompanionSender(data.environmentId, view.id);
  const [showAll, setShowAll] = useState(false);
  const all = view.questions?.items ?? [];
  const questions = all.filter((item) => !item.sent && !item.proposal);
  const proposals = all.filter((item) => !item.sent && item.proposal);
  const answered = all.filter((item) => item.sent);
  const us = view.about.filter((line) => line.kind === "us");
  const diaries = view.records.filter((day) => day.diary).length;
  const records = showAll ? view.records : view.records.slice(0, RECORDS_SHOWN);
  const send = async (text: string, itemId: string) => {
    await sender.send(text, itemId);
    toastManager.add({ type: "success", title: `Sent to ${view.title}`, description: uiText(`${view.title} will see it in chat.`) });
    await onChanged();
  };
  return (
    <>
      {!sender.ready ? (
        <p className="-mb-3 px-4 text-xs text-muted-foreground">
          {`${view.title} is turned off. Enable it in Settings › Companion to send messages.`}
        </p>
      ) : null}

      {[{ title: "Unanswered questions", items: questions }, { title: "Prompt suggestions", items: proposals }].map(({ title, items }) => items.length ? (
        <MemorySection key={title} title={title} aside={items.length}>
          <MemoryList>
            {items.map((item) => <LineRow key={item.id} view={view} item={item} mode="answer" proposal={item.proposal} canSend={sender.ready} onSend={send} />)}
          </MemoryList>
        </MemorySection>
      ) : null)}
      {answered.length > 0 ? (
        <MemoryFold title="Answered questions" count={answered.length}>
          <MemoryList>{answered.map((item) => <LineRow key={item.id} view={view} item={item} mode="answer" proposal={item.proposal} canSend={sender.ready} onSend={send} />)}</MemoryList>
        </MemoryFold>
      ) : null}
      <MePages environmentId={data.environmentId} companionId={view.id} shared={data.user?.topics.flatMap((topic) => topic.items) ?? []}
        refresh={async () => { await Promise.all([onChanged(), data.reloadUser()]); }} />
      {view.status?.sections.map((section, index) => (
        <MemorySection key={section.title || index} title={statusHeading(section.title, index)} aside={section.items.length}>
          <MemoryList>
            {section.items.map((item) => (
              <LineRow key={item.id} view={view} item={item} mode="change" canSend={sender.ready} onSend={send} />
            ))}
          </MemoryList>
        </MemorySection>
      ))}

      {us.length > 0 ? (
        <MemorySection title="Between the two of you">
          <MemoryList>
            {us.map((item) => (
              <LineRow key={item.id} view={view} item={item} mode="change" canSend={sender.ready} onSend={send} />
            ))}
          </MemoryList>
        </MemorySection>
      ) : null}

      {topics}

      <MemorySection title="Records" aside={<Dots parts={[
        view.records.length === 1 ? "1 day" : `${view.records.length} days`,
        diaries === 1 ? "1 journal entry" : `${diaries} journal entries`,
      ]} />}>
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
                  <InlineText text={day.headline || day.date} />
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
        <MemorySection title="Weekly recap" aside={<span>{view.weekly.length === 1 ? "1 week" : `${view.weekly.length} weeks`}</span>}>
          <MemoryList>
            {view.weekly.map((week) => (
              <ListRow key={week.week} onClick={() => onRead(week.path)} trailing={<span translate="no">{week.week.replace(/^\d{4}-/, "")}</span>}>
                <RowTitle clamp={2}>
                  <InlineText text={week.headline} />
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
                title={entity.summary ? entity.summary.replace(/\*\*|`/g, "") : undefined}
                className="min-w-0 cursor-pointer rounded-[var(--rb-radius-menu)] px-4 py-2 text-left transition-colors hover:bg-[var(--rb-fill-quiet)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => onRead(entity.path)}
              >
                <span translate="no" className="block truncate text-[13px] text-foreground">
                  {entity.name}
                </span>
                {entity.summary ? <InlineText text={entity.summary} className="mt-0.5 block truncate text-xs text-muted-foreground" /> : null}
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
      <NoteLines text={item.text} />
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

const RECORD_KIND = { daily: "Daily record", diary: "Diary", weekly: "Weekly recap", entity: null, other: null } as const;

/** One record of the companion's as a detail: its name, what it is, its text, and how it changed. */
function RecordDetail({ data, view, path, topic, onClose }: {
  data: MemoryPageData;
  view: SegnoMemoryView;
  path: string;
  topic: Topic | undefined;
  onClose: () => void;
}) {
  const reader = useRef<HTMLElement>(null);
  useEffect(() => { reader.current?.focus({ preventScroll: true }); }, []);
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
  const title = topic?.title ?? entity?.name ?? (name.kind === "daily" && day?.headline ? day.headline : week?.headline ?? name.label);
  const heading = topic && body.match(/^# (.+?)\r?\n/);
  const kind = topic ? "Topics" : RECORD_KIND[name.kind];
  return (
    <>
      <BackLink label={view.title} onClick={onClose} />
      <DetailHero
        title={<InlineText text={title} />}
        line={
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            {kind ? <span>{kind}</span> : null}
            {kind && !topic && name.kind !== "entity" ? <span translate="no" className="tabular-nums">{name.label}</span> : null}
            {kind && file?.updatedAt ? <span aria-hidden>·</span> : null}
            {file?.updatedAt ? <span>{`Updated ${ago(file.updatedAt)}`}</span> : null}
          </span>
        }
      />
      <section ref={reader} tabIndex={-1} aria-label={title} className="px-4 text-[13px] wrap-anywhere outline-none">
        {error ? <p role="alert" className="text-destructive-foreground">Could not open this memory.</p> : null}
        {!file && !error ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" /> Loading
          </p>
        ) : null}
        {file ? <ChatMarkdown text={heading && heading[1] === title ? body.slice(heading[0].length) : body} cwd={undefined} /> : null}
      </section>
      {commits && commits.length > 0 ? (
        <MemorySection title="How it changed" aside={<span>{commits.length === 1 ? "1 change" : `${commits.length} changes`}</span>}>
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
