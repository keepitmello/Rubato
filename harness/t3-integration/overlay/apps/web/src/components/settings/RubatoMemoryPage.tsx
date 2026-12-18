// The memory page, organised by whose memory it is: at a glance, me (what agents know about the
// person, shared and companion-only), projects (one file = one question's current answer, with how it
// changed), Segno (its status board, questions, records, people) and the dream (state per store and
// the model ladder). Each part takes the layout of what the person does there (DESIGN.md section 2):
// the overview is a summary followed by lists, the lists are browse rows on the plain background, an
// opened file, record or dream run is a detail, and grouped cards stay only where values change.
// The server half is harness/t3-integration/src/memory/service.mjs.
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import {
  rubatoMemory,
  type MemoryInsights,
  type MemorySearchConfig,
  type MemorySearchHit,
  type MemoryStatus,
  type MemoryStoreSummary,
  type UserMemoryView,
  USER_STORE,
} from "../../state/rubatoMemory";
import { useWorkMemoryLinks } from "../../state/rubatoWorkMemory";
import { answerText, changeRequestText, rubatoSegnoMemory, useCompanionSender, type SegnoMemoryView } from "../../state/rubatoSegnoMemory";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { cn } from "../../lib/utils";
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { DreamView } from "./RubatoMemoryDream";
import {
  changePhrases,
  dreamGlance,
  fallbackTopics,
  foldNeeds,
  insightLanguage,
  listedStores,
  meCounts,
  memoryAddress,
  memorySearch,
  memorySearchFor,
  needsYou,
  openItems,
  placeCompanionLines,
  projectLine,
  weekTotals,
  type MemoryView,
  type NeedsYou,
} from "./RubatoMemoryPage.logic";
import {
  AnswerBox,
  ago,
  Dots,
  InlineText,
  ListRow,
  Loading,
  MemoryList,
  MemorySection,
  Muted,
  namedInInterface,
  NoteLines,
  Quiet,
  reportError,
  RowTitle,
  SummaryCard,
  useDismissed,
} from "./RubatoMemoryParts";
import { ProjectsView, type ProjectTarget } from "./RubatoMemoryProjects";
import { SegnoView, type SegnoTarget } from "./RubatoMemorySegno";
import { RubatoFilterBar } from "./RubatoSettingsPatterns";
import { SkillProposalsOverviewBanner } from "./RubatoSkillProposals";
import { overlapKey, PersonalitySection, UserMemoryPanel } from "./RubatoUserMemory";
import { SettingsPageContainer } from "./settingsLayout";

type EnvironmentId = ReturnType<typeof useReadyEnvironmentId>;

const NAV: ReadonlyArray<{ readonly view: MemoryView; readonly label: string }> = [
  { view: "home", label: "Overview" },
  { view: "me", label: "Me" },
  { view: "projects", label: "Projects" },
  { view: "segno", label: "Segno" },
  { view: "dream", label: "Dream" },
];

export interface MemoryPageData {
  readonly environmentId: EnvironmentId;
  readonly stores: readonly MemoryStoreSummary[] | null;
  readonly storesError: string | null;
  readonly memoryRoot: string | null;
  readonly status: MemoryStatus | null;
  readonly statusError: string | null;
  readonly user: UserMemoryView | null;
  readonly segno: SegnoMemoryView | null;
  readonly segnoError: string | null;
  readonly insights: MemoryInsights | null;
  readonly searchConfig: MemorySearchConfig | null;
  readonly reloadStores: () => Promise<void>;
  readonly reloadStatus: () => Promise<void>;
  readonly reloadSegno: () => Promise<void>;
  readonly reloadSearchConfig: () => Promise<void>;
  readonly setStatus: (next: MemoryStatus | null) => void;
  readonly setStores: (next: MemoryStoreSummary[] | null) => void;
  readonly setSearchConfig: (next: MemorySearchConfig | null) => void;
}

