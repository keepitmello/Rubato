// The memory page, organised by whose memory it is: at a glance, me (what agents know about the
// person, shared and companion-only), projects (one file = one question's current answer, with how it
// changed), Segno (its status board, questions, records, people) and the dream (state per store and
// the model ladder). The server half is harness/t3-integration/src/memory/service.mjs.
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import {
  rubatoMemory,
  type MemoryInsights,
  type MemorySearchHit,
  type MemoryStatus,
  type MemoryStoreSummary,
  type UserMemoryView,
  USER_STORE,
} from "../../state/rubatoMemory";
import { answerText, changeRequestText, rubatoSegnoMemory, useCompanionSender, type SegnoMemoryView } from "../../state/rubatoSegnoMemory";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { DreamView } from "./RubatoMemoryDream";
import {
  changePhrases,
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
  type MemoryView,
  type NeedsYou,
} from "./RubatoMemoryPage.logic";
import { AnswerBox, ago, Dots, MemoryCard, MemoryRow, Muted, namedInInterface, reportError, useDismissed } from "./RubatoMemoryParts";
import { ProjectsView, type ProjectTarget } from "./RubatoMemoryProjects";
import { SegnoView, type SegnoTarget } from "./RubatoMemorySegno";
import { RubatoFilterBar } from "./RubatoSettingsPatterns";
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
  readonly reloadStores: () => Promise<void>;
  readonly reloadStatus: () => Promise<void>;
  readonly reloadSegno: () => Promise<void>;
  readonly setStatus: (next: MemoryStatus | null) => void;
  readonly setStores: (next: MemoryStoreSummary[] | null) => void;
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

  useEffect(() => {
    if (environmentId === null) return;
    void reloadStores();
    void reloadStatus();
    void reloadSegno();
    void reloadInsights();
    void rubatoMemory.userView(environmentId).then(setUser, () => undefined);
  }, [environmentId, reloadStores, reloadStatus, reloadSegno, reloadInsights]);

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
    environmentId, stores, storesError, memoryRoot, status, statusError, user, segno, segnoError, insights,
    reloadStores, reloadStatus, reloadSegno, setStatus, setStores,
  };
}

export function RubatoMemoryPage() {
  // A language switch draws the page again, so times and model summaries follow it.
  useSyncExternalStore(subscribeUiLanguage, uiLanguage);
  const environmentId = useReadyEnvironmentId();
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
  const go = useCallback((next: MemoryView, target?: { project?: ProjectTarget | null; segno?: SegnoTarget | null; me?: string | null }) => {
    setView(next);
    if (target?.project !== undefined) setProject(target.project);
    if (target?.segno !== undefined) setSegnoTarget(target.segno);
    if (target?.me !== undefined) setMeHighlight(target.me);
    scrollRef.current?.querySelector("[data-settings-page-scroll]")?.scrollTo({ top: 0 });
  }, []);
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
          <ProjectsView data={data} target={project} onTarget={(target) => setProject(target)} />
        ) : view === "segno" ? (
          <SegnoView data={data} target={segnoTarget} onTarget={setSegnoTarget} />
        ) : (
          <DreamView data={data} onOpenStore={(store) => go("projects", { project: { store } })} />
        )}
      </SettingsPageContainer>
    </div>
  );
}

