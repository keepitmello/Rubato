import { isReasoningSelect, selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import type { ModelSelection, ProjectId, ServerConfig, ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities, formatModelSlugName } from "@t3tools/shared/model";
import {
  AGY_CHILD_MODEL_SLUGS,
  agyChildEffortLevels,
  normalizeAgentModelForRunner,
  type AgentControlState,
  type AgentRunnerFamily,
} from "@t3tools/shared/rubatoAgentTranscript";

import { ProviderIcon } from "../../components/ProviderIcon";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { buildModelOptions, type ModelOption } from "../../lib/modelOptions";
import { phoneLocale } from "./copy";

const l = (ko: string, en: string) => (phoneLocale().startsWith("ko") ? ko : en);
const effortLabel = (level: string, fallback: string) => {
  switch (level) {
    case "minimal": return l("최소", "Minimal");
    case "low": return l("낮음", "Low");
    case "medium": return l("중간", "Medium");
    case "high": return l("높음", "High");
    case "xhigh": return l("매우 높음", "Extra High");
    case "max": return l("최대", "Max");
    default: return fallback;
  }
};

// A child keeps its AGY account. The account-specific catalog entries are not selectable
// routes here: use the child runner's four models for both the composer pill and this sheet.
function agyModel(slug: string): ServerProviderModel {
  return {
    slug,
    name: formatModelSlugName(slug.slice("agy/".length)),
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [{
        type: "select", id: "reasoningEffort", role: "reasoning", label: l("추론 강도", "Reasoning"),
        options: agyChildEffortLevels(slug).map((id) => ({ id, label: effortLabel(id, id), isDefault: id === "high" })),
      }],
    }),
  };
}

export function agentModelConfig(
  config: ServerConfig | null,
  instanceId: ModelSelection["instanceId"] | undefined,
  runner: AgentRunnerFamily | undefined,
): ServerConfig | null {
  if (!config || !runner || !instanceId) return config;
  return {
    ...config,
    providers: config.providers.map((provider) => provider.instanceId !== instanceId ? provider : {
      ...provider,
      models: runner === "agy"
        ? AGY_CHILD_MODEL_SLUGS.map(agyModel)
        : provider.models.filter(({ slug }) => normalizeAgentModelForRunner(slug, runner) !== null),
    }),
  };
}

function reasoning(model: ModelOption) {
  return model.capabilities?.optionDescriptors?.find(isReasoningSelect);
}

export function AgentModelSheet(props: {
  config: ServerConfig | null;
  projectId: ProjectId;
  selection: ModelSelection;
  control: AgentControlState;
  busy: boolean;
  onClose: () => void;
  onPick: (model: string, effort?: string, allowedEfforts?: readonly string[]) => void;
}) {
  const { config, selection, control, busy, onPick } = props;
  const models = buildModelOptions(config, null, selection.instanceId, props.projectId).filter(
    (option) => option.selection.instanceId === selection.instanceId && !option.isUnavailable &&
      !option.isRetired && normalizeAgentModelForRunner(option.slug, control.runner) !== null,
  );
  const selected = control.pendingModel
    ? normalizeAgentModelForRunner(control.pendingModel, control.runner) ?? selection.model
    : selection.model;
  const effort = control.pendingEffort ?? control.effort;
  const current = models.find((option) => option.slug === selected);
  const descriptor = current && reasoning(current);
  const levels = descriptor ? selectableProviderOptionChoices(descriptor) : [];
  return (
    <Sheet title={l("모델과 추론 강도", "Model and reasoning")} onClose={props.onClose} dismissDisabled={busy}>
      <ScreenScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-5 px-4 pt-2 pb-8">
        {levels.length ? (
          <ListSection title={l("추론 강도", "Reasoning")}>
            {levels.map((level, index) => (
              <ListChoiceRow
                key={level.id}
                label={effortLabel(level.id, level.label)}
                selected={level.id === effort}
                separated={index > 0}
                disabled={busy}
                onPress={() => { if (level.id !== effort) onPick(selected, level.id); }}
              />
            ))}
          </ListSection>
        ) : null}
        <ListSection title={l("모델", "Model")}>
          {models.map((option, index) => (
            <ListChoiceRow
              key={option.key}
              leading={<ProviderIcon provider={option.providerDriver} model={option.slug} size={20} />}
              label={option.label}
              description={option.subtitle || undefined}
              selected={option.slug === selected}
              separated={index > 0}
              disabled={busy}
              onPress={() => {
                if (option.slug === selected) return;
                const desc = reasoning(option);
                const levels = desc ? selectableProviderOptionChoices(desc).map(({ id }) => id) : undefined;
                onPick(option.slug, effort, levels);
              }}
            />
          ))}
        </ListSection>
      </ScreenScrollView>
    </Sheet>
  );
}
