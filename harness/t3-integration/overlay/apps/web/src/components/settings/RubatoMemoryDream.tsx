import { FolderOpenIcon, MessageSquareIcon, PlayIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  rubatoMemory,
  USER_STORE,
  type DreamCenter,
  type DreamTarget,
  type DreamModel,
  type MemorySearchConfig,
  type MemorySearchRoute,
  type MemoryStoreSummary,
} from "../../state/rubatoMemory";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { CompanionUpkeep } from "./RubatoCompanionUpkeep";
import type { MemoryPageData } from "./RubatoMemoryPage";
import { ago, BackLink, DetailActions, DetailHero, Dots, MemoryCard, MemoryRow, Muted, reportError, shortStamp } from "./RubatoMemoryParts";
import { DreamModelsEditor, ModelAttempts, RunView, SkillModelRecommendations, tildePath, useAskInChat, useRubatoModels } from "./RubatoMemorySettings";
import { filterDefaultLadderToCatalogue } from "./RubatoMemorySettings.logic";
import { RubatoStatusTag } from "./RubatoSettingsPatterns";
import { uiText } from "../../rubatoI18n";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { upkeepModelName } from "./RubatoDreamLink";
import { SkillProposalsSection, useSkillProposalSummary } from "./RubatoSkillProposals";

const improvementLabel = "Receive suggestions to improve how we work";

function lastResult(status: string | null) {
  switch (status) {
    case "crashed": case "failed": case "error": return "Failed";
    case "partial": return "Partly completed";
    case "busy": return "Already running";
    case "not-due": return "Not due yet";
    case "queued": return "Queued";
    case "running": return "Running";
    case "skipped": case "skip": return "Skipped";
    case "unchanged": case "noop": case "no-changes": return "Changed nothing";
    case "merged": case "ok": case "success": case "completed": case "done": return "Completed";
    default: return null;
  }
}

type ViewProps = { data: MemoryPageData; onOpenStore: (store: string) => void; onTop: () => void };

export function DreamView(props: ViewProps) {
  if (props.data.environmentId === null) return <Spinner className="size-3.5" />;
  return <ConnectedDashboard key={props.data.environmentId} {...props} />;
}

const targetKey = (target: DreamTarget) => `${target.kind}:${target.companionId ?? ""}`;
const targetLabel = (target: DreamTarget) => target.kind === "user" ? uiText("Shared memory")
  : `${target.title} · ${uiText(target.kind === "docs" ? "Documents" : "Memory")}`;
const runTarget = (env: MemoryPageData["environmentId"], { kind, companionId }: DreamTarget) =>
  rubatoMemory.dreamNow(env, { kind, ...(companionId ? { companionId } : {}) });

// Memory and documents share a lock per companion. Recheck registration and consent before
// starting the second job, even if the person has since navigated away from this view.
async function followWithDocuments(env: MemoryPageData["environmentId"], ids: Set<string>) {
  const deadline = Date.now() + 60 * 60 * 1000;
  while (ids.size) {
    if (Date.now() > deadline) throw new Error(uiText("Memory upkeep is still running."));
    const { targets } = await rubatoMemory.dreamCenter(env);
    for (const id of ids) {
      const docs = targets.find((t) => t.companionId === id && t.kind === "docs");
      if (!docs?.enabled || docs.running) {
        ids.delete(id);
      } else if (!targets.some((t) => t.companionId === id && t.running)) {
        ids.delete(id);
        await runTarget(env, docs).catch((cause) => reportError("Could not start document upkeep", cause));
      }
    }
    if (ids.size) await new Promise((resolve) => window.setTimeout(resolve, 15000));
  }
}