// --- Overview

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
  onGo: (view: MemoryView, target?: { project?: ProjectTarget | null; segno?: SegnoTarget | null; me?: string | null }) => void;
  onDismiss: (id: string) => void;
}) {
  const { segno, insights } = data;
  const listed = data.stores ? listedStores(data.stores) : null;
  const projects = insights?.changes.projects ?? null;
  const latest = (listed ?? []).reduce<string | null>((at, store) => (store.lastChangeAt && (!at || store.lastChangeAt > at) ? store.lastChangeAt : at), null);
  return (
    <>
      {needs.length > 0 ? <NeedsYouCard data={data} needs={needs} onGo={onGo} onDismiss={onDismiss} /> : null}

      <MemoryCard title="Whose memory" footer={segno ? `Your memory is read by every agent; ${segno.title}'s only by ${segno.title}.` : undefined}>
        <MemoryRow chevron onClick={() => onGo("me")} value={data.user ? <Dots parts={[`${counts.shared}`, segno && counts.companion > 0 ? `${segno.title} ${counts.companion}` : null]} /> : undefined}>
          <span>Me</span>
        </MemoryRow>
        <MemoryRow chevron onClick={() => onGo("segno", { segno: null })} value={segno ? `${openItems(segno)} open` : (data.segnoError ? "" : undefined)}>
          <span>{segno ? segno.title : "Segno"}</span>
        </MemoryRow>
        <MemoryRow
          chevron
          onClick={() => onGo("projects", { project: null })}
          value={listed ? <Dots parts={[`${listed.length} places`, latest ? ago(latest) : null]} /> : undefined}
        >
          <span>Projects</span>
        </MemoryRow>
      </MemoryCard>

      <MemoryCard title="Recently changed" aside={insights ? <span>{`Last ${insights.changes.days} days · by project`}</span> : undefined}>
        {projects === null ? (
          <MemoryRow>
            <span className="flex items-center gap-2 text-muted-foreground">
              <Spinner className="size-3.5" /> Loading
            </span>
          </MemoryRow>
        ) : projects.length === 0 ? (
          <MemoryRow>
            <span className="text-muted-foreground">Nothing changed this week.</span>
          </MemoryRow>
        ) : (
          projects.map((project) => {
            const line = projectLine(insights, project.store);
            const fallback = fallbackTopics(project);
            const phrases = changePhrases(project);
            return (
              <MemoryRow
                key={project.store}
                chevron
                onClick={() => onGo("projects", { project: { store: project.store } })}
                value={ago(project.at)}
              >
                <div className="truncate">
                  <span translate="no">{project.store}</span>
                  {phrases.map((entry) => (
                    <span key={entry.phrase} className="text-muted-foreground">
                      {" · "}
                      <span>{entry.phrase.replace("{0}", String(entry.n))}</span>
                    </span>
                  ))}
                </div>
                {line ? (
                  <Muted className="line-clamp-2">
                    <span translate="no">{line}</span>
                  </Muted>
                ) : (
                  <Muted className="truncate">
                    <span translate="no">{fallback.titles.join(" · ")}</span>
                    {fallback.more > 0 ? (
                      <>
                        {" · "}
                        <span>{`${fallback.more} more`}</span>
                      </>
                    ) : null}
                  </Muted>
                )}
              </MemoryRow>
            );
          })
        )}
        {insights?.projects.status === "working" && !projectLine(insights, projects?.[0]?.store ?? "") ? (
          <MemoryRow>
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-3" /> Writing a plain summary for each project…
            </span>
          </MemoryRow>
        ) : null}
      </MemoryCard>
    </>
  );
}

