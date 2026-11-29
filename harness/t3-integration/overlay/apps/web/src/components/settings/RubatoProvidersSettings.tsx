import { useAtomValue } from "@effect/atom-react";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { CheckIcon, CopyIcon, ExternalLinkIcon, PencilIcon, PinIcon, PinOffIcon, PlusIcon, RefreshCwIcon, Trash2Icon, XIcon } from "lucide-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { normalizeAccountName, rubatoAuthAccountNameKey } from "@t3tools/shared/rubatoAccountPrefs";

import { requestConfirmDialog } from "../../confirmDialog";
import {
  updateClientSettings,
  usePersistEnvironmentProviderInstanceMutation,
  usePrimarySettings,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import {
  rubatoAuth,
  type AuthStatus,
  type ConnectionState,
  type LoginJob,
  type LoginMethod,
  type ProviderAccount,
  type ProviderStatus,
} from "../../state/rubatoAuth";
import { primaryServerProvidersAtom, serverEnvironment } from "../../state/server";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { rubatoAccountLabel, rubatoAccountOrder } from "../../rubatoAccountLabel";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsGroup } from "./SettingsGroup";
import { agyAccounts, agyAccountsSummary, agySignInView, type AgyAccount, type AgyAccountState } from "@t3tools/shared/rubatoAgyAccounts";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { EffortDefaultSection, ModelEffortControl, useEffortSettings, type EffortState } from "./RubatoEffortSettings";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

type EnvironmentId = ReturnType<typeof usePrimaryEnvironmentId>;
type ReadyEnvironmentId = NonNullable<EnvironmentId>;

/** The Rubato driver's instance; its models carry `<provider>/<model>` slugs. */
const RUBATO_DRIVER = "rubato-pi";
const ANTIGRAVITY_ACP_NAV_ID = "antigravity-acp";
const ANTIGRAVITY_DRIVER = "antigravity";
const LOCAL_AGY_AGENT_ENV = "RUBATO_LOCAL_AGY_AGENT";
const LOCAL_AGY_ISOLATED_ENV = "RUBATO_LOCAL_AGY_ISOLATED";
const LOCAL_AGY_LOGIN_ENV = "RUBATO_LOCAL_AGY_LOGIN";

// `rubato auth` names providers for the terminal; the page names what people pick.
const DISPLAY_NAME: Record<string, string> = {
  anthropic: "Claude",
  "openai-codex": "Codex",
  [ANTIGRAVITY_ACP_NAV_ID]: "Antigravity ACP",
  xai: "Grok",
  cursor: "Cursor",
  "b-ai": "b.ai",
  opengateway: "OpenGateway",
  nanogpt: "NanoGPT",
  "google-vertex": "Vertex AI",
  kiro: "Kiro",
  "google-antigravity": "Antigravity",
  opencode: "OpenCode",
};
const DISPLAY_ORDER = [
  "anthropic",
  "openai-codex",
  ANTIGRAVITY_ACP_NAV_ID,
  "xai",
  "cursor",
  "b-ai",
  "opengateway",
  "nanogpt",
  "google-vertex",
  "kiro",
  "opencode",
];

const STATE_VIEW: Record<ConnectionState, { label: string; dot: string; badge: "success" | "warning" | "outline" }> = {
  connected: { label: "Connected", dot: "bg-success", badge: "success" },
  stale: { label: "Sign in again", dot: "bg-warning", badge: "warning" },
  blocked: { label: "Blocked · sign in again", dot: "bg-warning", badge: "warning" },
  absent: { label: "Not connected", dot: "bg-muted-foreground/40", badge: "outline" },
};

const TYPE_LABEL: Record<string, string> = {
  oauth: "OAuth",
  api_key: "API key",
  "setup-token": "Setup token",
};

const METHOD_LABEL: Record<LoginMethod, string> = {
  oauth: "Sign in with browser",
  api_key: "Add API key",
  "setup-token": "Paste setup-token",
};

function displayName(provider: Pick<ProviderStatus, "id" | "label">): string {
  return DISPLAY_NAME[provider.id] ?? provider.label;
}

function ProviderIcon({ id, className }: { id: string; className?: string }) {
  const iconId = id === ANTIGRAVITY_ACP_NAV_ID ? "google-antigravity" : id;
  const Icon = iconForProviderModel(RUBATO_DRIVER as never, { slug: `${iconId}/_` });
  return Icon ? <Icon className={cn("size-4 shrink-0", className)} aria-hidden /> : null;
}

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

async function confirm(message: string): Promise<boolean> {
  const answer = requestConfirmDialog(message, { variant: "destructive" });
  return answer ? await answer : window.confirm(message);
}

function openLink(url: string) {
  const api = readLocalApi();
  if (api) void api.shell.openExternal(url).catch(() => window.open(url, "_blank", "noopener"));
  else window.open(url, "_blank", "noopener");
}

/** The primary environment's id once its HTTP connection is ready; null until then. */
function useReadyEnvironmentId(): EnvironmentId {
  const environmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(environmentId);
  return Option.isSome(prepared) ? environmentId : null;
}

function summary(provider: ProviderStatus): string {
  const parts = [STATE_VIEW[provider.state].label];
  if (provider.disabled) parts.push("Off");
  if (provider.accounts.length > 1) parts.push(`${provider.accounts.length} accounts`);
  return parts.join(" · ");
}

