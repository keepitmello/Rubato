// Settings > Models: unified home for all role-based model assignments. New conversations (default
// model and thinking effort) opens the page; then agent allocation (including the unified Browser &
// Computer use seat pair) with an on-demand model comparison sheet, and the background workers
// (titles, memory dream), each folded to a one-line summary, with links to Companions
// and Voice transcription.
import { useAtomValue } from "@effect/atom-react";
import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { getI18nSnapshot, subscribeI18n } from "../../i18n/runtime";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import {
  providerInstanceEntriesFor,
  resolveDefaultProviderModelSelection,
} from "../../providerInstances";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import {
  rubatoBrowserAgentSettings,
  type BrowserAgentSettingsStatus,
} from "../../state/rubatoBrowserAgentSettings";
import {
  rubatoComputerUseSettings,
  type ComputerUseSettingsStatus,
} from "../../state/rubatoComputerUseSettings";
import { rubatoMemory, type DreamModel } from "../../state/rubatoMemory";
import { primaryServerProvidersAtom } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { RubatoAgentAllocationSection } from "./RubatoAgentAllocation";
import { EffortDefaultRow, useEffortSettings } from "./RubatoEffortSettings";
import { DreamModelsEditor, useReadyEnvironmentId } from "./RubatoMemorySettings";
import { filterDefaultLadderToCatalogue, resolveDreamCatalogueSlug } from "./RubatoMemorySettings.logic";
import { RubatoGroupedCard } from "./RubatoSettingsPatterns";
import { RubatoTitleModelsSection } from "./RubatoTitleModels";
import { RubatoWorkerModelCompare } from "./RubatoWorkerModelCompare";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingSource,
  useUpdateScopedSettings,
} from "./useScopedSettings";

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