function ConnectedDashboard({ data, onOpenStore, onTop }: ViewProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [run, setRun] = useState<string | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const stores = (data.stores ?? []).filter((store) => store.store !== USER_STORE)
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.store.localeCompare(b.store));
  const [waitingForDocs, setWaitingForDocs] = useState(false);
  const catalogue = useRubatoModels();
  const summary = useSkillProposalSummary(data.environmentId);
  const { companions } = useRubatoCompanion();
  const opened = stores.find((store) => store.store === run && store.lastRun);
  const [center, setCenter] = useState<DreamCenter | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  const request = useRef(0);
  const load = useCallback(async () => {
    const current = ++request.current;
    try {
      const next = await rubatoMemory.dreamCenter(data.environmentId);
      if (request.current === current) {
        setCenter(next);
        setError(false);
      }
    } catch {
      if (request.current === current) setError(true);
    }
  }, [data.environmentId]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => {
      request.current++;
      window.clearInterval(timer);
    };
  }, [load]);
  const toggle = async (enabled: boolean) => {
    setBusy("switch");
    try {
      await rubatoMemory.config(data.environmentId, { selfImprovementEnabled: enabled });
      await load();
    } catch (cause) {
      reportError("Could not save the setting", cause);
    } finally {
      setBusy(null);
    }
  };
  const setModels = async (models: readonly DreamModel[]) => {
    const previous = data.status;
    if (previous) data.setStatus({ ...previous, models, customModels: true });
    try {
      await rubatoMemory.config(data.environmentId, {
        models: models.map((entry) => (entry.reasoning ? { model: entry.model, reasoning: entry.reasoning } : { model: entry.model })),
      });
      await load();
    } catch (cause) {
      data.setStatus(previous);
      reportError("Could not save the setting", cause);
    }
  };
  const setSkillModels = async (field: "skillTriageModels" | "skillDraftModels", models: readonly DreamModel[] | null) => {
    const previous = data.status;
    if (previous) data.setStatus({ ...previous, [field]: models });
    try {
      const payload = models === null
        ? null
        : models.map((entry) => (entry.reasoning ? { model: entry.model, reasoning: entry.reasoning } : { model: entry.model }));
      await rubatoMemory.config(
        data.environmentId,
        field === "skillTriageModels" ? { skillTriageModels: payload } : { skillDraftModels: payload },
      );
    } catch (cause) {
      data.setStatus(previous);
      reportError("Could not save the setting", cause);
    }
  };
  const setEnabled = async (store: string, enabled: boolean) => {
    setBusy("project");
    const previous = data.stores;
    data.setStores(previous?.map((entry) => (entry.store === store ? { ...entry, enabled } : entry)) ?? null);
    try {
      await rubatoMemory.config(data.environmentId, { store, enabled });
    } catch (cause) {
      data.setStores(previous ? [...previous] : null);
      reportError("Could not save the setting", cause);
    } finally {
      setBusy(null);
    }
  };
  const storeRow = (store: MemoryStoreSummary) => {
    const last = store.lastRun;
    const failed = lastResult(last?.status ?? null) === "Failed";
    const expanded = open === store.store;
    return (
      <div key={store.store}>
        <MemoryRow
          className="flex-wrap [&>div:first-child]:basis-32"
          value={failed ? <span className="text-destructive-foreground">Failed</span> : !store.enabled ? <span>Off</span> : undefined}
          actions={
            <>
              {last?.landed && last.changed ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    returnFocus.current = document.activeElement as HTMLElement;
                    setRun(store.store);
                    onTop();
                  }}
                >
                  What it changed
                </Button>
              ) : null}
              {failed ? (
                <Button size="xs" variant={expanded ? "secondary" : "ghost"} aria-expanded={expanded} onClick={() => setOpen(expanded ? null : store.store)}>
                  Why
                </Button>
              ) : null}
              <Button
                size="icon-xs"
                variant="ghost"
                data-upkeep-run-store={store.store}
                aria-label={store.running ? "Running" : "Run now"}
                title={store.running ? "Running" : "Run now"}
                disabled={Boolean(store.running) || busy !== null}
                onClick={() => void start([store], [])}
              >
                {store.running ? <Spinner className="size-3" /> : <PlayIcon className="size-3" />}
              </Button>
              <Switch data-upkeep-toggle-store={store.store} aria-label={`${uiText("Automatic upkeep")} · ${store.store}`} disabled={busy !== null} checked={store.enabled} onCheckedChange={(enabled) => void setEnabled(store.store, enabled)} />
            </>
          }
        >
          <button type="button" className="max-w-full truncate text-left hover:underline" onClick={() => onOpenStore(store.store)}>
            <span translate="no">{store.store}</span>
          </button>
          <Muted className="truncate">
            {store.running ? (
              <span className="text-primary">{uiText("Running")}{store.running.startedAt ? ` · ${ago(store.running.startedAt)}` : null}</span>
            ) : last ? (
              <Dots
                parts={[
                  { keep: shortStamp(last.finishedAt ?? last.startedAt) },
                  (last.sessions ?? 0) === 1 ? "Read 1 session" : `Read ${last.sessions ?? 0} sessions`,
                  failed ? null : last.landed ? ((last.changed ?? 0) === 1 ? "Changed 1 note" : `Changed ${last.changed ?? 0} notes`) : "Changed nothing",
                  last.model ? { keep: last.model } : null,
                ]}
              />
            ) : (
              <span>No upkeep yet</span>
            )}
          </Muted>
          {failed && last?.reason ? (
            <Muted className="truncate text-warning-foreground">
              <span translate="no">{last.reason.split("\n")[0]}</span>
            </Muted>
          ) : null}
        </MemoryRow>
        {expanded && last && failed ? (
          <div className="pb-3">
            <ModelAttempts attempts={last.attempts} />
          </div>
        ) : null}
      </div>
    );
  };
  const effectiveDreamModels = data.status
    ? data.status.customModels
      ? data.status.models
      : filterDefaultLadderToCatalogue(data.status.models, catalogue)
    : [];

  const targets = (center?.targets ?? []).map((item) => item.companionId === "segno" && item.title === "Segno"
    ? { ...item, title: uiText(item.title) } : item);
  const shared = targets.find((item) => item.kind === "user");
  const profiles = targets.filter((item) => item.kind === "companion");
  const segno = profiles.find((item) => item.companionId === "segno");
  const failed = [
    ...stores.filter((item) => lastResult(item.lastRun?.status ?? null) === "Failed").map((item) => item.store),
    ...targets.filter((item) => lastResult(item.lastStatus) === "Failed").map(targetLabel),
  ];
  const completed = (status: string | null) => ["Changed nothing", "Completed", "Partly completed"].includes(lastResult(status) ?? "");
  const projectRuns = stores.filter((item) => completed(item.lastRun?.status ?? null));
  const targetRuns = targets.filter((item) => completed(item.lastStatus));
  const latest = [
    ...projectRuns.map(({ lastRun }) => lastRun?.finishedAt ?? lastRun?.startedAt),
    ...targetRuns.map((item) => item.lastAt),
  ].filter((stamp): stamp is string => Boolean(stamp && Number.isFinite(Date.parse(stamp))))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const covered = [
    projectRuns.length ? `${uiText("Projects")} ${projectRuns.length}` : null,
    targetRuns.some((item) => item.kind === "user") ? uiText("Shared memory") : null,
    ...profiles.filter((profile) => targetRuns.some((item) => item.kind === "companion" && item.companionId === profile.companionId)).map((item) => item.title),
    targetRuns.some((item) => item.kind === "docs") ? uiText("Documents") : null,
  ].filter(Boolean).join(" · ");
  const running = waitingForDocs || busy === "start" || targets.some((item) => item.running) || stores.some((item) => item.running);
  const enabledStores = stores.filter((item) => item.enabled);
  const enabledTargets = targets.filter((item) => item.enabled);
  const unavailable = error || Boolean(data.storesError) || Boolean(shared?.error && !shared.lastStatus);
  const partial = [...projectRuns.map((item) => item.lastRun?.status), ...targetRuns.map((item) => item.lastStatus)].includes("partial");
  const start = async (projects: MemoryStoreSummary[], selected: DreamTarget[]) => {
    setBusy("start");
    const docs = new Set<string>();
    const immediate = selected.filter((item) => {
      if (item.kind !== "docs" || !item.companionId || !selected.some((other) => other.kind === "companion" && other.companionId === item.companionId)) return true;
      docs.add(item.companionId);
      return false;
    });
    try {
      const results = await Promise.allSettled([
        ...projects.map((item) => rubatoMemory.dream(data.environmentId, item.store)),
        ...immediate.map((item) => runTarget(data.environmentId, item)),
      ]);
      const rejected = results.find((item) => item.status === "rejected");
      if (rejected) reportError("Could not start upkeep for every target", rejected.reason);
      else toastManager.add({ type: "info", title: "Upkeep started", description: "This can take several minutes." });
      if (docs.size) {
        setWaitingForDocs(true);
        void followWithDocuments(data.environmentId, docs)
          .catch((cause) => reportError("Could not start document upkeep", cause))
          .finally(() => { setWaitingForDocs(false); void load(); });
      }
      await Promise.all([load(), projects.length ? data.reloadStores() : null]);
    } finally {
      setBusy(null);
    }
  };

  const targetRow = (target: DreamTarget) => {
    const key = targetKey(target);
    const result = lastResult(target.lastStatus);
    const attempts = target.kind === "companion" && target.companionId === data.segno?.id && result === "Failed"
      ? data.segno?.dream?.attempts : null;
    const locked = targets.some((other) => other.companionId === target.companionId && other.running);
    const noRoots = target.kind === "docs" && companions.find((item) => item.id === target.companionId)?.settings.dream?.docs.roots.length === 0;
    return (
      <div key={key}>
        <MemoryRow className="flex-wrap [&>div:first-child]:basis-32" actions={
          <>
            {attempts?.length ? (
              <Button size="xs" variant="ghost" aria-expanded={details === key} onClick={() => setDetails(details === key ? null : key)}>Why</Button>
            ) : null}
            <Button size="xs" variant="outline" data-upkeep-run-target={key} disabled={locked || noRoots || busy !== null || (waitingForDocs && target.kind === "docs")} onClick={() => void start([], [target])}>
              {target.running ? <Spinner className="size-3" /> : null}
              {target.running ? "Running" : "Run now"}
            </Button>
          </>
        }>
          <span>{target.kind === "user" ? "Shared memory" : target.kind === "docs" ? "Documents" : "Memory"}</span>
          <Muted className="flex flex-wrap gap-x-2 tabular-nums">
            {!target.enabled ? <span>Off</span> : null}
            {target.lastAt ? <span translate="no">{shortStamp(target.lastAt)}</span> : !result ? <span>No upkeep yet</span> : null}
            <span className={result === "Failed" ? "text-destructive-foreground" : undefined}>{result}</span>
          </Muted>
          {target.error && target.error !== target.lastStatus ? <Muted className="break-all text-warning-foreground">{target.error}</Muted> : null}
        </MemoryRow>
        {details === key && attempts?.length ? <ModelAttempts attempts={attempts} /> : null}
      </div>
    );
  };
  const first = effectiveDreamModels[0]?.model;
  const route = data.searchConfig?.effectiveRoute;
  const advanced = [first ? upkeepModelName(catalogue, first) : null,
    route ? uiText(route === "none" ? "Offline" : route === "gateway" ? "Rubato default search" : SEARCH_ROUTE_LABEL[route]) : null];
  const groups = [data.stores ? `${uiText("Projects")} ${stores.length}` : null, ...profiles.map((profile) => profile.title)];
  const companionEditor = (profile: DreamTarget, models = false) => {
    const companion = companions.find((item) => item.id === profile.companionId);
    return companion ? <CompanionUpkeep key={profile.companionId} target={profile} companion={companion} models={models} onSaved={() => void load()} /> : null;
  };

  return (
    <>
      {opened ? (
        <RunDetail data={data} store={opened} onOpenStore={onOpenStore} onBack={() => {
          setRun(null);
          onTop();
          window.requestAnimationFrame(() => returnFocus.current?.focus());
        }} />
      ) : null}
      <div className={opened ? "hidden" : "min-w-0 space-y-7"}>
        <MemoryCard>
          {failed.length ? (
            <MemoryRow>
              <div role="alert" className="break-words text-destructive-foreground">
                <span className="font-medium">Upkeep failed</span> · <span translate="no">{failed.join(", ")}</span>
              </div>
            </MemoryRow>
          ) : null}
          {unavailable ? (
            <MemoryRow actions={<Button size="xs" variant="outline" data-upkeep-retry="" onClick={() => { void load(); void data.reloadStores(); }}>Try again</Button>}>
              <span role="alert" className="text-warning-foreground">Could not read upkeep status</span>
            </MemoryRow>
          ) : null}
          {!center && !error ? <MemoryRow><Spinner className="size-3.5" /></MemoryRow> : null}
          {center ? (
            <>
              <MemoryRow actions={
                <Switch aria-label={improvementLabel} checked={center.selfImprovementEnabled && !center.selfImprovementDisabledByEnv}
                  disabled={busy !== null || error || center.selfImprovementDisabledByEnv} onCheckedChange={(next) => void toggle(next)} />
              }>
                <span>{improvementLabel}</span>
                <Muted><span data-improvement-state={center.selfImprovementDisabledByEnv ? "env-disabled" : segno?.enabled ? "segno-first" : "self-review"}>{center.selfImprovementDisabledByEnv ? "Disabled by this environment" : segno?.enabled
                  ? "Segno checks first and only tells you what needs your attention."
                  : "Review suggestions yourself before applying them."}</span></Muted>
                {summary?.reviewDelayed && !center.selfImprovementDisabledByEnv ? <Muted><span data-improvement-delayed="">Segno’s review is taking longer than usual.</span></Muted> : null}
              </MemoryRow>
              <MemoryRow actions={
                <Button size="sm" variant="outline" data-upkeep-run-all="" disabled={busy !== null || running || unavailable || !data.stores || !(enabledTargets.length || enabledStores.length)}
                  onClick={() => void start(enabledStores, enabledTargets)}>
                  {running ? <Spinner className="size-3" /> : null}
                  {running ? "Running" : "Run now"}
                </Button>
              }>
                <div data-upkeep-latest="" className="flex flex-wrap items-center gap-x-2 gap-y-1 [&>span:last-child]:basis-28" aria-live="polite">
                  <span>Latest upkeep</span>
                  {!unavailable && !failed.length && !running && data.stores && latest ? (
                    <span data-upkeep-health={partial ? "partial" : "healthy"}><RubatoStatusTag tone={partial ? "neutral" : "success"}>{partial ? "Partly completed" : "Up to date"}</RubatoStatusTag></span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums" title={covered || undefined}>
                    {latest ? <span translate="no">{[shortStamp(latest), covered].filter(Boolean).join(" · ")}</span> : !running && !failed.length && !unavailable ? "No upkeep yet" : null}
                  </span>
                </div>
              </MemoryRow>
            </>
          ) : null}
        </MemoryCard>
        <SkillProposalsSection environmentId={data.environmentId} />
        <div className="min-w-0 space-y-2.5">
          <FoldedSettingsSection id="rubato-upkeep-targets" title="Upkeep by memory" summary={groups.filter(Boolean).join(" · ")}>
            <MemoryRow><span className="font-medium">Projects</span><Muted>Runs daily on new chats. Shows each project&apos;s latest status.</Muted></MemoryRow>
            {data.storesError ? <MemoryRow><span className="break-all text-destructive-foreground" translate="no">{data.storesError}</span></MemoryRow> : null}
            {data.stores === null ? <MemoryRow><Spinner className="size-3.5" /></MemoryRow> : null}
            {data.stores && !stores.length ? <MemoryRow><Muted>No projects scheduled</Muted></MemoryRow> : null}
            {stores.map(storeRow)}
            {shared ? targetRow(shared) : null}
            {profiles.map((profile) => (
              <section key={profile.companionId} className="divide-y-[0.5px] divide-border/50">
                <h3 className="break-all px-4 py-2.5 text-[13px] font-medium" translate="no">{profile.title}</h3>
                {targetRow(profile)}
                {targets.filter((item) => item.kind === "docs" && item.companionId === profile.companionId).map(targetRow)}
                {companionEditor(profile)}
              </section>
            ))}
          </FoldedSettingsSection>
          <FoldedSettingsSection id="rubato-upkeep-advanced" title="Advanced · Models and search" summary={advanced.filter(Boolean).join(" · ")}>
            {data.statusError ? (
              <MemoryRow>
                <span className="text-destructive-foreground">{data.statusError}</span>
              </MemoryRow>
            ) : data.status === null ? (
              <MemoryRow>
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Spinner className="size-3.5" /> Reading upkeep settings
                </span>
              </MemoryRow>
            ) : (
              <>
                <DreamModelsEditor
                  models={effectiveDreamModels}
                  onChange={(models) => void setModels(models)}
                  title="Upkeep models"
                  description="Uses the first available model. Applies to memory Q&A, summaries, and skill suggestions."
                />
                {data.status.skillTriageModels ? (
                  <div className="space-y-1">
                    <DreamModelsEditor
                      models={data.status.skillTriageModels}
                      onChange={(models) => void setSkillModels("skillTriageModels", models)}
                      title="Find reusable skills"
                      description="Scans verified work for repeatable workflows. A lightweight model is enough."
                      subject="finding skills"
                    />
                    <SkillModelRecommendations
                      stage="find"
                      current={data.status.skillTriageModels}
                      fallbackModels={effectiveDreamModels}
                      onSelect={(next) => void setSkillModels("skillTriageModels", next)}
                    />
                    <div className="px-4 pb-3">
                      <Button size="sm" variant="ghost" onClick={() => void setSkillModels("skillTriageModels", null)}>
                        Use upkeep models instead
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <MemoryRow
                      actions={
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void setSkillModels("skillTriageModels", effectiveDreamModels)}
                        >
                          Choose models
                        </Button>
                      }
                    >
                      <span>Find reusable skills</span>
                      <Muted>Using default upkeep models.</Muted>
                    </MemoryRow>
                    <SkillModelRecommendations
                      stage="find"
                      current={null}
                      fallbackModels={effectiveDreamModels}
                      onSelect={(next) => void setSkillModels("skillTriageModels", next)}
                    />
                  </div>
                )}
                {data.status.skillDraftModels ? (
                  <div className="space-y-1">
                    <DreamModelsEditor
                      models={data.status.skillDraftModels}
                      onChange={(models) => void setSkillModels("skillDraftModels", models)}
                      title="Write skill drafts"
                      description="Writes new skills or edits existing ones only when something worth keeping is found. A stronger model gives cleaner edits."
                      subject="writing skill drafts"
                    />
                    <SkillModelRecommendations
                      stage="draft"
                      current={data.status.skillDraftModels}
                      fallbackModels={effectiveDreamModels}
                      onSelect={(next) => void setSkillModels("skillDraftModels", next)}
                    />
                    <div className="px-4 pb-3">
                      <Button size="sm" variant="ghost" onClick={() => void setSkillModels("skillDraftModels", null)}>
                        Use upkeep models instead
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <MemoryRow
                      actions={
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void setSkillModels("skillDraftModels", effectiveDreamModels)}
                        >
                          Choose models
                        </Button>
                      }
                    >
                      <span>Write skill drafts</span>
                      <Muted>Using default upkeep models.</Muted>
                    </MemoryRow>
                    <SkillModelRecommendations
                      stage="draft"
                      current={null}
                      fallbackModels={effectiveDreamModels}
                      onSelect={(next) => void setSkillModels("skillDraftModels", next)}
                    />
                  </div>
                )}
              </>
            )}
            {profiles.map((profile) => companionEditor(profile, true))}
            <MemorySearchCard data={data} />
          </FoldedSettingsSection>
        </div>
      </div>
    </>
  );
}

