// The address owns the selection, including in-page deep links and browser history.
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { Input } from "../ui/input";
import { cn } from "../../lib/utils";
import { useDreamCenter, useDreamStatus } from "./RubatoDreamControls";
import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import {
  rubatoMemory,
  type MemoryInsights,
  type MemorySearchConfig,
  type MemorySearchHit,
  type MemoryStoreSummary,
  type UserMemoryView,
  USER_STORE,
} from "../../state/rubatoMemory";
import { useWorkMemoryLinks } from "../../state/rubatoWorkMemory";
import { changeRequestText, rubatoSegnoMemory, useCompanionSender, type SegnoMemoryView } from "../../state/rubatoSegnoMemory";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { DreamView, ProposalsView } from "./RubatoMemoryDream";
import {
  dreamGlance, insightLanguage, isMemoryTopic, memoryAddress, memorySearch, memorySearchFor,
  recordName, placeCompanionLines, projectStores, type MemoryView,
} from "./RubatoMemoryPage.logic";
import {
  ago, BackLink, InlineText, ListRow, Loading, MemoryList, MemorySection, Muted, namedInInterface,
  Quiet, reportError, RowTitle, useDismissed,
} from "./RubatoMemoryParts";
import { ProjectsView, type ProjectTarget } from "./RubatoMemoryProjects";
import { SegnoView, type SegnoTarget } from "./RubatoMemorySegno";
import { useSkillProposalSummary } from "./RubatoSkillProposals";
import { overlapKey, PersonalitySection, UserMemoryPanel } from "./RubatoUserMemory";

type EnvironmentId = ReturnType<typeof useReadyEnvironmentId>;

export interface MemoryPageData extends ReturnType<typeof useDreamStatus>, ReturnType<typeof useDreamCenter> {
  readonly records: ReadonlyMap<string, SegnoMemoryView>;
  readonly failedRecords: ReadonlySet<string>;
  readonly reloadRecord: (id: string) => Promise<void>;
  readonly environmentId: EnvironmentId;
  readonly stores: readonly MemoryStoreSummary[] | null;
  readonly storesError: string | null;
  readonly memoryRoot: string | null;
  readonly user: UserMemoryView | null;
  readonly setUser: (next: UserMemoryView) => void;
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
  readonly reloadSegno: () => Promise<void>;
  readonly reloadSearchConfig: () => Promise<void>;
  readonly setStores: (next: MemoryStoreSummary[] | null) => void;
  readonly setSearchConfig: (next: MemorySearchConfig | null) => void;
}

