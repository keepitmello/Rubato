// Settings > Onboarding ("시작하기"): non-blocking 5-item setup checklist
// (1. Models, 2. Browser agent, 3. Computer use & permissions, 4. Memory search, 5. Segno).
// Users can skip everything and explore first; the Settings icon highlight clears once 5/5 are complete.
// Any incomplete or failed step can launch a pre-filled troubleshooting thread with a chosen model.
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2Icon, CircleIcon, DownloadIcon, RefreshCwIcon, WrenchIcon } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useProjects } from "../../state/entities";
import { rubatoOnboarding, useRubatoOnboarding, type OnboardingStatus } from "../../state/rubatoOnboarding";
import { primaryServerProvidersAtom } from "../../state/server";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { RubatoBrowserAgentSettingsSection } from "./RubatoBrowserAgentSettings";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { SettingsPageContainer } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type StepKey = "browser" | "computerUse" | "memory" | "segno";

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
  readonly error?: string;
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
  if (!status || status.allDone) return null;
  return (
    <span
      role="status"
      aria-label={`Onboarding ${status.completedCount}/${status.totalCount}`}
      className="ml-auto inline-flex items-center gap-1 text-[10px] font-medium text-primary"
    >
      <span className="size-1.5 rounded-full bg-primary animate-pulse" />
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
  const rubatoProvider = useMemo(
    () => providers.find((provider) => provider.driver === "rubato-pi") ?? null,
    [providers],
  );
  const helperModels = useMemo(() => rubatoProvider?.models ?? [], [rubatoProvider]);

  const { status, loading, refresh } = useRubatoOnboarding(environmentId);
  const [busy, setBusy] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [stepErrors, setStepErrors] = useState<Partial<Record<StepKey, string>>>({});
  const [helperModel, setHelperModel] = useState<string>("");
  const scopedSettings = useScopedSettings();
  const updateScopedSettings = useUpdateScopedSettings();

  const activeHelperModel = helperModel || helperModels[0]?.slug || "";
  const currentDefaultSlug = scopedSettings.defaultModelSelection?.model ?? "";
  const defaultMatchesConnected = Boolean(
    currentDefaultSlug && helperModels.some((item) => item.slug === currentDefaultSlug),
  );
  const activeDefaultModel = defaultMatchesConnected ? currentDefaultSlug : (helperModels[0]?.slug ?? "");
  const activeDefaultModelName =
    helperModels.find((item) => item.slug === activeDefaultModel)?.name ?? activeDefaultModel;

  // Auto-align default thread model to a connected provider when the current seed is unconnected.
  useEffect(() => {
    if (!status?.steps.models.done || defaultMatchesConnected || !helperModels[0]?.slug) return;
    updateScopedSettings({
      defaultModelSelection: { instanceId: "rubato", model: helperModels[0].slug },
    });
  }, [status?.steps.models.done, defaultMatchesConnected, helperModels, updateScopedSettings]);
  const activeHelperModelName =
    helperModels.find((m) => m.slug === activeHelperModel)?.name ?? activeHelperModel;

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
      reportError("설정을 적용하지 못했어", error);
    } finally {
      setBusy(null);
    }
  };

  const openFixThread = async (stepKey: StepKey, stepTitle: string) => {
    if (!status || !environmentId) return;
    if (!status.steps.models.done) {
      toastManager.add({
        type: "error",
        title: "먼저 1번에서 모델을 연결해 줘",
        description: "모델 로그인 후 에이전트가 문제를 직접 해결해 줄 수 있어.",
      });
      return;
    }
    const project = projects.find((item) => item.environmentId === environmentId) ?? projects[0];
    if (!project) {
      toastManager.add({
        type: "error",
        title: "먼저 프로젝트를 하나 추가해 줘",
        description: "세션을 열 프로젝트가 아직 없어. 아무 폴더나 추가한 뒤 다시 눌러 줘.",
      });
      return;
    }
    const opened = await newThread(scopeProjectRef(project.environmentId, project.id)).catch(() => null);
    if (!opened) {
      toastManager.add({ type: "error", title: "세션을 열지 못했어" });
      return;
    }
    const draftStore = useComposerDraftStore.getState();
    draftStore.setPrompt(
      opened.draftId,
      buildTroubleshootingPrompt(stepKey, stepTitle, status, stepErrors[stepKey]),
    );
    if (rubatoProvider && activeHelperModel) {
      draftStore.setModelSelection(
        opened.draftId,
        { instanceId: rubatoProvider.instanceId, model: activeHelperModel } as never,
        { explicit: true },
      );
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
      "OpenAI 임베딩 키를 저장했어",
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
        <p className="text-xs text-muted-foreground">온보딩 상태를 불러오지 못했어.</p>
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
        title={!models.done ? "먼저 1번에서 모델을 연결해 줘" : "선택한 모델로 해결 세션 열기"}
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
                내 모델 구독으로 팀을 꾸려 프로젝트의 맥락을 끝까지 이어가는 멀티모델 에이전트 앱이야.
                필요한 항목부터 차근차근 켜면 돼 — 5개를 모두 마치면 설정 아이콘 강조가 꺼져.
              </p>
            </div>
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
            {helperModels.length > 0 ? (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">해결 도우미 모델</span>
                <Select
                  value={activeHelperModel}
                  onValueChange={(next) => {
                    if (typeof next === "string" && next) setHelperModel(next);
                  }}
                >
                  <SelectTrigger size="sm" className="h-7 w-48 text-xs">
                    <SelectValue>
                      <span className="flex items-center gap-1.5 truncate">
                        <ModelIcon slug={activeHelperModel} />
                        <span className="truncate">{activeHelperModelName}</span>
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {helperModels.map((item) => (
                      <SelectItem key={item.slug} value={item.slug}>
                        <span className="flex items-center gap-2">
                          <ModelIcon slug={item.slug} />
                          <span>{item.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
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
              ? `${models.connectedCount}개 프로바이더 연결됨 (${models.connectedProviders.join(", ")}) — 아래에서 기본 모델을 바로 바꿀 수 있어.`
              : "Claude, Codex, Gemini, xAI 등 보유한 구독을 연결해. 먼저 앱을 둘러보고 나중에 로그인해도 돼."
          }
          done={models.done}
          action={
            <Button size="sm" variant={models.done ? "outline" : "default"} onClick={() => void navigate({ to: "/settings/providers" })}>
              {models.done ? "계정 관리" : "로그인하기"}
            </Button>
          }
        >
          {models.done && helperModels.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">기본 모델</span>
              <Select
                value={activeDefaultModel}
                onValueChange={(next) => {
                  if (typeof next === "string" && next) {
                    updateScopedSettings({
                      defaultModelSelection: { instanceId: "rubato", model: next },
                    });
                  }
                }}
              >
                <SelectTrigger size="sm" className="h-8 w-56 text-xs">
                  <SelectValue>
                    <span className="flex items-center gap-1.5 truncate">
                      <ModelIcon slug={activeDefaultModel} />
                      <span className="truncate">{activeDefaultModelName}</span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {helperModels.map((item) => (
                    <SelectItem key={item.slug} value={item.slug}>
                      <span className="flex items-center gap-2">
                        <ModelIcon slug={item.slug} />
                        <span>{item.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
        </StepCard>

        {/* 2. Browser agent */}
        <StepCard
          index={2}
          title="브라우저 에이전트"
          summary={
            browser.done
              ? `${browser.backend === "ego" ? "ego (lite)" : "Aside"} 준비 완료 — 최신 웹 조사와 로그인된 사이트 작업을 전담해.`
              : isWin
                ? "Windows에서는 ego (lite)를 기본 브라우저로 써. 버튼 한 번으로 설치하고 완료 후 다시 확인해 줘."
                : "ego (lite) 또는 Aside 중 원하는 브라우저를 고르고 설치해."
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
                      "ego (lite) 설치 파일을 열었어. 설치 후 '다시 확인'을 눌러 줘.",
                    )
                  }
                >
                  <DownloadIcon className="mr-1.5 size-3.5" />
                  {busy === "install-ego" ? "다운로드 중…" : "ego (lite) 설치"}
                </Button>
              ) : null}
              {renderFixButton("browser", "브라우저 에이전트", !browser.done || Boolean(stepErrors.browser))}
            </>
          }
        >
          <RubatoBrowserAgentSettingsSection />
        </StepCard>

        {/* 3. Computer use & permissions */}
        <StepCard
          index={3}
          title="컴퓨터 유즈 & 권한"
          summary={
            computerUse.done
              ? "Cua Driver와 화면 제어 권한이 준비됐어."
              : isWin
                ? "Windows 데스크톱 앱을 제어하려면 Cua Driver를 설치하고 실행해 줘."
                : "Cua Driver 설치와 macOS 화면 기록·손쉬운 사용·자동화 권한을 켜면 네이티브 앱을 제어할 수 있어."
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
              {renderFixButton("computerUse", "컴퓨터 유즈 & 권한", !computerUse.done || Boolean(stepErrors.computerUse))}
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
              PowerShell에서 <code className="rounded bg-muted px-1 py-0.5">winget install trycua.cua-driver</code> 또는 공식 설치기를 실행한 뒤 <strong>다시 확인</strong>을 눌러 줘.
            </p>
          ) : null}
        </StepCard>

        {/* 4. Memory search */}
        <StepCard
          index={4}
          title="기억 검색"
          summary={
            memory.done
              ? "세션이 바뀌어도 과거 결정과 맥락을 하이브리드 검색으로 찾아와."
              : isWin
                ? "Windows에서는 Docker 컨테이너(Redis) · Python(uv) · JDK 17 · OpenAI 키가 필요해."
                : "Redis · Python(uv) · JDK 17 · OpenAI 임베딩 키가 준비되면 기억 검색이 켜져."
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
                      "기억 검색용 Redis를 띄웠어.",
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
              ? "세뇨가 켜져 있어. 여러 프로젝트의 흐름을 챙기고 알림과 일정을 함께 관리해."
              : "프로젝트 전반을 챙기는 동반자 세뇨를 켜고 첫 인사를 나눠 봐."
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
                      "세뇨를 켰어!",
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
