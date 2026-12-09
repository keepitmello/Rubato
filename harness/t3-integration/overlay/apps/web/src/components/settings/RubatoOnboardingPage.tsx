// Settings > Onboarding (Getting started): non-blocking 5-item setup checklist
// (1. Models, 2. Browser agent, 3. Computer use & permissions, 4. Memory search, 5. Segno).
// Users can skip everything and explore first; the Settings icon highlight clears once 5/5 are complete.
// Any incomplete or failed step can launch a pre-filled troubleshooting thread with a chosen model.
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ModelSelection } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, CircleDashedIcon, DownloadIcon, RefreshCwIcon, WrenchIcon } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import {
  providerInstanceEntriesFor,
  resolveDefaultProviderModelSelection,
} from "../../providerInstances";
import { uiLanguage } from "../../rubatoI18n";
import { useProjects } from "../../state/entities";
import {
  rubatoOnboarding,
  setRubatoOnboardingDismissed,
  useRubatoOnboarding,
  useRubatoOnboardingDismissed,
  type OnboardingStatus,
} from "../../state/rubatoOnboarding";
import { primaryServerProvidersAtom } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { RubatoBrowserAgentSettingsSection } from "./RubatoBrowserAgentSettings";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { RubatoGroupedCard, RubatoListRow, RubatoStatusTag } from "./RubatoSettingsPatterns";
import { SettingsGroup } from "./SettingsGroup";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsPageContainer } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type StepKey = "browser" | "computerUse" | "memory" | "segno";

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

// Step titles in both languages: the composer is never swapped by the page
// translation, so a fix prompt picks its language when it is written.
const STEP_TITLES: Readonly<Record<StepKey, { readonly en: string; readonly ko: string }>> = {
  browser: { en: "Browser agent", ko: "브라우저 에이전트" },
  computerUse: { en: "Computer use & permissions", ko: "컴퓨터 사용 및 권한" },
  memory: { en: "Memory search", ko: "기억 검색" },
  segno: { en: "Segno (companion)", ko: "세뇨 (컴패니언)" },
};

function buildTroubleshootingPrompt(
  stepKey: StepKey,
  status: OnboardingStatus,
  lastError?: string,
): string {
  const detail = JSON.stringify(status.steps[stepKey]);
  const title = STEP_TITLES[stepKey];
  if (uiLanguage() === "ko") {
    const lines = [
      `루바토 온보딩 '${title.ko}' 항목 설정을 도와줘.`,
      `- OS: ${status.platform}`,
      `- 현재 진단 상태: ${detail}`,
    ];
    if (lastError) lines.push(`- 방금 발생한 오류: ${lastError}`);
    lines.push("원인을 확인해서 필요한 의존성 설치·설정·권한 문제를 직접 해결하고, 온보딩 상태가 완료로 바뀌는지 검증해 줘.");
    return lines.join("\n");
  }
  const lines = [
    `Help me set up the '${title.en}' item of Rubato onboarding.`,
    `- OS: ${status.platform}`,
    `- Current diagnosis: ${detail}`,
  ];
  if (lastError) lines.push(`- Error just now: ${lastError}`);
  lines.push(
    "Find the cause, fix the missing dependencies, settings or permissions yourself, and check that the onboarding item turns complete.",
  );
  return lines.join("\n");
}

