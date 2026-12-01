// Settings > Onboarding ("시작하기"): non-blocking 5-item setup checklist
// (1. Models, 2. Browser agent, 3. Computer use & permissions, 4. Memory search, 5. Segno).
// Users can skip everything and explore first; the Settings icon highlight clears once 5/5 are complete.
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2Icon, CircleIcon, DownloadIcon, RefreshCwIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { rubatoOnboarding, useRubatoOnboarding } from "../../state/rubatoOnboarding";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { RubatoBrowserAgentSettingsSection } from "./RubatoBrowserAgentSettings";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { SettingsPageContainer } from "./settingsLayout";

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

function StepCard({
  index,
  title,
  summary,
  done,
  action,
  children,
}: {
  readonly index: number;
  readonly title: string;
  readonly summary: string;
  readonly done: boolean;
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
          </div>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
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
  const { status, loading, refresh } = useRubatoOnboarding(environmentId);
  const [busy, setBusy] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");

  const runAction = async (key: string, fn: () => Promise<unknown>, okMessage?: string) => {
    setBusy(key);
    try {
      await fn();
      if (okMessage) toastManager.add({ type: "success", title: okMessage });
    } catch (error) {
      reportError("설정을 적용하지 못했어", error);
    } finally {
      setBusy(null);
    }
  };

  const onSaveMemoryKey = (event: FormEvent) => {
    event.preventDefault();
    if (!apiKeyDraft.trim()) return;
    void runAction(
      "memory-key",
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

  return (
    <SettingsPageContainer>
      <div className="space-y-4">
        {/* Compact README intro + progress */}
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
          <div className="mt-3 flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="text-xs font-medium text-muted-foreground">
              {status.completedCount} / {status.totalCount} 완료
            </span>
          </div>
        </div>

        {/* 1. Models */}
        <StepCard
          index={1}
          title="모델 연결"
          summary={
            models.done
              ? `${models.connectedCount}개 프로바이더 연결됨 (${models.connectedProviders.join(", ")})`
              : "Claude, Codex, Gemini, xAI 등 보유한 구독을 연결해. 먼저 앱을 둘러보고 나중에 로그인해도 돼."
          }
          done={models.done}
          action={
            <Button size="sm" variant={models.done ? "outline" : "default"} onClick={() => void navigate({ to: "/settings/providers" })}>
              {models.done ? "모델 관리" : "로그인하기"}
            </Button>
          }
        />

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
          action={
            !browser.installed.ego ? (
              <Button
                size="sm"
                variant="default"
                disabled={busy !== null}
                onClick={() =>
                  void runAction(
                    "install-ego",
                    () => rubatoOnboarding.installEgo(environmentId),
                    "ego (lite) 설치 파일을 열었어. 설치 후 '다시 확인'을 눌러 줘.",
                  )
                }
              >
                <DownloadIcon className="mr-1.5 size-3.5" />
                {busy === "install-ego" ? "다운로드 중…" : "ego (lite) 설치"}
              </Button>
            ) : null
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
          action={
            !isWin ? (
              <Button
                size="sm"
                variant={computerUse.done ? "outline" : "default"}
                onClick={() => void navigate({ to: "/settings/permissions" })}
              >
                권한 설정 열기
              </Button>
            ) : null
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
          action={
            !memory.redis ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  void runAction(
                    "setup-redis",
                    () => rubatoOnboarding.setupMsearchRedis(environmentId),
                    "기억 검색용 Redis를 띄웠어.",
                  )
                }
              >
                {busy === "setup-redis" ? "설정 중…" : isWin ? "Docker Redis 띄우기" : "Redis 설정"}
              </Button>
            ) : null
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
          action={
            segno.done ? (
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
                    () => rubatoOnboarding.enableSegno(environmentId),
                    "세뇨를 켰어!",
                  )
                }
              >
                {busy === "enable-segno" ? "켜는 중…" : "세뇨 켜기"}
              </Button>
            )
          }
        />
      </div>
    </SettingsPageContainer>
  );
}
