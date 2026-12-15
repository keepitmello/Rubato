// Dream: the model ladder and each store's daily dream are what the person changes here, so they stay
// grouped settings cards (DESIGN.md 2.1): on or off, run now, the last run, and why a run failed.
// What one run changed opens as a detail of that run (2.6); there is no list of every run.
import { FolderOpenIcon, MessageSquareIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import {
  rubatoMemory,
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
import { listedStores } from "./RubatoMemoryPage.logic";
import type { MemoryPageData } from "./RubatoMemoryPage";
import { ago, BackLink, DetailActions, DetailHero, Dots, MemoryCard, MemoryRow, Muted, reportError, shortStamp } from "./RubatoMemoryParts";
import { DreamModelsEditor, ModelAttempts, RunView, SkillModelRecommendations, tildePath, useAskInChat, useRubatoModels } from "./RubatoMemorySettings";
import { filterDefaultLadderToCatalogue } from "./RubatoMemorySettings.logic";
import { RubatoInactiveSection, RubatoStatusTag } from "./RubatoSettingsPatterns";
import { SkillProposalsSection } from "./RubatoSkillProposals";

type Health = "ok" | "failed" | "off" | "running" | "never";

function healthOf(store: MemoryStoreSummary): Health {
  if (store.running) return "running";
  if (!store.enabled) return "off";
  if (!store.lastRun) return "never";
  return store.lastRun.status === "failed" ? "failed" : "ok";
}

export function DreamView({ data, onOpenStore, onTop }: { data: MemoryPageData; onOpenStore: (store: string) => void; onTop: () => void }) {
  // The failure folded open under its row ("Why"), and the store whose last run is open as a detail.
  const [open, setOpen] = useState<string | null>(null);
  const [run, setRun] = useState<string | null>(null);
  const stores = data.stores ? listedStores(data.stores).toSorted((a, b) => Number(b.enabled) - Number(a.enabled) || a.store.localeCompare(b.store)) : null;

  const setModels = async (models: readonly DreamModel[]) => {
    const previous = data.status;
    if (previous) data.setStatus({ ...previous, models });
    try {
      await rubatoMemory.config(data.environmentId, {
        models: models.map((entry) => (entry.reasoning ? { model: entry.model, reasoning: entry.reasoning } : { model: entry.model })),
      });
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
    const previous = data.stores;
    data.setStores(previous?.map((entry) => (entry.store === store ? { ...entry, enabled } : entry)) ?? null);
    try {
      await rubatoMemory.config(data.environmentId, { store, enabled });
    } catch (cause) {
      data.setStores(previous ? [...previous] : null);
      reportError("Could not save the setting", cause);
    }
  };
  const runNow = async (store: string) => {
    try {
      await rubatoMemory.dream(data.environmentId, store);
      toastManager.add({ type: "info", title: `Dream started for ${store}`, description: "This can take several minutes." });
      await data.reloadStores();
    } catch (cause) {
      reportError("Could not start the dream", cause);
    }
  };

  const opened = run ? stores?.find((store) => store.store === run) : undefined;
  if (opened?.lastRun)
    return (
      <RunDetail
        data={data}
        store={opened}
        onBack={() => {
          setRun(null);
          onTop();
        }}
        onOpenStore={onOpenStore}
      />
    );

  const segno = data.segno;
  const segnoDream = segno?.dream ?? null;
  const storeRow = (store: MemoryStoreSummary) => {
    const health = healthOf(store);
    const last = store.lastRun;
    const failed = health === "failed";
    const expanded = open === store.store;
    return (
      <div key={store.store}>
        <MemoryRow
          value={failed ? <span className="text-warning-foreground">Failed</span> : undefined}
          actions={
            <>
              {last?.landed && last.changed ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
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
                aria-label={store.running ? "Dreaming" : "Run now"}
                title={store.running ? "Dreaming" : "Run now"}
                disabled={store.running !== null}
                onClick={() => void runNow(store.store)}
              >
                {store.running ? <Spinner className="size-3" /> : <PlayIcon className="size-3" />}
              </Button>
              <Switch aria-label={`Daily dream for ${store.store}`} checked={store.enabled} onCheckedChange={(enabled) => void setEnabled(store.store, enabled)} />
            </>
          }
        >
          <button type="button" className="max-w-full truncate text-left hover:underline" onClick={() => onOpenStore(store.store)}>
            <span translate="no">{store.store}</span>
          </button>
          <Muted className="truncate">
            {store.running ? (
              <span className="text-primary">{`Dreaming now${store.running.startedAt ? `, started ${ago(store.running.startedAt)}` : ""}`}</span>
            ) : last ? (
              <Dots
                parts={[
                  { keep: shortStamp(last.finishedAt ?? last.startedAt) },
                  `Read ${last.sessions ?? 0} sessions`,
                  failed ? null : last.landed ? `Changed ${last.changed ?? 0} questions` : "Changed nothing",
                  last.model ? { keep: last.model } : null,
                ]}
              />
            ) : (
              <span>No dream has run here yet</span>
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
  const on = stores?.filter((store) => store.enabled) ?? null;
  const off = stores?.filter((store) => !store.enabled) ?? [];
  const catalogue = useRubatoModels();
  const effectiveDreamModels = data.status
    ? data.status.customModels
      ? data.status.models
      : filterDefaultLadderToCatalogue(data.status.models, catalogue)
    : [];

  return (
    <>
      <SkillProposalsSection environmentId={data.environmentId} />
      <MemorySearchCard data={data} />
      <MemoryCard title="Models" aside={<span>Tried from the top</span>}>
        {data.statusError ? (
          <MemoryRow>
            <span className="text-destructive-foreground">{data.statusError}</span>
          </MemoryRow>
        ) : data.status === null ? (
          <MemoryRow>
            <span className="flex items-center gap-2 text-muted-foreground">
              <Spinner className="size-3.5" /> Reading the dream settings
            </span>
          </MemoryRow>
        ) : (
          <>
            <DreamModelsEditor
              models={effectiveDreamModels}
              onChange={(models) => void setModels(models)}
              title="Dream models"
              description="It uses the first one that answers (including Gemini via AGY). Memory asks, summaries, and skill suggestions default to this list."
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
                  <Muted>Using dream models. Scans verified work for repeatable workflows — a lightweight model is enough.</Muted>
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
                  <Muted>Using dream models. Runs only when something worth keeping is found — a stronger model gives cleaner edits.</Muted>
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
      </MemoryCard>

      <MemoryCard title="Each store" aside={<span>Its last run</span>} footer="Once a day it reads the new sessions and tidies memory. This shows where each store stands now, not every run.">
        {stores === null ? (
          <MemoryRow>
            <span className="flex items-center gap-2 text-muted-foreground">
              <Spinner className="size-3.5" /> Loading
            </span>
          </MemoryRow>
        ) : null}
        {on?.map((store) => storeRow(store))}
        {segno && segnoDream ? (
          <div>
            <MemoryRow
              value={segnoDream.lastStatus === "failed" ? <span className="text-warning-foreground">Failed</span> : undefined}
              actions={
                segnoDream.lastStatus === "failed" && segnoDream.attempts.length > 0 ? (
                  <Button size="xs" variant={open === "__companion" ? "secondary" : "ghost"} aria-expanded={open === "__companion"} onClick={() => setOpen(open === "__companion" ? null : "__companion")}>
                    Why
                  </Button>
                ) : undefined
              }
            >
              <div className="truncate">
                <span translate="no">{segno.title}</span>
                <span className="text-muted-foreground">
                  {" · "}
                  <span>Its own nightly dream</span>
                </span>
              </div>
              <Muted className="truncate">
                {segnoDream.lastRunAt ? (
                  <Dots parts={[{ keep: shortStamp(segnoDream.lastRunAt) }, segnoDream.lastStatus === "failed" ? null : segnoDream.lastStatus ? { keep: segnoDream.lastStatus } : null]} />
                ) : (
                  <span>No dream has run yet</span>
                )}
              </Muted>
              {segnoDream.lastStatus === "failed" && segnoDream.reason ? (
                <Muted className="truncate text-warning-foreground">
                  <span translate="no">{segnoDream.reason}</span>
                </Muted>
              ) : null}
            </MemoryRow>
            {open === "__companion" ? (
              <div className="pb-3">
                <ModelAttempts attempts={segnoDream.attempts} />
              </div>
            ) : null}
          </div>
        ) : null}
      </MemoryCard>
      {off.length > 0 ? (
        <RubatoInactiveSection title="Dream off" count={off.length}>
          {off.map((store) => storeRow(store))}
        </RubatoInactiveSection>
      ) : null}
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
    <MemoryCard
      title="Memory search"
      aside={<RubatoStatusTag tone={statusTone}>{statusTagLabel}</RubatoStatusTag>}
      footer="Settings stay on this device, and your API key is stored separately."
    >
      <MemoryRow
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
          actions={
            <div className="flex items-center gap-1.5">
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
              "Kept only on this device and never synced."
            )}
          </Muted>
        </MemoryRow>
      ) : null}
    </MemoryCard>
  );
}

/** A store's last dream run as a detail: which store and when, what it read and changed, then the run itself. */
function RunDetail({ data, store, onBack, onOpenStore }: { data: MemoryPageData; store: MemoryStoreSummary; onBack: () => void; onOpenStore: (store: string) => void }) {
  const home = data.memoryRoot?.endsWith("/.rubato/memory") ? data.memoryRoot.slice(0, -"/.rubato/memory".length) : null;
  const ask = useAskInChat(data.environmentId, store, home);
  const last = store.lastRun!;
  return (
    <>
      <BackLink label="Dream" onClick={onBack} />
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
                  { lead: "Dream of", keep: shortStamp(last.finishedAt ?? last.startedAt) },
                  `Read ${last.sessions ?? 0} sessions`,
                  `Changed ${last.changed ?? 0} questions`,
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
