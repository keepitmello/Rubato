import { useCallback, useEffect, useRef, useState } from "react";
import { rubatoMemory, type DreamCenter, type DreamModel, type DreamTarget, type MemoryStatus } from "../../state/rubatoMemory";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Loading, Quiet, reportError, shortStamp } from "./RubatoMemoryParts";
import { DreamModelsEditor, useRubatoModels } from "./RubatoMemorySettings";
import { filterDefaultLadderToCatalogue } from "./RubatoMemorySettings.logic";

type EnvironmentId = Parameters<typeof rubatoMemory.status>[0];

export function lastResult(status: string | null) {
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

// Share reads and refresh notifications across the workspace and both Settings entries.
const MODELS_SAVED = "rubato:dream-models-saved";
export function useDreamStatus(environmentId: EnvironmentId) {
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [statusError, setError] = useState<string | null>(null);
  const request = useRef(0);
  const reloadStatus = useCallback(async () => {
    if (environmentId === null) return;
    const current = ++request.current;
    try {
      const next = await rubatoMemory.status(environmentId);
      if (current === request.current) { setStatus(next); setError(null); }
    } catch (cause) {
      if (current === request.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [environmentId]);
  useEffect(() => {
    setStatus(null);
    setError(null);
    void reloadStatus();
    window.addEventListener(MODELS_SAVED, reloadStatus);
    return () => { request.current++; window.removeEventListener(MODELS_SAVED, reloadStatus); };
  }, [reloadStatus]);
  return { environmentId, status, setStatus, statusError, reloadStatus };
}

export function DefaultDreamModels({ data }: { data: ReturnType<typeof useDreamStatus> }) {
  const catalogue = useRubatoModels();
  const [saving, setSaving] = useState(false);
  const { status, environmentId, setStatus } = data;
  if (data.statusError) return <Quiet error><span>Could not load dream settings</span>
    <Button size="xs" variant="outline" onClick={() => void data.reloadStatus()}>Try again</Button></Quiet>;
  if (!status) return <Loading label="Loading dream models…" />;
  const models = status.customModels ? status.models : filterDefaultLadderToCatalogue(status.models, catalogue);
  const save = async (next: readonly DreamModel[]) => {
    setSaving(true);
    setStatus({ ...status, models: next, customModels: true });
    try {
      await rubatoMemory.config(environmentId, {
        models: next.map(({ model, reasoning }) => reasoning ? { model, reasoning } : { model }),
      });
      window.dispatchEvent(new Event(MODELS_SAVED));
    } catch (cause) {
      setStatus(status);
      reportError("Could not save the setting", cause);
    }
    setSaving(false);
  };
  return <div inert={saving} data-default-dream-models="">
    <DreamModelsEditor title="Default dream models" description={null} models={models} onChange={(next) => void save(next)} />
  </div>;
}

export function useDreamCenter(environmentId: EnvironmentId) {
  const [center, setCenter] = useState<DreamCenter | null>(null);
  const [centerFailed, setFailed] = useState(false);
  const request = useRef(0);
  const reloadCenter = useCallback(async () => {
    if (environmentId === null) return;
    const current = ++request.current;
    try {
      const next = await rubatoMemory.dreamCenter(environmentId);
      if (current === request.current) { setCenter(next); setFailed(false); }
    } catch { if (current === request.current) setFailed(true); }
  }, [environmentId]);
  useEffect(() => {
    setCenter(null);
    void reloadCenter();
    const timer = window.setInterval(reloadCenter, 15_000);
    window.addEventListener(MODELS_SAVED, reloadCenter);
    return () => {
      request.current++;
      window.clearInterval(timer);
      window.removeEventListener(MODELS_SAVED, reloadCenter);
    };
  }, [reloadCenter]);
  return { center, centerFailed, reloadCenter };
}

export function DreamStamp({ target }: { target: DreamTarget | undefined }) {
  if (!target) return null;
  if (target.running) return <span>Dreaming</span>;
  const result = lastResult(target.lastStatus);
  return <span className="text-xs text-muted-foreground tabular-nums">
    {target.lastAt ? <><span>Last dream</span> {shortStamp(target.lastAt)}</> : !result ? <span>No dream has run yet</span> : null}
    {result ? <> · <span className={result === "Failed" ? "text-destructive-foreground" : undefined}>{result}</span></> : null}
  </span>;
}

export function DreamNow({ environmentId, state, companionId, docs = false, disabled }: {
  environmentId: EnvironmentId;
  state: ReturnType<typeof useDreamCenter>;
  companionId: string;
  docs?: boolean;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const running = state.center?.targets.some((item) => item.companionId === companionId && item.running);
  const run = async () => {
    setBusy(true);
    try {
      await rubatoMemory.dreamNow(environmentId, { kind: docs ? "docs" : "companion", companionId });
      toastManager.add({ type: "info", title: docs ? "Document cleanup started" : "Dream started", description: "This can take several minutes." });
      await state.reloadCenter();
    } catch (cause) { reportError(docs ? "Could not start document upkeep" : "Could not start the dream", cause); }
    setBusy(false);
  };
  return <Button variant={docs ? "ghost" : "outline"} size="sm" disabled={disabled || busy || running || !environmentId} onClick={() => void run()}>
    {docs ? "Run document cleanup" : busy || running ? "Running" : "Dream now"}
  </Button>;
}
