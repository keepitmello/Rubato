import { useAtomValue } from "@effect/atom-react";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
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
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { rubatoAccountLabel, rubatoAccountOrder } from "../../rubatoAccountLabel";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { RubatoInactiveRow, RubatoInactiveSection, RubatoStatusTag, type RubatoStatusTone } from "./RubatoSettingsPatterns";
import { SettingsGroup } from "./SettingsGroup";
import { agyAccounts, agySignInView, type AgyAccount, type AgyAccountState } from "@t3tools/shared/rubatoAgyAccounts";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { EffortDefaultSection, ModelEffortControl, useEffortSettings, type EffortState } from "./RubatoEffortSettings";
import { SettingsPageContainer, SettingsRow, useSettingsSearchTarget } from "./settingsLayout";

type EnvironmentId = ReturnType<typeof usePrimaryEnvironmentId>;
type ReadyEnvironmentId = NonNullable<EnvironmentId>;
type AgyEntries = ReadonlyArray<readonly [string, ProviderInstanceConfig]>;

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

const STATE_VIEW: Record<ConnectionState, { label: string; tone: RubatoStatusTone }> = {
  connected: { label: "Connected", tone: "success" },
  stale: { label: "Sign in again", tone: "warning" },
  blocked: { label: "Blocked · sign in again", tone: "warning" },
  absent: { label: "Not connected", tone: "outline" },
};

/** Footer captions under a card sit on the rows' 16px text axis. */
const CAPTION_CLASS = "px-4 text-xs leading-relaxed text-muted-foreground";
/** A disclosure row: label left, muted count and chevron right, on the card's row rhythm. */
const DISCLOSURE_ROW_CLASS =
  "flex min-h-10 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-[13px] text-foreground transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
/** Rows stacked outside a card's direct children get the card's inset 0.5px divider above each. */
const ROWS_DIVIDED_ALL =
  "*:relative *:before:pointer-events-none *:before:absolute *:before:inset-x-4 *:before:top-0 *:before:h-[0.5px] *:before:bg-(--rb-hairline)";
/** The same divider, only between rows. */
const ROWS_DIVIDED_BETWEEN =
  "*:not-first:relative *:not-first:before:pointer-events-none *:not-first:before:absolute *:not-first:before:inset-x-4 *:not-first:before:top-0 *:not-first:before:h-[0.5px] *:not-first:before:bg-(--rb-hairline)";

/** Secondary status text: muted, except a sign-in that needs the person. */
function stateTextClass(tone: RubatoStatusTone): string | undefined {
  return tone === "warning" ? "text-warning-foreground" : undefined;
}

/** Status pieces as their own spans, so each reads in the interface language on its own. */
function StatusParts({ parts }: { readonly parts: ReadonlyArray<{ readonly text: string; readonly className?: string | undefined; readonly name?: boolean; readonly title?: string | undefined }> }) {
  // The separator trails its part, so a wrapped line starts with words rather than a dot.
  return (
    <>
      {parts.map((part, index) => (
        <span key={`${index}-${part.text}`} className="inline-flex min-w-0 items-center gap-1">
          <span className={cn("truncate", part.className)} translate={part.name ? "no" : undefined} title={part.title}>
            {part.text}
          </span>
          {index < parts.length - 1 ? <span aria-hidden>·</span> : null}
        </span>
      ))}
    </>
  );
}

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

/** Each provider's brand mark, drawn monochrome so the page reads as one calm surface. */
function ProviderIcon({ id, className }: { id: string; className?: string }) {
  const iconId = id === ANTIGRAVITY_ACP_NAV_ID ? "google-antigravity" : id;
  const Icon = iconForProviderModel(RUBATO_DRIVER as never, { slug: `${iconId}/_` });
  return Icon ? <Icon className={cn("size-4 shrink-0 grayscale", className)} aria-hidden /> : null;
}

/** Where "Add account" lands for a provider: its connect controls. */
function connectTargetId(id: string): string {
  return `rubato-provider-connect-${id}`;
}