function useMemoryPageData(environmentId: EnvironmentId): MemoryPageData {
  const [stores, setStores] = useState<MemoryStoreSummary[] | null>(null);
  const [storesError, setStoresError] = useState<string | null>(null);
  const [memoryRoot, setMemoryRoot] = useState<string | null>(null);
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [user, setUser] = useState<UserMemoryView | null>(null);
  const [segno, setSegno] = useState<SegnoMemoryView | null>(null);
  const [segnoError, setSegnoError] = useState<string | null>(null);
  const [insights, setInsights] = useState<MemoryInsights | null>(null);
  const [searchConfig, setSearchConfig] = useState<MemorySearchConfig | null>(null);
  const language = insightLanguage(uiLanguage());

  const reloadStores = useCallback(async () => {
    if (environmentId === null) return;
    try {
      const next = await rubatoMemory.stores(environmentId);
      setStores(next.stores);
      setMemoryRoot(next.memoryRoot);
      setStoresError(null);
    } catch (error) {
      setStoresError(error instanceof Error ? error.message : String(error));
    }
  }, [environmentId]);
  const reloadStatus = useCallback(async () => {
    if (environmentId === null) return;
    try {
      setStatus(await rubatoMemory.status(environmentId));
      setStatusError(null);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : String(error));
    }
  }, [environmentId]);
  const reloadSegno = useCallback(async () => {
    if (environmentId === null) return;
    try {
      setSegno(namedInInterface(await rubatoSegnoMemory.memory(environmentId)));
      setSegnoError(null);
    } catch (error) {
      setSegnoError(error instanceof Error ? error.message : String(error));
    }
  }, [environmentId]);
  const reloadInsights = useCallback(async () => {
    if (environmentId === null) return;
    try {
      setInsights(await rubatoMemory.insights(environmentId, language));
    } catch {
      // The page reads fine without them: counts and titles stand in.
    }
  }, [environmentId, language]);
  const reloadSearchConfig = useCallback(async () => {
    if (environmentId === null) return;
    try {
      setSearchConfig(await rubatoMemory.searchConfig(environmentId));
    } catch {
      // Older server or unavailable config: hide rather than failing the whole page.
    }
  }, [environmentId]);

  useEffect(() => {
    if (environmentId === null) return;
    void reloadStores();
    void reloadStatus();
    void reloadSegno();
    void reloadInsights();
    void reloadSearchConfig();
    void rubatoMemory.userView(environmentId).then(setUser, () => undefined);
  }, [environmentId, reloadStores, reloadStatus, reloadSegno, reloadInsights, reloadSearchConfig]);

  // A model call writes the overlaps and the week's lines in the background; look again until it is done.
  const insightsWorking =
    insights !== null && (insights.projects.status === "working" || Object.values(insights.overlaps).some((entry) => entry.status === "working"));
  useEffect(() => {
    if (!insightsWorking) return;
    const timer = window.setTimeout(() => void reloadInsights(), 4_000);
    return () => window.clearTimeout(timer);
  }, [insightsWorking, insights, reloadInsights]);

  // A dream runs for minutes; while one is going, look again every 15 seconds.
  const dreaming = stores?.some((store) => store.running !== null) ?? false;
  useEffect(() => {
    if (!dreaming) return;
    const timer = window.setInterval(() => {
      void reloadStores();
      void reloadStatus();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [dreaming, reloadStores, reloadStatus]);

  return {
    environmentId, stores, storesError, memoryRoot, status, statusError, user, segno, segnoError, insights, searchConfig,
    reloadStores, reloadStatus, reloadSegno, reloadSearchConfig, setStatus, setStores, setSearchConfig,
  };
}

export function RubatoMemoryPage() {
  // A different work location must never inherit a pending read or an edit
  // from the previous store. The page address already retains its open view.
  const environmentId = useReadyEnvironmentId();
  const links = useWorkMemoryLinks().filter(link => link.client === environmentId || link.host === environmentId);
  return <MemoryPage key={JSON.stringify([environmentId, links])} environmentId={environmentId} />;
}

function MemoryPage({ environmentId }: { environmentId: EnvironmentId }) {
  // A language switch draws the page again, so times and model summaries follow it.
  useSyncExternalStore(subscribeUiLanguage, uiLanguage);
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const [initial] = useState(() => memoryAddress(memorySearch(search)));
  const [view, setView] = useState<MemoryView>(initial.view);
  const [project, setProject] = useState<ProjectTarget | null>(initial.project);
  const [segnoTarget, setSegnoTarget] = useState<SegnoTarget | null>(initial.segno);
  const [meHighlight, setMeHighlight] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const data = useMemoryPageData(environmentId);
  const { dismissed, dismiss } = useDismissed();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void navigate({ to: "/memory", search: memorySearchFor({ view, project, segno: segnoTarget }), replace: true });
  }, [navigate, view, project, segnoTarget]);
  const toTop = useCallback(() => scrollRef.current?.querySelector("[data-settings-page-scroll]")?.scrollTo({ top: 0 }), []);
  const go = useCallback((next: MemoryView, target?: { project?: ProjectTarget | null; segno?: SegnoTarget | null; me?: string | null }) => {
    setView(next);
    if (target?.project !== undefined) setProject(target.project);
    if (target?.segno !== undefined) setSegnoTarget(target.segno);
    if (target?.me !== undefined) setMeHighlight(target.me);
    toTop();
  }, [toTop]);
  // A search result opens its place; the search itself is done.
  const goFromSearch = useCallback<typeof go>((next, target) => {
    setQuery("");
    go(next, target);
  }, [go]);

  const segno = data.segno;
  const overlaps = segno ? (data.insights?.overlaps[segno.id]?.value?.pairs ?? []) : [];
  const needs = needsYou({ segno, overlaps, user: data.user, stores: data.stores ?? [], dismissed });
  const counts = meCounts(data.user, segno);

  // Every view opens the same way from the switcher: Projects and Segno start at their lists.
  const open = (entry: MemoryView) =>
    go(entry, entry === "projects" ? { project: null } : entry === "segno" ? { segno: null } : undefined);
  const viewLabel = (entry: MemoryView, label: string) => (entry === "segno" && segno ? segno.title : label);
  return (
    <div ref={scrollRef} data-rubato-memory-page="" className="flex min-h-0 min-w-0 flex-1">
      <SettingsPageContainer width="wide">
        <RubatoFilterBar<MemoryView>
          // Narrow screens stack the view switcher over a full-width search instead of squeezing both into one row.
          className="max-sm:flex-col max-sm:items-stretch"
          ariaLabel="Memory"
          options={NAV.map((entry) => ({ value: entry.view, label: viewLabel(entry.view, entry.label) }))}
          value={view}
          onValueChange={open}
          search={query}
          onSearchChange={setQuery}
          searchPlaceholder="Search all memory"
        />
        {query.trim() !== "" ? (
          <MemorySearchResults environmentId={data.environmentId} query={query} segnoTitle={segno?.title ?? "Segno"} onGo={goFromSearch} />
        ) : view === "home" ? (
          <GlanceView data={data} needs={needs} counts={counts} onGo={go} onDismiss={dismiss} />
        ) : view === "me" ? (
          <MeView data={data} highlight={meHighlight} dismissed={dismissed} onDismiss={dismiss} />
        ) : view === "projects" ? (
          <ProjectsView
            data={data}
            target={project}
            onTarget={(target) => {
              // Opening a project or going back to the list starts at the top; picking a question beside the list does not.
              if ((target === null) !== (project === null) || target?.store !== project?.store) toTop();
              setProject(target);
            }}
          />
        ) : view === "segno" ? (
          <SegnoView
            data={data}
            target={segnoTarget}
            onTarget={(target) => {
              setSegnoTarget(target);
              toTop();
            }}
          />
        ) : (
          <DreamView data={data} onOpenStore={(store) => go("projects", { project: { store } })} onTop={toTop} />
        )}
      </SettingsPageContainer>
    </div>
  );
}

