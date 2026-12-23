// Overview, search and navigation across shared, project and companion memory.
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import {
  rubatoMemory,
  type DreamCenter,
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
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { DreamView } from "./RubatoMemoryDream";
import {
  changePhrases,
  dreamGlance,
  fallbackTopics,
  foldNeeds,
  insightLanguage,
  isMemoryTopic,
  listedStores,
  meCounts,
  memoryAddress,
  memorySearch,
  memorySearchFor,
  needsYou,
  openItems,
  recordName,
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
  MemoryFold,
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
import { useSkillProposalSummary } from "./RubatoSkillProposals";
import { overlapKey, PersonalitySection, UserMemoryPanel } from "./RubatoUserMemory";
import { SettingsPageContainer } from "./settingsLayout";

type EnvironmentId = ReturnType<typeof useReadyEnvironmentId>;

const NAV: ReadonlyArray<{ readonly view: MemoryView; readonly label: string }> = [
  { view: "home", label: "Overview" },
  { view: "me", label: "Me" },
  { view: "projects", label: "Projects" },
  { view: "segno", label: "Segno" },
  { view: "dream", label: "Automatic upkeep" },
];

export interface MemoryPageData {
  readonly environmentId: EnvironmentId;
  readonly stores: readonly MemoryStoreSummary[] | null;
  readonly storesError: string | null;
  readonly memoryRoot: string | null;
  readonly status: MemoryStatus | null;
  readonly statusError: string | null;
  readonly user: UserMemoryView | null;
  readonly userFailed: boolean;
  readonly reloadUser: () => Promise<void>;
  readonly companions: Awaited<ReturnType<typeof rubatoSegnoMemory.companions>>["companions"] | null;
  readonly companionsFailed: boolean;
  readonly reloadCompanions: () => Promise<void>;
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
  const [userFailed, setUserFailed] = useState(false);
  const userRequest = useRef(0);
  const reloadUser = useCallback(async () => {
    if (environmentId === null) return;
    const request = ++userRequest.current;
    setUserFailed(false);
    try {
      const next = await rubatoMemory.userView(environmentId);
      if (request === userRequest.current) setUser(next);
    } catch {
      if (request === userRequest.current) setUserFailed(true);
    }
  }, [environmentId]);
  const [companions, setCompanions] = useState<MemoryPageData["companions"]>(null);
  const [companionsFailed, setCompanionsFailed] = useState(false);
  const reloadCompanions = useCallback(async () => {
    if (environmentId === null) return;
    setCompanionsFailed(false);
    try {
      setCompanions((await rubatoSegnoMemory.companions(environmentId)).companions);
    } catch {
      setCompanionsFailed(true);
    }
  }, [environmentId]);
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
    void reloadCompanions();
    void reloadInsights();
    void reloadSearchConfig();
    void reloadUser();
  }, [environmentId, reloadStores, reloadStatus, reloadSegno, reloadInsights, reloadSearchConfig, reloadCompanions, reloadUser]);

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
    companions, companionsFailed, reloadCompanions, reloadUser, userFailed,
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
  const previousView = useRef(view);
  useEffect(() => {
    if (previousView.current === "me" && view !== "me") void data.reloadUser();
    previousView.current = view;
  }, [data.reloadUser, view]);

  // Every view opens the same way from the switcher: Projects and Segno start at their lists.
  const open = (entry: MemoryView) =>
    goFromSearch(entry, entry === "projects" ? { project: null } : entry === "segno" ? { segno: null } : { me: null });
  const viewLabel = (entry: MemoryView, label: string) => (entry === "segno" ? (data.companions?.length ?? 0) > 1 ? "My companions" : segno?.title ?? label : label);
  return (
    <div ref={scrollRef} data-rubato-memory-page="" className="flex min-h-0 min-w-0 flex-1">
      <SettingsPageContainer width="wide">
        <RubatoFilterBar<MemoryView>
          // Narrow screens stack the view switcher over a full-width search instead of squeezing both into one row.
          className="max-sm:flex-col max-sm:items-stretch [&_[data-slot=toggle-group]]:max-w-full [&_[data-slot=toggle-group]]:overflow-x-auto"
          ariaLabel="Memory"
          options={NAV.map((entry) => ({ value: entry.view, label: viewLabel(entry.view, entry.label) }))}
          value={view}
          onValueChange={open}
          search={query}
          onSearchChange={setQuery}
          searchPlaceholder="Search all memory"
        />
        {query.trim() !== "" ? (
          <MemorySearchResults data={data} query={query} onGo={goFromSearch} />
        ) : view === "home" ? (
          <GlanceView data={data} dismissed={dismissed} onGo={go} onDismiss={dismiss} />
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

// --- Overview: actionable rows first, then a summary and the list of recent changes.

function GlanceView({
  data,
  dismissed,
  onGo,
  onDismiss,
}: {
  data: MemoryPageData;
  dismissed: ReadonlySet<string>;
  onGo: Go;
  onDismiss: (id: string) => void;
}) {
  const { segno, insights, companions, environmentId } = data;
  const proposals = useSkillProposalSummary(environmentId);
  const [center, setCenter] = useState<DreamCenter | null>(null);
  const [centerFailed, setCenterFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [others, setOthers] = useState<{ open: number; privateCount: number } | null>(null);
  const [othersFailed, setOthersFailed] = useState(false);
  useEffect(() => {
    if (environmentId === null || !companions) return;
    let cancelled = false;
    setOthers(null);
    setOthersFailed(false);
    void Promise.all(companions.filter((entry) => entry.id !== "segno" && entry.hasMemory)
      .map((entry) => rubatoSegnoMemory.memory(environmentId, entry.id))).then(
      (views) => {
        if (!cancelled) setOthers({
          open: views.reduce((n, view) => n + openItems(view), 0),
          privateCount: views.reduce((n, view) => n + meCounts(null, view).companion, 0),
        });
      },
      () => { if (!cancelled) setOthersFailed(true); },
    );
    return () => { cancelled = true; };
  }, [companions, environmentId, retry]);
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    let timer: number | undefined;
    setCenterFailed(false);
    const refresh = async () => {
      try {
        const next = await rubatoMemory.dreamCenter(environmentId);
        if (cancelled) return;
        setCenter(next);
        if (next.targets.some((target) => target.running)) timer = window.setTimeout(refresh, 15_000);
      } catch {
        if (!cancelled) {
          setCenter(null);
          setCenterFailed(true);
        }
      }
    };
    void refresh();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [environmentId, retry]);
  const needs = needsYou({
    segno, overlaps: segno ? insights?.overlaps[segno.id]?.value?.pairs ?? [] : [],
    user: data.user, stores: data.stores ?? [], dismissed,
    targets: center?.targets ?? [], improvements: proposals?.pendingCount ?? 0,
  });
  const actions = needs.filter((item) => item.kind !== "empty-stores" &&
    (item.kind !== "overlap" || !dismissed.has(overlapKey(item.overlap))));
  const empty = needs.find((item) => item.kind === "empty-stores");
  const privateCount = others && segno ? others.privateCount + meCounts(null, segno).companion : null;
  const openCount = others && segno ? others.open + openItems(segno) : null;
  const multiple = (companions?.length ?? 0) > 1;
  const listed = data.stores ? listedStores(data.stores) : null;
  const projects = insights?.changes.projects ?? null;
  const latest = (listed ?? []).reduce<string | null>((at, store) => (store.lastChangeAt && (!at || store.lastChangeAt > at) ? store.lastChangeAt : at), null);
  const upkeep = data.stores && center ? dreamGlance(data.stores, center.targets) : null;
  const incomplete = centerFailed || othersFailed || data.userFailed || data.companionsFailed || data.segnoError || data.storesError;
  return (
    <>
      {actions.length > 0 ? <NeedsYouList data={data} needs={actions} onGo={onGo} /> : null}
      {incomplete ? (
        <Quiet error>
          <span>Some memory updates are unavailable.</span>
          <Button size="xs" variant="outline" onClick={() => {
            if (data.userFailed) void data.reloadUser();
            if (data.companionsFailed) void data.reloadCompanions();
            if (data.segnoError) void data.reloadSegno();
            if (data.storesError) void data.reloadStores();
            setRetry((value) => value + 1);
          }}>Try again</Button>
        </Quiet>
      ) : null}
      <div className="@container">
        <div className="grid grid-cols-1 gap-3 @xs:grid-cols-2 @3xl:grid-cols-5 [&_[data-rubato-summary-card]>span]:whitespace-normal [&_[data-rubato-summary-card]>span]:wrap-anywhere">
          <SummaryCard
            data-memory-summary="me"
            label="Me"
            tone="info"
            value={data.user?.count ?? "–"}
            unit="Shared memory"
            sub={privateCount ? <><span>Companions only</span> · <span className="tabular-nums">{privateCount}</span></> : "Shared with all agents"}
            onClick={() => onGo("me", { me: null })}
          />
          <SummaryCard
            data-memory-summary="companions"
            label={multiple ? "My companions" : segno ? <span translate="no">{segno.title}</span> : "Segno"}
            tone="info"
            value={openCount ?? "–"}
            sub={multiple ? <><span>Open in companion settings</span> · <span translate="no">{companions?.map((entry) => uiText(entry.title)).join(", ")}</span></> : "Open in companion settings"}
            onClick={() => onGo("segno", { segno: null })}
          />
          <SummaryCard
            data-memory-summary="projects"
            label="Projects"
            tone="success"
            value={listed ? listed.length : "–"}
            sub={latest ? `Updated ${ago(latest)}` : undefined}
            onClick={() => onGo("projects", { project: null })}
          />
          <SummaryCard
            data-memory-summary="upkeep"
            label="Automatic upkeep"
            tone="primary"
            className="@3xl:col-span-2 [&>span:nth-child(2)>span]:whitespace-normal"
            value={upkeep?.lastAt ? ago(upkeep.lastAt) : "–"}
            sub={!upkeep ? undefined : upkeep.running.length ? (
              <span data-upkeep-state="running" className="text-primary">Updating now</span>
            ) : upkeep.failed.length ? (
              <span data-upkeep-state="failed" className="text-warning-foreground">{`${upkeep.failed.length} failed`}</span>
            ) : !upkeep.on ? "Paused" : upkeep.lastAt ? "Last update" : "Waiting for the first update"}
            onClick={() => onGo("dream")}
          />
        </div>
      </div>

      <MemorySection title="Recently changed" aside={insights ? <span>{insights.changes.days === 1 ? "Last 1 day · by project" : `Last ${insights.changes.days} days · by project`}</span> : undefined}>
        {insights ? <WeekCard insights={insights} /> : null}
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
      {empty ? (
        <Quiet className="text-xs">
          <span className="min-w-0 wrap-anywhere"><span translate="no">{empty.stores.join(", ")}</span> · <span>Created by an agent with no saved notes yet.</span></span>
          <Button size="xs" variant="ghost" onClick={() => onDismiss(empty.id)}>Got it</Button>
        </Quiet>
      ) : null}
    </>
  );
}

function WeekCard({ insights }: { insights: MemoryInsights }) {
  const totals = weekTotals(insights.changes.projects);
  if (!totals.files) return null;
  const projectCount = totals.projects === 1 ? "1 project" : `${totals.projects} projects`;
  const dayCount = insights.changes.days === 1 ? "1 day" : `${insights.changes.days} days`;
  return (
    <MemoryFold title="Changes this week" count={totals.files}>
      <div className="space-y-1 px-4 py-1 text-xs text-muted-foreground tabular-nums">
        <Dots parts={[`In ${projectCount}, last ${dayCount}`]} />
        <div className="flex flex-wrap gap-x-4">
          <span><span>Decisions</span> {totals.kinds.decision}</span>
          <span><span>Facts</span> {totals.kinds.reference}</span>
          <span><span>Notes</span> {totals.kinds.other}</span>
        </div>
        <Dots parts={[
          totals.writers.dream > 0 ? `${totals.writers.dream} saved automatically` : null,
          totals.writers.session > 0 ? `${totals.writers.session} saved by chats` : null,
          totals.writers.you > 0 ? `${totals.writers.you} added by you` : null,
        ]} />
      </div>
    </MemoryFold>
  );
}

function NeedsYouList({
  data,
  needs,
  onGo,
}: {
  data: MemoryPageData;
  needs: readonly NeedsYou[];
  onGo: Go;
}) {
  const segnoTitle = data.segno?.title ?? "Segno";
  const sender = useCompanionSender(data.environmentId, data.segno?.id ?? "segno");
  const [answering, setAnswering] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? needs : foldNeeds(needs);
  return (
    <MemorySection id="memory-needs-review" title="Needs review" aside={<span>{needs.length === 1 ? "1 item" : `${needs.length} items`}</span>}>
      <MemoryList>
        {shown.map((item) => {
          if (item.kind === "improvements")
            return (
              <ListRow key={item.id} data-need-kind="improvements" onClick={() => onGo("dream")} trailing="View suggestions">
                <RowTitle clamp={2}><span>Workflow improvements</span> · <span className="tabular-nums">{item.count}</span></RowTitle>
              </ListRow>
            );
          if (item.kind === "question")
            return (
              <ListRow
                key={item.id}
                data-need-kind="question"
                actions={
                  answering === item.id ? null : (
                    <Button size="xs" variant="outline" data-need-answer="" disabled={!sender.ready} title={sender.ready ? undefined : `${segnoTitle} is not in the app right now.`} onClick={() => setAnswering(item.id)}>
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
                      toastManager.add({ type: "success", title: `Sent to ${segnoTitle}`, description: uiText(`${segnoTitle} will see it in chat.`) });
                      await data.reloadSegno();
                    }}
                  />
                ) : null}
              </ListRow>
            );
          if (item.kind === "proposal")
            return (
              <ListRow key={item.id} data-need-kind="proposal" onClick={() => onGo("segno", { segno: null })} trailing="Proposal">
                <NoteLines text={item.text} />
                <Muted className="truncate">
                  <span>{`${segnoTitle} suggested a prompt update`}</span>
                  {item.refs ? <span translate="no">{` · ${item.refs}`}</span> : null}
                </Muted>
              </ListRow>
            );
          if (item.kind === "overlap")
            return (
              <ListRow
                key={item.id}
                data-need-kind="overlap"
                data-overlap-relation={item.overlap.relation}
                onClick={() => onGo("me", { me: item.overlap.shared })}
                trailing={item.overlap.relation === "conflict" ? <span className="text-warning-foreground">Conflict</span> : "Overlap"}
              >
                <RowTitle clamp={2}>
                  <span>{`${segnoTitle} only:`}</span> <span translate="no">“</span>
                  <InlineText text={item.line} />
                  <span translate="no">”</span>
                </RowTitle>
                <Muted className="line-clamp-2">
                  <span>All agents:</span> <span translate="no">“</span>
                  <InlineText text={item.shared} />
                  <span translate="no">”</span>
                  {item.overlap.note ? <span translate="no">{` · ${item.overlap.note}`}</span> : null}
                </Muted>
              </ListRow>
            );
          if (item.kind === "empty-stores") return null;
          return (
            <ListRow key={item.id} data-need-kind="upkeep-failed" onClick={() => onGo("dream")} trailing={<span className="text-warning-foreground">Upkeep failed</span>}>
              <RowTitle clamp={2}>
                {item.source === "user" ? <span>Shared memory</span> : (
                  <span translate="no">{item.source === "project" ? item.store : uiText(item.store)}</span>
                )}
                {item.source === "docs" ? <> · <span>Documents</span></> : null}
              </RowTitle>
            </ListRow>
          );
        })}
      </MemoryList>
      {needs.length > foldNeeds(needs).length ? (
        <div className="px-2.5">
          <Button size="xs" variant="ghost" data-needs-expand="" className="text-muted-foreground" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${needs.length}`}
          </Button>
        </div>
      ) : null}
    </MemorySection>
  );
}

/** Every project's memory, what is remembered about the person, and the companion's records, as one search. */
function MemorySearchResults({ data, query, onGo }: { data: MemoryPageData; query: string; onGo: Go }) {
  const { environmentId, companions, companionsFailed } = data;
  const [results, setResults] = useState<{
    query: string;
    hits: readonly MemorySearchHit[];
    records: ReadonlyArray<{ companionId: string; title: string; path: string; line: number; text: string }>;
    incomplete: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const text = query.trim();
  useEffect(() => {
    if (!text || environmentId === null || (!companions && !companionsFailed)) return;
    let cancelled = false;
    const sources = companions ?? [{ id: "segno", title: "Segno" }];
    const timer = window.setTimeout(async () => {
      const [memory, ...records] = await Promise.allSettled([
        rubatoMemory.search(environmentId, text),
        ...sources.map(async (entry) => {
          const result = await rubatoSegnoMemory.search(environmentId, text, entry.id);
          // A topic's description and heading often match. Show that excerpt once per page and companion.
          const seen = new Set<string>();
          return result.results.flatMap((hit) => {
            const excerpt = isMemoryTopic(hit.path) ? hit.text.replace(/^(?:description:\s+|#\s+)/, "").trim() : hit.text;
            const key = `${hit.path}\0${excerpt}`;
            if (seen.has(key)) return [];
            seen.add(key);
            return [{ ...hit, text: excerpt, companionId: entry.id, title: uiText(entry.title) }];
          });
        }),
      ] as const);
      if (cancelled) return;
      setResults({
        query: text,
        hits: memory.status === "fulfilled" ? memory.value.results : [],
        records: records.flatMap((item) => item.status === "fulfilled" ? item.value : []),
        incomplete: companionsFailed || memory.status === "rejected" || records.some((entry) => entry.status === "rejected"),
      });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [environmentId, companions, companionsFailed, text, retry]);
  if (results?.query !== text) return <Loading label="Searching" />;
  const count = results.hits.length + results.records.length;
  return (
    <MemorySection title="Search results" aside={<span>{count === 1 ? "1 item" : `${count} items`}</span>}>
      {results.incomplete ? (
        <Quiet error>
          <span>Some memories could not be searched.</span>
          <Button size="xs" variant="outline" onClick={() => {
            setResults(null);
            if (companionsFailed) void data.reloadCompanions();
            setRetry((value) => value + 1);
          }}>Try again</Button>
        </Quiet>
      ) : count === 0 ? <Quiet>{`Nothing in memory matches "${results.query}"`}</Quiet> : null}
      {count > 0 ? (
        <MemoryList>
          {results.hits.map((hit) => (
            <ListRow
              key={`${hit.store}/${hit.path}`}
              trailing={hit.store === USER_STORE ? "Me" : <span translate="no">{hit.store}</span>}
              onClick={() => (hit.store === USER_STORE ? onGo("me", { me: hit.path }) : onGo("projects", { project: { store: hit.store, file: hit.path } }))}
            >
              <RowTitle>
                <span translate="no">{hit.description ?? recordName(hit.path).label}</span>
              </RowTitle>
              <Muted className="truncate">
                <InlineText text={hit.preview} />
              </Muted>
            </ListRow>
          ))}
          {results.records.map((hit) => (
            <ListRow
              key={`${hit.companionId}:${hit.path}:${hit.line}`}
              trailing={<span translate="no" className="block max-w-28 truncate">{hit.title}</span>}
              onClick={() => onGo("segno", { segno: { companionId: hit.companionId, path: hit.path } })}
            >
              <RowTitle>
                <InlineText text={hit.text} />
              </RowTitle>
              <Muted className="truncate">
                {isMemoryTopic(hit.path) ? "Topics" : <span translate="no">{recordName(hit.path).label}</span>}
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
              reload: data.reloadSegno,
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