function isProviderActive(provider: ProviderStatus): boolean {
  return provider.state !== "absent" && provider.disabled !== true;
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

/** A section header outside its card: brand mark and name left, one control or muted value right. */
function ProviderSectionHeader({ id, name, aside }: { id: string; name: string; aside?: ReactNode }) {
  return (
    <div data-settings-scroll-target="" className="flex min-h-7 items-center justify-between gap-4">
      <h2 className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-foreground">
        <ProviderIcon id={id} />
        <span className="truncate" translate="no">
          {name}
        </span>
      </h2>
      {aside ? <div className="flex shrink-0 items-center gap-2">{aside}</div> : null}
    </div>
  );
}

type PageItem =
  | { readonly kind: "rubato"; readonly id: string; readonly provider: ProviderStatus; readonly active: boolean }
  | { readonly kind: "antigravity-acp"; readonly id: string; readonly active: boolean };

export function RubatoProvidersSettingsPanel() {
  const environmentId = useReadyEnvironmentId();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [inactiveOpen, setInactiveOpen] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [connectRequest, setConnectRequest] = useState<{ readonly id: string; readonly nonce: number } | null>(null);
  const loadingRef = useRef(false);
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const sectionRef = useSettingsSearchTarget<HTMLElement>("rubato-providers");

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
  const onProviderChanged = useCallback(() => {
    void loadStatus();
    refreshModels();
  }, [loadStatus, refreshModels]);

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
  const liveById = useMemo(
    () => new Map<string, ServerProvider>(serverProviders.map((provider) => [provider.instanceId, provider])),
    [serverProviders],
  );
  const agyList = useMemo(() => agyAccounts(agyEntries, liveById), [agyEntries, liveById]);

  const items = useMemo((): PageItem[] => {
    const rank = (id: string) => {
      const index = DISPLAY_ORDER.indexOf(id);
      return index < 0 ? DISPLAY_ORDER.length : index;
    };
    const list: PageItem[] = (status?.providers ?? []).map((provider) => ({
      kind: "rubato" as const,
      id: provider.id,
      provider,
      active: isProviderActive(provider),
    }));
    // Until the first read lands, the one loading row speaks for every provider.
    if (environmentId !== null && (status !== null || error !== null)) {
      list.push({
        kind: "antigravity-acp",
        id: ANTIGRAVITY_ACP_NAV_ID,
        active: agyList.some((account) => account.state !== "off"),
      });
    }
    return list.toSorted((a, b) => rank(a.id) - rank(b.id));
  }, [status, error, environmentId, agyList]);
  const activeItems = items.filter((item) => item.active);
  const inactiveItems = items.filter((item) => !item.active);

  const setItemExpanded = (id: string, open: boolean) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  // "Add account" shows the provider's connect controls wherever it sits, then brings them into view.
  const requestConnect = (id: string) => {
    const item = items.find((entry) => entry.id === id);
    if (item && !item.active) {
      setInactiveOpen(true);
      setItemExpanded(id, true);
    }
    setConnectRequest((current) => ({ id, nonce: (current?.nonce ?? 0) + 1 }));
  };

  useEffect(() => {
    if (!connectRequest) return;
    // Waits out the inactive group's and the disclosure's height transition.
    const timer = window.setTimeout(() => {
      const target = document.getElementById(connectTargetId(connectRequest.id));
      if (!target) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
      const focusable = target.querySelector<HTMLElement>("input") ?? target.querySelector<HTMLElement>("button");
      focusable?.focus({ preventScroll: true });
    }, 260);
    return () => window.clearTimeout(timer);
  }, [connectRequest]);

  const agyNonce = connectRequest?.id === ANTIGRAVITY_ACP_NAV_ID ? connectRequest.nonce : 0;

  const renderBody = (item: PageItem, nested: boolean) =>
    item.kind === "antigravity-acp" ? (
      environmentId !== null ? (
        <AntigravityAcpSection
          environmentId={environmentId}
          entries={agyEntries}
          accounts={agyList}
          liveById={liveById}
          onChanged={refreshModels}
          addRequest={agyNonce}
          nested={nested}
        />
      ) : null
    ) : (
      <ProviderSection
        environmentId={environmentId}
        provider={item.provider}
        setupToken={status?.setupToken ?? null}
        effort={effort}
        onChanged={onProviderChanged}
        nested={nested}
      />
    );

  return (
    <SettingsPageContainer>
      <EffortDefaultSection effort={effort} />
      <section id="rubato-providers" ref={sectionRef} tabIndex={-1} className="space-y-4">
        <div data-settings-scroll-target="" className="flex min-h-7 items-center justify-between gap-4">
          <h2 className="text-[13px] font-semibold text-foreground">Providers</h2>
          <div className="flex shrink-0 items-center gap-1.5">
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
            <Menu>
              <MenuTrigger render={<Button size="xs" variant="outline" disabled={items.length === 0} />}>
                Add account
                <ChevronDownIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end">
                {items.map((item) => (
                  <MenuItem key={item.id} onClick={() => requestConnect(item.id)}>
                    <ProviderIcon id={item.id} />
                    {item.kind === "antigravity-acp" ? (
                      <span>Antigravity account</span>
                    ) : (
                      <span translate="no">{displayName(item.provider)}</span>
                    )}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </div>
        </div>

        {error || status === null ? (
          <SettingsGroup>
            {error ? (
              <SettingsRow title="Could not read provider accounts" description={error} />
            ) : (
              <SettingsRow title="Reading provider accounts" control={<Spinner className="size-4" />} />
            )}
          </SettingsGroup>
        ) : null}

        <div className="flex flex-col gap-(--rb-section-gap)">
          {activeItems.map((item) => (
            <div key={item.id}>{renderBody(item, false)}</div>
          ))}

          {inactiveItems.length > 0 ? (
            <RubatoInactiveSection
              title="Off or not connected"
              count={inactiveItems.length}
              open={inactiveOpen}
              onOpenChange={setInactiveOpen}
            >
              <div className={ROWS_DIVIDED_BETWEEN}>
                {inactiveItems.map((item) => (
                  <InactiveProviderItem
                    key={item.id}
                    item={item}
                    environmentId={environmentId}
                    agyHasAccounts={agyList.length > 0}
                    open={expanded.has(item.id)}
                    onOpenChange={(open) => setItemExpanded(item.id, open)}
                    onChanged={onProviderChanged}
                  >
                    {renderBody(item, true)}
                  </InactiveProviderItem>
                ))}
              </div>
            </RubatoInactiveSection>
          ) : null}
        </div>
      </section>
    </SettingsPageContainer>
  );
}

/** Turning a provider on or off: the login stays, its models leave or rejoin the pickers and agent lists. */
function useProviderEnabled(environmentId: EnvironmentId, provider: ProviderStatus, onChanged: () => void) {
  const [switching, setSwitching] = useState(false);
  const name = displayName(provider);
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
  return { switching, setEnabled };
}

/** One calm row in the inactive group; its trailing control turns it on or opens its connect controls below. */
function InactiveProviderItem({
  item,
  environmentId,
  agyHasAccounts,
  open,
  onOpenChange,
  onChanged,
  children,
}: {
  item: PageItem;
  environmentId: EnvironmentId;
  agyHasAccounts: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
  children: ReactNode;
}) {
  const isAgy = item.kind === "antigravity-acp";
  const name = isAgy ? "Antigravity ACP" : displayName(item.provider);
  const off = isAgy ? agyHasAccounts : item.provider.disabled === true;
  const canTurnOn = !isAgy && item.provider.disabled === true && item.provider.state !== "absent";

  return (
    <div>
      <RubatoInactiveRow
        title={
          <button
            type="button"
            aria-expanded={open}
            onClick={() => onOpenChange(!open)}
            className="flex max-w-full cursor-pointer items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <ProviderIcon id={item.id} />
            <span className="truncate" translate="no">
              {name}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">{off ? "Off" : "Not connected"}</span>
          </button>
        }
        trailing={
          canTurnOn && item.kind === "rubato" ? (
            <InactiveEnableSwitch environmentId={environmentId} provider={item.provider} onChanged={onChanged} />
          ) : (
            <Button size="xs" variant="outline" aria-expanded={open} onClick={() => onOpenChange(!open)}>
              Connect
            </Button>
          )
        }
      />
      {open ? <div className={ROWS_DIVIDED_ALL}>{children}</div> : null}
    </div>
  );
}

function InactiveEnableSwitch({
  environmentId,
  provider,
  onChanged,
}: {
  environmentId: EnvironmentId;
  provider: ProviderStatus;
  onChanged: () => void;
}) {
  const { switching, setEnabled } = useProviderEnabled(environmentId, provider, onChanged);
  return (
    <Switch
      checked={false}
      disabled={switching}
      onCheckedChange={(checked) => void setEnabled(Boolean(checked))}
      aria-label={`Use ${displayName(provider)}`}
    />
  );
}

/**
 * A provider as a section: header with its switch, one card of accounts, connect and models, and
 * the notes as a caption. Nested under its inactive row, the same rows render without the header.
 */
function ProviderSection({
  environmentId,
  provider,
  setupToken,
  effort,
  onChanged,
  nested,
}: {
  environmentId: EnvironmentId;
  provider: ProviderStatus;
  setupToken: AuthStatus["setupToken"] | null;
  effort: EffortState;
  onChanged: () => void;
  nested: boolean;
}) {
  const name = displayName(provider);
  const enabled = provider.disabled !== true;
  const { switching, setEnabled } = useProviderEnabled(environmentId, provider, onChanged);
  const state = STATE_VIEW[provider.state];
  const rows = <ProviderRows environmentId={environmentId} provider={provider} effort={effort} onChanged={onChanged} />;

  if (nested) {
    return (
      <>
        {rows}
        <ProviderFooter provider={provider} setupToken={setupToken} className="py-2.5" />
      </>
    );
  }
  return (
    <section id={`rubato-provider-${provider.id}`} className="space-y-2.5">
      <ProviderSectionHeader
        id={provider.id}
        name={name}
        aside={
          <>
            {state.tone === "warning" ? <span className="text-xs text-warning-foreground">{state.label}</span> : null}
            <Switch
              checked={enabled}
              disabled={switching}
              onCheckedChange={(checked) => void setEnabled(Boolean(checked))}
              aria-label={`Use ${name}`}
            />
          </>
        }
      />
      <SettingsGroup>{rows}</SettingsGroup>
      <ProviderFooter provider={provider} setupToken={setupToken} />
    </section>
  );
}

/** The notes under a provider's card: which account a session uses, and where a setup-token lives. */
function ProviderFooter({
  provider,
  setupToken,
  className,
}: {
  provider: ProviderStatus;
  setupToken: AuthStatus["setupToken"] | null;
  className?: string;
}) {
  const multi = provider.accounts.length > 1;
  const anthropic = provider.id === "anthropic";
  if (!multi && !anthropic) return null;
  return (
    <div className={cn(CAPTION_CLASS, "space-y-1", className)}>
      {multi ? (
        <p>
          {anthropic
            ? "To use another account, pick a [sub] model or pin an account before starting a new session."
            : "Pick a [sub] model for another account, or pin an account to use only that one."}
        </p>
      ) : null}
      {anthropic ? (
        <>
          <p>Each session keeps its first account, even after reconnecting or hitting a limit.</p>
          {setupToken ? (
            <p>
              A setup-token from <code translate="no">claude setup-token</code> lasts one year and is saved to{" "}
              <code translate="no">{setupToken.path}</code>.
            </p>
          ) : (
            <p>
              A setup-token from <code translate="no">claude setup-token</code> lasts one year.
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}

/** A provider card's rows: accounts, load balancing, connect (with its sign-in inline) and the models. */
function ProviderRows({
  environmentId,
  provider,
  effort,
  onChanged,
}: {
  environmentId: EnvironmentId;
  provider: ProviderStatus;
  effort: EffortState;
  onChanged: () => void;
}) {
  const [job, setJob] = useState<LoginJob | null>(null);
  const [balancing, setBalancing] = useState(false);
  const name = displayName(provider);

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
    <>
      {provider.accounts.length === 0 ? (
        <SettingsRow title="No account yet" description={`Connect ${name} below to use its models in Rubato.`} />
      ) : (
        provider.accounts
          .toSorted((a, b) => rubatoAccountOrder(a.modelSuffix) - rubatoAccountOrder(b.modelSuffix))
          .map((account) => (
            <AccountRow
              key={account.name}
              environmentId={environmentId}
              provider={provider}
              account={account}
              onChanged={onChanged}
            />
          ))
      )}

      {provider.id === "anthropic" ? (
        <SettingsRow
          title="Account load balancing"
          description="New sessions go to the account with the most quota left."
          control={
            <Switch
              checked={provider.loadBalancing === true}
              disabled={balancing}
              onCheckedChange={(checked) => void setLoadBalancing(Boolean(checked))}
              aria-label="Account load balancing"
            />
          }
        />
      ) : null}

      {provider.methods.length > 0 ? (
        <SettingsRow
          id={connectTargetId(provider.id)}
          title="Add account"
          control={
            job ? undefined : (
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {provider.methods.map((method) => (
                  <Button key={method} size="xs" variant="outline" onClick={() => void start(method)}>
                    {METHOD_LABEL[method]}
                  </Button>
                ))}
              </div>
            )
          }
        />
      ) : null}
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
      ) : null}

      <ProviderModels providerId={provider.id} name={name} effort={effort} />
    </>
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
          {account.modelSuffix ? (
            <RubatoStatusTag tone="outline">
              <span translate="no">[{account.modelSuffix.slice(1)}]</span>
            </RubatoStatusTag>
          ) : null}
          {account.pinned ? <RubatoStatusTag tone="neutral">Pinned</RubatoStatusTag> : null}
        </span>
      }
      description={
        <span className="inline-flex flex-wrap items-center gap-x-1">
          <StatusParts
            parts={[
              ...(label ? [{ text: account.name, name: true }] : []),
              ...(account.type ? [{ text: TYPE_LABEL[account.type] ?? account.type, name: account.type === "oauth" }] : []),
              { text: state.label, className: stateTextClass(state.tone) },
              ...(account.source === "env" ? [{ text: "from an environment variable" }] : []),
            ]}
          />
        </span>
      }
      control={
        <div className="flex items-center gap-0.5">
          <Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => void check()}>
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
              className="text-muted-foreground hover:text-foreground"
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
              className="text-muted-foreground hover:text-foreground"
            >
              <Trash2Icon />
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

/** A running sign-in, as one row inside the provider's card right under "Add account". */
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
    <div className="space-y-3 px-4 py-3 text-[13px]">
      {job.authUrl ? (
        <div className="space-y-2">
          <p>{job.authUrl.instructions ?? "Finish signing in in your browser."}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" onClick={() => openLink(job.authUrl!.url)}>
              <ExternalLinkIcon className="size-3.5" />
              Open sign-in page
            </Button>
            <Button
              size="xs"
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
          <p>Enter this code on the verification page:</p>
          <div className="flex flex-wrap items-center gap-3">
            <code className="rounded-md bg-muted px-3 py-1.5 font-mono text-lg tracking-widest">{job.deviceCode.userCode}</code>
            <Button size="xs" variant="outline" onClick={() => openLink(job.deviceCode!.verificationUri)}>
              <ExternalLinkIcon className="size-3.5" />
              Open verification page
            </Button>
          </div>
        </div>
      ) : null}

      {prompt && running ? (
        prompt.kind === "select" && prompt.options ? (
          <div className="space-y-2">
            <p>{prompt.message}</p>
            <div className="flex flex-wrap gap-2">
              {prompt.options.map((option, index) => (
                <Button
                  key={option.id}
                  size="xs"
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
            <p className="whitespace-pre-line text-muted-foreground">
              {prompt.kind === "manual_code"
                ? "If the browser is on another device, paste the code or the final redirect URL here."
                : prompt.message}
            </p>
            <div className="flex gap-2">
              <Input
                size="sm"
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
        <p className="flex items-center gap-2 text-muted-foreground">
          <Spinner className="size-3.5" /> Starting…
        </p>
      ) : null}
      {job.info.length > 0 && running ? <p className="text-xs text-muted-foreground">{job.info.at(-1)}</p> : null}

      {!running && job.status !== "done" ? (
        <p className={job.status === "error" ? "text-destructive-foreground" : "text-muted-foreground"}>
          {job.status === "cancelled" ? "Sign-in cancelled." : (job.message ?? "Sign-in failed.")}
        </p>
      ) : null}

      <div className="flex justify-end">
        {running ? (
          <Button size="xs" variant="ghost" onClick={() => void cancel()}>
            Cancel
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={onClose}>
            Close
          </Button>
        )}
      </div>
    </div>
  );
}

/** A collapsed-by-default disclosure row inside a card; its rows open below it with the card's dividers. */
function DisclosureRow({
  id,
  title,
  value,
  open,
  onOpenChange,
  children,
}: {
  id?: string;
  title: ReactNode;
  value?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Collapsible id={id} open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger className={DISCLOSURE_ROW_CLASS}>
        <span className="min-w-0 truncate">{title}</span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
          {value}
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className={ROWS_DIVIDED_ALL}>{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** The provider's models in the Rubato picker: how hard each thinks, and the one T3 setting worth keeping, visibility. */
function ProviderModels({ providerId, name, effort }: { providerId: string; name: string; effort: EffortState }) {
  const serverProviders = useAtomValue(primaryServerProvidersAtom);
  const settings = usePrimarySettings();
  const [open, setOpen] = useState(false);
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
    <DisclosureRow title="Models in the picker" value={models.length} open={open} onOpenChange={setOpen}>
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
            description={<code className="text-xs" translate="no">{model.slug}</code>}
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
    </DisclosureRow>
  );
}

// Checking is a running state, not a risk: it stays neutral; only a needed sign-in warns.
const AGY_STATE_VIEW: Record<AgyAccountState, { tone: RubatoStatusTone; text: string }> = {
  connected: { tone: "success", text: "Connected" },
  checking: { tone: "neutral", text: "Checking…" },
  signin: { tone: "warning", text: "Sign in" },
  absent: { tone: "outline", text: "Not connected" },
  off: { tone: "outline", text: "Off" },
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


/**
 * Antigravity ACP as a section: each Google login with its system prompts nested under it by
 * spacing, its sign-in, and an "Add account" disclosure. Nested under its inactive row, the same
 * rows render without the header.
 */
function AntigravityAcpSection({
  environmentId,
  entries,
  accounts,
  liveById,
  onChanged,
  addRequest,
  nested,
}: {
  environmentId: ReadyEnvironmentId;
  entries: AgyEntries;
  accounts: ReadonlyArray<AgyAccount>;
  liveById: ReadonlyMap<string, ServerProvider>;
  onChanged: () => void;
  /** Bumped by the page's "Add account" menu; opens the add form. */
  addRequest: number;
  nested: boolean;
}) {
  const persistInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const { names: accountNames, saveName } = useRubatoAccountNames(environmentId);
  const detectedBinary = agyBinaryPathOf(entries);
  const [label, setLabel] = useState("");
  const [binaryPath, setBinaryPath] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addOpen, setAddOpen] = useState(accounts.length === 0);

  useEffect(() => {
    if (addRequest > 0) setAddOpen(true);
  }, [addRequest]);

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
  const promptCount = accounts.reduce((sum, account) => sum + account.prompts.length, 0);

  const promptRow = (account: AgyAccount, prompt: AgyAccount["prompts"][number]) => {
    const instance = entries.find(([id]) => id === prompt.instanceId)?.[1];
    if (!instance) return null;
    return (
      <SettingsRow
        key={prompt.instanceId}
        title={<span className="pl-4">{prompt.name}</span>}
        description={
          <span className="flex flex-wrap items-center gap-1 pl-4">
            <span>System prompt</span>
            {prompt.agent ? (
              <code className="rounded bg-muted px-1" translate="no">
                {prompt.agent}
              </code>
            ) : null}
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
                className="text-muted-foreground hover:text-foreground"
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            )}
          </div>
        }
      />
    );
  };

  const accountRows = (account: AgyAccount) => {
    const view = AGY_STATE_VIEW[account.state];
    const isolatedId = account.isolated ? account.key : null;
    const missingAgents = knownAgents.filter((agent) => !account.prompts.some((prompt) => prompt.agent === agent));
    const live = isolatedId ? liveById.get(isolatedId) : undefined;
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
    return [
      <SettingsRow
        key={`${account.key}:account`}
        title={
          <EditableAccountName name={name} fallback={defaultName} disabled={busyId === isolatedId} onSave={renameAgyAccount} />
        }
        description={
          <span className="inline-flex flex-wrap items-center gap-x-1">
            <StatusParts
              parts={[
                { text: account.isolated ? "Google OAuth" : "agy CLI", name: true },
                { text: view.text, className: stateTextClass(view.tone) },
                ...(account.models.length > 0
                  ? [{ text: `${account.models.length} models`, title: account.models.join(" · ") }]
                  : []),
              ]}
            />
          </span>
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
                  account.prompts.flatMap((prompt) => (prompt.instanceId === isolatedId ? [] : [prompt.instanceId])),
                )
              }
              aria-label={`Remove ${name}`}
              className="text-muted-foreground hover:text-foreground"
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          ) : undefined
        }
      />,
      isolatedId && account.state !== "off" && live ? (
        <ProviderAuthenticationSection
          key={`${account.key}:sign-in`}
          environmentId={environmentId}
          environmentLabel="this machine"
          instanceId={ProviderInstanceId.make(isolatedId)}
          provider={agySignInView(account, live)}
          readOnly={false}
        />
      ) : null,
      ...account.prompts.map((prompt) => promptRow(account, prompt)),
      missingAgents.length > 0 ? (
        <SettingsRow
          key={`${account.key}:add-prompt`}
          title={<span className="pl-4 text-muted-foreground">Add system prompt</span>}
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
                  <span translate="no">{agent}</span>
                </Button>
              ))}
            </div>
          }
        />
      ) : null,
    ].filter(Boolean);
  };

  const rows = (
    <>
      {accounts.length === 0 ? (
        <SettingsRow
          title="No Antigravity account yet"
          description="Add a Google account below to run Gemini through official agy ACP."
        />
      ) : (
        accounts.flatMap(accountRows)
      )}
      <DisclosureRow id={connectTargetId(ANTIGRAVITY_ACP_NAV_ID)} title="Add account" open={addOpen} onOpenChange={setAddOpen}>
        <form onSubmit={(event) => void addAccount(event)} className={ROWS_DIVIDED_BETWEEN}>
        <div className="flex items-center justify-between gap-4 px-4 py-2.5">
          <label htmlFor="agy-account-label" className="text-[13px] text-foreground">
            Account name (optional)
          </label>
          <Input
            id="agy-account-label"
            size="sm"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={nextSlot.defaultLabel}
            disabled={adding}
            className="w-56"
          />
        </div>
        {!detectedBinary ? (
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <label htmlFor="agy-binary-path" className="text-[13px] text-foreground">
              Official agy binary path
            </label>
            <Input
              id="agy-binary-path"
              size="sm"
              value={binaryPath}
              onChange={(event) => setBinaryPath(event.target.value)}
              placeholder="/Users/you/.local/bin/agy"
              disabled={adding}
              className="w-56"
            />
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-4 px-4 py-2.5">
          <p className="min-w-0 text-xs leading-relaxed text-muted-foreground">
            Signs in another Google account through your official agy CLI. It runs the Rubato lead system prompt with your skills and MCP tools.
          </p>
          <Button type="submit" size="xs" variant="outline" disabled={adding} className="shrink-0">
            {adding ? <Spinner className="size-3.5" /> : <PlusIcon className="size-3.5" />}
            Add Google account
          </Button>
        </div>
        </form>
      </DisclosureRow>
    </>
  );
  const footer = (
    <div className={cn(CAPTION_CLASS, "space-y-1")}>
      {promptCount > 1 ? (
        <p>
          The composer&apos;s model picker shows each account once and lets you pick its system prompt there before starting a new thread.
        </p>
      ) : null}
      <p>Gemini models run only through Antigravity ACP.</p>
    </div>
  );

  if (nested) {
    return (
      <>
        {rows}
        <div className="py-2.5">{footer}</div>
      </>
    );
  }
  return (
    <section id={`rubato-provider-${ANTIGRAVITY_ACP_NAV_ID}`} className="space-y-2.5">
      <ProviderSectionHeader
        id={ANTIGRAVITY_ACP_NAV_ID}
        name="Antigravity ACP"
        aside={
          <span className="text-xs text-muted-foreground tabular-nums">
            {accounts.length === 1 ? "1 account" : `${accounts.length} accounts`}
          </span>
        }
      />
      <SettingsGroup>{rows}</SettingsGroup>
      {footer}
    </section>
  );
}
