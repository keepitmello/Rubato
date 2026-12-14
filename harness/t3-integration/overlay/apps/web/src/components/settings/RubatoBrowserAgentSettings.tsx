// Settings > General > Browser agent: choose between Aside (macOS) and ego (lite)
// (macOS + Windows). Browser & Computer use models are configured in Settings > Models.
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import {
  rubatoBrowserAgentSettings,
  type BrowserAgentBackend,
  type BrowserAgentSettingsStatus,
} from "../../state/rubatoBrowserAgentSettings";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

export function RubatoBrowserAgentSettingsSection({
  showModelControls: _showModelControls = true,
  embedded = false,
}: {
  readonly showModelControls?: boolean;
  /** Rows only, for a card that already has its own title (the Getting started step). */
  readonly embedded?: boolean;
} = {}) {
  const navigate = useNavigate();
  const environmentId = useReadyEnvironmentId();

  const [status, setStatus] = useState<BrowserAgentSettingsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await rubatoBrowserAgentSettings.status(environmentId);
      setStatus(next);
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
    async (patch: { backend: BrowserAgentBackend }) => {
      setSaving(true);
      try {
        const next = await rubatoBrowserAgentSettings.update(environmentId, patch);
        setStatus(next);
      } catch (error) {
        reportError("Failed to save browser agent settings", error);
      } finally {
        setSaving(false);
      }
    },
    [environmentId],
  );

  const wrap = (rows: ReactNode) =>
    embedded ? rows : (
      <SettingsSection id="rubato-browser-agent" title="Browser agent">
        {rows}
      </SettingsSection>
    );

  if (loading && !status) {
    return (
      wrap(
        <div className="flex items-center gap-2 px-4 py-2.5 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          <span>Loading browser agent settings…</span>
        </div>,
      )
    );
  }

  if (!status) return null;

  const asideDisabled = !status.asideSupported || saving;
  const activeBackend = status.effectiveBackend;

  return wrap(
    <>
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
        <SettingsRow
          title="Models"
          description="Browser & Computer use (Main / Light) models are managed in Settings › Models."
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/models" })}>
              Open Models
            </Button>
          }
        />
      ) : null}
    </>,
  );
}
