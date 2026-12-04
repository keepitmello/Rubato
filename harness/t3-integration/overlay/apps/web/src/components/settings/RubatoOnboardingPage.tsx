// Settings > Onboarding ("시작하기"): non-blocking 5-item setup checklist
// (1. Models, 2. Browser agent, 3. Computer use & permissions, 4. Memory search, 5. Segno).
// Users can skip everything and explore first; the Settings icon highlight clears once 5/5 are complete.
// Any incomplete or failed step can launch a pre-filled troubleshooting thread with a chosen model.
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ModelSelection } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2Icon, CircleIcon, DownloadIcon, RefreshCwIcon, WrenchIcon } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import {
  providerInstanceEntriesFor,
  resolveDefaultProviderModelSelection,
} from "../../providerInstances";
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
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { RubatoBrowserAgentSettingsSection } from "./RubatoBrowserAgentSettings";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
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

function buildTroubleshootingPrompt(
  stepKey: StepKey,
  stepTitle: string,
  status: OnboardingStatus,
  lastError?: string,
): string {
  const detail = status.steps[stepKey];
  const lines = [
    `루바토 온보딩 '${stepTitle}' 항목 설정을 도와줘.`,
    `- OS: ${status.platform}`,
    `- 현재 진단 상태: ${JSON.stringify(detail)}`,
  ];
  if (lastError) {
    lines.push(`- 방금 발생한 오류: ${lastError}`);
  }
  lines.push("원인을 확인해서 필요한 의존성 설치·설정·권한 문제를 직접 해결하고, 온보딩 상태가 완료로 바뀌는지 검증해 줘.");
  return lines.join("\n");
}

function buildBrowserSoulFixPrompt(status: OnboardingStatus, errorMessage: string): string {
  const browser = status.steps.browser;
  const lines = [
    "루바토 번들 브라우저 말투 지침 적용이 스크립트에서 실패했어. 직접 적용해 줘.",
    `- OS: ${status.platform}`,
    `- 활성 브라우저 백엔드: ${browser.backend}`,
    `- 번들 말투 지침 파일: ${browser.soul?.bundlePath ?? "harness/prompts/browser-soul.md"}`,
    `- 적용 스크립트: ${browser.soul?.scriptPath ?? "harness/scripts/apply-browser-soul.mjs"}`,
    `- 발생한 오류: ${errorMessage}`,
    "번들 말투 지침 파일을 읽고 현재 브라우저 에이전트(Aside면 ~/.aside/u/*/SOUL.md 백업 후 반영, ego면 설정 파일이나 앱 설정에 직접 적용)에 적용한 뒤 결과를 알려 줘.",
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
}: {
  readonly index: number;
  readonly title: string;
  readonly summary: string;
  readonly done: boolean;
  readonly error?: string | undefined;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-card/50 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          {done ? (
            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-500" />
          ) : (
            <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground/60" />
          )}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">{index}.</span>
              <h3 className="text-sm font-medium">{title}</h3>
              <Badge variant={done ? "secondary" : "outline"} className="text-[10px]">
                {done ? "완료" : "미설정"}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{summary}</p>
            {error ? (
              <p className="mt-1.5 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                오류: {error}
              </p>
            ) : null}
          </div>
        </div>
        {action ? <div className="flex shrink-0 flex-wrap items-center gap-1.5">{action}</div> : null}
      </div>
      {children ? <div className="mt-3 border-t border-border/50 pt-3">{children}</div> : null}
    </div>
  );
}

function SubStatusBadge({ label, ok }: { readonly label: string; readonly ok: boolean }) {
  return (
    <Badge variant={ok ? "secondary" : "outline"} className="text-[11px]">
      {ok ? "✓ " : "· "}
      {label}
    </Badge>
  );
}