type Go = (view: MemoryView, target?: { project?: ProjectTarget | null; segno?: SegnoTarget | null; me?: string | null }) => void;

// --- Overview: a summary (DESIGN.md 2.5), then what needs the person and what changed as browse lists.

function GlanceView({
  data,
  needs,
  counts,
  onGo,
  onDismiss,
}: {
  data: MemoryPageData;
  needs: readonly NeedsYou[];
  counts: ReturnType<typeof meCounts>;
  onGo: Go;
  onDismiss: (id: string) => void;
}) {
  const { segno, insights } = data;
  const listed = data.stores ? listedStores(data.stores) : null;
  const projects = insights?.changes.projects ?? null;
  const latest = (listed ?? []).reduce<string | null>((at, store) => (store.lastChangeAt && (!at || store.lastChangeAt > at) ? store.lastChangeAt : at), null);
  const dream = data.stores ? dreamGlance(data.stores) : null;
  const questions = (segno?.questions?.items ?? []).filter((item) => !item.sent).length;
  return (
    <>
      <SkillProposalsOverviewBanner environmentId={data.environmentId} onOpenDream={() => onGo("dream")} />
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <WeekCard className="col-span-2 lg:row-span-2" insights={insights} />
          <SummaryCard
            label="Me"
            tone="info"
            value={data.user ? counts.shared : "–"}
            sub={segno && counts.companion > 0 ? `${segno.title} keeps ${counts.companion} of its own` : "Every agent reads these"}
            onClick={() => onGo("me")}
          />
          <SummaryCard
            label={segno ? <span translate="no">{segno.title}</span> : "Segno"}
            tone="info"
            value={segno ? openItems(segno) : "–"}
            sub={questions > 0 ? `Open on its board · ${questions} questions` : "Open on its board"}
            onClick={() => onGo("segno", { segno: null })}
          />
          <SummaryCard
            label="Projects"
            tone="success"
            value={listed ? listed.length : "–"}
            sub={latest ? `Updated ${ago(latest)}` : undefined}
            onClick={() => onGo("projects", { project: null })}
          />
          <SummaryCard
            label="Dream"
            tone="primary"
            value={dream?.lastAt ? ago(dream.lastAt) : "–"}
            sub={
              dream === null ? undefined : dream.running.length > 0 ? (
                <span className="text-primary">
                  <span>Dreaming now</span> <span translate="no">{dream.running.join(", ")}</span>
                </span>
              ) : dream.failed.length > 0 ? (
                <span className="text-warning-foreground">{`${dream.failed.length} failed`}</span>
              ) : (
                `${dream.on} dream daily`
              )
            }
            onClick={() => onGo("dream")}
          />
        </div>
        {segno ? <p data-rubato-browse-footer="">{`Your memory is read by every agent; ${segno.title}'s only by ${segno.title}.`}</p> : null}
      </div>

      {needs.length > 0 ? <NeedsYouList data={data} needs={needs} onGo={onGo} onDismiss={onDismiss} /> : null}

      <MemorySection title="Recently changed" aside={insights ? <span>{`Last ${insights.changes.days} days · by project`}</span> : undefined}>
        {projects === null ? (
          <Loading />
        ) : projects.length === 0 ? (
          <Quiet>Nothing changed this week.</Quiet>
        ) : (
          <MemoryList>
            {projects.map((project) => {
              const line = projectLine(insights, project.store);
              const fallback = fallbackTopics(project);
              const phrases = changePhrases(project);
              return (
                <ListRow key={project.store} onClick={() => onGo("projects", { project: { store: project.store } })} trailing={ago(project.at)}>
                  <div className="truncate">
                    <span translate="no" className="font-medium text-foreground">
                      {project.store}
                    </span>
                    {phrases.map((entry) => (
                      <span key={entry.phrase} className="text-muted-foreground">
                        {" · "}
                        <span>{entry.phrase.replace("{0}", String(entry.n))}</span>
                      </span>
                    ))}
                  </div>
                  {line ? (
                    <Muted className="line-clamp-2 text-[13px] leading-[18px]">
                      <InlineText text={line} />
                    </Muted>
                  ) : (
                    <Muted className="truncate text-[13px] leading-[18px]">
                      <span translate="no">{fallback.titles.join(" · ")}</span>
                      {fallback.more > 0 ? (
                        <>
                          {" · "}
                          <span>{`${fallback.more} more`}</span>
                        </>
                      ) : null}
                    </Muted>
                  )}
                </ListRow>
              );
            })}
          </MemoryList>
        )}
        {insights?.projects.status === "working" && !projectLine(insights, projects?.[0]?.store ?? "") ? (
          <Quiet className="text-xs">
            <Spinner className="size-3" /> Writing a plain summary for each project…
          </Quiet>
        ) : null}
      </MemorySection>
    </>
  );
}

