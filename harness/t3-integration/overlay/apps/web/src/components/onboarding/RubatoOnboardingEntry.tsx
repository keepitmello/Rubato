import { RegistryContext } from "@effect/atom-react";
import { ThreadId, type EnvironmentId, type ModelSelection, type ServerProvider } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { newMessageId, randomUUID } from "../../lib/utils";
import { completeOnboarding } from "../../onboarding/firstRun";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { useVisibleThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { rubatoAgentAllocation } from "../../state/rubatoAgentAllocation";
import { rubatoOnboarding } from "../../state/rubatoOnboarding";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { waitForAtomValue } from "../../state/waitForAtomValue";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

// A normal, persistent thread. A rename must not break resume, and someone
// archiving their setup conversation can start another one later.
const prefix = "rubato-onboarding-";
const opening = new Map<EnvironmentId, Promise<ThreadId>>();

// Both native and local ACP models use the unified Rubato instance. Never send
// a first turn to a stale default from a different, signed-out provider.
export function onboardingModel(
  providers: readonly ServerProvider[],
  connected: readonly string[],
  preferred: ModelSelection | null | undefined,
  primary: readonly { readonly model: string }[],
): ModelSelection | null {
  const engine = providers.find(p => p.driver === "rubato-pi" && p.enabled && p.availability !== "unavailable");
  if (!engine) return null;
  const matches = (model: string) => connected.some(id => model.startsWith(`${id}/`));
  const models = engine.models.filter(m => matches(m.slug));
  if (preferred?.instanceId === engine.instanceId && models.some(m => m.slug === preferred.model)) return preferred;
  const choice = primary.find(p => models.some(m => m.slug === p.model))?.model
    ?? models.find(m => m.isDefault)?.slug ?? models[0]?.slug;
  return choice ? { instanceId: engine.instanceId, model: choice } : null;
}

export function RubatoOnboardingEntry({
  environmentId, connected, autoStart = false, welcome = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: readonly string[];
  readonly autoStart?: boolean;
  readonly welcome?: boolean;
}) {
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const ko = language === "ko";
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const settings = usePrimarySettings();
  const openScratch = useOrchestrationCommand(projectEnvironment.openScratch, { reportFailure: false });
  const send = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const existing = useVisibleThreadShells().find(t =>
    t.environmentId === environmentId && !t.archivedAt && t.id.startsWith(prefix));
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const attempted = useRef(false);
  const launched = useRef<ThreadId | null>(null);
  const ready = connected.length > 0;

  async function create() {
    const [, allocation] = await Promise.all([
      refresh({ environmentId, input: { refreshModels: true } }),
      rubatoAgentAllocation.status(environmentId).catch(() => null),
      rubatoOnboarding.language(environmentId, language),
    ]);
    const atom = serverEnvironment.providersValueAtom(environmentId);
    const select = (providers: readonly ServerProvider[]) => onboardingModel(
      providers,
      connected, settings.defaultModelSelection, allocation?.allocation.seats.leadMain?.models ?? [],
    );
    // The web client omits providers from the refresh response. The refreshed
    // catalog arrives on the config stream, sometimes after OAuth has returned.
    await waitForAtomValue({
      registry, atom, predicate: providers => !!select(providers ?? []), timeoutMs: 15_000,
    });
    const modelSelection = select(registry.get(atom) ?? []);
    if (!modelSelection) throw new Error("No connected model");
    // Welcome has no workspace yet. Use the same managed No project space as
    // the main composer, not an arbitrary user folder or a draft awaiting Send.
    const project = await openScratch({ environmentId, input: {} });
    if (project._tag === "Failure") throw new Error("Scratch unavailable");
    const threadId = ThreadId.make(prefix + randomUUID());
    const createdAt = new Date().toISOString();
    const defaults = { modelSelection, runtimeMode: settings.defaultRuntimeMode, interactionMode: DEFAULT_INTERACTION_MODE };
    const result = await send({
      environmentId,
      input: {
        ...defaults, threadId, createdAt,
        bootstrap: { createThread: {
          ...defaults, projectId: project.value.id, branch: null, worktreePath: null, createdAt,
          title: ko ? "Rubato 시작하기" : "Get started with Rubato",
        } },
        message: {
          role: "user", messageId: newMessageId(), attachments: [],
          text: ko
            ? "이 컴퓨터에서 Rubato를 바로 쓸 수 있게 설정하고 확인해 줘. 전에 쓰던 프로젝트와 스킬, 설정도 찾아서 필요한 것만 추려 줘. 가져오기 전에 한 번만 물어봐 줘. 처음부터 끝까지 이 대화에서 rubato-onboarding 스킬을 읽고 진행해 줘."
            : "Set up and verify Rubato on this computer. Find my previous projects, skills and settings, curate what’s useful and ask once before importing. Read the rubato-onboarding skill and follow it in this conversation from start to finish.",
        },
      },
    });
    if (result._tag === "Failure") throw new Error("Launch failed");
    return threadId;
  }

  async function open() {
    if (!ready) return router.navigate({ to: "/settings/providers" });
    const from = router.state.location.href;
    setFailed(false);
    setPending(true);
    try {
      let threadId = existing?.id ?? launched.current;
      if (!threadId) {
        let request = opening.get(environmentId);
        if (!request) {
          request = create().finally(() => opening.delete(environmentId));
          opening.set(environmentId, request);
        }
        threadId = await request;
        launched.current = threadId;
      }
      if (welcome) await completeOnboarding();
      if (router.state.location.href === from) {
        await router.navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId }, replace: welcome });
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    if (!autoStart || !ready || attempted.current) return;
    attempted.current = true;
    void open();
  });

  return (
    <SettingsGroup>
      <div translate="no" className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 px-4 py-3">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <h2 className="text-[13px] font-semibold text-foreground">
            {ko ? "대화로 Rubato 설정하기" : "Set up Rubato in a conversation"}
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {ko ? "에이전트가 이 컴퓨터를 설정합니다. 이전 프로젝트와 스킬, 설정을 가져오기 전에 먼저 물어봅니다."
              : "Your agent sets up this computer and asks before importing your projects, skills or settings."}
          </p>
          {failed ? <p role="alert" className="text-xs text-destructive">
            {ko ? "대화를 열 수 없습니다. 모델 연결을 확인하고 다시 시도하세요." : "Couldn’t open the conversation. Check your model connection and try again."}
          </p> : null}
        </div>
        <Button
          size="sm"
          data-onboarding-action={pending ? "opening" : !ready ? "connect" : existing || launched.current ? "resume" : "start"}
          disabled={pending}
          onClick={() => void open()}
        >
          {pending ? <Spinner className="size-3.5" /> : null}
          {pending ? ko ? "대화 여는 중…" : "Opening…"
            : !ready ? ko ? "계정 연결하기" : "Connect a provider"
            : existing || launched.current ? ko ? "대화 이어가기" : "Resume conversation"
            : ko ? "설정 대화 시작하기" : "Start setup conversation"}
        </Button>
      </div>
    </SettingsGroup>
  );
}