function useMemoryPageData(environmentId: EnvironmentId): MemoryPageData {
  const [stores, setStores] = useState<MemoryStoreSummary[] | null>(null);
  const [storesError, setStoresError] = useState<string | null>(null);
  const [memoryRoot, setMemoryRoot] = useState<string | null>(null);
  const dreamStatus = useDreamStatus(environmentId);
  const { reloadStatus } = dreamStatus;
  const dream = useDreamCenter(environmentId);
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
  const [records, setRecords] = useState(new Map<string, SegnoMemoryView>());
  const [failedRecords, setFailedRecords] = useState(new Set<string>());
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
  const reloadRecord = useCallback(async (id: string) => {
    if (environmentId === null) return;
    try {
      const next = namedInInterface(await rubatoSegnoMemory.memory(environmentId, id));
      setRecords((previous) => new Map(previous).set(id, next));
      setFailedRecords((previous) => { const copy = new Set(previous); copy.delete(id); return copy; });
    } catch {
      setFailedRecords((previous) => new Set(previous).add(id));
    }
  }, [environmentId]);
  const reloadSegno = useCallback(() => reloadRecord("segno"), [reloadRecord]);
  useEffect(() => {
    for (const entry of companions ?? []) if (entry.id !== "segno") void reloadRecord(entry.id);
  }, [companions, reloadRecord]);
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
    void reloadSegno();
    void reloadCompanions();
    void reloadInsights();
    void reloadSearchConfig();
    void reloadUser();
  }, [environmentId, reloadStores, reloadSegno, reloadInsights, reloadSearchConfig, reloadCompanions, reloadUser]);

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
    ...dreamStatus, ...dream, stores, storesError, memoryRoot, records, failedRecords, reloadRecord,
    user, setUser, segno: records.get("segno") ?? null, segnoError: failedRecords.has("segno") ? "Failed" : null,
    insights, searchConfig, reloadStores, reloadSegno, reloadSearchConfig, setStores, setSearchConfig,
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
  const address = memorySearch(search);
  const { view, project, segno } = memoryAddress(address);
  const [query, setQuery] = useState("");
  const data = useMemoryPageData(environmentId);
  const { companions } = useRubatoCompanion();
  const { dismissed, dismiss } = useDismissed();
  const proposals = useSkillProposalSummary(environmentId);
  const scroll = useRef<HTMLDivElement>(null);
  const toTop = useCallback(() => { if (scroll.current) scroll.current.scrollTop = 0; }, []);
  const go: Go = (next, target) => {
    setQuery("");
    void navigate({ to: "/memory", search: {
      ...memorySearchFor({ view: next, project: target?.project ?? null, segno: target?.segno ?? null }),
      ...(target?.me ? { file: target.me } : {}),
    } });
    toTop();
  };
  const selectedId = segno?.companionId ?? "segno";
  const openCompanion = (companionId: string, settings = false) => go("segno", { segno: {
    companionId, path: "", ...(settings ? { settings: "dream" } : {}),
  } });
  const openStore = (store: string) => go("projects", { project: { store } });
  const stores = (data.stores ?? []).filter((entry) => entry.store !== USER_STORE);
  const projects = projectStores(stores, [...companions.map((entry) => entry.home), ...[...data.records.values()].map((entry) => entry.home)])
    .sort((a, b) => String(b.lastChangeAt ?? "").localeCompare(String(a.lastChangeAt ?? "")));
  const health = dreamGlance(stores, data.center?.targets ?? []);
  const failed = Boolean(data.centerFailed || data.storesError || health.failed.length);
  const running = health.running.length > 0;
  const searching = Boolean(query.trim());
  const detail = Boolean(address.view || address.store || address.companion || address.record);
  const roster = data.companions ?? companions;
  return (
    <div data-rubato-memory-page="" className="@container/memory flex min-h-0 min-w-0 flex-1 text-[13px]">
      <div className="flex min-w-0 flex-1 flex-col @min-[710px]/memory:flex-row">
      <nav aria-label={uiText("Memory list")} className={cn(!searching && "flex-1 @min-[710px]/memory:flex-none", "min-h-0 w-full flex-col gap-3 border-e-[0.5px] border-[var(--rb-hairline)] bg-card/50 p-3 @min-[710px]/memory:flex @min-[710px]/memory:w-[236px] @min-[710px]/memory:shrink-0", detail && !searching ? "hidden" : "flex")}>
        <h2 className="px-2 text-[15px] font-semibold">Memory</h2>
        <Input type="search" size="compact" aria-label={uiText("Search memory…")} placeholder={uiText("Search memory…")} value={query}
          onChange={(event) => { setQuery(event.target.value); toTop(); }} onKeyDown={(event) => {
            if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); }
          }} />
        <div className={cn("min-h-0 flex-1 space-y-4 overflow-y-auto",searching && "hidden @min-[710px]/memory:block")}>
          <RailItem label={uiText("About me")} count={data.user?.count} selected={view === "me" && !searching} onClick={() => go("me")} />
          <div>
            <h3 className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground">Companions</h3>
            {roster.map(({ id, title }) => {
              const name = uiText(title);
              const pending = data.records.get(id)?.questions?.items.filter((item) => !item.sent && !item.proposal).length;
              return <RailItem key={id} label={name} badge={pending} selected={view === "segno" && id === selectedId && !searching} onClick={() => openCompanion(id)}
                icon={<span aria-hidden translate="no" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-info/10 text-[11px] font-semibold text-info-foreground">{Array.from(name)[0]}</span>} />;
            })}
            {data.companionsFailed && <Button size="xs" variant="ghost" onClick={() => void data.reloadCompanions()}>Try again</Button>}
          </div>
          <div>
            <h3 className="px-2 pb-1 text-[11px] font-semibold text-muted-foreground">Projects</h3>
            {data.storesError ? <Button size="xs" variant="ghost" onClick={() => void data.reloadStores()}>Try again</Button> : null}
            {projects.map((entry) => <RailItem key={entry.store} label={entry.store} count={entry.files} selected={view === "projects" && entry.store === (project?.store ?? projects[0]?.store) && !searching} onClick={() => openStore(entry.store)} />)}
          </div>
        </div>
        <div className={cn("border-t-[0.5px] border-[var(--rb-hairline)] pt-2", searching && "hidden @min-[710px]/memory:block")}>
          <RailItem label={uiText("Improvement proposals")} badge={proposals?.pendingCount} selected={view === "proposals" && !searching} onClick={() => go("proposals")} />
          <RailItem label={uiText("Memory (Dream)")} selected={view === "dream" && !searching} onClick={() => go("dream")}
            count={running ? uiText("Running") : health.lastAt ? ago(health.lastAt) : undefined}
            icon={<span role="img" aria-label={uiText(failed ? "Dream failed" : running ? "Running" : health.lastAt ? "Latest run" : "No dream has run yet")}
              className={cn("size-2 shrink-0 rounded-full",failed ? "bg-destructive" : running ? "bg-primary" : health.lastAt ? "bg-success" : "bg-muted-foreground")} />} />
        </div>
      </nav>
      <div ref={scroll} className={cn("min-h-0 min-w-0 flex-1 overflow-y-auto @min-[710px]/memory:block",!detail && !searching && "hidden")}>
        <div className="mx-auto w-full max-w-[760px] space-y-5 px-1 py-4 @min-[710px]/memory:px-5 @min-[710px]/memory:py-6">
          {detail && !searching && <div className="@min-[710px]/memory:hidden"><BackLink label="Back to memory" onClick={() => go("home")} /></div>}
          {searching ? <MemorySearchResults data={data} query={query} onGo={go} />
            : view === "projects" ? <ProjectsView data={data} target={project ?? (projects[0] ? { store: projects[0].store } : null)} onTarget={(next) => go("projects", { project: next })} />
            : view === "segno" ? <SegnoView key={selectedId} data={data} target={segno} onTarget={(next) => go("segno", { segno: next })} />
            : view === "dream" ? <DreamView data={data} onOpenStore={openStore} onTop={toTop} onCompanion={(id) => openCompanion(id, true)} />
            : view === "proposals" ? <ProposalsView data={data} summary={proposals} />
            : <MeView data={data} highlight={address.file ?? null} dismissed={dismissed} onDismiss={dismiss} />}
        </div>
      </div>
      </div>
    </div>
  );
}

type Go = (view: MemoryView, target?: { project?: ProjectTarget | null; segno?: SegnoTarget | null; me?: string | null }) => void;

function RailItem({ label, selected, onClick, icon, count, badge }: {
  label: string; selected: boolean; onClick: () => void; icon?: ReactNode; count?: ReactNode; badge?: number | undefined;
}) {
  return <button type="button" aria-current={selected ? "page" : undefined} title={label} onClick={onClick}
    className={cn("flex min-h-9 w-full items-center gap-2 rounded-[var(--rb-radius-control)] px-2 py-1.5 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", selected && "bg-accent font-medium")}>
    {icon}<span translate="no" className="min-w-0 flex-1 truncate">{label}</span>
    {badge ? <span className="rounded-[var(--rb-radius-tag)] bg-info/10 px-1.5 text-[11px] font-semibold text-info-foreground tabular-nums">{badge}</span> : null}
    {count != null && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
  </button>;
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
      onLoaded={data.setUser}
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