/** Settings nav dot while any of the 5 onboarding items is incomplete. */
export function RubatoOnboardingDot() {
  const environmentId = useReadyEnvironmentId();
  const { status } = useRubatoOnboarding(environmentId);
  const dismissed = useRubatoOnboardingDismissed();
  if (dismissed || !status || status.allDone) return null;
  return (
    <span
      role="status"
      aria-label={`Onboarding ${status.completedCount}/${status.totalCount}`}
      className="ml-auto inline-flex items-center gap-1 text-[10px] font-medium text-primary"
    >
      <span className="size-1.5 rounded-full bg-primary" />
      <span>
        {status.completedCount}/{status.totalCount}
      </span>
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
      reportError("설정을 적용하지 못했습니다", error);
    } finally {
      setBusy(null);
    }
  };

  const openFixThread = async (stepKey: StepKey, stepTitle: string, customPrompt?: string) => {
    if (!status || !environmentId) return;
    if (!status.steps.models.done) {
      toastManager.add({
        type: "error",
        title: "먼저 1번에서 모델을 연결해 주세요",
        description: "모델에 로그인한 뒤 에이전트가 문제를 직접 해결할 수 있습니다.",
      });
      return;
    }
    const project = projects.find((item) => item.environmentId === environmentId) ?? projects[0];
    if (!project) {
      toastManager.add({
        type: "error",
        title: "먼저 프로젝트를 하나 추가해 주세요",
        description: "세션을 열 프로젝트가 아직 없습니다. 폴더를 하나 추가한 뒤 다시 눌러 주세요.",
      });
      return;
    }
    const opened = await newThread(scopeProjectRef(project.environmentId, project.id)).catch(() => null);
    if (!opened) {
      toastManager.add({ type: "error", title: "세션을 열지 못했습니다" });
      return;
    }
    const draftStore = useComposerDraftStore.getState();
    draftStore.setPrompt(
      opened.draftId,
      customPrompt ?? buildTroubleshootingPrompt(stepKey, stepTitle, status, stepErrors[stepKey]),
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
      const backupNote = res.backups.length > 0 ? ` (기존 파일 ${res.backups.length}개 백업됨)` : "";
      toastManager.add({
        type: "success",
        title: `브라우저 말투 지침을 적용했습니다${backupNote}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStepErrors((prev) => ({ ...prev, browser: message }));
      reportError("말투 지침 스크립트 적용 실패 — 에이전트 해결 세션을 엽니다", error);
      await openFixThread(
        "browser",
        "브라우저 말투 지침 적용",
        buildBrowserSoulFixPrompt(status, message),
      );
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
      "OpenAI 임베딩 키를 저장했습니다",
    );
  };

  if (loading && !status) {
    return (
      <SettingsPageContainer>
        <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
          <Spinner className="size-4" />
          <span>온보딩 상태를 확인하는 중…</span>
        </div>
      </SettingsPageContainer>
    );
  }

  if (!status) {
    return (
      <SettingsPageContainer>
        <p className="text-xs text-muted-foreground">온보딩 상태를 불러오지 못했습니다.</p>
      </SettingsPageContainer>
    );
  }

  const { models, browser, computerUse, memory, segno } = status.steps;
  const isWin = status.platform === "win32";
  const pct = Math.round((status.completedCount / Math.max(1, status.totalCount)) * 100);

  const renderFixButton = (stepKey: StepKey, stepTitle: string, show: boolean) => {
    if (!show) return null;
    return (
      <Button
        size="sm"
        variant="ghost"
        disabled={!models.done || busy !== null}
        title={!models.done ? "먼저 1번에서 모델을 연결해 주세요" : "선택한 모델로 해결 세션 열기"}
        onClick={() => void openFixThread(stepKey, stepTitle)}
      >
        <WrenchIcon className="mr-1 size-3.5" />
        에이전트로 해결
      </Button>
    );
  };

  return (
    <SettingsPageContainer>
      <div className="space-y-4">
        {/* Compact README intro + progress + helper model selector */}
        <div className="rounded-xl border border-border/70 bg-muted/30 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Rubato 시작하기</h2>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                보유한 모델 구독으로 팀을 꾸려 프로젝트의 맥락을 끝까지 이어가는 멀티모델 에이전트 앱입니다.
                필요한 항목부터 차근차근 설정하세요 — 5개를 모두 마치면 설정 아이콘 강조가 꺼집니다.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  if (dismissed) {
                    setRubatoOnboardingDismissed(false);
                    toastManager.add({ type: "success", title: "시작하기 탭을 다시 표시했습니다" });
                  } else {
                    setRubatoOnboardingDismissed(true);
                    toastManager.add({
                      type: "success",
                      title: "시작하기 탭을 숨겼습니다",
                      description: "설정 › 정보에서 언제든 다시 켤 수 있습니다.",
                    });
                    void navigate({ to: "/settings/providers", replace: true });
                  }
                }}
              >
                {dismissed ? "시작하기 다시 표시" : "시작하기 숨기기"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={loading || busy !== null}
                onClick={() => void refresh()}
              >
                <RefreshCwIcon className="mr-1.5 size-3.5" />
                다시 확인
              </Button>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <div className="h-1.5 min-w-32 flex-1 overflow-hidden rounded-full bg-border">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="text-xs font-medium text-muted-foreground">
              {status.completedCount} / {status.totalCount} 완료
            </span>
            {activeHelperSelection ? (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">해결 도우미 모델</span>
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
        </div>

        {/* 1. Models */}
        <StepCard
          index={1}
          title="모델 연결 & 기본 모델"
          summary={
            models.done
              ? `${models.connectedCount}개 프로바이더 연결됨 (${models.connectedProviders.join(", ")}) — 아래에서 기본 모델을 바로 바꿀 수 있습니다.`
              : "Claude, Codex, Gemini, xAI 등 보유한 구독을 연결하세요. 먼저 앱을 둘러보고 나중에 로그인해도 됩니다."
          }
          done={models.done}
          error={models.authError}
          action={
            <Button size="sm" variant={models.done ? "outline" : "default"} onClick={() => void navigate({ to: "/settings/providers" })}>
              {models.done ? "계정 관리" : "로그인하기"}
            </Button>
          }
        >
          {models.done && defaultSelection && activeDefaultEntry ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">기본 모델</span>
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
          title="브라우저 에이전트"
          summary={
            browser.done
              ? `${browser.backend === "ego" ? "ego (lite)" : "Aside"} 준비 완료 — 최신 웹 조사와 로그인된 사이트 작업을 전담합니다.`
              : isWin
                ? "Windows에서는 ego (lite)를 기본 브라우저로 사용합니다. 아래 버튼으로 설치한 뒤 다시 확인해 주세요."
                : "ego (lite) 또는 Aside 중 원하는 브라우저를 선택해 설치하세요."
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
                      "ego (lite) 설치 파일을 열었습니다. 설치 후 '다시 확인'을 눌러 주세요.",
                    )
                  }
                >
                  <DownloadIcon className="mr-1.5 size-3.5" />
                  {busy === "install-ego" ? "다운로드 중…" : "ego (lite) 설치"}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void onApplyBrowserSoul()}
              >
                {busy === "apply-browser-soul"
                  ? "적용 중…"
                  : browser.soul?.applied
                    ? "말투 지침 다시 적용"
                    : "말투 지침 적용"}
              </Button>
              {renderFixButton("browser", "브라우저 에이전트", !browser.done || Boolean(stepErrors.browser))}
            </>
          }
        >
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <SubStatusBadge
              label={browser.soul?.applied ? "말투 지침 적용됨" : "말투 지침 미적용 (선택)"}
              ok={Boolean(browser.soul?.applied)}
            />
          </div>
          <RubatoBrowserAgentSettingsSection />
        </StepCard>

        {/* 3. Computer use & permissions */}
        <StepCard
          index={3}
          title="컴퓨터 사용 및 권한"
          summary={
            computerUse.done
              ? "Cua Driver와 화면 제어 권한이 준비되었습니다."
              : isWin
                ? "Windows 데스크톱 앱을 제어하려면 Cua Driver를 설치하고 실행해 주세요."
                : "Cua Driver를 설치하고 macOS 화면 기록·손쉬운 사용·자동화 권한을 허용하면 네이티브 앱을 제어할 수 있습니다."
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
                  권한 설정 열기
                </Button>
              ) : null}
              {renderFixButton("computerUse", "컴퓨터 사용 및 권한", !computerUse.done || Boolean(stepErrors.computerUse))}
            </>
          }
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <SubStatusBadge label="Cua Driver 설치" ok={computerUse.installed} />
            <SubStatusBadge label="데몬 실행" ok={computerUse.running} />
            {!isWin ? <SubStatusBadge label="macOS 권한" ok={computerUse.permissionsGranted} /> : null}
          </div>
          {isWin && !computerUse.done ? (
            <p className="mt-2 text-[11px] text-muted-foreground">
              PowerShell에서 <code className="rounded bg-muted px-1 py-0.5">winget install trycua.cua-driver</code> 또는 공식 설치기를 실행한 뒤 <strong>다시 확인</strong>을 눌러 주세요.
            </p>
          ) : null}
        </StepCard>

        {/* 4. Memory search */}
        <StepCard
          index={4}
          title="기억 검색"
          summary={
            memory.done
              ? "세션이 바뀌어도 과거 결정과 맥락을 하이브리드 검색으로 찾아옵니다."
              : isWin
                ? "Windows에서는 Docker 컨테이너(Redis) · Python(uv) · JDK 17 · OpenAI 키가 필요합니다."
                : "Redis · Python(uv) · JDK 17 · OpenAI 임베딩 키가 준비되면 기억 검색이 활성화됩니다."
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
                      "기억 검색용 Redis를 시작했습니다.",
                    )
                  }
                >
                  {busy === "setup-redis" ? "설정 중…" : isWin ? "Docker Redis 띄우기" : "Redis 설정"}
                </Button>
              ) : null}
              {renderFixButton("memory", "기억 검색", !memory.done || Boolean(stepErrors.memory))}
            </>
          }
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <SubStatusBadge label={isWin ? "Docker Redis" : "Redis"} ok={memory.redis} />
            <SubStatusBadge label="Python venv" ok={memory.python} />
            <SubStatusBadge label={`JDK ${memory.expectedJava} (한국어)`} ok={memory.java} />
            <SubStatusBadge label="OpenAI 임베딩 키" ok={memory.apiKey} />
          </div>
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
                키 저장
              </Button>
            </form>
          ) : null}
          {!memory.java ? (
            <p className="mt-2 text-[11px] text-muted-foreground">
              JDK {memory.expectedJava} 설치:{" "}
              <code className="rounded bg-muted px-1 py-0.5">
                {isWin ? `winget install Microsoft.OpenJDK.${memory.expectedJava}` : `brew install openjdk@${memory.expectedJava}`}
              </code>
            </p>
          ) : null}
        </StepCard>

        {/* 5. Segno */}
        <StepCard
          index={5}
          title="세뇨 (컴패니언)"
          summary={
            segno.done
              ? "세뇨가 활성화되어 있습니다. 여러 프로젝트의 흐름을 챙기고 알림과 일정을 함께 관리합니다."
              : "프로젝트 전반을 챙기는 동반자 세뇨를 켜고 첫 인사를 나눠 보세요."
          }
          done={segno.done}
          error={stepErrors.segno}
          action={
            <>
              {segno.done ? (
                <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/companion" })}>
                  세뇨 설정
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
                      "세뇨를 켰습니다.",
                    )
                  }
                >
                  {busy === "enable-segno" ? "켜는 중…" : "세뇨 켜기"}
                </Button>
              )}
              {renderFixButton("segno", "세뇨 (컴패니언)", !segno.done || Boolean(stepErrors.segno))}
            </>
          }
        />
      </div>
    </SettingsPageContainer>
  );
}