export function RubatoProvidersSettingsPanel() {
  const environmentId = useReadyEnvironmentId();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(DISPLAY_ORDER[0]!);
  const loadingRef = useRef(false);
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });

  const loadStatus = useCallback(async () => {
    if (environmentId === null || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    try {
      setStatus(await rubatoAuth.status(environmentId));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [environmentId]);

  // A new or removed account changes which models the Rubato catalogue offers.
  const refreshModels = useCallback(() => {
    if (environmentId === null) return;
    void refreshServerProviders({ environmentId, input: { refreshModels: true } });
  }, [environmentId, refreshServerProviders]);
  const effort = useEffortSettings(environmentId, refreshModels);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const serverProviders = useAtomValue(primaryServerProvidersAtom);
  const settings = usePrimarySettings();

  const agyEntries = useMemo(
    () =>
      Object.entries(settings.providerInstances ?? {})
        .filter(([, instance]) => instance?.driver === ANTIGRAVITY_DRIVER)
        .toSorted(([leftId], [rightId]) => {
          if (leftId === "agy-rubato-lead") return -1;
          if (rightId === "agy-rubato-lead") return 1;
          return leftId.localeCompare(rightId);
        }),
    [settings.providerInstances],
  );

  const agySummary = useMemo((): { state: ConnectionState; text: string; disabled: boolean } => {
    const liveById = new Map<string, ServerProvider>(serverProviders.map((provider) => [provider.instanceId, provider]));
    const { connected, total, off } = agyAccountsSummary(agyAccounts(agyEntries, liveById));
    const state: ConnectionState = connected > 0 ? "connected" : "absent";
    const parts = [STATE_VIEW[state].label];
    if (off) parts.push("Off");
    if (total > 1) parts.push(`${total} accounts`);
    return { state, text: parts.join(" · "), disabled: off };
  }, [agyEntries, serverProviders]);

  const navItems = useMemo(() => {
    const rank = (id: string) => {
      const index = DISPLAY_ORDER.indexOf(id);
      return index < 0 ? DISPLAY_ORDER.length : index;
    };
    const items: Array<
      | { kind: "rubato"; id: string; provider: ProviderStatus }
      | { kind: "antigravity-acp"; id: string }
    > = [
      ...(status?.providers ?? []).map((provider) => ({ kind: "rubato" as const, id: provider.id, provider })),
      { kind: "antigravity-acp" as const, id: ANTIGRAVITY_ACP_NAV_ID },
    ];
    return items.toSorted((a, b) => rank(a.id) - rank(b.id));
  }, [status]);
  const selectedItem = navItems.find((item) => item.id === selectedId) ?? navItems[0];

  return (
    <SettingsPageContainer>
      <EffortDefaultSection effort={effort} />
      <SettingsSection
        id="rubato-providers"
        title="Providers"
        variant="plain"
        headerAction={
          <Button
            size="xs"
            variant="ghost"
            disabled={loading || environmentId === null}
            onClick={() => {
              void loadStatus();
              refreshModels();
            }}
          >
            {loading ? <Spinner className="size-3.5" /> : <RefreshCwIcon className="size-3.5" />}
            Refresh
          </Button>
        }
      >
        {error ? (
          <SettingsGroup>
            <SettingsRow title="Could not read provider accounts" description={error} />
          </SettingsGroup>
        ) : null}
        {status === null && !error ? (
          <SettingsGroup>
            <SettingsRow title="Reading provider accounts" control={<Spinner className="size-4" />} />
          </SettingsGroup>
        ) : null}
        {selectedItem ? (
          <SettingsGroup divided={false} className="overflow-hidden md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
            <nav
              aria-label="Providers"
              className="divide-y divide-border/50 border-b border-border/60 bg-muted/10 md:border-r md:border-b-0"
            >
              {navItems.map((item) => {
                const isSelected = item.id === selectedItem.id;
                const isAgy = item.kind === "antigravity-acp";
                const label = isAgy ? "Antigravity ACP" : displayName(item.provider);
                const sub = isAgy ? agySummary.text : summary(item.provider);
                const dot = isAgy ? STATE_VIEW[agySummary.state].dot : STATE_VIEW[item.provider.state].dot;
                const dimmed = isAgy ? agySummary.disabled : item.provider.disabled;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    aria-current={isSelected ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/40",
                      isSelected && "bg-accent/60",
                      dimmed && "opacity-60",
                    )}
                  >
                    <ProviderIcon id={item.id} className="size-5" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{label}</span>
                      <span className="block truncate text-xs text-muted-foreground">{sub}</span>
                    </span>
                    <span className={cn("size-2 shrink-0 rounded-full", dot)} aria-hidden />
                  </button>
                );
              })}
            </nav>
            {selectedItem.kind === "antigravity-acp" ? (
              environmentId !== null ? (
                <AntigravityAcpDetail
                  environmentId={environmentId}
                  entries={agyEntries}
                  serverProviders={serverProviders}
                  onChanged={refreshModels}
                />
              ) : (
                <div className="min-w-0 p-4 text-sm text-muted-foreground">Connecting to environment…</div>
              )
            ) : (
              <ProviderDetail
                key={selectedItem.id}
                environmentId={environmentId}
                provider={selectedItem.provider}
                setupToken={status?.setupToken ?? null}
                effort={effort}
                onChanged={() => {
                  void loadStatus();
                  refreshModels();
                }}
              />
            )}
          </SettingsGroup>
        ) : null}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function ProviderDetail({
  environmentId,
  provider,
  setupToken,
  effort,
  onChanged,
}: {
  environmentId: EnvironmentId;
  provider: ProviderStatus;
  setupToken: AuthStatus["setupToken"] | null;
  effort: EffortState;
  onChanged: () => void;
}) {
  const [job, setJob] = useState<LoginJob | null>(null);
  const [switching, setSwitching] = useState(false);
  const [balancing, setBalancing] = useState(false);
  const name = displayName(provider);
  const enabled = provider.disabled !== true;

  const setEnabled = async (next: boolean) => {
    setSwitching(true);
    try {
      await rubatoAuth.setEnabled(environmentId, provider.id, next);
      onChanged();
    } catch (error) {
      reportError(`Could not turn ${name} ${next ? "on" : "off"}`, error);
    } finally {
      setSwitching(false);
    }
  };

  const start = async (method: LoginMethod) => {
    try {
      setJob(await rubatoAuth.login(environmentId, provider.id, method));
    } catch (error) {
      reportError(`Could not start ${name} sign-in`, error);
    }
  };

  const setLoadBalancing = async (next: boolean) => {
    setBalancing(true);
    try {
      await rubatoAuth.setLoadBalancing(environmentId, provider.id, next);
      onChanged();
    } catch (error) {
      reportError("Could not change account load balancing", error);
    } finally {
      setBalancing(false);
    }
  };

  return (
    <div className="min-w-0 space-y-6 p-4">
      <div className="flex items-center gap-3">
        <ProviderIcon id={provider.id} className="size-6" />
        <h3 className="flex-1 text-base font-medium">{name}</h3>
        <Badge variant={STATE_VIEW[provider.state].badge}>{STATE_VIEW[provider.state].label}</Badge>
      </div>

      <SettingsGroup>
        <SettingsRow
          title="Use this provider"
          description={
            enabled
              ? "Off hides its models from the model pickers and from the models the main session can launch as agents and teammates. The login stays."
              : `${name} is off. Its login stays; its models are out of the pickers and the agent lists until you turn it back on.`
          }
          control={
            <Switch
              checked={enabled}
              disabled={switching}
              onCheckedChange={(checked) => void setEnabled(Boolean(checked))}
              aria-label={`Use ${name}`}
            />
          }
        />
      </SettingsGroup>

      {provider.id === "anthropic" ? (
        <SettingsGroup>
          <SettingsRow
            title="Account load balancing"
            description="On assigns new sessions by remaining quota and time to reset. Off uses the regular model, [sub], or pinned account for new sessions. Each session keeps its first account, even after reconnecting or hitting a limit. Start a new session to change accounts."
            control={
              <Switch
                checked={provider.loadBalancing === true}
                disabled={balancing}
                onCheckedChange={(checked) => void setLoadBalancing(Boolean(checked))}
                aria-label="Account load balancing"
              />
            }
          />
        </SettingsGroup>
      ) : null}

      <div className="space-y-2">
        <h4 className="px-1 text-sm text-foreground/70">Accounts</h4>
        <SettingsGroup>
          {provider.accounts.length === 0 ? (
            <SettingsRow title="No account yet" description={`Connect ${name} below to use its models in Rubato.`} />
          ) : (
            provider.accounts.toSorted((a, b) => rubatoAccountOrder(a.modelSuffix) - rubatoAccountOrder(b.modelSuffix)).map((account) => (
              <AccountRow
                key={account.name}
                environmentId={environmentId}
                provider={provider}
                account={account}
                onChanged={onChanged}
              />
            ))
          )}
        </SettingsGroup>
        {provider.accounts.length > 1 ? (
          <p className="px-1 text-xs text-muted-foreground">
            {provider.id === "anthropic"
              ? "To use another account, pick a [sub] model or pin an account before starting a new session."
              : "Pick a [sub] model for another account, or pin an account to use only that one."}
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <h4 className="px-1 text-sm text-foreground/70">Connect</h4>
        {job ? (
          <LoginFlow
            environmentId={environmentId}
            job={job}
            onJob={setJob}
            onFinished={(finished) => {
              if (finished.status === "done") {
                toastManager.add({ type: "success", title: `${name} connected`, description: finished.message ?? undefined });
                setJob(null);
                onChanged();
              }
            }}
            onClose={() => setJob(null)}
          />
        ) : (
          <SettingsGroup>
            <div className="flex flex-wrap gap-2 p-4">
              {provider.methods.map((method) => (
                <Button key={method} size="sm" variant={method === provider.methods[0] ? "default" : "outline"} onClick={() => void start(method)}>
                  {METHOD_LABEL[method]}
                </Button>
              ))}
            </div>
            {provider.id === "anthropic" ? (
              <p className="px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                Browser sign-in keeps an OAuth account that renews itself. A setup-token is a one-year token from{" "}
                <code className="rounded bg-muted px-1">claude setup-token</code>
                {setupToken ? (
                  <>
                    {" "}and is saved to <code className="rounded bg-muted px-1">{setupToken.path}</code>, not to auth.json
                  </>
                ) : null}
                . Both can be connected at once.
              </p>
            ) : null}
          </SettingsGroup>
        )}
      </div>

      <ProviderModels providerId={provider.id} name={name} effort={effort} />
    </div>
  );
}

const noAccountNameSettingsAtom = Atom.make<{ readonly rubatoAccountNames?: Readonly<Record<string, string>> } | null>(null);

function useRubatoAccountNames(environmentId: EnvironmentId) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noAccountNameSettingsAtom,
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "account name update",
    reportFailure: true,
  });
  const names = settings?.rubatoAccountNames;
  const saveName = useCallback(
    async (key: string, rawName: string): Promise<string | null> => {
      if (!environmentId) return null;
      const normalized = normalizeAccountName(rawName);
      await update({
        environmentId,
        input: { patch: { rubatoAccountNames: { [key]: normalized } } },
      });
      return normalized;
    },
    [environmentId, update],
  );
  return { names, saveName };
}

function EditableAccountName({
  name,
  fallback,
  disabled,
  onSave,
}: {
  readonly name: string;
  readonly fallback: string;
  readonly disabled?: boolean;
  readonly onSave: (rawName: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);

  const open = () => {
    setDraft(name);
    setEditing(true);
  };

  const commit = async () => {
    setSaving(true);
    try {
      await onSave(draft);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-1">
        <span>{name}</span>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={disabled}
          onClick={open}
          aria-label={`Rename ${name}`}
          title={`Rename ${name}`}
          className="size-5 text-muted-foreground hover:text-foreground"
        >
          <PencilIcon className="size-3" />
        </Button>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1">
      <Input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={fallback}
        disabled={saving}
        autoFocus
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
          }
        }}
        className="h-6 w-36 px-2 text-xs"
      />
      <Button
        size="icon-xs"
        variant="ghost"
        disabled={saving}
        onClick={() => void commit()}
        aria-label="Save name"
      >
        <CheckIcon className="size-3.5" />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        disabled={saving}
        onClick={() => setEditing(false)}
        aria-label="Cancel rename"
      >
        <XIcon className="size-3.5" />
      </Button>
    </span>
  );
}