function buildBrowserSoulFixPrompt(status: OnboardingStatus, errorMessage: string): string {
  const browser = status.steps.browser;
  const bundlePath = browser.soul?.bundlePath ?? "harness/prompts/browser-soul.md";
  const scriptPath = browser.soul?.scriptPath ?? "harness/scripts/apply-browser-soul.mjs";
  const lines =
    uiLanguage() === "ko"
      ? [
          "루바토 번들 브라우저 말투 지침 적용이 스크립트에서 실패했어. 직접 적용해 줘.",
          `- OS: ${status.platform}`,
          `- 활성 브라우저 백엔드: ${browser.backend}`,
          `- 번들 말투 지침 파일: ${bundlePath}`,
          `- 적용 스크립트: ${scriptPath}`,
          `- 발생한 오류: ${errorMessage}`,
          "번들 말투 지침 파일을 읽고 현재 브라우저 에이전트(Aside면 ~/.aside/u/*/SOUL.md 백업 후 반영, ego면 설정 파일이나 앱 설정에 직접 적용)에 적용한 뒤 결과를 알려 줘.",
        ]
      : [
          "The script that applies Rubato's bundled browser tone guide failed. Apply it yourself.",
          `- OS: ${status.platform}`,
          `- Active browser backend: ${browser.backend}`,
          `- Bundled tone guide file: ${bundlePath}`,
          `- Apply script: ${scriptPath}`,
          `- Error: ${errorMessage}`,
          "Read the bundled tone guide and apply it to the current browser agent (for Aside, back up ~/.aside/u/*/SOUL.md and update it; for ego, apply it in its settings file or app settings), then report the result.",
        ];
  return lines.join("\n");
}

function StepCard({
  index,
  title,
  summary,
  done,
  error,
  action,
  children,
  rows,
}: {
  readonly index: number;
  readonly title: string;
  readonly summary: string;
  readonly done: boolean;
  readonly error?: string | undefined;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
  /** Settings rows that sit in the step's own card, each on the card's inset dividers. */
  readonly rows?: ReactNode;
}) {
  return (
    <SettingsGroup>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-2.5">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex min-w-0 items-baseline gap-1.5 text-[13px] font-medium text-foreground">
              <span className="text-muted-foreground tabular-nums">{index}.</span>
              <span>{title}</span>
            </h3>
            <RubatoStatusTag tone={done ? "success" : "outline"}>
              {done ? "Done" : "Not set up"}
            </RubatoStatusTag>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{summary}</p>
          {error ? (
            <p className="mt-1.5 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive-foreground">
              Error: {error}
            </p>
          ) : null}
        </div>
        {action ? <div className="flex max-w-full flex-wrap items-center gap-1.5">{action}</div> : null}
      </div>
      {children ? <div className="px-4 py-2.5">{children}</div> : null}
      {rows}
    </SettingsGroup>
  );
}

interface SubStatusItem {
  readonly label: string;
  readonly ok: boolean;
  /** A bare product name stays as written in every language. */
  readonly name?: boolean;
}

