import { FolderOpenIcon, MessageSquareIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  rubatoMemory,
  USER_STORE,
  type DreamRunSummary,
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
import { DefaultDreamModels, lastResult } from "./RubatoDreamControls";
import { projectStores } from "./RubatoMemoryPage.logic";
import type { MemoryPageData } from "./RubatoMemoryPage";
import { MemoryHeader, MemoryList, ListRow, Quiet, Loading, BackLink, DetailActions, DetailHero, Dots, MemoryCard, MemoryRow, Muted, reportError, shortStamp } from "./RubatoMemoryParts";
import { DreamModelsEditor, ModelAttempts, RunView, SkillModelRecommendations, tildePath, useAskInChat, useRubatoModels } from "./RubatoMemorySettings";
import { filterDefaultLadderToCatalogue } from "./RubatoMemorySettings.logic";
import { RubatoStatusTag } from "./RubatoSettingsPatterns";
import { uiText } from "../../rubatoI18n";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { DOCS_CADENCE_LABELS, upkeepModelName } from "./RubatoDreamLink";
import { SkillProposalsSection, type useSkillProposalSummary } from "./RubatoSkillProposals";

const improvementLabel = "Receive suggestions";

type ViewProps = { data: MemoryPageData; onOpenStore: (store: string) => void; onTop: () => void; onCompanion: (id: string) => void };

export function ProposalsView({ data, summary }: { data: MemoryPageData; summary: ReturnType<typeof useSkillProposalSummary> }) {
  const { center, centerFailed, reloadCenter } = data;
  const [busy, setBusy] = useState(false);
  const segno = center?.targets.find((target) => target.kind === "companion" && target.companionId === "segno");
  const toggle = async (enabled: boolean) => {
    setBusy(true);
    try {
      await rubatoMemory.config(data.environmentId, { selfImprovementEnabled: enabled });
      await reloadCenter();
    } catch (cause) { reportError("Could not save the setting", cause); }
    finally { setBusy(false); }
  };
  return <>
    <MemoryHeader title="Improvement proposals" actions={center ? <>
      <span>{improvementLabel}</span>
      <Switch aria-label={improvementLabel} checked={center.selfImprovementEnabled && !center.selfImprovementDisabledByEnv}
        disabled={busy || centerFailed || center.selfImprovementDisabledByEnv} onCheckedChange={(next) => void toggle(next)} />
    </> : null} subtitle={center ? <>
      <span data-improvement-state={center.selfImprovementDisabledByEnv ? "env-disabled" : segno?.enabled ? "segno-first" : "self-review"}>
        {center.selfImprovementDisabledByEnv ? "Disabled by this environment" : segno?.enabled
          ? "Segno checks first and only tells you what needs your attention."
          : "Review suggestions yourself before applying them."}
      </span>
      {summary?.reviewDelayed && !center.selfImprovementDisabledByEnv ? <Muted><span data-improvement-delayed="">Segno’s review is taking longer than usual.</span></Muted> : null}
    </> : null} />
    {centerFailed && <Quiet error><span>Could not read dream status</span><Button size="xs" variant="outline" onClick={() => void reloadCenter()}>Try again</Button></Quiet>}
    <SkillProposalsSection environmentId={data.environmentId} />
  </>;
}

const targetKey = (target: DreamTarget) => `${target.kind}:${target.companionId ?? ""}`;
const targetLabel = (target: DreamTarget) => target.kind === "user" ? uiText("Shared memory")
  : `${uiText(target.title)} · ${uiText(target.kind === "docs" ? "Documents" : "Memory")}`;
const runTarget = (env: MemoryPageData["environmentId"], { kind, companionId }: DreamTarget) =>
  rubatoMemory.dreamNow(env, { kind, ...(companionId ? { companionId } : {}) });

// Memory and documents share a lock per companion. Recheck registration and consent before
// starting the second job, even if the person has since navigated away from this view.
async function followWithDocuments(env: MemoryPageData["environmentId"], ids: Set<string>) {
  const deadline = Date.now() + 60 * 60 * 1000;
  while (ids.size) {
    if (Date.now() > deadline) throw new Error(uiText("Memory (Dream) is still running."));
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

export function DreamView({ data, onOpenStore, onTop, onCompanion }: ViewProps) {
  const [history, setHistory] = useState(false);
  const { center, centerFailed: error, reloadCenter: load } = data;
  const stores = (data.stores ?? []).filter((store) => store.store !== USER_STORE)
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.store.localeCompare(b.store));
  const [waitingForDocs, setWaitingForDocs] = useState(false);
  const catalogue = useRubatoModels();
  const { companions } = useRubatoCompanion();
  const [busy, setBusy] = useState<string | null>(null);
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
  const effectiveDreamModels = data.status
    ? data.status.customModels
      ? data.status.models
      : filterDefaultLadderToCatalogue(data.status.models, catalogue)
    : [];

  const targets = (center?.targets ?? []).map((item) => item.companionId === "segno" && item.title === "Segno"
    ? { ...item, title: uiText(item.title) } : item);
  const shared = targets.find((item) => item.kind === "user");
  const profiles = targets.filter((item) => item.kind === "companion");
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
  const projectCount = projectStores(projectRuns, companions.map((entry) => entry.home)).length;
  const covered = [
    projectCount ? `${uiText("Projects")} ${projectCount}` : null,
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
      if (rejected) reportError("Could not start every dream", rejected.reason);
      else toastManager.add({ type: "info", title: "Dream started", description: "This can take several minutes." });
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

  if (history) return <RunHistory data={data} stores={stores} targets={targets} onOpenStore={onOpenStore} onTop={onTop}
    onClose={() => { setHistory(false); onTop(); }} />;
  const route = data.searchConfig?.effectiveRoute;
  return (
    <>
      <MemoryHeader title="Memory (Dream)" subtitle="Organizes new conversations daily to keep memory up to date."
        actions={<Button size="sm" data-upkeep-run-all="" disabled={!center || busy !== null || running || unavailable || !data.stores || !(enabledTargets.length || enabledStores.length)}
          onClick={() => void start(enabledStores, enabledTargets)}>
          {running ? <Spinner className="size-3" /> : null}
          {running ? "Running" : "Run all now"}
        </Button>} />
      <MemoryCard>
        {failed.length ? <MemoryRow><div role="alert" className="wrap-anywhere text-destructive-foreground">
          <span>Dream failed</span> · <span translate="no">{failed.join(", ")}</span>
        </div></MemoryRow> : null}
        {unavailable ? <MemoryRow actions={<Button size="xs" variant="outline" data-upkeep-retry="" onClick={() => { void load(); void data.reloadStores(); }}>Try again</Button>}>
          <span role="alert" className="text-warning-foreground">Could not read dream status</span>
        </MemoryRow> : null}
        {!center && !error ? <Loading /> : null}
        <MemoryRow chevron onClick={() => { setHistory(true); onTop(); }} value="Run history">
          <div data-upkeep-latest="" className="flex flex-wrap items-center gap-2" aria-live="polite">
            <span>Latest run</span>
            {running ? <RubatoStatusTag tone="info">Running</RubatoStatusTag> : null}
            {!unavailable && !failed.length && !running && data.stores && latest ? (
              <span data-upkeep-health={partial ? "partial" : "healthy"}><RubatoStatusTag tone={partial ? "neutral" : "success"}>{partial ? "Partly completed" : "Completed"}</RubatoStatusTag></span>
            ) : null}
          </div>
          <Muted className="wrap-anywhere tabular-nums">
            {latest ? <span translate="no">{[shortStamp(latest), covered].filter(Boolean).join(" · ")}</span> : !running && !failed.length && !unavailable ? "No dream has run yet" : null}
          </Muted>
        </MemoryRow>
      </MemoryCard>
      <MemoryCard><DefaultDreamModels data={data} /></MemoryCard>
      {profiles.length > 0 && <MemoryCard title="Companion dreams">
        {profiles.map((profile) => {
          const companion = companions.find((item) => item.id === profile.companionId);
          const docs = companion?.settings.dream?.docs;
          const model = profile.models?.[0];
          const name = model ? upkeepModelName(catalogue, model.model) : uiText("Default dream models");
          return <MemoryRow key={profile.companionId} chevron onClick={() => onCompanion(profile.companionId!)}>
            <span translate="no">{profile.title}</span>
            <Muted className="truncate"><Dots parts={[
              { keep: name + (model?.thinking ? ` (${uiText(model.thinking[0]!.toUpperCase() + model.thinking.slice(1))})` : "") },
              docs ? "Document cleanup" : null, docs ? DOCS_CADENCE_LABELS[docs.cadence] : null,
              docs?.roots.length ? `${docs.roots.length} folders` : null,
            ]} /></Muted>
          </MemoryRow>;
        })}
      </MemoryCard>}
      <div className="[&_button>span:first-of-type]:shrink" >
        <FoldedSettingsSection id="rubato-upkeep-advanced" title="Advanced · Proposal models & memory search"
          summary={route ? uiText(route === "none" ? "Offline" : SEARCH_ROUTE_LABEL[route]) : null}>
          {data.status ? (
            <>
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
                        Use dream models instead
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
                      <Muted>Using default dream models.</Muted>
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
                        Use dream models instead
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
                      <Muted>Using default dream models.</Muted>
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
            ) : null}
          <MemorySearchCard data={data} />
        </FoldedSettingsSection>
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

/** The service exposes one latest result per companion/cleanup and a full log per project. */
function RunHistory({ data, stores, targets, onClose, onOpenStore, onTop }: Pick<ViewProps, "data" | "onOpenStore" | "onTop"> & {
  stores: MemoryStoreSummary[]; targets: DreamTarget[]; onClose: () => void;
}) {
  const [selected, setSelected] = useState<MemoryStoreSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const start = async (target: DreamTarget) => {
    setBusy(true);
    try {
      await runTarget(data.environmentId, target);
      await data.reloadCenter();
    } catch (cause) { reportError("Could not start the dream", cause); }
    finally { setBusy(false); }
  };
  if (selected) return <ProjectHistory store={selected} data={data} onOpenStore={onOpenStore} onTop={onTop} onBack={() => { setSelected(null); onTop(); }} />;
  return <>
    <BackLink label="Memory (Dream)" onClick={onClose} />
    <MemoryHeader title="Run history" />
    <MemoryList>
      {targets.map((target) => {
        const attempts = target.kind === "companion" ? data.records.get(target.companionId!)?.dream?.attempts : null;
        const locked = targets.some((other) => other.companionId === target.companionId && other.running);
        return <ListRow key={targetKey(target)} actions={target.kind === "user" ? (
          <Button size="xs" variant="outline" disabled={busy || locked} onClick={() => void start(target)}>Dream now</Button>
        ) : null}>
          <span translate="no">{targetLabel(target)}</span>
          <Muted><Dots parts={[target.lastAt ? shortStamp(target.lastAt) : "No dream has run yet", target.running ? "Running" : lastResult(target.lastStatus)]} /></Muted>
          {target.error && <Muted className="wrap-anywhere text-warning-foreground">{target.error}</Muted>}
          {attempts?.length && lastResult(target.lastStatus) === "Failed" ? <ModelAttempts attempts={attempts} /> : null}
        </ListRow>;
      })}
      {stores.map((store) => <ListRow key={store.store} onClick={() => { setSelected(store); onTop(); }}>
        <span className="wrap-anywhere" translate="no">{store.store}</span>
        <Muted><Dots parts={[store.running ? "Running" : store.lastRun ? lastResult(store.lastRun.status) : "No dream has run yet",
          store.lastRun ? shortStamp(store.lastRun.finishedAt ?? store.lastRun.startedAt) : null]} /></Muted>
        {store.lastRun && lastResult(store.lastRun.status) === "Failed" && <>
          <Muted className="wrap-anywhere text-warning-foreground">{store.lastRun.reason}</Muted>
          <ModelAttempts attempts={store.lastRun.attempts} />
        </>}
      </ListRow>)}
    </MemoryList>
  </>;
}

function ProjectHistory({ data, store, onBack, onOpenStore, onTop }: Pick<ViewProps, "data" | "onOpenStore" | "onTop"> & { store: MemoryStoreSummary; onBack: () => void }) {
  const home = data.memoryRoot?.endsWith("/.rubato/memory") ? data.memoryRoot.slice(0, -"/.rubato/memory".length) : null;
  const ask = useAskInChat(data.environmentId, store, home);
  const [runs, setRuns] = useState<DreamRunSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [run, setRun] = useState<DreamRunSummary | null>(null);
  useEffect(() => {
    let active = true;
    void rubatoMemory.runs(data.environmentId, store.store).then(
      (result) => { if (active) setRuns(result.runs); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [data.environmentId, store.store]);
  if (!run) return <>
    <BackLink label="Run history" onClick={onBack} />
    <MemoryHeader title={<span translate="no">{store.store}</span>} />
    {failed ? <Quiet error>Could not read dream status</Quiet> : !runs ? <Loading /> : !runs.length ? <Quiet>No dream has run yet</Quiet> :
      <MemoryList>{runs.map((entry) => <ListRow key={entry.runId} onClick={() => { setRun(entry); onTop(); }} trailing={lastResult(entry.status)}>
        <span translate="no">{shortStamp(entry.finishedAt ?? entry.startedAt)}</span>
        <Muted className="wrap-anywhere">{entry.model}</Muted>
      </ListRow>)}</MemoryList>}
  </>;
  return <>
    <BackLink label={<span translate="no">{store.store}</span>} onClick={() => { setRun(null); onTop(); }} />
    <RunView environmentId={data.environmentId} store={store} runId={run.runId} hero={(detail) => (
      <DetailHero title={<span translate="no">{store.store}</span>}
        line={<Dots parts={[shortStamp(run.finishedAt ?? run.startedAt), lastResult(run.status), run.model ? { keep: run.model } : null]} />}
        note={store.roots?.[0] ? <span translate="no">{tildePath(store.roots[0], home)}</span> : undefined}
        actions={<DetailActions actions={[
          { label: "Ask in chat", icon: MessageSquareIcon, disabled: !detail, onClick: () => detail && void ask({ run: detail }) },
          { label: "Open memory", icon: FolderOpenIcon, onClick: () => onOpenStore(store.store) },
        ]} />}
      />
    )} />
  </>;
}
