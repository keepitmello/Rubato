// Settings > Browser: ego (lite) by default, Aside on request.
import type { EnvironmentId } from "@t3tools/contracts";
import { CheckIcon } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import {
  rubatoBrowserAgentSettings,
  type BrowserAgentBackend,
  type BrowserAgentSettingsStatus,
} from "../../state/rubatoBrowserAgentSettings";
import { uiText } from "../../rubatoI18n";
import { RubatoBrowserModelAssignments } from "./RubatoAgentAllocation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function reportError(title: string, error: unknown) {
  console.error("[RubatoBrowserAgentSettings]", title, error);
  toastManager.add({
    type: "error",
    title: uiText(title),
    description: uiText("Try again in a moment."),
  });
}

export function RubatoBrowserAgentSettingsSection({ embedded = false }: { readonly embedded?: boolean } = {}) {
  const environmentId = useReadyEnvironmentId();
  return environmentId ? (
    <BrowserAgentSettings key={environmentId} environmentId={environmentId} embedded={embedded} />
  ) : null;
}

function BrowserAgentSettings({ environmentId, embedded }: {
  readonly environmentId: EnvironmentId;
  readonly embedded: boolean;
}) {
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

  return (
    <>
      {wrap(
        <SettingsRow
          title="Browser engine"
          description="Both engines use their own built-in browser."
          control={
            <div className="flex flex-wrap gap-2">
              {(["ego", "aside"] as const).map((backend) => {
                const unsupported = backend === "aside" && !status.asideSupported;
                const selected = status.backend === backend;
                return (
                  <Button
                    key={backend}
                    type="button"
                    size="sm-multiline"
                    variant="outline"
                    className="h-auto flex-1 justify-between gap-3 py-2 text-left aria-pressed:bg-accent"
                    aria-pressed={selected}
                    disabled={unsupported || saving}
                    onClick={() => { if (!selected) void applyUpdate({ backend }); }}
                  >
                    <span className="flex flex-col gap-0.5">
                      <span translate="no">{backend === "aside" ? "Aside" : "ego (lite)"}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {unsupported ? "Unsupported" : status.installed[backend] ? "Installed" : "Not installed"}
                      </span>
                    </span>
                    <CheckIcon aria-hidden className={selected ? "size-4" : "size-4 invisible"} />
                  </Button>
                );
              })}
            </div>
          }
        />,
      )}
      {!embedded && status.backend === "ego" ? (
        <RubatoBrowserModelAssignments environmentId={environmentId} />
      ) : null}
    </>
  );
}
