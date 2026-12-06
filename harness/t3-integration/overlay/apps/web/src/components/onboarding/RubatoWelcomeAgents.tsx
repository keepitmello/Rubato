// Rubato: the first-run page's agents are Rubato's own connections, because every model runs on
// the Rubato engine. T3's own Claude Code and Codex drivers stay off (write-gui-settings.mjs), so
// listing T3's drivers put Claude under "Add more agents". These rows read the same sign-ins as
// Settings > Providers and sign in through the same flow.
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { agyAccounts } from "@t3tools/shared/rubatoAgyAccounts";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { rubatoAuth, type AuthStatus, type LoginJob, type LoginMethod, type ProviderStatus } from "../../state/rubatoAuth";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { LoginFlow, METHOD_LABEL } from "../settings/RubatoProvidersSettings";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { rubatoAgentState, rubatoAgyRowState, type RubatoAgentRowState } from "./rubatoWelcomeAgents.logic";

export interface RubatoWelcomeAgent {
  /** The `rubato auth` provider id, or "antigravity-acp" for the Google logins on Settings > Providers. */
  readonly id: string;
  readonly name: string;
  readonly company: string;
  readonly iconSlug: string;
  readonly state: RubatoAgentRowState;
  readonly provider: ProviderStatus | null;
}

const AGENTS = [
  { id: "anthropic", name: "Claude Code", company: "Anthropic", iconSlug: "anthropic/_" },
  { id: "openai-codex", name: "Codex", company: "OpenAI", iconSlug: "openai-codex/_" },
  { id: "antigravity-acp", name: "Antigravity ACP", company: "Google", iconSlug: "google-antigravity/_" },
] as const;

/** The page's agents and whether one is ready, shared by the rows and the Start button. */
export function useRubatoWelcomeAgents(environmentId: EnvironmentId) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));

  const reload = useCallback(async () => {
    try {
      setStatus(await rubatoAuth.status(environmentId));
    } catch {
      // The engine may still be starting; the next focus or sign-in reads again.
    } finally {
      setLoading(false);
    }
  }, [environmentId]);

  useEffect(() => {
    void reload();
    // A sign-in finished in the browser or on Settings > Providers shows when the window returns.
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);

  const instances = serverConfig?.settings?.providerInstances;
  const agyState = useMemo(() => {
    const entries = Object.entries(instances ?? {}).filter(([, instance]) => instance?.driver === "antigravity");
    const live = new Map<string, ServerProvider>((providers ?? []).map((provider) => [provider.instanceId, provider]));
    return rubatoAgyRowState(agyAccounts(entries, live));
  }, [providers, instances]);

  const agents = AGENTS.map((agent): RubatoWelcomeAgent => {
    if (agent.id === "antigravity-acp") return { ...agent, state: agyState, provider: null };
    const provider = status?.providers.find((entry) => entry.id === agent.id) ?? null;
    return { ...agent, state: rubatoAgentState(provider, loading), provider };
  });
  return { agents, ready: agents.some((agent) => agent.state === "ready"), reload };
}

const DETAIL: Partial<Record<RubatoAgentRowState, string>> = {
  signIn: "Sign in again",
  off: "Off",
  absent: "Not connected",
};

export function RubatoWelcomeAgents({
  environmentId,
  agents,
}: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReturnType<typeof useRubatoWelcomeAgents>;
}) {
  const [job, setJob] = useState<LoginJob | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const fail = (title: string, error: unknown) =>
    toastManager.add({ type: "error", title, description: error instanceof Error ? error.message : String(error) });

  const start = async (agent: RubatoWelcomeAgent, method: LoginMethod) => {
    try {
      setJob(await rubatoAuth.login(environmentId, agent.id, method));
    } catch (error) {
      fail(`Could not start ${agent.name} sign-in`, error);
    }
  };

  const turnOn = async (agent: RubatoWelcomeAgent) => {
    setBusy(agent.id);
    try {
      await rubatoAuth.setEnabled(environmentId, agent.id, true);
      await agents.reload();
    } catch (error) {
      fail(`Could not turn ${agent.name} on`, error);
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
    if (agent.state === "checking") return <span className="text-xs text-muted-foreground">Checking…</span>;
    if (agent.state === "off" && agent.provider) {
      return (
        <Button size="xs" variant="outline" disabled={busy === agent.id} onClick={() => void turnOn(agent)}>
          Turn on
        </Button>
      );
    }
    const methods = agent.provider?.methods ?? [];
    // Antigravity's Google logins are added and signed in on Settings > Providers.
    if (methods.length === 0) {
      return (
        <Button size="xs" variant="outline" render={<Link to="/settings/providers" />}>
          Set up
        </Button>
      );
    }
    if (methods.length === 1) {
      return (
        <Button size="xs" variant="outline" disabled={job !== null} onClick={() => void start(agent, methods[0]!)}>
          Set up
        </Button>
      );
    }
    return (
      <Menu>
        <MenuTrigger render={<Button size="xs" variant="outline" disabled={job !== null} />}>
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

  return (
    <>
      {agents.agents.map((agent) => {
        const Icon = iconForProviderModel("rubato-pi" as never, { slug: agent.iconSlug });
        const detail = DETAIL[agent.state];
        return (
          <div key={agent.id}>
            <div className="flex min-h-10 items-center gap-3 py-1">
              <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                {Icon ? <Icon className="size-[18px]" aria-hidden /> : null}
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground" translate="no">
                  {agent.name} <span className="font-normal text-muted-foreground">({agent.company})</span>
                </span>
                {detail ? <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p> : null}
              </div>
              <div className="shrink-0">{action(agent)}</div>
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
      })}
    </>
  );
}