export function RubatoModelsPage() {
  const navigate = useNavigate();
  const environmentId = useReadyEnvironmentId();
  const locale = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot).locale;
  const tierTitle = (tier: { readonly id: string; readonly label: string }) =>
    tier.id === "fast" && locale === "ko" ? "빠름" : tier.label;
  const noopSaved = useCallback(() => {}, []);
  const effort = useEffortSettings(environmentId, noopSaved);
  const { scope, target, connectedEnvironments } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const updateScopedSettings = useUpdateScopedSettings();
  const { environments } = useEnvironments();
  const primaryProviders = useAtomValue(primaryServerProvidersAtom);
  const activeEnvironmentId = target?.environmentId ?? environmentId;
  const environmentProviders = useEnvironmentProviders();
  const representative = target
    ? environments.find((environment) => environment.environmentId === target.environmentId)
    : undefined;
  const providers =
    (activeEnvironmentId ? environmentProviders.get(activeEnvironmentId) : undefined) ??
    primaryProviders;
  const defaultSelection = resolveDefaultProviderModelSelection(
    providers,
    scopedSettings.defaultModelSelection,
  );
  const providerEntries = useMemo(
    () => providerInstanceEntriesFor(providers, scopedSettings, target?.projectId ?? null),
    [providers, scopedSettings, target?.projectId],
  );
  const defaultModelOptionsByInstance = useMemo(
    () =>
      getCustomModelOptionsByInstance(
        scopedSettings,
        providers,
        defaultSelection?.instanceId,
        defaultSelection?.model,
      ),
    [scopedSettings, providers, defaultSelection?.instanceId, defaultSelection?.model],
  );
  const activeDefaultEntry = providerEntries.find(
    (entry) => entry.instanceId === defaultSelection?.instanceId,
  );
  const mixedModel = useScopedSettingsMixed(["defaultModelSelection"]);
  const modelSource = useScopedSettingSource(["defaultModelSelection"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const unavailable = connectedEnvironments.length === 0;
  const catalogue = useMemo(
    () => providers.find((provider) => provider.driver === "rubato-pi")?.models ?? [],
    [providers],
  );

  const [browserStatus, setBrowserStatus] = useState<BrowserAgentSettingsStatus | null>(null);
  const [computerUseStatus, setComputerUseStatus] = useState<ComputerUseSettingsStatus | null>(null);
  const [dreamModels, setDreamModels] = useState<readonly DreamModel[] | null>(null);
  const [dreamModelsCustom, setDreamModelsCustom] = useState(false);
  const [showCompare, setShowCompare] = useState(false);

  const loadAll = useCallback(async () => {
    if (environmentId === null) return;
    const [b, c, m] = await Promise.all([
      rubatoBrowserAgentSettings.status(environmentId).catch(() => null),
      rubatoComputerUseSettings.status(environmentId).catch(() => null),
      rubatoMemory.status(environmentId).catch(() => null),
    ]);
    if (b) setBrowserStatus(b);
    if (c) setComputerUseStatus(c);
    if (m?.models) {
      setDreamModels(m.models);
      setDreamModelsCustom(Boolean(m.customModels));
    }
  }, [environmentId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const effectiveDreamModels = useMemo(() => {
    if (!dreamModels) return null;
    return dreamModelsCustom ? dreamModels : filterDefaultLadderToCatalogue(dreamModels, catalogue);
  }, [dreamModels, dreamModelsCustom, catalogue]);

  const nameOf = (slug: string) => {
    const direct = catalogue.find((item) => item.slug === slug)?.name;
    if (direct) return direct;
    const resolved = resolveDreamCatalogueSlug(slug, catalogue);
    return (resolved ? catalogue.find((item) => item.slug === resolved)?.name : undefined) ?? slug;
  };

  const updateDreamModels = async (models: readonly DreamModel[]) => {
    setDreamModels(models);
    setDreamModelsCustom(true);
    try {
      await rubatoMemory.config(environmentId, {
        models: models.map((entry) => ({
          model: entry.model,
          ...(entry.reasoning ? { reasoning: entry.reasoning } : {}),
        })),
      });
    } catch (error) {
      reportError("Failed to save dream models", error);
      void loadAll();
    }
  };

  const modelDisabledReason = useScopedModelDisabledReason(scopedSettings, providerEntries, false);

  const setDefaultModel = (value: ModelSelection | null) => {
    const reason = value ? modelDisabledReason(value.instanceId, value.model) : null;
    if (reason) {
      toastManager.add({ type: "error", title: "Default model not saved", description: reason });
      return;
    }
    updateScopedSettings({ defaultModelSelection: value });
  };

  const compareButton = (
    <Button size="xs" variant="outline" onClick={() => setShowCompare((open) => !open)}>
      {showCompare ? "Close comparison" : "Compare models"}
    </Button>
  );

  return (
    <SettingsPageContainer>
      <SettingsSection id="rubato-default-model" title="New conversations">
        <SettingsRow
          serverScoped
          settingKeys={["defaultModelSelection"]}
          mixed={mixedModel}
          title="Default model"
          description={
            isProjectScope
              ? "Model for new threads in this project."
              : "The model a new conversation starts on."
          }
          status={
            unavailable || mixedModel || modelSource === "project"
              ? undefined
              : scopedSettings.defaultModelSelection === null
                ? "Automatic"
                : undefined
          }
          resetAction={
            scopedSettings.defaultModelSelection !== null ? (
              <SettingResetButton ariaLabel="Reset default model" onClick={() => setDefaultModel(null)} />
            ) : null
          }
          control={
            defaultSelection && activeDefaultEntry ? (
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                <ProviderModelPicker
                  environmentId={activeEnvironmentId}
                  activeInstanceId={defaultSelection.instanceId}
                  model={defaultSelection.model}
                  lockedProvider={null}
                  instanceEntries={providerEntries}
                  modelOptionsByInstance={defaultModelOptionsByInstance}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  {...(mixedModel ? { triggerLabel: "Mixed" } : {})}
                  getModelDisabledReason={modelDisabledReason}
                  onOpenProviderSetup={(instanceId) => {
                    if (representative) {
                      void navigate({
                        to: "/settings/providers",
                        search: { environmentId: representative.environmentId, instanceId },
                      });
                    } else {
                      void navigate({ to: "/settings/providers" });
                    }
                  }}
                  onInstanceModelChange={(instanceId, model) =>
                    setDefaultModel(createModelSelection(instanceId, model))
                  }
                />
                {!mixedModel ? (
                  <TraitsPicker
                    provider={activeDefaultEntry.driverKind}
                    models={activeDefaultEntry.models}
                    model={defaultSelection.model}
                    modelOptions={defaultSelection.options ?? []}
                    allowPromptInjectedEffort={false}
                    includePlanAgent={selectsPlanAgent(defaultSelection.options)}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(options) =>
                      setDefaultModel(
                        createModelSelection(
                          defaultSelection.instanceId,
                          defaultSelection.model,
                          options,
                        ),
                      )
                    }
                  />
                ) : null}
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/providers" })}>
                Connect provider
              </Button>
            )
          }
        />
        <EffortDefaultRow
          effort={effort}
          description="Used for every model unless it has its own level in Providers. A level picked in a conversation stays in that conversation."
        />
      </SettingsSection>

      <RubatoAgentAllocationSection
        environmentId={environmentId}
        models={catalogue}
        browserBackend={browserStatus?.effectiveBackend ?? null}
        computerUseSupported={computerUseStatus?.supported ?? null}
        headerAction={compareButton}
        topContent={
          showCompare ? (
            <div className="mb-7">
              <RubatoGroupedCard>
                <RubatoWorkerModelCompare connectedModels={catalogue} />
              </RubatoGroupedCard>
            </div>
          ) : null
        }
      />

      {/* Background workers are tuned once and left alone, so each stays folded to one line. */}
      <RubatoTitleModelsSection />

      <FoldedSettingsSection
        id="rubato-dream-models"
        title="Memory dream"
        summary={effectiveDreamModels ? effectiveDreamModels.map((entry) => nameOf(entry.model)).join(" → ") : null}
      >
        {effectiveDreamModels ? (
          <DreamModelsEditor
            models={effectiveDreamModels}
            onChange={(models) => void updateDreamModels(models)}
            title="Dream models"
            description="Rubato tries these in order and uses the first connected model that answers."
          />
        ) : (
          <div className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <span>Loading dream models…</span>
          </div>
        )}
      </FoldedSettingsSection>

      <SettingsSection
        id="rubato-other-models"
        title="Other specialized models"
      >
        <SettingsRow
          title="Companions (Segno)"
          description="Conversation model and each companion's dream models."
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/companion" })}>
              Open Companion
            </Button>
          }
        />
        <SettingsRow
          title="Voice transcription"
          description="Audio-only dictation model (e.g. gpt-transcribe)."
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/voice" })}>
              Open Voice
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