/** The week's one number: answers that changed, split by kind, and who saved them. */
function WeekCard({ insights, className }: { insights: MemoryInsights | null; className?: string }) {
  const projects = insights?.changes.projects ?? null;
  const totals = projects ? weekTotals(projects) : null;
  const kinds = totals
    ? ([
        { key: "decision", label: "Decisions", n: totals.kinds.decision, fill: "bg-primary" },
        { key: "reference", label: "Facts", n: totals.kinds.reference, fill: "bg-info" },
        { key: "other", label: "Notes", n: totals.kinds.other, fill: "bg-muted-foreground/45" },
      ] as const)
    : [];
  return (
    <SummaryCard
      className={cn("justify-between", className)}
      label="This week"
      tone="success"
      value={totals ? totals.files : "–"}
      unit={totals ? "answers changed" : undefined}
      sub={totals ? `In ${totals.projects} projects, last ${insights!.changes.days} days` : <Spinner className="size-3" />}
    >
      {totals && totals.files > 0 ? (
        <span className="mt-auto block space-y-2.5 pt-4">
          <span className="flex h-2 w-full overflow-hidden rounded-[3px] bg-[var(--rb-fill-control)]" aria-hidden>
            {kinds.map((kind) =>
              kind.n > 0 ? <span key={kind.key} className={cn("h-full", kind.fill)} style={{ width: `${(kind.n / totals.files) * 100}%` }} /> : null,
            )}
          </span>
          <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {kinds.map((kind) => (
              <span key={kind.key} className="inline-flex items-center gap-1.5">
                <span aria-hidden className={cn("size-2 rounded-[2px]", kind.fill)} />
                <span>{kind.label}</span>
                <span className="text-foreground tabular-nums">{kind.n}</span>
              </span>
            ))}
          </span>
          <span className="block text-xs text-muted-foreground">
            <Dots
              parts={[
                totals.writers.dream > 0 ? `${totals.writers.dream} saves by the dream` : null,
                totals.writers.session > 0 ? `${totals.writers.session} by sessions` : null,
                totals.writers.you > 0 ? `${totals.writers.you} by you` : null,
              ]}
            />
          </span>
        </span>
      ) : null}
    </SummaryCard>
  );
}

