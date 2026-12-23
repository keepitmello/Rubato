import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { rubatoOnboarding, useRubatoOnboarding, type PhoneChoice } from "../../state/rubatoOnboarding";
import { RubatoPhoneConnectWizard } from "../settings/RubatoPhoneConnectWizard";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { RubatoImportPicker } from "./RubatoImportPicker";
import { RubatoOnboardingEntry } from "./RubatoOnboardingEntry";

function ManualSection({ sectionId, title, children }: { readonly sectionId: string; readonly title: string; readonly children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger data-manual-section={sectionId} translate="no" className="group flex min-h-9 w-full items-center gap-2 px-4 text-left text-[13px] text-muted-foreground hover:text-foreground">
        <ChevronRightIcon aria-hidden className="size-3.5 transition-transform group-aria-expanded:rotate-90" />
        {title}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="space-y-2.5 py-1">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function RubatoSetupAssistant({ environmentId, connected, children }: {
  readonly environmentId: EnvironmentId;
  readonly connected: readonly string[];
  readonly children: ReactNode;
}) {
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  return (
    <div className="space-y-2.5">
      <RubatoOnboardingEntry environmentId={environmentId} connected={connected} />
      <div>
        <ManualSection sectionId="setup" title={language === "ko" ? "직접 설정하기" : "Set up manually"}>
          <ManualSetup environmentId={environmentId} />
          {children}
        </ManualSection>
        <ManualSection sectionId="import" title={language === "ko" ? "가져올 목록 직접 보기" : "Browse items to import"}>
          <RubatoImportPicker key={environmentId} environmentId={environmentId} language={language} />
        </ManualSection>
      </div>
    </div>
  );
}

// The resident job continues when someone closes the manual controls.
function ManualSetup({ environmentId }: {
  readonly environmentId: EnvironmentId;
}) {
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const text = (en: string, ko: string) => language === "ko" ? ko : en;
  const navigate = useNavigate();
  const { status, refresh } = useRubatoOnboarding(environmentId);
  const [starting, setStarting] = useState(false);
  const [edit, setEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const job = status?.job;
  const running = Boolean(job?.running);
  const phone = status?.steps.phone;
  const selected = phone?.phone;
  const mobile = selected === "android" || selected === "ios";
  const actions: Record<string, string> = {
    diagnosis: text("Checking what you need…", "필요한 설정을 확인하는 중입니다…"),
    browser: text("Setting up the browser…", "브라우저를 준비하는 중입니다…"),
    computerUse: text("Checking computer control…", "컴퓨터 제어 권한을 확인하는 중입니다…"),
    segno: text("Starting Segno…", "세뇨를 켜는 중입니다…"),
    auxiliary: text("Testing automatic upkeep and titles…", "메모리 자동 정리와 제목 생성을 테스트하는 중입니다…"),
    phone: text("Preparing your phone connection…", "휴대폰 연결을 준비하는 중입니다…"),
  };

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const phase = job?.active;
  const recheck = !running && (Boolean(mobile && !phone?.done && phone?.state !== "needs-testflight") ||
    Boolean(job && status?.steps.computerUse.running && !status.steps.computerUse.done));
  useEffect(() => {
    if (!running && !recheck) return;
    let closed = false;
    let timer: number;
    async function check() {
      try {
        if (!document.hidden) {
          const next = running ? await rubatoOnboarding.progress(environmentId) : null;
          // Surface sign-in and permission prompts while independent steps run.
          if (!next?.running || next.active !== phase) await refresh();
        }
      } catch { /* The server may be restarting. Keep checking the resident job. */ }
      if (!closed) timer = window.setTimeout(check, running ? 1500 : 6000);
    }
    timer = window.setTimeout(check, running ? 1000 : 6000);
    return () => { closed = true; window.clearTimeout(timer); };
  }, [environmentId, running, phase, recheck, refresh]);

  async function start(choice: PhoneChoice) {
    setStarting(true);
    setError(null);
    try {
      await rubatoOnboarding.start(environmentId, choice);
      setEdit(false);
    } catch (reason) {
      console.error("Could not start setup", reason);
      setError(text("Could not start setup. Try again.", "설정을 시작할 수 없습니다. 다시 시도하세요."));
      await refresh();
    } finally { setStarting(false); }
  }

  if (!status) return <p className="px-4 py-3 text-xs text-muted-foreground">{actions.diagnosis}</p>;
  if (!status.steps.models.done) return null;
  const choosing = !selected || edit;
  const needsRestart = status.steps.computerUse.nextAction === "restart-cua-driver";
  const needsApproval = status.platform === "darwin" && status.steps.computerUse.running && !status.steps.computerUse.permissionsGranted;
  const phoneHints: Record<string, string> = {
    "not-installed": text("Finish installing Tailscale and sign in.", "Tailscale 설치를 마치고 로그인하세요."),
    "needs-login": text("Sign in to Tailscale on both devices with the same account.", "두 기기에서 같은 계정으로 Tailscale에 로그인하세요."),
    stopped: text("Connect Tailscale on both devices.", "두 기기에서 Tailscale을 켜세요."),
    "needs-https": text("Enable MagicDNS and HTTPS certificates in Tailscale.", "Tailscale에서 MagicDNS와 HTTPS 인증서를 켜세요."),
    "needs-approval": text("Ask your Tailscale administrator to approve this computer.", "Tailscale 관리자에게 이 컴퓨터의 승인을 요청하세요."),
    "enabling-serve": text("Waiting for Rubato over Tailscale HTTPS…", "Tailscale HTTPS 연결을 기다리는 중입니다…"),
    "needs-testflight": text("No TestFlight invite is configured. Use an existing invitation.", "공개 TestFlight 초대가 없습니다. 이미 받은 초대를 사용하세요."),
    ready: text("Sign in to Tailscale on your phone, then scan the pairing code in Rubato.", "휴대폰에서 Tailscale에 로그인한 뒤 Rubato 앱으로 연결 코드를 스캔하세요."),
  };
  const pending = Object.entries(status.steps).filter(([, step]) => !step.done).map(([name]) => name);
  const firstError = pending.map(key => job?.results[key]?.error).find(Boolean);
  const modelErrors: Record<string, string> = {
    "dream-failed": text("Memory upkeep check failed. Check the model connection and try again.", "메모리 자동 정리 테스트를 완료할 수 없습니다. 모델 연결을 확인하고 다시 시도하세요."),
    "title-failed": text("Title generation check failed. Check the model connection and try again.", "제목 생성 테스트를 완료할 수 없습니다. 모델 연결을 확인하고 다시 시도하세요."),
    "missing-usable-model": text("Connect a provider for the models you’ve chosen.", "선택한 모델을 쓸 수 있는 계정을 연결하세요."),
  };
  const failure = error || job?.error || (!running && firstError && (modelErrors[firstError] ?? firstError));
  return (
    <SettingsGroup>
      <div className="space-y-2.5 px-4 py-3" translate="no">
        <div aria-live="polite" className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
          {running ? <Spinner className="size-3.5" /> : null}
          {running ? actions[job?.active ?? "diagnosis"] : choosing
            ? text("Computer and phone", "컴퓨터와 휴대폰")
            : status.allDone ? text("Computer setup complete", "컴퓨터 설정 완료")
            : text("Continue setup", "설정 계속")}
        </div>
        {needsRestart && !running ? (
          <p className="text-xs text-muted-foreground">
            {text("Screen Recording is allowed. Restart Cua Driver to use it.", "화면 기록 권한이 허용되었습니다. Cua Driver를 다시 시작하면 적용됩니다.")}
          </p>
        ) : null}
        {choosing && !running ? (
          <>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {text("Install the browser and computer controls, start Segno, and test automatic upkeep and titles. Your existing settings stay in place.",
                "브라우저와 컴퓨터 제어 도구를 설치하고 세뇨를 켭니다. 메모리 자동 정리와 제목 생성도 테스트합니다. 기존 설정은 그대로 유지됩니다.")}
            </p>
            <p className="text-[13px] text-foreground">{text("Connect your phone with Tailscale too?", "Tailscale로 휴대폰도 연결할까요?")}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={starting} onClick={() => void start("skip")}>{text("Set up this computer only", "컴퓨터만 설정하기")}</Button>
              <Button size="sm" variant="outline" disabled={starting} onClick={() => void start("android")}>+ Android</Button>
              <Button size="sm" variant="outline" disabled={starting} onClick={() => void start("ios")}>+ iPhone</Button>
            </div>
          </>
        ) : !running && selected ? (
          <div className="flex flex-wrap items-center gap-2">
            {!status.allDone ? <Button size="sm" disabled={starting} onClick={() => void start(selected)}>{needsRestart
              ? text("Restart Cua Driver and continue", "Cua Driver 재시작 후 계속하기")
              : text("Continue setup", "남은 설정 이어서 하기")}</Button> : null}
            <Button size="sm" variant="outline" onClick={() => setEdit(true)}>{mobile ? text("Change phone choice", "휴대폰 선택 변경하기") : text("Connect a phone", "휴대폰 연결하기")}</Button>
          </div>
        ) : null}
        {failure ? <p role="alert" className="break-words text-xs text-destructive">{failure}</p> : null}
        {needsApproval && !choosing ? (
          <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/settings/permissions" })}>
            {text("Allow Accessibility and Screen Recording", "손쉬운 사용과 화면 기록 허용하기")}
          </Button>
        ) : null}
        {mobile && phone && !choosing ? (
          <>
            <p className="text-xs text-muted-foreground">{phoneHints[phone.state]}</p>
            {phone.actionUrl ? <Button size="sm" variant="outline" render={<a href={phone.actionUrl} target="_blank" rel="noreferrer" />}>Tailscale ↗</Button> : null}
            <div className="flex flex-wrap gap-4">
              {[[selected === "ios" ? "TestFlight" : "Rubato.apk", phone.appUrl], ["Tailscale", phone.tailscaleAppUrl]].map(([label, url]) => url ? (
                <a key={label} href={url} target="_blank" rel="noreferrer" className="space-y-1 text-center text-xs text-foreground">
                  <div className="rounded-md bg-white p-2"><QRCodeSvg value={url} size={108} level="M" marginSize={2} /></div>
                  <span>{label} ↗</span>
                </a>
              ) : null)}
            </div>
          </>
        ) : null}
      </div>
      {mobile && phone?.canPair && !choosing ? <RubatoPhoneConnectWizard pairOnly={selected} /> : null}
    </SettingsGroup>
  );
}
