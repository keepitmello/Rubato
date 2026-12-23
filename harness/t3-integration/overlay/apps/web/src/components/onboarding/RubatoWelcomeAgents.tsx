// Rubato: the first-run page's agents are Rubato's own connections, because every model runs on
// the Rubato engine. T3's own Claude Code and Codex drivers stay off (write-gui-settings.mjs), so
// listing T3's drivers put Claude under "Add more agents". These rows read the same sign-ins as
// Settings > Providers and sign in through the same flow.
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { agyAccounts } from "@t3tools/shared/rubatoAgyAccounts";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import * as Option from "effect/Option";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { rubatoAuth, type AuthStatus, type LoginJob, type LoginMethod, type ProviderStatus, type ProviderToolStatus } from "../../state/rubatoAuth";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { AntigravityConnectDialog, LoginFlow, METHOD_LABEL } from "../settings/RubatoProvidersSettings";
import { ANTIGRAVITY_ACP_NAV_ID, COMPANY, DISPLAY_NAME, displayRank } from "../settings/rubatoProviderNames";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { RubatoOnboardingEntry } from "./RubatoOnboardingEntry";
import {
  PRIMARY_AGENT_IDS,
  welcomeToolAction,
  rubatoAgentState,
  rubatoAgyRowState,
  splitWelcomeAgents,
  type RubatoAgentRowState,
} from "./rubatoWelcomeAgents.logic";

export interface RubatoWelcomeAgent {
  /** The `rubato auth` provider id, or "antigravity-acp" for the Google logins on Settings > Providers. */
  readonly id: string;
  readonly name: string;
  readonly company: string;
  readonly iconSlug: string;
  readonly state: RubatoAgentRowState;
  readonly provider: ProviderStatus | null;
}

// Keep provider names aligned with Settings > Providers.
const WELCOME_NAME: Record<string, string> = {};
const ICON_SLUG: Record<string, string> = { [ANTIGRAVITY_ACP_NAV_ID]: "google-antigravity/_" };

function agentOf(id: string, label: string, state: RubatoAgentRowState, provider: ProviderStatus | null): RubatoWelcomeAgent {
  return {
    id,
    name: WELCOME_NAME[id] ?? DISPLAY_NAME[id] ?? label,
    company: COMPANY[id] ?? "",
    iconSlug: ICON_SLUG[id] ?? `${id}/_`,
    state,
    provider,
  };
}