/** What a step still needs, as one calm checklist line instead of a row of tags. */
function SubStatusList({ items }: { readonly items: readonly SubStatusItem[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {items.map((item) => (
        <li
          key={item.label}
          className={cn(
            "inline-flex items-center gap-1.5",
            item.ok ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {item.ok ? (
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          ) : (
            <CircleDashedIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          <span translate={item.name ? "no" : undefined}>{item.label}</span>
          <span className="sr-only">{item.ok ? "Ready" : "Not ready"}</span>
        </li>
      ))}
    </ul>
  );
}

/** Settings nav dot while any of the 5 onboarding items is incomplete. */
export function RubatoOnboardingDot() {
  const environmentId = useReadyEnvironmentId();
  const { status } = useRubatoOnboarding(environmentId);
  const dismissed = useRubatoOnboardingDismissed();
  if (dismissed || !status || status.allDone) return null;
  // Sits inline after the nav label (settings-layout-edits.mjs places it inside the label's text span).
  return (
    <span
      role="status"
      aria-label={`Onboarding ${status.completedCount}/${status.totalCount}`}
      className="ms-1.5 text-[11px] font-medium text-muted-foreground tabular-nums"
    >
      {status.completedCount}/{status.totalCount}
    </span>
  );
}

export function RubatoOnboardingPage() {
  const navigate = useNavigate();
  const environmentId = useReadyEnvironmentId();
  const projects = useProjects();
  const newThread = useNewThreadHandler();
  const providers = useAtomValue(primaryServerProvidersAtom);

  const { status, loading, refresh } = useRubatoOnboarding(environmentId);
  const dismissed = useRubatoOnboardingDismissed();
  const [busy, setBusy] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [stepErrors, setStepErrors] = useState<Partial<Record<StepKey, string | undefined>>>({});
  const [helperSelection, setHelperSelection] = useState<ModelSelection | null>(null);
  const scopedSettings = useScopedSettings();
  const updateScopedSettings = useUpdateScopedSettings();

  const providerEntries = useMemo(
    () => providerInstanceEntriesFor(providers, scopedSettings, null),
    [providers, scopedSettings],
  );
  const defaultSelection = resolveDefaultProviderModelSelection(
    providers,
    scopedSettings.defaultModelSelection,
  );
  const activeDefaultEntry = providerEntries.find(
    (entry) => entry.instanceId === defaultSelection?.instanceId,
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
  const activeHelperSelection = helperSelection ?? defaultSelection;
  const helperModelOptionsByInstance = useMemo(
    () =>
      getCustomModelOptionsByInstance(
        scopedSettings,
        providers,
        activeHelperSelection?.instanceId,
        activeHelperSelection?.model,
      ),
    [scopedSettings, providers, activeHelperSelection?.instanceId, activeHelperSelection?.model],
  );

  const runAction = async (
    key: string,
    stepKey: StepKey,
    fn: () => Promise<unknown>,
    okMessage?: string,
  ) => {
    setBusy(key);
    setStepErrors((prev) => ({ ...prev, [stepKey]: undefined }));
    try {
      await fn();
      if (okMessage) toastManager.add({ type: "success", title: okMessage });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStepErrors((prev) => ({ ...prev, [stepKey]: message }));
      reportError("Couldn't apply the setting", error);
    } finally {
      setBusy(null);
    }
  };

  const openFixThread = async (stepKey: StepKey, customPrompt?: string) => {
    if (!status || !environmentId) return;
    if (!status.steps.models.done) {
      toastManager.add({
        type: "error",
        title: "Connect a model in step 1 first",
        description: "Once you sign in to a model, an agent can fix the problem for you.",
      });
      return;
    }
    const project = projects.find((item) => item.environmentId === environmentId) ?? projects[0];
    if (!project) {
      toastManager.add({
        type: "error",
        title: "Add a project first",
        description: "There's no project to open a session in yet. Add a folder, then press again.",
      });
      return;
    }
    const opened = await newThread(scopeProjectRef(project.environmentId, project.id)).catch(() => null);
    if (!opened) {
      toastManager.add({ type: "error", title: "Couldn't open a session" });
      return;
    }
    const draftStore = useComposerDraftStore.getState();
    draftStore.setPrompt(
      opened.draftId,
      customPrompt ?? buildTroubleshootingPrompt(stepKey, status, stepErrors[stepKey]),
    );
    if (activeHelperSelection) {
      draftStore.setModelSelection(opened.draftId, activeHelperSelection, {
        explicit: true,
        replaceOptions: true,
      });
    }
  };

  const onApplyBrowserSoul = async () => {
    if (!status) return;
    setBusy("apply-browser-soul");
    setStepErrors((prev) => ({ ...prev, browser: undefined }));
    try {
      const res = await rubatoOnboarding.applyBrowserSoul(environmentId, status.steps.browser.backend);
      toastManager.add({
        type: "success",
        title:
          res.backups.length > 0
            ? `Applied the browser tone guide (backed up ${res.backups.length} existing files)`
            : "Applied the browser tone guide",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStepErrors((prev) => ({ ...prev, browser: message }));
      reportError("The tone guide script failed. Opening a session for an agent to fix it", error);
      await openFixThread("browser", buildBrowserSoulFixPrompt(status, message));
    } finally {
      setBusy(null);
    }
  };

  const onSaveMemoryKey = (event: FormEvent) => {
    event.preventDefault();
    if (!apiKeyDraft.trim()) return;
    void runAction(
      "memory-key",
      "memory",
      async () => {
        await rubatoOnboarding.saveMemoryKey(environmentId, apiKeyDraft.trim());
        setApiKeyDraft("");
      },
      "Saved the OpenAI embedding key",
    );
  };

  if (loading && !status) {
    return (
      <SettingsPageContainer>
        <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
          <Spinner className="size-4" />
          <span>Checking onboarding status…</span>
        </div>
      </SettingsPageContainer>
    );
  }

  if (!status) {
    return (
      <SettingsPageContainer>
        <p className="text-xs text-muted-foreground">Couldn't load onboarding status.</p>
      </SettingsPageContainer>
    );
  }

  const { models, browser, computerUse, memory, segno } = status.steps;
  const isWin = status.platform === "win32";
  const pct = Math.round((status.completedCount / Math.max(1, status.totalCount)) * 100);

  const renderFixButton = (stepKey: StepKey, show: boolean) => {
    if (!show) return null;
    return (
      <Button
        size="sm"
        variant="ghost"
        disabled={!models.done || busy !== null}
        title={!models.done ? "Connect a model in step 1 first" : "Open a fix session with the chosen model"}
        onClick={() => void openFixThread(stepKey)}
      >
        <WrenchIcon className="mr-1 size-3.5" />
        Fix with agent
      </Button>
    );
  };

  return (
    <SettingsPageContainer>
      {/* Compact README intro + progress + helper model selector */}
      <SettingsGroup>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-[13px] font-semibold text-foreground">Get started with Rubato</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              A multi-model agent app that builds a team from the model subscriptions you already
              have and carries your project's context all the way through. Set up what you need,
              one step at a time. Finishing all 5 turns off the Settings icon highlight.
            </p>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                if (dismissed) {
                  setRubatoOnboardingDismissed(false);
                  toastManager.add({ type: "success", title: "Showed the Getting started tab again" });
                } else {
                  setRubatoOnboardingDismissed(true);
                  toastManager.add({
                    type: "success",
                    title: "Hid the Getting started tab",
                    description: "You can turn it back on anytime in Settings › About.",
                  });
                  void navigate({ to: "/settings/providers", replace: true });
                }
              }}
            >
              {dismissed ? "Show Getting started again" : "Hide Getting started"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={loading || busy !== null}
              onClick={() => void refresh()}
            >
              <RefreshCwIcon className="mr-1.5 size-3.5" />
              Check again
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
          <div
            role="progressbar"
            aria-label="Setup progress"
            aria-valuemin={0}
            aria-valuemax={status.totalCount}
            aria-valuenow={status.completedCount}
            className="h-1.5 min-w-32 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {status.completedCount}/{status.totalCount} done
          </span>
          {activeHelperSelection ? (
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Fix helper model</span>
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={activeHelperSelection.instanceId}
                model={activeHelperSelection.model}
                lockedProvider={null}
                instanceEntries={providerEntries}
                modelOptionsByInstance={helperModelOptionsByInstance}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onOpenProviderSetup={() => void navigate({ to: "/settings/providers" })}
                onInstanceModelChange={(instanceId, model) =>
                  setHelperSelection(createModelSelection(instanceId, model))
                }
              />
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      <div className="space-y-2.5">
        {/* 1. Models */}
        <StepCard
          index={1}
          title="Models & default model"
          summary={
            models.done
              ? `Providers connected: ${models.connectedCount} (${models.connectedProviders.join(", ")}). You can change the default model right below.`
              : "Connect the subscriptions you have, such as Claude, Codex, Gemini or xAI. You can look around the app first and sign in later."
          }
          done={models.done}
          error={models.authError}
          action={
            <Button size="sm" variant={models.done ? "outline" : "default"} onClick={() => void navigate({ to: "/settings/providers" })}>
              {models.done ? "Manage accounts" : "Sign in"}
            </Button>
          }
        >
          {models.done && defaultSelection && activeDefaultEntry ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Default model</span>
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={defaultSelection.instanceId}
                model={defaultSelection.model}
                lockedProvider={null}
                instanceEntries={providerEntries}
                modelOptionsByInstance={defaultModelOptionsByInstance}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onOpenProviderSetup={() => void navigate({ to: "/settings/providers" })}
                onInstanceModelChange={(instanceId, model) =>
                  updateScopedSettings({
                    defaultModelSelection: createModelSelection(instanceId, model),
                  })
                }
              />
              <TraitsPicker
                provider={activeDefaultEntry.driverKind}
                models={activeDefaultEntry.models}
                model={defaultSelection.model}
                modelOptions={defaultSelection.options ?? []}
                allowPromptInjectedEffort={false}
                includePlanAgent={selectsPlanAgent(defaultSelection.options)}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  updateScopedSettings({
                    defaultModelSelection: createModelSelection(
                      defaultSelection.instanceId,
                      defaultSelection.model,
                      options,
                    ),
                  })
                }
              />
            </div>
          ) : null}
        </StepCard>

        {/* 2. Browser agent */}
        <StepCard
          index={2}
          rows={<RubatoBrowserAgentSettingsSection embedded />}
          title={STEP_TITLES.browser.en}
          summary={
            browser.done
              ? `${browser.backend === "ego" ? "ego (lite)" : "Aside"} is ready. It handles fresh web research and work on sites you're signed in to.`
              : "Choose and install the browser you want: ego (lite) or Aside."
          }
          done={browser.done}
          error={stepErrors.browser}
          action={
            <>
              {!browser.installed.ego ? (
                <Button
                  size="sm"
                  variant="default"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction(
                      "install-ego",
                      "browser",
                      () => rubatoOnboarding.installEgo(environmentId),
                      "Opened the ego (lite) installer. Press Check again after installing.",
                    )
                  }
                >
                  <DownloadIcon className="mr-1.5 size-3.5" />
                  {busy === "install-ego" ? "Downloading…" : "Install ego (lite)"}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void onApplyBrowserSoul()}
              >
                {busy === "apply-browser-soul"
                  ? "Applying…"
                  : browser.soul?.applied
                    ? "Reapply tone guide"
                    : "Apply tone guide"}
              </Button>
              {renderFixButton("browser", !browser.done || Boolean(stepErrors.browser))}
            </>
          }
        >
          <SubStatusList
            items={[
              {
                label: browser.soul?.applied ? "Tone guide applied" : "Tone guide not applied (optional)",
                ok: Boolean(browser.soul?.applied),
              },
            ]}
          />
        </StepCard>

        {/* 3. Computer use & permissions */}
        <StepCard
          index={3}
          title={STEP_TITLES.computerUse.en}
          summary={
            computerUse.done
              ? "Cua Driver and screen control permissions are ready."
              : isWin
                ? "Install and run Cua Driver to control Windows desktop apps."
                : "Install Cua Driver and allow macOS Screen Recording, Accessibility and Automation to control native apps."
          }
          done={computerUse.done}
          error={stepErrors.computerUse}
          action={
            <>
              {!isWin ? (
                <Button
                  size="sm"
                  variant={computerUse.done ? "outline" : "default"}
                  onClick={() => void navigate({ to: "/settings/permissions" })}
                >
                  Open permission settings
                </Button>
              ) : null}
              {renderFixButton("computerUse", !computerUse.done || Boolean(stepErrors.computerUse))}
            </>
          }
        >
          <SubStatusList
            items={[
              { label: "Cua Driver installed", ok: computerUse.installed },
              { label: "Daemon running", ok: computerUse.running },
              ...(!isWin ? [{ label: "macOS permissions", ok: computerUse.permissionsGranted }] : []),
            ]}
          />
          {isWin && !computerUse.done ? (
            <p className="mt-2 text-[11px] text-muted-foreground">
              In PowerShell, run{" "}
              <code className="rounded bg-muted px-1 py-0.5">winget install trycua.cua-driver</code> or
              the official installer, then press <strong>Check again</strong>.
            </p>
          ) : null}
        </StepCard>

        {/* 4. Memory search */}
        <StepCard
          index={4}
          title={STEP_TITLES.memory.en}
          summary={
            memory.done
              ? "Finds past decisions and context with hybrid search, even across sessions."
              : isWin
                ? "On Windows this needs a Docker container (Redis), Python (uv), JDK 17 and an OpenAI key."
                : "Memory search turns on once Redis, Python (uv), JDK 17 and an OpenAI embedding key are ready."
          }
          done={memory.done}
          error={stepErrors.memory}
          action={
            <>
              {!memory.redis ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction(
                      "setup-redis",
                      "memory",
                      () => rubatoOnboarding.setupMsearchRedis(environmentId),
                      "Started Redis for memory search.",
                    )
                  }
                >
                  {busy === "setup-redis" ? "Setting up…" : isWin ? "Start Docker Redis" : "Set up Redis"}
                </Button>
              ) : null}
              {renderFixButton("memory", !memory.done || Boolean(stepErrors.memory))}
            </>
          }
        >
          <SubStatusList
            items={[
              { label: isWin ? "Docker Redis" : "Redis", ok: memory.redis, name: true },
              { label: "Python venv", ok: memory.python, name: true },
              { label: `JDK ${memory.expectedJava} (Korean)`, ok: memory.java },
              { label: "OpenAI embedding key", ok: memory.apiKey },
            ]}
          />
          {!memory.apiKey ? (
            <form className="mt-3 flex items-center gap-2" onSubmit={onSaveMemoryKey}>
              <Input
                type="password"
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder="sk-... (OpenAI API Key)"
                className="h-8 max-w-xs text-xs"
                disabled={busy !== null}
              />
              <Button type="submit" size="sm" variant="outline" disabled={busy !== null || !apiKeyDraft.trim()}>
                Save key
              </Button>
            </form>
          ) : null}
          {!memory.java ? (
            <p className="mt-2 text-[11px] text-muted-foreground">
              Install JDK {memory.expectedJava}:{" "}
              <code className="rounded bg-muted px-1 py-0.5">
                {isWin ? `winget install Microsoft.OpenJDK.${memory.expectedJava}` : `brew install openjdk@${memory.expectedJava}`}
              </code>
            </p>
          ) : null}
        </StepCard>

        {/* 5. Segno */}
        <StepCard
          index={5}
          title={STEP_TITLES.segno.en}
          summary={
            segno.done
              ? "Segno is on. It keeps track of work across your projects and helps with notifications and schedules."
              : "Turn on Segno, the companion that looks after your projects as a whole, and say hello."
          }
          done={segno.done}
          error={stepErrors.segno}
          action={
            <>
              {segno.done ? (
                <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/companion" })}>
                  Segno settings
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="default"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction(
                      "enable-segno",
                      "segno",
                      () => rubatoOnboarding.enableSegno(environmentId),
                      "Turned Segno on.",
                    )
                  }
                >
                  {busy === "enable-segno" ? "Turning on…" : "Turn Segno on"}
                </Button>
              )}
              {renderFixButton("segno", !segno.done || Boolean(stepErrors.segno))}
            </>
          }
        />
      </div>

      <RubatoGroupedCard className="mt-6">
        <RubatoListRow
          title="Use Rubato on your Android phone"
          subtitle="Install Rubato.apk, set up Tailscale in one click, and scan to pair."
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/connections" })}
            >
              Connect phone
            </Button>
          }
        />
      </RubatoGroupedCard>
    </SettingsPageContainer>
  );
}
