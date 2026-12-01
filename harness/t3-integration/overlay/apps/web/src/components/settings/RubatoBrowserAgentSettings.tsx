// Settings > General > Browser agent: choose between Aside (macOS) and ego (lite)
// (macOS + Windows), plus the lightweight worker model and reasoning effort for ego (lite).
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  rubatoBrowserAgentSettings,
  type BrowserAgentBackend,
  type BrowserAgentSettingsStatus,
  type BrowserAgentThinking,
} from "../../state/rubatoBrowserAgentSettings";
import { primaryServerProvidersAtom } from "../../state/server";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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

function ModelIcon({ slug }: { slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null;
}

export function RubatoBrowserAgentSettingsSection({
  showModelControls = true,
}: {
  readonly showModelControls?: boolean;
} = {}) {
  const navigate = useNavigate();
  const environmentId = useReadyEnvironmentId();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const catalogue = useMemo(
    () => providers.find((provider) => provider.driver === "rubato-pi")?.models ?? [],
    [providers],
  );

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
    async (patch: { backend?: BrowserAgentBackend; egoModel?: string; egoThinking?: BrowserAgentThinking }) => {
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

  const modelOptions = useMemo(() => {
    const items = catalogue.map((model) => ({ slug: model.slug, name: model.name }));
    const current = status?.egoModel;
    if (current && !items.some((item) => item.slug === current)) {
      items.unshift({ slug: current, name: current });
    }
    return items;
  }, [catalogue, status?.egoModel]);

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
  const activeModelName =
    (status.egoModel ? (modelOptions.find((item) => item.slug === status.egoModel)?.name ?? status.egoModel) : "Auto");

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

      {activeBackend === "ego" && !showModelControls ? (
        <SettingsRow
          title="Task models & reasoning effort"
          description={`Standard: ${activeModelName} (${status.egoThinking}). Fast / Standard / Deep / Visual managed in Settings › Models.`}
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/models" })}>
              Open Models
            </Button>
          }
        />
      ) : null}

      {activeBackend === "ego" && showModelControls ? (
        <>
          <SettingsRow
            title="Worker model"
            description="Model used by the lightweight ego (lite) browser worker. Auto picks a fast model from your connected providers."
            control={
              <Select
                value={status.egoModel}
                disabled={saving}
                onValueChange={(next) => {
                  if (typeof next === "string" && next && next !== status.egoModel) {
                    void applyUpdate({ egoModel: next });
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-60">
                  <SelectValue>
                    <span className="flex items-center gap-2 truncate">
                      <ModelIcon slug={status.egoModel} />
                      <span className="truncate">{activeModelName}</span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {modelOptions.map((item) => (
                    <SelectItem key={item.slug} value={item.slug}>
                      <span className="flex items-center gap-2">
                        <ModelIcon slug={item.slug} />
                        <span>{item.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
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