function AccountRow({
  environmentId,
  provider,
  account,
  onChanged,
}: {
  environmentId: EnvironmentId;
  provider: ProviderStatus;
  account: ProviderAccount;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<"check" | "pin" | "remove" | null>(null);
  const { names, saveName } = useRubatoAccountNames(environmentId);
  const state = STATE_VIEW[account.state];
  const label = rubatoAccountLabel(account.modelSuffix);
  const nameKey = rubatoAuthAccountNameKey(provider.id, account.name);
  const defaultTitle = label ?? account.name;
  const displayTitle = names?.[nameKey]?.trim() || defaultTitle;

  const run = async (kind: "check" | "pin" | "remove", work: () => Promise<void>) => {
    setBusy(kind);
    try {
      await work();
    } finally {
      setBusy(null);
    }
  };

  const check = () =>
    run("check", async () => {
      try {
        const result = await rubatoAuth.check(environmentId, provider.id, account.name);
        toastManager.add({
          type: result.kind === "ok" ? "success" : result.kind === "unsupported" ? "info" : "warning",
          title: `${account.name}: ${result.kind === "ok" ? "working" : result.kind === "unsupported" ? "no way to check ahead" : "needs attention"}`,
          description: result.message,
        });
        onChanged();
      } catch (error) {
        reportError("Could not check the account", error);
      }
    });

  const pin = () =>
    run("pin", async () => {
      try {
        await rubatoAuth.pin(environmentId, provider.id, account.pinned ? null : account.name);
        onChanged();
      } catch (error) {
        reportError("Could not change the pinned account", error);
      }
    });

  const remove = () =>
    run("remove", async () => {
      if (!(await confirm(`Remove the ${displayName(provider)} account '${account.name}'? You will need to sign in again to use it.`))) return;
      try {
        await rubatoAuth.remove(environmentId, provider.id, account.name);
        onChanged();
      } catch (error) {
        reportError("Could not remove the account", error);
      }
    });

  return (
    <SettingsRow
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <EditableAccountName
            name={displayTitle}
            fallback={defaultTitle}
            disabled={busy !== null}
            onSave={async (rawName) => {
              await saveName(nameKey, rawName);
              onChanged();
            }}
          />
          {account.modelSuffix ? <Badge variant="outline">[{account.modelSuffix.slice(1)}]</Badge> : null}
          {account.type ? <Badge variant="outline">{TYPE_LABEL[account.type] ?? account.type}</Badge> : null}
          {account.pinned ? <Badge variant="info">Pinned</Badge> : null}
        </span>
      }
      description={
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("size-1.5 rounded-full", state.dot)} aria-hidden />
          {label ? `${account.name} · ` : null}{state.label}
          {account.source === "setup-token" ? " · replace it by pasting a new token" : null}
          {account.source === "env" ? " · from an environment variable" : null}
        </span>
      }
      control={
        <div className="flex items-center gap-1">
          <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => void check()}>
            {busy === "check" ? <Spinner className="size-3.5" /> : <CheckIcon className="size-3.5" />}
            Check
          </Button>
          {provider.accounts.length > 1 ? (
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy !== null}
              aria-label={account.pinned ? "Unpin account" : "Use only this account"}
              title={account.pinned ? "Unpin account" : "Use only this account"}
              onClick={() => void pin()}
            >
              {account.pinned ? <PinOffIcon /> : <PinIcon />}
            </Button>
          ) : null}
          {account.removable ? (
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy !== null}
              aria-label="Remove account"
              title="Remove account"
              onClick={() => void remove()}
            >
              <Trash2Icon />
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function LoginFlow({
  environmentId,
  job,
  onJob,
  onFinished,
  onClose,
}: {
  environmentId: EnvironmentId;
  job: LoginJob;
  onJob: (job: LoginJob) => void;
  onFinished: (job: LoginJob) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const openedUrl = useRef<string | null>(null);
  const running = job.status === "running";
  const promptId = job.prompt?.id ?? null;

  // Poll while the CLI works; a login waits on the browser for as long as the person takes.
  useEffect(() => {
    if (!running) {
      onFinished(job);
      return;
    }
    const timer = window.setInterval(() => {
      rubatoAuth.loginState(environmentId, job.id).then(onJob, (error: unknown) => {
        window.clearInterval(timer);
        reportError("Lost track of the sign-in", error);
        onClose();
      });
    }, 800);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, job.id, environmentId]);

  // The terminal login opens the browser by itself; so does this one, once per URL.
  useEffect(() => {
    const url = job.authUrl?.url ?? job.deviceCode?.verificationUri;
    if (!url || openedUrl.current === url) return;
    openedUrl.current = url;
    openLink(url);
  }, [job.authUrl?.url, job.deviceCode?.verificationUri]);

  useEffect(() => setValue(""), [promptId]);

  const answer = async (reply: string) => {
    if (promptId === null) return;
    setSending(true);
    try {
      onJob(await rubatoAuth.answer(environmentId, job.id, promptId, reply));
    } catch (error) {
      reportError("Could not send the answer", error);
    } finally {
      setSending(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) void answer(value);
  };
  const cancel = async () => {
    try {
      onJob(await rubatoAuth.cancel(environmentId, job.id));
    } catch {
      onClose();
    }
  };

  const prompt = job.prompt;
  return (
    <SettingsGroup>
      <div className="space-y-4 p-4">
        {job.authUrl ? (
          <div className="space-y-2">
            <p className="text-sm">{job.authUrl.instructions ?? "Finish signing in in your browser."}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => openLink(job.authUrl!.url)}>
                <ExternalLinkIcon className="size-3.5" />
                Open sign-in page
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(job.authUrl!.url).then(() => setCopied(true));
                }}
              >
                {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                {copied ? "Copied" : "Copy link"}
              </Button>
            </div>
          </div>
        ) : null}

        {job.deviceCode ? (
          <div className="space-y-2">
            <p className="text-sm">Enter this code on the verification page:</p>
            <div className="flex flex-wrap items-center gap-3">
              <code className="rounded-md bg-muted px-3 py-1.5 font-mono text-lg tracking-widest">{job.deviceCode.userCode}</code>
              <Button size="sm" variant="outline" onClick={() => openLink(job.deviceCode!.verificationUri)}>
                <ExternalLinkIcon className="size-3.5" />
                Open verification page
              </Button>
            </div>
          </div>
        ) : null}

        {prompt && running ? (
          prompt.kind === "select" && prompt.options ? (
            <div className="space-y-2">
              <p className="text-sm">{prompt.message}</p>
              <div className="flex flex-wrap gap-2">
                {prompt.options.map((option, index) => (
                  <Button
                    key={option.id}
                    size="sm"
                    variant={index === 0 ? "default" : "outline"}
                    disabled={sending}
                    onClick={() => void answer(option.id)}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <form className="space-y-2" onSubmit={submit}>
              <p className="whitespace-pre-line text-sm text-muted-foreground">
                {prompt.kind === "manual_code"
                  ? "If the browser is on another device, paste the code or the final redirect URL here."
                  : prompt.message}
              </p>
              <div className="flex gap-2">
                <Input
                  autoFocus={prompt.kind !== "manual_code"}
                  type={prompt.kind === "secret" ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={prompt.placeholder ?? undefined}
                  value={value}
                  onChange={(event) => setValue(event.currentTarget.value)}
                  className="flex-1"
                />
                <Button size="sm" type="submit" disabled={sending || !value.trim()}>
                  {prompt.kind === "secret" ? "Save" : "Submit"}
                </Button>
              </div>
            </form>
          )
        ) : null}

        {running && !prompt && !job.authUrl && !job.deviceCode ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-3.5" /> Starting…
          </p>
        ) : null}
        {job.info.length > 0 && running ? (
          <p className="text-xs text-muted-foreground">{job.info.at(-1)}</p>
        ) : null}

        {!running && job.status !== "done" ? (
          <p className={cn("text-sm", job.status === "error" ? "text-destructive" : "text-muted-foreground")}>
            {job.status === "cancelled" ? "Sign-in cancelled." : (job.message ?? "Sign-in failed.")}
          </p>
        ) : null}

        <div className="flex justify-end">
          {running ? (
            <Button size="sm" variant="ghost" onClick={() => void cancel()}>
              Cancel
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
          )}
        </div>
      </div>
    </SettingsGroup>
  );
}

/** The provider's models in the Rubato picker: how hard each thinks, and the one T3 setting worth keeping, visibility. */
function ProviderModels({ providerId, name, effort }: { providerId: string; name: string; effort: EffortState }) {
  const serverProviders = useAtomValue(primaryServerProvidersAtom);
  const settings = usePrimarySettings();
  const rubato = serverProviders.find((provider) => provider.driver === RUBATO_DRIVER);
  const models = (rubato?.models ?? []).filter((model: ServerProviderModel) => model.slug.startsWith(`${providerId}/`));
  if (!rubato) return null;
  const instanceId = rubato.instanceId as ProviderInstanceId;
  const preferences = settings.providerModelPreferences?.[instanceId] ?? { hiddenModels: [], modelOrder: [] };
  const hidden = new Set(preferences.hiddenModels);

  const setShown = (slug: string, shown: boolean) => {
    const next = new Set(hidden);
    if (shown) next.delete(slug);
    else next.add(slug);
    void updateClientSettings({
      providerModelPreferences: {
        ...settings.providerModelPreferences,
        [instanceId]: { hiddenModels: [...next], modelOrder: [...preferences.modelOrder] },
      },
    });
  };

  return (
    <div className="space-y-2">
      <h4 className="px-1 text-sm text-foreground/70">Models in the picker</h4>
      <SettingsGroup>
        {models.length === 0 ? (
          <SettingsRow
            title="No models listed"
            description={`${name} models appear here once an account is connected and the list is refreshed.`}
          />
        ) : (
          models.map((model: ServerProviderModel) => (
            <SettingsRow
              key={model.slug}
              title={model.name}
              description={<code className="text-xs">{model.slug}</code>}
              control={
                <div className="flex items-center gap-3">
                  <ModelEffortControl slug={model.slug} name={model.name} capabilities={model.capabilities} effort={effort} />
                  <Switch
                    checked={!hidden.has(model.slug)}
                    onCheckedChange={(checked) => setShown(model.slug, Boolean(checked))}
                    aria-label={`Show ${model.name} in the model picker`}
                  />
                </div>
              }
            />
          ))
        )}
      </SettingsGroup>
    </div>
  );
}

const AGY_STATE_VIEW: Record<AgyAccountState, { badge: ConnectionState; text: string }> = {
  connected: { badge: "connected", text: "Connected" },
  checking: { badge: "stale", text: "Checking…" },
  signin: { badge: "stale", text: "Sign in" },
  absent: { badge: "absent", text: "Not connected" },
  off: { badge: "absent", text: "Off" },
};

function agyBinaryPathOf(entries: ReadonlyArray<readonly [string, ProviderInstanceConfig]>): string {
  for (const [, instance] of entries) {
    const config = instance.config as { readonly binaryPath?: unknown } | undefined;
    if (typeof config?.binaryPath === "string" && config.binaryPath.trim().length > 0) {
      return config.binaryPath.trim();
    }
  }
  return "";
}

function nextAgyAccountSlot(existingIds: ReadonlySet<string>): { id: string; defaultLabel: string } {
  if (!existingIds.has("agy-rubato-lead-sub")) {
    return { id: "agy-rubato-lead-sub", defaultLabel: "Antigravity [sub]" };
  }
  for (let index = 2; index < 100; index += 1) {
    const id = `agy-rubato-lead-sub${index}`;
    if (!existingIds.has(id)) {
      return { id, defaultLabel: `Antigravity [sub${index}]` };
    }
  }
  const suffix = Date.now().toString(36);
  return { id: `agy-rubato-lead-${suffix}`, defaultLabel: `Antigravity [${suffix}]` };
}

/** A free instance id for `agent` on the login `base` names: ASCII as typed, else its code points. */
function agyAgentInstanceId(base: string, agent: string, existingIds: ReadonlySet<string>): string {
  const ascii = agent.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  const part = ascii || [...agent].map((char) => char.codePointAt(0)!.toString(36)).join("");
  const stem = `${base}-${part}`.slice(0, 60);
  if (!existingIds.has(stem)) return stem;
  for (let index = 2; ; index += 1) {
    if (!existingIds.has(`${stem}${index}`)) return `${stem}${index}`;
  }
}

function AntigravityAcpDetail({
  environmentId,
  entries,
  serverProviders,
  onChanged,
}: {
  environmentId: ReadyEnvironmentId;
  entries: ReadonlyArray<readonly [string, ProviderInstanceConfig]>;
  serverProviders: ReadonlyArray<ServerProvider>;
  onChanged: () => void;
}) {
  const persistInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const { names: accountNames, saveName } = useRubatoAccountNames(environmentId);
  const detectedBinary = agyBinaryPathOf(entries);
  const [label, setLabel] = useState("");
  const [binaryPath, setBinaryPath] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const liveById = useMemo(
    () => new Map(serverProviders.map((provider) => [provider.instanceId, provider])),
    [serverProviders],
  );
  const existingIds = useMemo(() => new Set(entries.map(([id]) => id)), [entries]);
  const nextSlot = useMemo(() => nextAgyAccountSlot(existingIds), [existingIds]);

  const toggleEnabled = async (id: string, instance: ProviderInstanceConfig, enabled: boolean) => {
    setBusyId(id);
    try {
      const result = await persistInstance({
        operation: "upsert",
        instanceId: ProviderInstanceId.make(id),
        instance: { ...instance, enabled },
      });
      if (result._tag !== "Success") {
        reportError("Could not update Antigravity", "Settings update failed.");
        return;
      }
      onChanged();
    } catch (error) {
      reportError("Could not update Antigravity", error);
    } finally {
      setBusyId(null);
    }
  };

  // An isolated login goes with the other agents that run on it; the sign-in's holder goes last.
  const removeAccount = async (id: string, name: string, alsoIds: ReadonlyArray<string> = []) => {
    if (!(await confirm(`Remove ${name}?`))) return;
    setBusyId(id);
    try {
      for (const instanceId of [...alsoIds, id]) {
        const result = await persistInstance({
          operation: "remove",
          instanceId: ProviderInstanceId.make(instanceId),
        });
        if (result._tag !== "Success") {
          reportError("Could not remove from Antigravity", "Settings update failed.");
          return;
        }
      }
      toastManager.add({ type: "info", title: `Removed ${name}` });
      onChanged();
    } catch (error) {
      reportError("Could not remove from Antigravity", error);
    } finally {
      setBusyId(null);
    }
  };

  const addAccount = async (event: FormEvent) => {
    event.preventDefault();
    const resolvedBinary = detectedBinary || binaryPath.trim();
    if (!resolvedBinary) {
      reportError("Official agy path required", "Install official agy and enter its full path (for example ~/.local/bin/agy).");
      return;
    }
    const displayName = label.trim() || nextSlot.defaultLabel;
    setAdding(true);
    try {
      const instance: ProviderInstanceConfig = {
        driver: ProviderDriverKind.make(ANTIGRAVITY_DRIVER),
        displayName,
        enabled: true,
        environment: [
          { name: LOCAL_AGY_AGENT_ENV, value: "rubato-lead", sensitive: false },
          { name: LOCAL_AGY_ISOLATED_ENV, value: "1", sensitive: false },
        ],
        config: {
          authMethod: "oauth-personal",
          binaryPath: resolvedBinary,
        },
      };
      const result = await persistInstance({
        operation: "create",
        instanceId: ProviderInstanceId.make(nextSlot.id),
        instance,
      });
      if (result._tag !== "Success") {
        reportError("Could not add Antigravity account", "Settings update failed.");
        return;
      }
      setLabel("");
      toastManager.add({
        type: "success",
        title: `Added ${displayName}`,
        description: "Click Sign in below to connect a Google account in your browser.",
      });
      onChanged();
    } catch (error) {
      reportError("Could not add Antigravity account", error);
    } finally {
      setAdding(false);
    }
  };

  const accounts = agyAccounts(entries, liveById);
  // Every agy agent some account runs; each account can add the ones it lacks.
  const knownAgents = [
    ...new Set(accounts.flatMap((account) => account.prompts.flatMap((prompt) => (prompt.agent ? [prompt.agent] : [])))),
  ];

  const addAgent = async (account: AgyAccount, agent: string) => {
    const holder = entries.find(([id]) => id === (account.isolated ? account.key : account.prompts[0]?.instanceId))?.[1];
    const holderConfig = holder?.config as { readonly binaryPath?: unknown } | undefined;
    const resolvedBinary =
      (typeof holderConfig?.binaryPath === "string" && holderConfig.binaryPath.trim()) || detectedBinary;
    if (!resolvedBinary) {
      reportError("Official agy path required", "Install official agy and enter its full path (for example ~/.local/bin/agy).");
      return;
    }
    const instanceId = agyAgentInstanceId(account.isolated ? account.key : "agy", agent, existingIds);
    setBusyId(instanceId);
    try {
      const result = await persistInstance({
        operation: "create",
        instanceId: ProviderInstanceId.make(instanceId),
        instance: {
          driver: ProviderDriverKind.make(ANTIGRAVITY_DRIVER),
          displayName: agent,
          enabled: true,
          environment: [
            { name: LOCAL_AGY_AGENT_ENV, value: agent, sensitive: false },
            ...(account.isolated
              ? [
                  { name: LOCAL_AGY_ISOLATED_ENV, value: "1", sensitive: false },
                  { name: LOCAL_AGY_LOGIN_ENV, value: account.key, sensitive: false },
                ]
              : []),
          ],
          config: { authMethod: "oauth-personal", binaryPath: resolvedBinary },
        },
      });
      if (result._tag !== "Success") {
        reportError("Could not update Antigravity", "Settings update failed.");
        return;
      }
      onChanged();
    } catch (error) {
      reportError("Could not update Antigravity", error);
    } finally {
      setBusyId(null);
    }
  };
  const headerBadge: ConnectionState = agyAccountsSummary(accounts).connected > 0 ? "connected" : "absent";
  const promptCount = accounts.reduce((sum, account) => sum + account.prompts.length, 0);

  const promptRow = (account: AgyAccount, prompt: AgyAccount["prompts"][number]) => {
    const instance = entries.find(([id]) => id === prompt.instanceId)?.[1];
    if (!instance) return null;
    return (
      <SettingsRow
        key={prompt.instanceId}
        title={<span className="pl-3">{prompt.name}</span>}
        description={
          <span className="flex flex-wrap items-center gap-1 pl-3">
            <span>System prompt</span>
            {prompt.agent ? <code className="rounded bg-muted px-1">{prompt.agent}</code> : null}
          </span>
        }
        control={
          <div className="flex items-center gap-2">
            <Switch
              checked={prompt.enabled}
              disabled={busyId === prompt.instanceId}
              onCheckedChange={(checked) => void toggleEnabled(prompt.instanceId, instance, Boolean(checked))}
              aria-label={`Use ${prompt.name}`}
            />
            {account.isolated && prompt.instanceId === account.key ? null : (
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={busyId === prompt.instanceId}
                onClick={() => void removeAccount(prompt.instanceId, prompt.name)}
                aria-label={`Remove ${prompt.name}`}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            )}
          </div>
        }
      />
    );
  };

  return (
    <div className="min-w-0 space-y-6 p-4">
      <div className="flex items-center gap-3">
        <ProviderIcon id={ANTIGRAVITY_ACP_NAV_ID} className="size-6" />
        <h3 className="flex-1 text-base font-medium">Antigravity ACP</h3>
        <Badge variant={STATE_VIEW[headerBadge].badge}>{STATE_VIEW[headerBadge].label}</Badge>
      </div>

      <div className="space-y-3">
        <h4 className="px-1 text-sm text-foreground/70">Accounts</h4>
        {accounts.length === 0 ? (
          <SettingsGroup>
            <SettingsRow
              title="No Antigravity account yet"
              description="Add a Google account below to run Gemini through official agy ACP."
            />
          </SettingsGroup>
        ) : (
          accounts.map((account) => {
            const view = AGY_STATE_VIEW[account.state];
            const isolatedId = account.isolated ? account.key : null;
            const missingAgents = knownAgents.filter(
              (agent) => !account.prompts.some((prompt) => prompt.agent === agent),
            );
            const live = isolatedId ? liveById.get(isolatedId as ProviderInstanceId) : undefined;
            const defaultName = account.name ?? "agy CLI login";
            const name = accountNames?.[account.key]?.trim() || defaultName;
            const renameAgyAccount = async (rawName: string) => {
              const normalized = await saveName(account.key, rawName);
              if (isolatedId && normalized) {
                const existing = entries.find(([id]) => id === isolatedId)?.[1];
                if (existing) {
                  await persistInstance({
                    operation: "upsert",
                    instanceId: ProviderInstanceId.make(isolatedId),
                    instance: { ...existing, displayName: normalized },
                  });
                }
              }
              onChanged();
            };
            return (
              <SettingsGroup key={account.key}>
                <SettingsRow
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      <EditableAccountName
                        name={name}
                        fallback={defaultName}
                        disabled={busyId === isolatedId}
                        onSave={renameAgyAccount}
                      />
                      <Badge variant="outline">{account.isolated ? "Google OAuth" : "agy CLI"}</Badge>
                      <Badge variant={STATE_VIEW[view.badge].badge}>{view.text}</Badge>
                    </span>
                  }
                  description={
                    account.models.length > 0
                      ? account.models.join(" · ")
                      : account.isolated
                        ? "Its own Google sign-in, sharing your Rubato skills and MCP tools."
                        : "Uses the login your official agy CLI already holds."
                  }
                  control={
                    isolatedId ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={busyId === isolatedId}
                        onClick={() =>
                          void removeAccount(
                            isolatedId,
                            name,
                            account.prompts.flatMap((prompt) =>
                              prompt.instanceId === isolatedId ? [] : [prompt.instanceId],
                            ),
                          )
                        }
                        aria-label={`Remove ${name}`}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : undefined
                  }
                />
                {account.prompts.map((prompt) => promptRow(account, prompt))}
                {missingAgents.length > 0 ? (
                  <SettingsRow
                    title={<span className="pl-3 text-muted-foreground">Add system prompt</span>}
                    control={
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        {missingAgents.map((agent) => (
                          <Button
                            key={agent}
                            size="xs"
                            variant="outline"
                            disabled={busyId !== null}
                            onClick={() => void addAgent(account, agent)}
                          >
                            <PlusIcon className="size-3" />
                            {agent}
                          </Button>
                        ))}
                      </div>
                    }
                  />
                ) : null}
                {isolatedId && account.state !== "off" && live ? (
                  <ProviderAuthenticationSection
                    environmentId={environmentId}
                    environmentLabel="this machine"
                    instanceId={ProviderInstanceId.make(isolatedId)}
                    provider={agySignInView(account, live)}
                    readOnly={false}
                  />
                ) : null}
              </SettingsGroup>
            );
          })
        )}
        {promptCount > 1 ? (
          <p className="px-1 text-xs text-muted-foreground">
            The composer&apos;s model picker shows each account once and lets you pick its system prompt there before starting a new thread.
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <h4 className="px-1 text-sm text-foreground/70">Add account</h4>
        <SettingsGroup>
          <form onSubmit={(event) => void addAccount(event)} className="space-y-3 p-4">
            <div className="space-y-1.5">
              <label htmlFor="agy-account-label" className="text-xs font-medium text-foreground/80">
                Account name (optional)
              </label>
              <Input
                id="agy-account-label"
                size="sm"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={nextSlot.defaultLabel}
                disabled={adding}
              />
            </div>
            {!detectedBinary ? (
              <div className="space-y-1.5">
                <label htmlFor="agy-binary-path" className="text-xs font-medium text-foreground/80">
                  Official agy binary path
                </label>
                <Input
                  id="agy-binary-path"
                  size="sm"
                  value={binaryPath}
                  onChange={(event) => setBinaryPath(event.target.value)}
                  placeholder="/Users/you/.local/bin/agy"
                  disabled={adding}
                />
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" disabled={adding}>
                {adding ? <Spinner className="size-3.5" /> : <PlusIcon className="size-3.5" />}
                Add Google account
              </Button>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Signs in another Google account through your official agy CLI. It runs the Rubato lead system prompt with your skills and MCP tools.
            </p>
          </form>
        </SettingsGroup>
      </div>
    </div>
  );
}