const SEARCH_ROUTE_LABEL: Record<MemorySearchRoute, string> = {
  gateway: "Rubato default",
  codex: "My Codex subscription",
  openai: "My OpenAI API key",
};

const SEARCH_ROUTE_DESCRIPTION: Record<MemorySearchRoute, string> = {
  gateway: "Search memory right away with no extra setup.",
  codex: "Searches with your Codex subscription and falls back to Rubato default when unavailable.",
  openai: "Uses your own OpenAI API key to search memory.",
};

function MemorySearchCard({ data }: { data: MemoryPageData }) {
  const config = data.searchConfig;
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [savingKey, setSavingKey] = useState(false);

  if (config === null) return null;

  const updateSearch = async (patch: { searchRoute?: MemorySearchRoute; searchRerank?: boolean }) => {
    const previous: MemorySearchConfig = config;
    data.setSearchConfig({
      ...config,
      ...(patch.searchRoute ? { route: patch.searchRoute } : {}),
      ...(patch.searchRerank !== undefined ? { rerank: patch.searchRerank } : {}),
    });
    try {
      await rubatoMemory.config(data.environmentId, patch);
      await data.reloadSearchConfig();
    } catch (cause) {
      data.setSearchConfig(previous);
      reportError("Could not save the setting", cause);
    }
  };

  const saveApiKey = async () => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed || savingKey) return;
    setSavingKey(true);
    try {
      await rubatoMemory.config(data.environmentId, { searchOpenaiApiKey: trimmed });
      setApiKeyDraft("");
      await data.reloadSearchConfig();
      toastManager.add({ type: "success", title: "OpenAI API key saved" });
    } catch (cause) {
      reportError("Could not save the API key", cause);
    } finally {
      setSavingKey(false);
    }
  };

  const removeApiKey = async () => {
    if (savingKey) return;
    setSavingKey(true);
    try {
      await rubatoMemory.config(data.environmentId, { searchOpenaiApiKey: null });
      await data.reloadSearchConfig();
      toastManager.add({ type: "info", title: "OpenAI API key removed" });
    } catch (cause) {
      reportError("Could not remove the API key", cause);
    } finally {
      setSavingKey(false);
    }
  };

  const showKeyRow = config.route === "openai" || config.hasOpenaiKey;
  const statusTagLabel =
    config.effectiveRoute === "codex"
      ? "Codex"
      : config.effectiveRoute === "openai"
        ? "My API key"
        : config.effectiveRoute === "gateway"
          ? "Rubato default"
          : "Offline";
  const statusTone = config.effectiveRoute === "none" ? "warning" : "neutral";

  return (
    <>
      <MemoryRow actions={<RubatoStatusTag tone={statusTone}>{statusTagLabel}</RubatoStatusTag>}>
        <span className="font-medium">Memory search</span>
        <Muted>Stored locally on this device only.</Muted>
      </MemoryRow>
      <MemoryRow
        className="flex-wrap [&>div:first-child]:basis-36"
        actions={
          <Select
            value={config.route}
            onValueChange={(next) => {
              if (next === "gateway" || next === "codex" || next === "openai") {
                void updateSearch({ searchRoute: next });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-48" aria-label="Connection">
              <SelectValue>{SEARCH_ROUTE_LABEL[config.route]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="gateway">{SEARCH_ROUTE_LABEL.gateway}</SelectItem>
              <SelectItem value="codex">{SEARCH_ROUTE_LABEL.codex}</SelectItem>
              <SelectItem value="openai">{SEARCH_ROUTE_LABEL.openai}</SelectItem>
            </SelectPopup>
          </Select>
        }
      >
        <div>Connection</div>
        <Muted>{SEARCH_ROUTE_DESCRIPTION[config.route]}</Muted>
        {config.route === "codex" && !config.hasCodexLogin ? (
          <Muted className="text-warning-foreground">Sign in to Codex in Providers first. Rubato default will be used until then.</Muted>
        ) : null}
        {config.route === "openai" && !config.hasOpenaiKey ? (
          <Muted className="text-warning-foreground">Enter an OpenAI API key below. Rubato default will be used until then.</Muted>
        ) : null}
      </MemoryRow>

      <MemoryRow
        actions={
          <Switch
            data-memory-search-rerank=""
            aria-label="Refine matches"
            checked={config.rerank}
            onCheckedChange={(checked) => void updateSearch({ searchRerank: checked })}
          />
        }
      >
        <div>Refine matches</div>
        <Muted>Filters out unrelated results when a question is vague or spans multiple memories.</Muted>
      </MemoryRow>

      {showKeyRow ? (
        <MemoryRow
          className="flex-wrap [&>div:first-child]:basis-36 [&>div:last-child]:max-w-full"
          actions={
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Input
                nativeInput
                size="compact"
                type="password"
                className="w-44"
                placeholder={config.hasOpenaiKey ? "Replace API key" : "sk-..."}
                aria-label="OpenAI API key"
                value={apiKeyDraft}
                onChange={(event) => setApiKeyDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void saveApiKey();
                  }
                }}
              />
              <Button size="xs" disabled={savingKey || apiKeyDraft.trim() === ""} onClick={() => void saveApiKey()}>
                {savingKey ? <Spinner className="size-3" /> : null}
                Save
              </Button>
              {config.hasOpenaiKey ? (
                <Button size="xs" variant="ghost" disabled={savingKey} onClick={() => void removeApiKey()}>
                  Remove
                </Button>
              ) : null}
            </div>
          }
        >
          <div>OpenAI API key</div>
          <Muted>
            {config.hasOpenaiKey && config.openaiKeyHint ? (
              <>
                <span>Saved</span>{" "}
                <span translate="no">{`(${config.openaiKeyHint})`}</span>
              </>
            ) : (
              "Stored locally on this device only."
            )}
          </Muted>
        </MemoryRow>
      ) : null}
    </>
  );
}

/** A store's last dream run as a detail: which store and when, what it read and changed, then the run itself. */
function RunDetail({ data, store, onBack, onOpenStore }: { data: MemoryPageData; store: MemoryStoreSummary; onBack: () => void; onOpenStore: (store: string) => void }) {
  const home = data.memoryRoot?.endsWith("/.rubato/memory") ? data.memoryRoot.slice(0, -"/.rubato/memory".length) : null;
  const ask = useAskInChat(data.environmentId, store, home);
  const last = store.lastRun!;
  return (
    <>
      <BackLink label="Automatic upkeep" onClick={onBack} />
      <RunView
        environmentId={data.environmentId}
        store={store}
        runId={last.runId}
        hero={(detail) => (
          <DetailHero
            title={<span translate="no">{store.store}</span>}
            line={
              <Dots
                parts={[
                  { lead: "Upkeep on", keep: shortStamp(last.finishedAt ?? last.startedAt) },
                  (last.sessions ?? 0) === 1 ? "Read 1 session" : `Read ${last.sessions ?? 0} sessions`,
                  (last.changed ?? 0) === 1 ? "Changed 1 note" : `Changed ${last.changed ?? 0} notes`,
                  last.model ? { keep: last.model } : null,
                ]}
              />
            }
            note={store.roots?.[0] ? <span translate="no">{tildePath(store.roots[0], home)}</span> : undefined}
            actions={
              <DetailActions
                actions={[
                  { label: "Ask in chat", icon: MessageSquareIcon, disabled: detail === null, onClick: () => detail && void ask({ run: detail }) },
                  { label: "Open memory", icon: FolderOpenIcon, onClick: () => onOpenStore(store.store) },
                ]}
              />
            }
          />
        )}
      />
    </>
  );
}
