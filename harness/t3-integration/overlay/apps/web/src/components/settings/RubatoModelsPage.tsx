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
  type BrowserAgentTier,
} from "../../state/rubatoBrowserAgentSettings";
import {
  rubatoComputerUseSettings,
  type ComputerUseSettingsStatus,
  type ComputerUseThinking,
  type ComputerUseTier,
} from "../../state/rubatoComputerUseSettings";
import { rubatoGuideSettings, type RubatoGuideModelStatus } from "../../state/rubatoGuideSettings";
import { rubatoMemory, type DreamModel } from "../../state/rubatoMemory";
import { primaryServerProvidersAtom } from "../../state/server";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { EffortDefaultSection, useEffortSettings } from "./RubatoEffortSettings";
import { DEFAULT_CHOICES, EFFORT_LABEL, offeredLevels } from "./RubatoEffortSettings.logic";
import { DreamModelsEditor, useReadyEnvironmentId } from "./RubatoMemorySettings";
import { RubatoTitleModelsSection } from "./RubatoTitleModels";
import { RubatoWorkerModelCompare } from "./RubatoWorkerModelCompare";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const AUTO_MODEL = "__auto__";

const AUTO_EFFORT_OPTIONS: ReadonlyArray<{ readonly id: string; readonly label: string }> =
  DEFAULT_CHOICES.map((id) => ({ id, label: EFFORT_LABEL[id] }));

const BROWSER_TIERS: ReadonlyArray<{
  readonly id: BrowserAgentTier;
  readonly label: string;
  readonly description: string;
}> = [
  { id: "fast", label: "Fast", description: "Quick single-page lookups and simple form fills." },
  { id: "standard", label: "Standard", description: "Default for routine browsing and multi-step web tasks." },
  { id: "deep", label: "Deep", description: "Multi-site synthesis, hard reasoning, and complex workflows." },
  { id: "visual", label: "Visual", description: "Screenshots, CAPTCHA, and visual page layout inspection." },
];

