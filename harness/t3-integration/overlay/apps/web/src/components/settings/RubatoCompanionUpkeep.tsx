import { useEffect, useState } from "react";
import {
  acceptCompanionStatus, rubatoCompanion, useReadyEnvironmentId,
  type CompanionChoice, type CompanionDreamModel, type CompanionSettingsPatch, type DocsRoot,
} from "../../state/rubatoCompanion";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { DreamModelsEditor } from "./RubatoMemorySettings";
import { MemoryRow, Muted, reportError } from "./RubatoMemoryParts";
import { DOCS_CADENCE_LABELS } from "./RubatoDreamLink";
import type { DocsCadence } from "../../state/rubatoCompanion";
import type { DreamTarget } from "../../state/rubatoMemory";

export function CompanionUpkeep({ target, companion, models, onSaved }: {
  target: DreamTarget;
  companion: CompanionChoice;
  models?: boolean;
  onSaved: () => void;
}) {
  const environmentId = useReadyEnvironmentId();
  const [busy, setBusy] = useState(false);
  const save = async (id: string, patch: CompanionSettingsPatch) => {
    setBusy(true);
    try {
      const result = await rubatoCompanion.saveSettings(environmentId, patch, id);
      acceptCompanionStatus({ ...result, id });
      onSaved();
      return true;
    } catch (error) {
      reportError("Could not save the setting", error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const dream = companion.settings.dream;
  if (!dream || environmentId === null) return null;
  const persist = (patch: CompanionSettingsPatch) => save(companion.id, patch);
  return models ? (
    <DreamSection id={companion.id} title={target.title} dream={dream} busy={busy} save={persist} />
  ) : (
    <DocsUpkeep docs={dream.docs} busy={busy} save={persist} />
  );
}

const DOCS_MODE_LABELS: Record<DocsRoot["mode"], string> = {
  edit: "Edit directly",
  branch: "Propose on branch",
  report: "Read only",
};

/**
 * This companion's own dream ladder (companion.mjs dream.models), with Settings › Memory's editor.
 * Empty follows the global dream models, then connected providers; the companion can set
 * the same list in conversation.
 */
function useCompanionDreamModels(
  models: readonly CompanionDreamModel[],
  busy: boolean,
  save: (patch: CompanionSettingsPatch) => Promise<boolean>,
) {
  // The list as last edited here: a second edit made before the first save answers builds on the first.
  const [local, setLocal] = useState<readonly CompanionDreamModel[]>(models);
  useEffect(() => {
    if (!busy) setLocal(models);
  }, [models, busy]);
  const store = (next: readonly { readonly model: string; readonly reasoning: CompanionDreamModel["reasoning"] | null }[]) => {
    const list = next.map(({ model, reasoning }) => (reasoning ? { model, reasoning } : { model }));
    setLocal(list);
    return save({ dream: { models: list } });
  };
  return { local, store };
}

const NO_MODELS: readonly CompanionDreamModel[] = [];

function DreamSection({
  id, title, dream,
  busy,
  save,
}: {
  id: string;
  title: string;
  dream: NonNullable<CompanionChoice["settings"]["dream"]>;
  busy: boolean;
  save: (patch: CompanionSettingsPatch) => Promise<boolean>;
}) {
  const { local, store } = useCompanionDreamModels(dream.models ?? NO_MODELS, busy, save);
  return (
    <div id={`rubato-companion-dream-${id}`}>
      <MemoryRow actions={local.length > 0 ? (
        <Button size="xs" variant="ghost" data-companion-clear-models={id} disabled={busy} onClick={() => void store([])}>
          Use default models
        </Button>
      ) : null}>
        <span translate="no" className="break-all font-medium">{title}</span>
      </MemoryRow>
      <div data-rubato-companion-dream-models="" inert={busy}>
        <DreamModelsEditor
          models={local.map(({ model, reasoning }) => ({ model, reasoning: reasoning ?? null }))}
          onChange={(next) => void store(next)}
          title="Upkeep models"
          description={
            local.length === 0
              ? "Uses the default models above. Add models here for this companion only."
              : "Memory and documents use the first model that responds."
          }
        />
      </div>
    </div>
  );
}

/**
 * The dream's document upkeep (harness/companion/dream/docs.mjs): how often, and the places it
 * tends. The companion usually sets these in conversation; the page shows them and can change them,
 * through the same validation (companion.mjs writeSettings).
 */
function DocsUpkeep({
  docs,
  busy,
  save,
}: {
  docs: { readonly cadence: DocsCadence; readonly roots: readonly DocsRoot[] };
  busy: boolean;
  save: (patch: CompanionSettingsPatch) => Promise<boolean>;
}) {
  const [path, setPath] = useState("");
  const [mode, setMode] = useState<DocsRoot["mode"]>("branch");
  const saveRoots = (roots: readonly DocsRoot[]) => save({ dream: { docs: { roots } } });
  const modeSelect = (value: DocsRoot["mode"], onChange: (next: DocsRoot["mode"]) => void, label: string) => (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next as DocsRoot["mode"]);
      }}
    >
      <SelectTrigger size="sm" className="w-auto min-w-32" aria-label={label} disabled={busy}>
        <SelectValue>{DOCS_MODE_LABELS[value]}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {(Object.keys(DOCS_MODE_LABELS) as DocsRoot["mode"][]).map((item) => (
          <SelectItem key={item} value={item}>
            {DOCS_MODE_LABELS[item]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
  return (
    <>
      <MemoryRow
        actions={
          <Select
            value={docs.cadence}
            onValueChange={(next) => {
              if (typeof next === "string") void save({ dream: { docs: { cadence: next as DocsCadence } } });
            }}
          >
            <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="How often documents are cleaned up" disabled={busy}>
              <SelectValue>{DOCS_CADENCE_LABELS[docs.cadence]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(Object.keys(DOCS_CADENCE_LABELS) as DocsCadence[]).map((cadence) => (
                <SelectItem key={cadence} value={cadence}>
                  {DOCS_CADENCE_LABELS[cadence]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      >
        <span>Document cleanup</span>
        <Muted>{docs.roots.length === 0 ? "No folders added yet." : "Documents are cleaned up after memory upkeep."}</Muted>
      </MemoryRow>
      {docs.roots.map((root, index) => (
        <MemoryRow
          key={root.path}
          className="flex-wrap [&>div:first-child]:basis-28"
          data-rubato-companion-docs-root=""
          actions={
            <>
              {modeSelect(root.mode, (next) => void saveRoots(docs.roots.map((item, at) => (at === index ? { ...item, mode: next } : item))), "Cleanup mode")}
              <Button size="sm" variant="ghost" data-companion-remove-root={root.path} disabled={busy} onClick={() => void saveRoots(docs.roots.filter((_, at) => at !== index))}>
                Remove
              </Button>
            </>
          }
        >
          <span className="block truncate" translate="no" title={root.path}>{root.path}</span>
        </MemoryRow>
      ))}
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <Input
          aria-label="Folder or file to clean up"
          className="h-8 min-w-36 flex-1"
          placeholder="~/Github-repos/project/docs"
          value={path}
          disabled={busy}
          onChange={(event) => setPath(event.target.value)}
        />
        {modeSelect(mode, setMode, "Cleanup mode for new folder")}
        <Button
          size="sm"
          variant="outline"
          disabled={busy || path.trim() === ""}
          onClick={() => {
            void saveRoots([...docs.roots, { path: path.trim(), mode }]).then((kept) => {
              if (kept) setPath("");
            });
          }}
        >
          Add
        </Button>
      </div>
    </>
  );
}

