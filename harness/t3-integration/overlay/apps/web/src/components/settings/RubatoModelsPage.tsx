// Settings > Models: unified home for all role-based model assignments and default thinking effort
// (Thinking effort, Browser agent worker, Rubato Guide, Titles & summaries, Memory Dream, plus
// quick links to Companions, Default thread model, and Voice transcription).
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  rubatoBrowserAgentSettings,
  type BrowserAgentSettingsStatus,
  type BrowserAgentThinking,
} from "../../state/rubatoBrowserAgentSettings";
import { rubatoGuideSettings, type RubatoGuideModelStatus } from "../../state/rubatoGuideSettings";
import { rubatoMemory, type DreamModel } from "../../state/rubatoMemory";
import { primaryServerProvidersAtom } from "../../state/server";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { EffortDefaultSection, useEffortSettings } from "./RubatoEffortSettings";
import { DreamModelsEditor, useReadyEnvironmentId } from "./RubatoMemorySettings";
import { RubatoTitleModelsSection } from "./RubatoTitleModels";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const AUTO_MODEL = "__auto__";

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

function ModelIcon({ slug }: { readonly slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null;
}

export function RubatoModelsPage() {
  const navigate = useNavigate();
  const environmentId = useReadyEnvironmentId();
  const effort = useEffortSettings(environmentId);
  const scopedSettings = useScopedSettings();
  const updateScopedSettings = useUpdateScopedSettings();
  const defaultModelSlug = scopedSettings.defaultModelSelection?.model ?? "";
  const providers = useAtomValue(primaryServerProvidersAtom);
  const catalogue = useMemo(
    () => providers.find((provider) => provider.driver === "rubato-pi")?.models ?? [],
    [providers],
  );

  const [browserStatus, setBrowserStatus] = useState<BrowserAgentSettingsStatus | null>(null);
  const [guideStatus, setGuideStatus] = useState<RubatoGuideModelStatus | null>(null);
  const [dreamModels, setDreamModels] = useState<readonly DreamModel[] | null>(null);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    if (environmentId === null) return;
    const [b, g, m] = await Promise.all([
      rubatoBrowserAgentSettings.status(environmentId).catch(() => null),
      rubatoGuideSettings.status(environmentId).catch(() => null),
      rubatoMemory.status(environmentId).catch(() => null),
    ]);
    if (b) setBrowserStatus(b);
    if (g) setGuideStatus(g);
    if (m?.models) setDreamModels(m.models);
  }, [environmentId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const modelOptions = useMemo(() => {
    const items = catalogue.map((model) => ({ slug: model.slug, name: model.name }));
    for (const extra of [defaultModelSlug, browserStatus?.egoModel, guideStatus?.model]) {
      if (extra && !items.some((item) => item.slug === extra)) {
        items.unshift({ slug: extra, name: extra });
      }
    }
    return items;
  }, [catalogue, defaultModelSlug, browserStatus?.egoModel, guideStatus?.model]);

  const nameOf = (slug: string) => modelOptions.find((item) => item.slug === slug)?.name ?? slug;

  const updateBrowser = async (patch: { egoModel?: string | null; egoThinking?: BrowserAgentThinking }) => {
    setSaving(true);
    try {
      setBrowserStatus(await rubatoBrowserAgentSettings.update(environmentId, patch));
    } catch (error) {
      reportError("Failed to save browser worker model", error);
    } finally {
      setSaving(false);
    }
  };

  const updateGuideModel = async (next: string | null) => {
    setSaving(true);
    try {
      setGuideStatus(await rubatoGuideSettings.update(environmentId, next));
    } catch (error) {
      reportError("Failed to save Rubato Guide model", error);
    } finally {
      setSaving(false);
    }
  };

  const updateDreamModels = async (models: readonly DreamModel[]) => {
    setDreamModels(models);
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

  const defaultModelConnected = Boolean(defaultModelSlug && catalogue.some((m) => m.slug === defaultModelSlug));
  const selectedDefaultModel = defaultModelConnected ? defaultModelSlug : (catalogue[0]?.slug ?? defaultModelSlug);

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="rubato-default-model"
        title="Default model"
        description="Model used when starting a new thread. Automatically follows your connected providers."
      >
        <SettingsRow
          title="Default thread model"
          description={
            !defaultModelConnected && defaultModelSlug && catalogue.length > 0
              ? `Current setting (${defaultModelSlug}) is not in your connected providers. Pick a connected model.`
              : "Choose your primary model from connected providers."
          }
          control={
            catalogue.length > 0 ? (
              <Select
                value={selectedDefaultModel}
                onValueChange={(next) => {
                  if (typeof next === "string" && next) {
                    updateScopedSettings({
                      defaultModelSelection: { instanceId: "rubato", model: next },
                    });
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-60">
                  <SelectValue>
                    <span className="flex items-center gap-2 truncate">
                      <ModelIcon slug={selectedDefaultModel} />
                      <span className="truncate">{nameOf(selectedDefaultModel)}</span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {catalogue.map((item) => (
                    <SelectItem key={item.slug} value={item.slug}>
                      <span className="flex items-center gap-2">
                        <ModelIcon slug={item.slug} />
                        <span>{item.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/providers" })}>
                Connect provider
              </Button>
            )
          }
        />
      </SettingsSection>

      <EffortDefaultSection effort={effort} />

      <SettingsSection
        id="rubato-worker-models"
        title="Helper workers"
        description="Lightweight background models for ego (lite) browser tasks and Rubato Guide queries."
      >
        {browserStatus ? (
          <>
            <SettingsRow
              title="Browser agent worker (ego lite)"
              description="Model used when browser_agent runs on ego (lite). Auto picks a fast model from your connected providers."
              control={
                <Select
                  value={browserStatus.egoModel ?? AUTO_MODEL}
                  disabled={saving}
                  onValueChange={(next) => {
                    if (typeof next === "string" && next) {
                      void updateBrowser({ egoModel: next === AUTO_MODEL ? null : next });
                    }
                  }}
                >
                  <SelectTrigger size="sm" className="w-60">
                    <SelectValue>
                      {browserStatus.egoModel ? (
                        <span className="flex items-center gap-2 truncate">
                          <ModelIcon slug={browserStatus.egoModel} />
                          <span className="truncate">{nameOf(browserStatus.egoModel)}</span>
                        </span>
                      ) : (
                        <span className="truncate">Auto (connected fast model)</span>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={AUTO_MODEL}>Auto (connected fast model)</SelectItem>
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
              title="Browser worker reasoning effort"
              description="Lower effort keeps browser runs fast and concise."
              control={
                <div className="flex flex-wrap items-center gap-1.5">
                  {THINKING_LEVELS.map((level) => (
                    <Button
                      key={level.id}
                      type="button"
                      size="sm"
                      variant={browserStatus.egoThinking === level.id ? "default" : "outline"}
                      disabled={saving}
                      onClick={() => void updateBrowser({ egoThinking: level.id })}
                    >
                      {level.label}
                    </Button>
                  ))}
                </div>
              }
            />
          </>
        ) : (
          <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <span>Loading browser worker model…</span>
          </div>
        )}

        {guideStatus ? (
          <SettingsRow
            title="Rubato Guide"
            description={`Model that answers rubato_guide help queries (Auto currently resolves to ${nameOf(guideStatus.defaultModel)}).`}
            control={
              <Select
                value={guideStatus.model ?? AUTO_MODEL}
                disabled={saving}
                onValueChange={(next) => {
                  if (typeof next !== "string") return;
                  void updateGuideModel(next === AUTO_MODEL ? null : next);
                }}
              >
                <SelectTrigger size="sm" className="w-60">
                  <SelectValue>
                    <span className="flex items-center gap-2 truncate">
                      {guideStatus.model ? <ModelIcon slug={guideStatus.model} /> : null}
                      <span className="truncate">
                        {guideStatus.model ? nameOf(guideStatus.model) : `Auto (${nameOf(guideStatus.defaultModel)})`}
                      </span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={AUTO_MODEL}>
                    <span>Auto ({nameOf(guideStatus.defaultModel)})</span>
                  </SelectItem>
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
        ) : null}
      </SettingsSection>

      <RubatoTitleModelsSection />

      <SettingsSection
        id="rubato-dream-models"
        title="Memory dream"
        description="Ordered fallback ladder for nightly memory consolidation and memory summaries."
      >
        {dreamModels ? (
          <DreamModelsEditor
            models={dreamModels}
            onChange={(models) => void updateDreamModels(models)}
            title="Dream models"
            description="Rubato tries these in order and uses the first connected model that answers."
          />
        ) : (
          <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <span>Loading dream models…</span>
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="rubato-other-models"
        title="Other specialized models"
        description="Per-companion models, default thread routing, and audio transcription models."
      >
        <SettingsRow
          title="Companions (Segno)"
          description="Conversation model and per-companion dream ladder."
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/companion" })}>
              Open Companion
            </Button>
          }
        />
        <SettingsRow
          title="Default thread & fallback models"
          description="Default model for new conversations and per-project overrides."
          control={
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/threads" })}>
              Open Threads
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
