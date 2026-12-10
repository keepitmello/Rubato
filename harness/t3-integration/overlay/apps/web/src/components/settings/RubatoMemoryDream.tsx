// Dream: the model ladder and each store's daily dream are what the person changes here, so they stay
// grouped settings cards (DESIGN.md 2.1): on or off, run now, the last run, and why a run failed.
// What one run changed opens as a detail of that run (2.6); there is no list of every run.
import { FolderOpenIcon, MessageSquareIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { rubatoMemory, type DreamModel, type MemoryStoreSummary } from "../../state/rubatoMemory";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { listedStores } from "./RubatoMemoryPage.logic";
import type { MemoryPageData } from "./RubatoMemoryPage";
import { ago, BackLink, DetailActions, DetailHero, Dots, MemoryCard, MemoryRow, Muted, reportError, shortStamp } from "./RubatoMemoryParts";
import { DreamModelsEditor, ModelAttempts, RunView, tildePath, useAskInChat } from "./RubatoMemorySettings";
import { RubatoInactiveSection } from "./RubatoSettingsPatterns";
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

  return (
    <>
      <SkillProposalsSection environmentId={data.environmentId} />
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
          <DreamModelsEditor
            models={data.status.models}
            onChange={(models) => void setModels(models)}
            title="Dream models"
            description="It uses the first one that answers. Rubato's own memory requests (asking, summaries, overlaps) use the same list."
          />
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