const COMPUTER_USE_TIERS: ReadonlyArray<{
  readonly id: ComputerUseTier;
  readonly label: string;
  readonly description: string;
}> = [
  { id: "fast", label: "Fast", description: "Quick window reads, simple clicks, and single toggles." },
  { id: "standard", label: "Standard", description: "Default for routine multi-step native macOS app control." },
  { id: "deep", label: "Deep", description: "Complex cross-window workflows and recovery across steps." },
  { id: "visual", label: "Visual", description: "Screenshot inspection and non-accessible desktop UI." },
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
  const [computerUseStatus, setComputerUseStatus] = useState<ComputerUseSettingsStatus | null>(null);
  const [guideStatus, setGuideStatus] = useState<RubatoGuideModelStatus | null>(null);
  const [dreamModels, setDreamModels] = useState<readonly DreamModel[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [showCompare, setShowCompare] = useState(false);

  const loadAll = useCallback(async () => {
    if (environmentId === null) return;
    const [b, c, g, m] = await Promise.all([
      rubatoBrowserAgentSettings.status(environmentId).catch(() => null),
      rubatoComputerUseSettings.status(environmentId).catch(() => null),
      rubatoGuideSettings.status(environmentId).catch(() => null),
      rubatoMemory.status(environmentId).catch(() => null),
    ]);
    if (b) setBrowserStatus(b);
    if (c) setComputerUseStatus(c);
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

  const effortOptionsFor = (slug: string | null) => {
    if (!slug) return AUTO_EFFORT_OPTIONS;
    const model = catalogue.find((item) => item.slug === slug);
    if (!model) return AUTO_EFFORT_OPTIONS;
    return offeredLevels(model.capabilities);
  };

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
        id="rubato-browser-task-models"
        title="Browser agent models (ego lite)"
        description="Per-task models and reasoning effort when browser_agent runs on ego (lite). Auto picks defaults when left untouched."
        headerAction={
          <Button size="xs" variant="outline" onClick={() => setShowCompare((open) => !open)}>
            {showCompare ? "비교표 닫기" : "모델 비교표"}
          </Button>
        }
      >
        {showCompare ? <RubatoWorkerModelCompare connectedModels={catalogue} /> : null}
        {browserStatus ? (
          <>
            {BROWSER_TIERS.map((tier) => {
              const selected = browserStatus.egoModels?.[tier.id] ?? (tier.id === "standard" ? browserStatus.egoModel : null);
              const autoSlug = browserStatus.resolvedAutoModels?.[tier.id] ?? null;
              const autoEffort = browserStatus.resolvedAutoThinking?.[tier.id] ?? null;
              const effectiveSlug = selected ?? autoSlug;
              const effortOptions = effortOptionsFor(effectiveSlug);
              const rawEffort = browserStatus.egoThinkingByTier?.[tier.id] ?? null;
              const selectedEffort = rawEffort && effortOptions.some((o) => o.id === rawEffort) ? rawEffort : null;
              const autoEffortLabel = autoEffort ? (EFFORT_LABEL[autoEffort] ?? autoEffort) : null;
              const effortLabel = selectedEffort
                ? (effortOptions.find((o) => o.id === selectedEffort)?.label ?? EFFORT_LABEL[selectedEffort] ?? selectedEffort)
                : (autoEffortLabel ? `Auto · ${autoEffortLabel}` : "Auto");
              return (
                <SettingsRow
                  key={tier.id}
                  title={tier.label}
                  description={tier.description}
                  control={
                    <div className="flex items-center gap-2">
                      <Select
                        value={selected ?? AUTO_MODEL}
                        disabled={saving}
                        onValueChange={(next) => {
                          if (typeof next === "string" && next) {
                            const nextModel = next === AUTO_MODEL ? null : next;
                            const nextOptions = effortOptionsFor(nextModel);
                            const keepEffort = rawEffort && nextOptions.some((o) => o.id === rawEffort);
                            void updateBrowser({
                              egoModels: { [tier.id]: nextModel },
                              ...(!keepEffort && rawEffort ? { egoThinkingByTier: { [tier.id]: null } } : {}),
                            });
                          }
                        }}
                      >
                        <SelectTrigger size="sm" className="w-60">
                          <SelectValue>
                            {selected ? (
                              <span className="flex items-center gap-2 truncate">
                                <ModelIcon slug={selected} />
                                <span className="truncate">{nameOf(selected)}</span>
                              </span>
                            ) : (
                              <span className="flex items-center gap-2 truncate">
                                {autoSlug ? <ModelIcon slug={autoSlug} /> : null}
                                <span className="truncate">
                                  {autoSlug ? `Auto · ${nameOf(autoSlug)}` : "Auto"}
                                </span>
                              </span>
                            )}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value={AUTO_MODEL}>
                            {autoSlug ? `Auto (${nameOf(autoSlug)})` : "Auto"}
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
                      {effortOptions.length > 0 ? (
                        <Select
                          value={selectedEffort ?? AUTO_MODEL}
                          disabled={saving}
                          onValueChange={(next) => {
                            if (typeof next === "string" && next) {
                              void updateBrowser({
                                egoThinkingByTier: {
                                  [tier.id]: next === AUTO_MODEL ? null : (next as BrowserAgentThinking),
                                },
                              });
                            }
                          }}
                        >
                          <SelectTrigger size="sm" className="w-32" aria-label={`${tier.label} reasoning effort`}>
                            <SelectValue>
                              <span className="truncate">{effortLabel}</span>
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value={AUTO_MODEL}>Auto</SelectItem>
                            {effortOptions.map((level) => (
                              <SelectItem key={level.id} value={level.id}>
                                {level.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      ) : null}
                    </div>
                  }
                />
              );
            })}
          </>
        ) : (
          <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <span>Loading browser worker models…</span>
          </div>
        )}
      </SettingsSection>

      {computerUseStatus?.supported ? (
        <SettingsSection
          id="rubato-computer-use-models"
          title="Computer use models (macOS)"
          description="Per-task models and reasoning effort for the isolated Cua Driver desktop worker. Auto picks defaults when left untouched."
          headerAction={
            <Button size="xs" variant="outline" onClick={() => setShowCompare((open) => !open)}>
              {showCompare ? "비교표 닫기" : "모델 비교표"}
            </Button>
          }
        >
          {COMPUTER_USE_TIERS.map((tier) => {
            const selected = computerUseStatus.models?.[tier.id] ?? null;
            const autoSlug = computerUseStatus.resolvedAutoModels?.[tier.id] ?? null;
            const autoEffort = computerUseStatus.resolvedAutoThinking?.[tier.id] ?? null;
            const effectiveSlug = selected ?? autoSlug;
            const effortOptions = effortOptionsFor(effectiveSlug);
            const rawEffort = computerUseStatus.thinkingByTier?.[tier.id] ?? null;
            const selectedEffort = rawEffort && effortOptions.some((o) => o.id === rawEffort) ? rawEffort : null;
            const autoEffortLabel = autoEffort ? (EFFORT_LABEL[autoEffort] ?? autoEffort) : null;
            const effortLabel = selectedEffort
              ? (effortOptions.find((o) => o.id === selectedEffort)?.label ?? EFFORT_LABEL[selectedEffort] ?? selectedEffort)
              : (autoEffortLabel ? `Auto · ${autoEffortLabel}` : "Auto");
            return (
              <SettingsRow
                key={tier.id}
                title={tier.label}
                description={tier.description}
                control={
                  <div className="flex items-center gap-2">
                    <Select
                      value={selected ?? AUTO_MODEL}
                      disabled={saving}
                      onValueChange={(next) => {
                        if (typeof next === "string" && next) {
                          const nextModel = next === AUTO_MODEL ? null : next;
                          const nextOptions = effortOptionsFor(nextModel);
                          const keepEffort = rawEffort && nextOptions.some((o) => o.id === rawEffort);
                          void updateComputerUse({
                            models: { [tier.id]: nextModel },
                            ...(!keepEffort && rawEffort ? { thinkingByTier: { [tier.id]: null } } : {}),
                          });
                        }
                      }}
                    >
                      <SelectTrigger size="sm" className="w-60">
                        <SelectValue>
                          {selected ? (
                            <span className="flex items-center gap-2 truncate">
                              <ModelIcon slug={selected} />
                              <span className="truncate">{nameOf(selected)}</span>
                            </span>
                          ) : (
                            <span className="truncate">Auto</span>
                          )}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value={AUTO_MODEL}>Auto</SelectItem>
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
                    {effortOptions.length > 0 ? (
                      <Select
                        value={selectedEffort ?? AUTO_MODEL}
                        disabled={saving}
                        onValueChange={(next) => {
                          if (typeof next === "string" && next) {
                            void updateComputerUse({
                              thinkingByTier: {
                                [tier.id]: next === AUTO_MODEL ? null : (next as ComputerUseThinking),
                              },
                            });
                          }
                        }}
                      >
                        <SelectTrigger size="sm" className="w-32" aria-label={`${tier.label} computer use effort`}>
                          <SelectValue>
                            <span className="truncate">{effortLabel}</span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value={AUTO_MODEL}>Auto</SelectItem>
                          {effortOptions.map((level) => (
                            <SelectItem key={level.id} value={level.id}>
                              {level.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    ) : null}
                  </div>
                }
              />
            );
          })}
        </SettingsSection>
      ) : null}

      <SettingsSection
        id="rubato-worker-models"
        title="Helper workers"
        description="Lightweight background models for Rubato Guide queries."
      >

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