/** The page's agents and whether one is ready, shared by the rows and the Start button. */
export function useRubatoWelcomeAgents(environmentId: EnvironmentId) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [statusError, setStatusError] = useState<string | null>(null);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  // The Rubato route answers once the connection is prepared, as on Settings > Providers.
  const connected = Option.isSome(usePreparedConnection(environmentId));

  const reload = useCallback(async () => {
    try {
      setStatus(await rubatoAuth.status(environmentId));
      setStatusError(null);
      return true;
    } catch (error) {
      console.error("Could not check sign-in status", error);
      setStatusError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [environmentId]);

  useEffect(() => {
    if (!connected) return;
    let retry: number | undefined;
    void reload().then((ok) => {
      // The engine may still be starting: ask again shortly rather than call everything unconnected.
      if (!ok) retry = window.setTimeout(() => setAttempt((count) => count + 1), 3000);
    });
    // A sign-in finished in the browser or on Settings > Providers shows when the window returns.
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [connected, reload, attempt]);
  const loading = status === null;

  const instances = serverConfig?.settings?.providerInstances;
  const agy = useMemo(() => {
    const entries = Object.entries(instances ?? {}).filter(([, instance]) => instance?.driver === "antigravity");
    const live = new Map<string, ServerProvider>((providers ?? []).map((provider) => [provider.instanceId, provider]));
    return { entries, live, state: rubatoAgyRowState(agyAccounts(entries, live)) };
  }, [providers, instances]);

  const listed = status?.providers ?? [];
  const agents = [
    ...listed.map((provider) => agentOf(provider.id, provider.label, rubatoAgentState(provider, loading), provider)),
    // Before the first read, the two main sign-ins still hold their places.
    ...(["anthropic", "openai-codex"] as const)
      .filter((id) => !listed.some((provider) => provider.id === id))
      .map((id) => agentOf(id, id, rubatoAgentState(null, loading), null)),
    agentOf(ANTIGRAVITY_ACP_NAV_ID, "Antigravity ACP", agy.state, null),
  ].toSorted((a, b) => displayRank(a.id) - displayRank(b.id));
  return {
    agents,
    agy,
    connected,
    ready: agents.some((agent) => agent.state === "ready"),
    loading,
    reload,
    statusError: status === null && attempt >= 2 ? statusError : null,
  };
}

const DETAIL: Partial<Record<RubatoAgentRowState, string>> = {
  signIn: "Sign in again",
  off: "Off",
  absent: "Not connected",
};

export function RubatoWelcomeAgents({
  environmentId,
  agents,
  firstRun = false,
  onSkip,
}: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReturnType<typeof useRubatoWelcomeAgents>;
  readonly firstRun?: boolean;
  readonly onSkip?: () => void;
}) {
  const [job, setJob] = useState<LoginJob | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [agyOpen, setAgyOpen] = useState(false);
  const [awaitingLogin, setAwaitingLogin] = useState(false);
  const [showProviders, setShowProviders] = useState(false);
  const [tools, setTools] = useState<Record<string, ProviderToolStatus>>({});
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const msg = (en: string, ko: string) => language === "ko" ? ko : en;

  // A visit with an existing account offers one click. Only a real sign-in
  // transition starts the conversation without another click.
  useEffect(() => {
    if (firstRun && !agents.loading && !agents.ready && agents.agy.state !== "checking") {
      setAwaitingLogin(true);
    }
  }, [agents.loading, agents.ready, agents.agy.state, firstRun]);

  useEffect(() => {
    setTools({});
    if (!agents.connected) return;
    let active = true;
    for (const id of PRIMARY_AGENT_IDS) {
      void rubatoAuth.providerStatus(environmentId, id).then((tool) => {
        if (active) setTools((previous) => ({ ...previous, [id]: tool }));
      }).catch(() => {
        // Keep direct login available even if the server cannot inspect the local CLI.
      });
    }
    return () => { active = false; };
  }, [agents.connected, environmentId]);

  const fail = (title: string, error: unknown) => {
    console.error(title, error);
    toastManager.add({ type: "error", title, description: "Check your connection and try again." });
  };

  const start = async (agent: RubatoWelcomeAgent, method: LoginMethod) => {
    try {
      if (!agents.ready) setAwaitingLogin(true);
      setJob(await rubatoAuth.login(environmentId, agent.id, method));
    } catch (error) {
      fail(`Could not start ${agent.name} sign-in`, error);
    }
  };

  const turnOn = async (agent: RubatoWelcomeAgent) => {
    setBusy(agent.id);
    try {
      if (!agents.ready) setAwaitingLogin(true);
      await rubatoAuth.setEnabled(environmentId, agent.id, true);
      await agents.reload();
    } catch (error) {
      fail(`Could not turn ${agent.name} on`, error);
    } finally {
      setBusy(null);
    }
  };

  const connectAgy = () => {
    if (!agents.ready) setAwaitingLogin(true);
    setAgyOpen(true);
  };

  const prepare = async (agent: RubatoWelcomeAgent, signIn: boolean, checkOnly: boolean) => {
    setBusy(agent.id);
    try {
      const tool = checkOnly
        ? await rubatoAuth.providerStatus(environmentId, agent.id)
        : await rubatoAuth.installProvider(environmentId, agent.id);
      setTools((previous) => ({ ...previous, [agent.id]: tool }));
      if (checkOnly) {
        if (tool.state === "unknown") {
          toastManager.add({ type: "error", title: msg("Could not check for updates", "업데이트를 확인할 수 없습니다") });
        }
      } else if (!signIn) {
        toastManager.add({ type: "success", title: `${agent.name} ${tool.installedVersion}` });
      } else if (agent.id === ANTIGRAVITY_ACP_NAV_ID) {
        connectAgy();
      } else {
        await start(agent, "oauth");
      }
    } catch (error) {
      fail(checkOnly ? msg("Could not check for updates", "업데이트를 확인할 수 없습니다")
        : msg(`Could not install ${agent.name}`, `${agent.name} 설치를 완료할 수 없습니다`), error);
    } finally {
      setBusy(null);
    }
  };

  const action = (agent: RubatoWelcomeAgent) => {
    if (agent.state === "ready") {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
          <CheckIcon className="size-3.5" />
          Ready
        </span>
      );
    }
    if (agent.state === "checking" && agent.id !== ANTIGRAVITY_ACP_NAV_ID) return <span className="text-xs text-muted-foreground">Checking…</span>;
    if (agent.state === "off" && agent.provider) {
      return (
        <Button size="xs" variant="outline" disabled={busy !== null || job !== null} onClick={() => void turnOn(agent)}>
          Turn on
        </Button>
      );
    }
    const methods = agent.provider?.methods ?? [];
    if (agent.id === ANTIGRAVITY_ACP_NAV_ID) {
      return (
        <Button size="xs" variant="outline" disabled={!agents.connected || busy !== null || job !== null} onClick={connectAgy}>
          Set up
        </Button>
      );
    }
    if (!methods.length) return null;
    if (methods.length === 1) {
      return (
        <Button size="xs" variant="outline" disabled={job !== null || busy !== null} onClick={() => void start(agent, methods[0]!)}>
          Set up
        </Button>
      );
    }
    return (
      <Menu>
        <MenuTrigger render={<Button size="xs" variant="outline" disabled={job !== null || busy !== null} />}>
          Set up
          <ChevronDownIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          {methods.map((method) => (
            <MenuItem key={method} onClick={() => void start(agent, method)}>
              {METHOD_LABEL[method]}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    );
  };

  const row = (agent: RubatoWelcomeAgent, compact = false) => {
    const Icon = iconForProviderModel("rubato-pi" as never, { slug: agent.iconSlug });
    const tool = tools[agent.id];
    const offer = agent.state === "checking" && agent.id !== ANTIGRAVITY_ACP_NAV_ID ? null : welcomeToolAction(tool);
    const signIn = agent.state !== "ready" && agent.state !== "off" &&
      (agent.id === ANTIGRAVITY_ACP_NAV_ID || agent.provider?.methods.includes("oauth") === true);
    const detail = compact ? undefined : offer === "update"
      ? `${tool?.installedVersion} → ${tool?.latestVersion}`
      : DETAIL[agent.state];
    const installLabel = offer === "check" ? msg("Check for updates", "업데이트 확인하기")
      : offer === "update" ? (signIn ? msg("Update and sign in", "업데이트 후 로그인하기") : msg("Update", "업데이트하기"))
      : signIn ? msg("Install and sign in", "설치 후 로그인하기") : msg("Install", "설치하기");
    return (
      <div key={agent.id}>
        <div className={compact ? "flex min-h-9 items-center gap-3" : "flex min-h-10 items-center gap-3 py-1"}>
          <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
            {Icon ? <Icon className={compact ? "size-4" : "size-[18px]"} aria-hidden /> : null}
          </span>
          <div className="min-w-0 flex-1">
            <span className={compact ? "block truncate text-sm text-foreground" : "block truncate text-sm font-medium text-foreground"} translate="no">
              {agent.name}
              {agent.company ? <span className="font-normal text-muted-foreground"> ({agent.company})</span> : null}
            </span>
            {detail ? <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p> : null}
          </div>
          <div className="flex max-w-[60%] flex-wrap items-center justify-end gap-1.5">
            {action(agent)}
            {offer ? (
              <Button size="xs" variant={signIn && offer !== "check" ? "default" : "outline"}
                disabled={busy !== null || job !== null}
                onClick={() => void prepare(agent, signIn, offer === "check")}>
                {busy === agent.id ? msg("Working…", "준비 중…") : installLabel}
              </Button>
            ) : null}
          </div>
        </div>
        {job && job.provider === agent.id ? (
          <LoginFlow
            environmentId={environmentId}
            job={job}
            onJob={setJob}
            onFinished={(finished) => {
              if (finished.status === "done") {
                toastManager.add({ type: "success", title: `${agent.name} connected` });
                setJob(null);
                void agents.reload();
              }
            }}
            onClose={() => setJob(null)}
          />
        ) : null}
      </div>
    );
  };

  const { shown, more } = splitWelcomeAgents(agents.agents);
  const ready = agents.agents.filter(agent => agent.state === "ready");
  const showEntry = firstRun && ready.length > 0 && !job && !agyOpen;
  return (
    <>
      {firstRun ? (
        <header className="mb-5 space-y-2" translate="no">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {msg("Welcome to Rubato", "Rubato에 오신 것을 환영합니다")}
          </h1>
          {showEntry ? null : <p className="text-[13px] text-muted-foreground">
            {msg("Connect one account to start a guided conversation.", "계정을 하나 연결하면 설정을 도와주는 대화가 열립니다.")}
          </p>}
        </header>
      ) : null}
      {showEntry ? (
        <div className="space-y-3" translate="no">
          <RubatoOnboardingEntry
            environmentId={environmentId}
            connected={ready.map(agent => agent.id === ANTIGRAVITY_ACP_NAV_ID ? "agy" : agent.id)}
            autoStart={awaitingLogin}
            welcome
          />
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
            <span>{ready.map(agent => agent.name).join(", ")} · {msg("Connected", "연결됨")}</span>
            <div className="flex items-center gap-2">
              <Button size="xs" variant="ghost" aria-expanded={showProviders} onClick={() => setShowProviders(!showProviders)}>
                {msg("More providers", "다른 프로바이더 연결하기")}
              </Button>
              <Button size="xs" variant="ghost" onClick={onSkip}>{msg("Set up later", "나중에 설정하기")}</Button>
            </div>
          </div>
        </div>
      ) : null}
      {!showEntry || showProviders ? <>
      {agyOpen ? (
        <AntigravityConnectDialog
          environmentId={environmentId}
          entries={agents.agy.entries}
          liveById={agents.agy.live}
          onClose={() => setAgyOpen(false)}
          onConnected={() => {
            setAgyOpen(false);
            void agents.reload();
          }}
        />
      ) : null}
      {agents.statusError ? (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-md border-[0.5px] border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
          <span>Could not check sign-in status. Try again.</span>
          <Button size="xs" variant="outline" onClick={() => void agents.reload()}>
            Retry
          </Button>
        </div>
      ) : null}
      {shown.map((agent) => row(agent))}
      {more.length > 0 ? (
        <>
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen(!moreOpen)}
            className="flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-sm text-left text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-5 shrink-0 items-center justify-center">
              <PlusIcon className="size-4" aria-hidden />
            </span>
            <span className="shrink-0">More providers</span>
            {moreOpen ? null : (
              <span className="flex min-w-0 items-center gap-2 overflow-hidden" aria-hidden>
                {more.slice(0, 8).map((agent) => {
                  const Icon = iconForProviderModel("rubato-pi" as never, { slug: agent.iconSlug });
                  return Icon ? <Icon key={agent.id} className="size-4 shrink-0 opacity-70" /> : null;
                })}
              </span>
            )}
            <ChevronDownIcon
              aria-hidden
              className={`ml-auto size-4 shrink-0 transition-transform duration-150 ${moreOpen ? "rotate-180" : ""}`}
            />
          </button>
          {moreOpen ? <div className="pb-1">{more.map((agent) => row(agent, true))}</div> : null}
        </>
      ) : null}
      {firstRun && !showEntry ? (
        <Button className="mt-4 self-end" size="sm" variant="ghost" onClick={onSkip} disabled={!!job || agyOpen || !!busy}>
          {msg("Set up later", "나중에 설정하기")}
        </Button>
      ) : null}
      </> : null}
    </>
  );
}