function NeedsYouList({
  data,
  needs,
  onGo,
  onDismiss,
}: {
  data: MemoryPageData;
  needs: readonly NeedsYou[];
  onGo: Go;
  onDismiss: (id: string) => void;
}) {
  const segnoTitle = data.segno?.title ?? "Segno";
  const sender = useCompanionSender(data.environmentId, data.segno?.id ?? "segno");
  const [answering, setAnswering] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? needs : foldNeeds(needs);
  return (
    <MemorySection title="Needs you" aside={<span>{`${needs.length} items`}</span>}>
      <MemoryList>
        {shown.map((item) => {
          if (item.kind === "question")
            return (
              <ListRow
                key={item.id}
                actions={
                  answering === item.id ? null : (
                    <Button size="xs" variant="outline" disabled={!sender.ready} title={sender.ready ? undefined : `${segnoTitle} is not in the app right now.`} onClick={() => setAnswering(item.id)}>
                      Answer
                    </Button>
                  )
                }
              >
                <NoteLines text={item.text} />
                <Muted className="truncate">
                  <span>{`${segnoTitle} asks`}</span>
                  {item.refs ? <span translate="no">{` · ${item.refs}`}</span> : null}
                </Muted>
                {answering === item.id ? (
                  <AnswerBox
                    companion={segnoTitle}
                    onCancel={() => setAnswering(null)}
                    onSend={async (answer) => {
                      await sender.send(answerText(item.text, answer), item.id);
                      setAnswering(null);
                      toastManager.add({ type: "success", title: `Sent to ${segnoTitle}`, description: uiText(`${segnoTitle} reads it in its conversation.`) });
                      await data.reloadSegno();
                    }}
                  />
                ) : null}
              </ListRow>
            );
          if (item.kind === "proposal")
            return (
              <ListRow key={item.id} onClick={() => onGo("segno", { segno: null })} trailing="Proposal">
                <NoteLines text={item.text} />
                <Muted className="truncate">
                  <span>{`${segnoTitle} suggests a line for its prompt`}</span>
                  {item.refs ? <span translate="no">{` · ${item.refs}`}</span> : null}
                </Muted>
              </ListRow>
            );
          if (item.kind === "overlap")
            return (
              <ListRow
                key={item.id}
                onClick={() => onGo("me", { me: item.overlap.shared })}
                trailing={item.overlap.relation === "conflict" ? <span className="text-warning-foreground">Conflict</span> : "Overlap"}
              >
                <RowTitle clamp={2}>
                  <span>{`${segnoTitle} only:`}</span> <span translate="no">“</span>
                  <InlineText text={item.line} />
                  <span translate="no">”</span>
                </RowTitle>
                <Muted className="line-clamp-2">
                  <span>Every agent:</span> <span translate="no">“</span>
                  <InlineText text={item.shared} />
                  <span translate="no">”</span>
                  {item.overlap.note ? <span translate="no">{` · ${item.overlap.note}`}</span> : null}
                </Muted>
              </ListRow>
            );
          if (item.kind === "dream-failed")
            return (
              <ListRow key={item.id} onClick={() => onGo("dream")} trailing={<span className="text-warning-foreground">Dream failed</span>}>
                <RowTitle>
                  <span translate="no">{item.store}</span>
                </RowTitle>
                {item.reason ? (
                  <Muted className="truncate">
                    <span translate="no">{item.reason.split("\n")[0]}</span>
                  </Muted>
                ) : null}
              </ListRow>
            );
          return (
            <ListRow
              key={item.id}
              actions={
                <Button size="xs" variant="ghost" onClick={() => onDismiss(item.id)}>
                  Got it
                </Button>
              }
            >
              <RowTitle>
                <span translate="no">{item.stores.join(", ")}</span>
              </RowTitle>
              <Muted>Opened by an agent but nothing was ever saved, so they are not listed as memory.</Muted>
            </ListRow>
          );
        })}
      </MemoryList>
      {needs.length > foldNeeds(needs).length ? (
        <div className="px-2.5">
          <Button size="xs" variant="ghost" className="text-muted-foreground" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${needs.length}`}
          </Button>
        </div>
      ) : null}
    </MemorySection>
  );
}

/** Every project's memory, what is remembered about the person, and the companion's records, as one search. */
function MemorySearchResults({
  environmentId,
  query,
  segnoTitle,
  onGo,
}: {
  environmentId: EnvironmentId;
  query: string;
  segnoTitle: string;
  onGo: Go;
}) {
  const [results, setResults] = useState<{
    query: string;
    hits: MemorySearchHit[];
    segno: ReadonlyArray<{ path: string; line: number; text: string }>;
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const text = query.trim();
  // Searching waits for a pause in typing, then asks both memories at once.
  useEffect(() => {
    if (text === "" || environmentId === null) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      Promise.all([
        rubatoMemory.search(environmentId, text),
        rubatoSegnoMemory.search(environmentId, text).catch(() => ({ results: [], truncated: false })),
      ]).then(
        ([memory, segno]) => {
          if (!cancelled) setResults({ query: text, hits: memory.results, segno: segno.results.slice(0, 8) });
        },
        (cause: unknown) => {
          if (!cancelled) reportError("Could not search memory", cause);
        },
      ).finally(() => {
        if (!cancelled) setSearching(false);
      });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [environmentId, text]);
  const count = results ? results.hits.length + results.segno.length : null;
  return (
    <MemorySection title="Search results" aside={searching ? <Spinner className="size-3.5" /> : count !== null ? <span>{`${count} items`}</span> : undefined}>
      {results === null ? <Loading label="Searching" /> : null}
      {results !== null && results.hits.length === 0 && results.segno.length === 0 ? <Quiet>{`Nothing in memory matches "${results.query}"`}</Quiet> : null}
      {results !== null && count !== null && count > 0 ? (
        <MemoryList>
          {results.hits.map((hit) => (
            <ListRow
              key={`${hit.store}/${hit.path}`}
              trailing={hit.store === USER_STORE ? "Me" : <span translate="no">{hit.store}</span>}
              onClick={() => (hit.store === USER_STORE ? onGo("me", { me: hit.path }) : onGo("projects", { project: { store: hit.store, file: hit.path } }))}
            >
              <RowTitle>
                <span translate="no">{hit.description ?? hit.path}</span>
              </RowTitle>
              <Muted className="truncate">
                <InlineText text={hit.preview} />
              </Muted>
            </ListRow>
          ))}
          {results.segno.map((hit) => (
            <ListRow key={`segno:${hit.path}:${hit.line}`} trailing={segnoTitle} onClick={() => onGo("segno", { segno: { path: hit.path } })}>
              <RowTitle>
                <InlineText text={hit.text} />
              </RowTitle>
              <Muted className="truncate">
                <span translate="no">{hit.path}</span>
              </Muted>
            </ListRow>
          ))}
        </MemoryList>
      ) : null}
    </MemorySection>
  );
}

// --- Me: a detail about the person (DESIGN.md 2.6), its settings at the bottom.

function MeView({
  data,
  highlight,
  dismissed,
  onDismiss,
}: {
  data: MemoryPageData;
  highlight: string | null;
  dismissed: ReadonlySet<string>;
  onDismiss: (id: string) => void;
}) {
  const { segno } = data;
  const sender = useCompanionSender(data.environmentId, segno?.id ?? "segno");
  const overlapState = segno ? (data.insights?.overlaps[segno.id] ?? null) : null;
  const overlaps = overlapState?.value?.pairs ?? [];
  const sharedPaths = new Set((data.user?.topics ?? []).flatMap((topic) => topic.items.map((item) => item.path)));
  const lines = (segno?.about ?? []).filter((line) => line.kind === "user");
  const placed = placeCompanionLines(lines, overlaps, sharedPaths);
  return (
    <UserMemoryPanel
      environmentId={data.environmentId}
      highlight={highlight}
      checkingOverlaps={overlapState?.status === "working"}
      companion={
        segno
          ? {
              id: segno.id,
              title: segno.title,
              placed,
              overlapStatus: overlapState?.status ?? null,
              canAsk: sender.ready,
              kept: dismissed,
              onKeep: (overlap) => onDismiss(overlapKey(overlap)),
              onAsk: async (line, request) => {
                try {
                  await sender.send(changeRequestText(line.text, request), line.id);
                  toastManager.add({ type: "success", title: `Sent to ${segno.title}`, description: uiText(`${segno.title} changes its own notes when it reads it.`) });
                  await data.reloadSegno();
                  return true;
                } catch (error) {
                  reportError(`Could not send to ${segno.title}`, error);
                  return false;
                }
              },
            }
          : null
      }
      footer={<PersonalitySection environmentId={data.environmentId} />}
    />
  );
}
