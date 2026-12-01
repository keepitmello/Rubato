// Settings > General > Browser agent: choose between Aside (macOS) and ego (lite)
// (macOS + Windows), plus the lightweight worker model and reasoning effort for ego (lite).
import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
  rubatoBrowserAgentSettings,
  type BrowserAgentBackend,
  type BrowserAgentSettingsStatus,
  type BrowserAgentThinking,
} from "../../state/rubatoBrowserAgentSettings";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const THINKING_LEVELS: ReadonlyArray<{ readonly id: BrowserAgentThinking; readonly label: string }> = [
  { id: "minimal", label: "Minimal" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
];

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

export function RubatoBrowserAgentSettingsSection() {
  const environmentId = useReadyEnvironmentId();
  const [status, setStatus] = useState<BrowserAgentSettingsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modelDraft, setModelDraft] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await rubatoBrowserAgentSettings.status(environmentId);
      setStatus(next);
      setModelDraft(next.egoModel);
    } catch (error) {
      reportError("Failed to load browser agent settings", error);
    } finally {
      setLoading(false);
    }
  }, [environmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyUpdate = useCallback(
    async (patch: { backend?: BrowserAgentBackend; egoModel?: string; egoThinking?: BrowserAgentThinking }) => {
      setSaving(true);
      try {
        const next = await rubatoBrowserAgentSettings.update(environmentId, patch);
        setStatus(next);
        setModelDraft(next.egoModel);
      } catch (error) {
        reportError("Failed to save browser agent settings", error);
      } finally {
        setSaving(false);
      }
    },
    [environmentId],
  );

  const onSaveModel = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const trimmed = modelDraft.trim();
      if (!trimmed) return;
      void applyUpdate({ egoModel: trimmed });
    },
    [applyUpdate, modelDraft],
  );

  if (loading && !status) {
    return (
      <SettingsSection id="rubato-browser-agent" title="Browser agent">
        <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          <span>Loading browser agent settings…</span>
        </div>
      </SettingsSection>
    );
  }

  if (!status) return null;

  const asideDisabled = !status.asideSupported || saving;
  const activeBackend = status.effectiveBackend;

  return (
    <SettingsSection
      id="rubato-browser-agent"
      title="Browser agent"
      description="Choose which browser runs browser_agent tasks. Changes apply to the next task without restarting."
    >
      <SettingsRow
        title="Backend"
        description={
          status.asideSupported
            ? "Aside uses its built-in AI browser; ego (lite) runs a lightweight local worker with no extra account."
            : "ego (lite) is used on Windows. Aside is only available on macOS."
        }
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={activeBackend === "aside" ? "default" : "outline"}
              disabled={asideDisabled}
              className={!status.asideSupported ? "opacity-50 cursor-not-allowed" : undefined}
              title={!status.asideSupported ? "Aside is only available on macOS" : undefined}
              onClick={() => void applyUpdate({ backend: "aside" })}
            >
              <span>Aside</span>
              {!status.asideSupported ? (
                <Badge variant="secondary" className="ml-1.5 text-[10px]">
                  macOS only
                </Badge>
              ) : status.installed.aside ? (
                <Badge variant="secondary" className="ml-1.5 text-[10px]">
                  Installed
                </Badge>
              ) : null}
            </Button>

            <Button
              type="button"
              size="sm"
              variant={activeBackend === "ego" ? "default" : "outline"}
              disabled={saving}
              onClick={() => void applyUpdate({ backend: "ego" })}
            >
              <span>ego (lite)</span>
              {status.installed.ego ? (
                <Badge variant="secondary" className="ml-1.5 text-[10px]">
                  Installed
                </Badge>
              ) : null}
            </Button>
          </div>
        }
      />

      {activeBackend === "ego" ? (
        <>
          <SettingsRow
            title="Worker model"
            description={`Model used by the lightweight ego (lite) browser worker (default: ${status.defaultEgoModel}).`}
            control={
              <form className="flex items-center gap-2" onSubmit={onSaveModel}>
                <Input
                  value={modelDraft}
                  onChange={(e) => setModelDraft(e.target.value)}
                  placeholder={status.defaultEgoModel}
                  className="h-8 w-52 text-xs"
                  disabled={saving}
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={saving || !modelDraft.trim() || modelDraft.trim() === status.egoModel}
                >
                  Save
                </Button>
              </form>
            }
          />

          <SettingsRow
            title="Reasoning effort"
            description="Lower effort keeps browser runs fast and concise."
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                {THINKING_LEVELS.map((level) => (
                  <Button
                    key={level.id}
                    type="button"
                    size="sm"
                    variant={status.egoThinking === level.id ? "default" : "outline"}
                    disabled={saving}
                    onClick={() => void applyUpdate({ egoThinking: level.id })}
                  >
                    {level.label}
                  </Button>
                ))}
              </div>
            }
          />
        </>
      ) : null}
    </SettingsSection>
  );
}
