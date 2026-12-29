// Settings > Models: unified home for all role-based model assignments. New conversations (default
// model and thinking effort) opens the page; then agent allocation with an on-demand model
// comparison sheet, titles and the default dream models, with links to Companions
// and Voice transcription.
import { useAtomValue } from "@effect/atom-react";
import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import {
  providerInstanceEntriesFor,
  resolveDefaultProviderModelSelection,
} from "../../providerInstances";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { DefaultDreamModels, useDreamStatus } from "./RubatoDreamControls";
import { primaryServerProvidersAtom } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { ALLOCATION_DEFAULTS_HANDLED_EVENT } from "../desktop/RubatoAllocationDefaultsNotice";
import { TraitsPicker } from "../chat/TraitsPicker";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { RubatoAgentAllocationSection } from "./RubatoAgentAllocation";
import { EffortDefaultRow, useEffortSettings } from "./RubatoEffortSettings";
import { RubatoImageSettingsSection } from "./RubatoImageSettings";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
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
import { DreamLink } from "./RubatoDreamLink";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingSource,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function RubatoModelsPage() {
  const navigate = useNavigate();
  const environmentId = useReadyEnvironmentId();
  const locale = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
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

  const [showCompare, setShowCompare] = useState(false);
  const modelDisabledReason = useScopedModelDisabledReason("defaultModelSelection", scopedSettings, providerEntries);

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
              ? "Model for new conversations in this project."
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

      <RubatoTitleModelsSection />

      <DefaultDreamSettings />

      <RubatoImageSettingsSection />

      <SettingsSection
        id="rubato-other-models"
        title="Other tasks"
      >
        <SettingsRow
          title="Companions"
          description="Conversation models for each companion."
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/companion" })}>
              Open Companion
            </Button>
          }
        />
        <SettingsRow
          title="Voice transcription"
          description="Speech-to-text model for dictation."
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

export function DefaultDreamSettings() {
  const environmentId = useReadyEnvironmentId();
  const dream = useDreamStatus(environmentId);
  useEffect(() => {
    window.addEventListener(ALLOCATION_DEFAULTS_HANDLED_EVENT, dream.reloadStatus);
    return () => window.removeEventListener(ALLOCATION_DEFAULTS_HANDLED_EVENT, dream.reloadStatus);
  }, [dream.reloadStatus]);

  return (
      <SettingsSection id="rubato-dream-models" title="Memory (Dream)">
        <DefaultDreamModels data={dream} />
        <div className="px-3 py-1"><DreamLink /></div>
      </SettingsSection>
  );
}