function NeedsYouCard({
  data,
  needs,
  onGo,
  onDismiss,
}: {
  data: MemoryPageData;
  needs: readonly NeedsYou[];
  onGo: (view: MemoryView, target?: { project?: ProjectTarget | null; segno?: SegnoTarget | null; me?: string | null }) => void;
  onDismiss: (id: string) => void;
}) {
  const segnoTitle = data.segno?.title ?? "Segno";
  const sender = useCompanionSender(data.environmentId, data.segno?.id ?? "segno");
  const [answering, setAnswering] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? needs : foldNeeds(needs);
  return (
    <MemoryCard title="Needs you" aside={<span>{`${needs.length} items`}</span>}>
      {shown.map((item) => {
        if (item.kind === "question")
          return (
            <MemoryRow
              key={item.id}
              actions={
                answering === item.id ? null : (
                  <Button size="xs" variant="outline" disabled={!sender.ready} title={sender.ready ? undefined : `${segnoTitle} is not in the app right now.`} onClick={() => setAnswering(item.id)}>
                    Answer
                  </Button>
                )
              }
            >
              <div translate="no" className="line-clamp-2">{item.text}</div>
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
            </MemoryRow>
          );
        if (item.kind === "proposal")
          return (
            <MemoryRow key={item.id} chevron onClick={() => onGo("segno", { segno: null })} value="Proposal">
              <div translate="no" className="line-clamp-2">{item.text}</div>
              <Muted className="truncate">
                <span>{`${segnoTitle} suggests a line for its prompt`}</span>
                {item.refs ? <span translate="no">{` · ${item.refs}`}</span> : null}
              </Muted>
            </MemoryRow>
          );
        if (item.kind === "overlap")
          return (
            <MemoryRow
              key={item.id}
              chevron
              onClick={() => onGo("me", { me: item.overlap.shared })}
              value={item.overlap.relation === "conflict" ? <span className="text-warning-foreground">Conflict</span> : "Overlap"}
            >
              <div className="line-clamp-2">
                <span>{`${segnoTitle} only:`}</span> <span translate="no">“{item.line}”</span>
              </div>
              <Muted className="line-clamp-2">
                <span>Every agent:</span> <span translate="no">“{item.shared}”</span>
                {item.overlap.note ? <span translate="no">{` · ${item.overlap.note}`}</span> : null}
              </Muted>
            </MemoryRow>
          );
        if (item.kind === "dream-failed")
          return (
            <MemoryRow key={item.id} chevron onClick={() => onGo("dream")} value={<span className="text-warning-foreground">Dream failed</span>}>
              <div translate="no" className="truncate">{item.store}</div>
              {item.reason ? (
                <Muted className="truncate">
                  <span translate="no">{item.reason.split("\n")[0]}</span>
                </Muted>
              ) : null}
            </MemoryRow>
          );
        return (
          <MemoryRow key={item.id} actions={<Button size="xs" variant="ghost" onClick={() => onDismiss(item.id)}>Got it</Button>}>
            <div translate="no" className="truncate">{item.stores.join(", ")}</div>
            <Muted>Opened by an agent but nothing was ever saved, so they are not listed as memory.</Muted>
          </MemoryRow>
        );
      })}
      {needs.length > foldNeeds(needs).length ? (
        <MemoryRow onClick={() => setAll(!all)}>
          <span className="text-muted-foreground">{all ? "Show fewer" : `Show all ${needs.length}`}</span>
        </MemoryRow>
      ) : null}
    </MemoryCard>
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
  onGo: (view: MemoryView, target?: { project?: ProjectTarget | null; segno?: SegnoTarget | null; me?: string | null }) => void;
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
    <MemoryCard title="Search results" aside={searching ? <Spinner className="size-3.5" /> : count !== null ? <span>{`${count} items`}</span> : undefined}>
      {results === null ? (
        <MemoryRow>
          <span className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" /> Searching
          </span>
        </MemoryRow>
      ) : results.hits.length === 0 && results.segno.length === 0 ? (
        <MemoryRow>
          <span className="text-muted-foreground">{`Nothing in memory matches "${results.query}"`}</span>
        </MemoryRow>
      ) : null}
      {results?.hits.map((hit) => (
        <MemoryRow
          key={`${hit.store}/${hit.path}`}
          chevron
          value={hit.store === USER_STORE ? "Me" : <span translate="no">{hit.store}</span>}
          onClick={() => (hit.store === USER_STORE ? onGo("me", { me: hit.path }) : onGo("projects", { project: { store: hit.store, file: hit.path } }))}
        >
          <div translate="no" className="truncate">
            {hit.description ?? hit.path}
          </div>
          <Muted className="truncate">
            <span translate="no">{hit.preview}</span>
          </Muted>
        </MemoryRow>
      ))}
      {results?.segno.map((hit) => (
        <MemoryRow key={`segno:${hit.path}:${hit.line}`} chevron value={segnoTitle} onClick={() => onGo("segno", { segno: { path: hit.path } })}>
          <div translate="no" className="truncate">
            {hit.text}
          </div>
          <Muted className="truncate">
            <span translate="no">{hit.path}</span>
          </Muted>
        </MemoryRow>
      ))}
    </MemoryCard>
  );
}

// --- Me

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
    <>
      {overlapState?.status === "working" ? (
        <p className="flex items-center gap-1.5 px-4 text-xs text-muted-foreground">
          <Spinner className="size-3" /> Checking where the two overlap…
        </p>
      ) : null}
      <UserMemoryPanel
        environmentId={data.environmentId}
        highlight={highlight}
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
    </>
  );
}
