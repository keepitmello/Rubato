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
  EllipsisIcon,
  ExternalLinkIcon,
  LogInIcon,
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { rubatoAccountLabel, rubatoAccountOrder } from "../../rubatoAccountLabel";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { RubatoInactiveRow, RubatoInactiveSection, RubatoStatusTag, type RubatoStatusTone } from "./RubatoSettingsPatterns";
import { SettingsGroup } from "./SettingsGroup";
import {
  agyAccounts,
  agyPickerTag,
  agySignInView,
  nextAgyAccountSlot,
  type AgyAccount,
  type AgyAccountState,
} from "@t3tools/shared/rubatoAgyAccounts";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { EffortDefaultSection, ModelEffortControl, useEffortSettings, type EffortState } from "./RubatoEffortSettings";
import { SettingsPageContainer, SettingsRow, useSettingsSearchTarget } from "./settingsLayout";
import { ANTIGRAVITY_ACP_NAV_ID, DISPLAY_NAME, displayRank } from "./rubatoProviderNames";

type EnvironmentId = ReturnType<typeof usePrimaryEnvironmentId>;
type ReadyEnvironmentId = NonNullable<EnvironmentId>;
type AgyEntries = ReadonlyArray<readonly [string, ProviderInstanceConfig]>;

/** The Rubato driver's instance; its models carry `<provider>/<model>` slugs. */
const RUBATO_DRIVER = "rubato-pi";
const ANTIGRAVITY_DRIVER = "antigravity";
const LOCAL_AGY_AGENT_ENV = "RUBATO_LOCAL_AGY_AGENT";
const LOCAL_AGY_ISOLATED_ENV = "RUBATO_LOCAL_AGY_ISOLATED";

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
  "flex min-h-10 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-[13px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
/** "Add account" at the end of an accounts card: a whole-row button on the same text axis and type. */
const ADD_ROW_CLASS =
  "flex min-h-10 w-full cursor-pointer items-center gap-2 px-4 py-2.5 text-left text-[13px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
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

export const METHOD_LABEL: Record<LoginMethod, string> = {
  oauth: "Sign in with browser",
  api_key: "Add API key",
  "setup-token": "Paste setup-token",
};

function displayName(provider: Pick<ProviderStatus, "id" | "label">): string {
  return DISPLAY_NAME[provider.id] ?? provider.label;
}

/** Each provider's brand mark in its own colors, as the model picker shows it. */
function ProviderIcon({ id, className }: { id: string; className?: string }) {
  const iconId = id === ANTIGRAVITY_ACP_NAV_ID ? "google-antigravity" : id;
  const Icon = iconForProviderModel(RUBATO_DRIVER as never, { slug: `${iconId}/_` });
  return Icon ? <Icon className={cn("size-4 shrink-0", className)} aria-hidden /> : null;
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
    const rank = displayRank;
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
          effort={effort}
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
  const name = isAgy ? DISPLAY_NAME[ANTIGRAVITY_ACP_NAV_ID]! : displayName(item.provider);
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
 * A provider as a section: header with its switch, the accounts card (each account one row, then
 * "Add account"), the notes about accounts as its caption, and an options card with the models.
 * Nested under its inactive row, the same rows render without the header.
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
  const accounts = <ProviderAccountRows environmentId={environmentId} provider={provider} onChanged={onChanged} />;
  const options = <ProviderOptionRows environmentId={environmentId} provider={provider} effort={effort} onChanged={onChanged} />;

  if (nested) {
    return (
      <>
        {accounts}
        {options}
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
      <SettingsGroup>{accounts}</SettingsGroup>
      <ProviderFooter provider={provider} setupToken={setupToken} />
      <SettingsGroup>{options}</SettingsGroup>
    </section>
  );
}

/** The notes under a provider's accounts: which account a session uses, and where a setup-token lives. */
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
            ? "To use another account, pick a [sub] model or pin an account before starting a new session. Each session keeps its first account."
            : "Pick a [sub] model for another account, or pin an account to use only that one."}
        </p>
      ) : null}
      {anthropic ? (
        setupToken ? (
          <p>
            A setup-token from <code translate="no">claude setup-token</code> lasts one year and is saved to{" "}
            <code translate="no">{setupToken.path}</code>.
          </p>
        ) : (
          <p>
            A setup-token from <code translate="no">claude setup-token</code> lasts one year.
          </p>
        )
      ) : null}
    </div>
  );
}

/** The accounts card: one row per account, then "Add account" with its sign-in inline. */
function ProviderAccountRows({
  environmentId,
  provider,
  onChanged,
}: {
  environmentId: EnvironmentId;
  provider: ProviderStatus;
  onChanged: () => void;
}) {
  const [job, setJob] = useState<LoginJob | null>(null);
  const name = displayName(provider);

  const start = async (method: LoginMethod) => {
    try {
      setJob(await rubatoAuth.login(environmentId, provider.id, method));
    } catch (error) {
      reportError(`Could not start ${name} sign-in`, error);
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

      {provider.methods.length > 0 && !job ? (
        <AddAccountRow
          id={connectTargetId(provider.id)}
          methods={provider.methods.map((method) => ({ id: method, label: METHOD_LABEL[method] }))}
          onPick={(method) => void start(method as LoginMethod)}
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
    </>
  );
}

/** The options card: account load balancing where a provider offers it, and the models in the picker. */
function ProviderOptionRows({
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
  const [balancing, setBalancing] = useState(false);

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
      <ProviderModels providerId={provider.id} name={displayName(provider)} effort={effort} />
    </>
  );
}

/**
 * The last row of an accounts card. One way to sign in starts it at once; several open a menu.
 */
function AddAccountRow({
  id,
  methods,
  onPick,
  label = "Add account",
}: {
  id?: string;
  methods: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  onPick: (method: string) => void;
  label?: string;
}) {
  const content = (
    <>
      <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{label}</span>
    </>
  );
  const single = methods.length === 1 ? methods[0] : undefined;
  return (
    <div id={id}>
      {single || methods.length === 0 ? (
        <button
          type="button"
          data-rubato-list-row=""
          onClick={() => onPick(single?.id ?? "")}
          className={ADD_ROW_CLASS}
        >
          {content}
        </button>
      ) : (
        <Menu>
          <MenuTrigger render={<button type="button" data-rubato-list-row="" className={ADD_ROW_CLASS} />}>
            {content}
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </MenuTrigger>
          <MenuPopup align="start">
            {methods.map((method) => (
              <MenuItem key={method.id} onClick={() => onPick(method.id)}>
                {method.label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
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

/** An account's name, or the field that renames it while the row's menu has asked for that. */
function EditableAccountName({
  name,
  fallback,
  editing,
  onEditingChange,
  onSave,
}: {
  readonly name: string;
  readonly fallback: string;
  readonly editing: boolean;
  readonly onEditingChange: (editing: boolean) => void;
  readonly onSave: (rawName: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editing) setDraft(name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const commit = async () => {
    setSaving(true);
    try {
      await onSave(draft);
      onEditingChange(false);
    } finally {
      setSaving(false);
    }
  };

  if (!editing) return <span className="truncate">{name}</span>;

  return (
    <span className="inline-flex items-center gap-1">
      <Input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={fallback}
        disabled={saving}
        autoFocus
        aria-label="Account name"
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onEditingChange(false);
          }
        }}
        className="h-6 w-40 px-2 text-xs"
      />
      <Button size="icon-xs" variant="ghost" disabled={saving} onClick={() => void commit()} aria-label="Save name">
        <CheckIcon className="size-3.5" />
      </Button>
      <Button size="icon-xs" variant="ghost" disabled={saving} onClick={() => onEditingChange(false)} aria-label="Cancel rename">
        <XIcon className="size-3.5" />
      </Button>
    </span>
  );
}

/** The one trailing button of an account row; what the account can do sits in its menu. */
function AccountMenu({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={busy}
            aria-label="Account actions"
            title="Account actions"
            className="text-muted-foreground hover:text-foreground"
          />
        }
      >
        {busy ? <Spinner className="size-3.5" /> : <EllipsisIcon className="size-4" />}
      </MenuTrigger>
      <MenuPopup align="end">{children}</MenuPopup>
    </Menu>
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
  const [renaming, setRenaming] = useState(false);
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
        <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
          <EditableAccountName
            name={displayTitle}
            fallback={defaultTitle}
            editing={renaming}
            onEditingChange={setRenaming}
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
        <AccountMenu busy={busy !== null}>
          <MenuItem onClick={() => void check()}>
            <CheckIcon />
            Check connection
          </MenuItem>
          {provider.accounts.length > 1 ? (
            <MenuItem onClick={() => void pin()}>
              {account.pinned ? <PinOffIcon /> : <PinIcon />}
              {account.pinned ? "Unpin account" : "Use only this account"}
            </MenuItem>
          ) : null}
          <MenuItem onClick={() => setRenaming(true)}>
            <PencilIcon />
            Rename
          </MenuItem>
          {account.removable ? (
            <>
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={() => void remove()}>
                <Trash2Icon />
                Remove account
              </MenuItem>
            </>
          ) : null}
        </AccountMenu>
      }
    />
  );
}

/** A running sign-in, as one row inside the provider's card right under "Add account". */
export function LoginFlow({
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

/** A collapsed-by-default disclosure row inside a card, typed like the rows around it; its rows open below. */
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
      <CollapsibleTrigger data-rubato-list-row="" className={DISCLOSURE_ROW_CLASS}>
        <span className="min-w-0 truncate">{title}</span>
        <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground tabular-nums">
          {value}
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 text-muted-foreground/60 transition-transform duration-150 motion-reduce:transition-none",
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

/**
 * Antigravity as a section: each Google login is one row (its picker tag, its state, a switch and a
 * menu), its sign-in opening under it only when it needs one or the menu asks; then "Add account"
 * with its form, and the Gemini models in a card of their own. The system prompt is the composer's
 * choice now (Pi runs every login with the one the thread picked), so the page no longer lists agy
 * agents per login. Nested under its inactive row, the same rows render without the header.
 */
function AntigravityAcpSection({
  environmentId,
  entries,
  accounts,
  liveById,
  effort,
  onChanged,
  addRequest,
  nested,
}: {
  environmentId: ReadyEnvironmentId;
  entries: AgyEntries;
  accounts: ReadonlyArray<AgyAccount>;
  liveById: ReadonlyMap<string, ServerProvider>;
  effort: EffortState;
  onChanged: () => void;
  /** Bumped by the page's "Add account" menu; opens the add form. */
  addRequest: number;
  nested: boolean;
}) {
  const persistInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const { names: accountNames, saveName } = useRubatoAccountNames(environmentId);
  const serverProviders = useAtomValue(primaryServerProvidersAtom);
  const installation = usePrimarySettings(
    (settings) => settings.providerInstances?.[ProviderInstanceId.make("rubato")]?.config,
  ) as { readonly agyBinaryPath?: unknown } | undefined;
  const detectedBinary = agyBinaryPathOf(entries) ||
    (typeof installation?.agyBinaryPath === "string" ? installation.agyBinaryPath.trim() : "");
  const [label, setLabel] = useState("");
  const [binaryPath, setBinaryPath] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addOpen, setAddOpen] = useState(accounts.length === 0);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [signInOpen, setSignInOpen] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (addRequest > 0) setAddOpen(true);
  }, [addRequest]);

  const prevAccountStatesRef = useRef<Map<string, AgyAccountState> | null>(null);
  useEffect(() => {
    const nextStates = new Map<string, AgyAccountState>(accounts.map((account) => [account.key, account.state]));
    const prevStates = prevAccountStatesRef.current;
    prevAccountStatesRef.current = nextStates;
    if (!prevStates) return;
    const newlyConnected: string[] = [];
    for (const [key, state] of nextStates) {
      if (state === "connected" && prevStates.get(key) !== "connected") {
        newlyConnected.push(key);
      }
    }
    if (newlyConnected.length > 0) {
      setSignInOpen((current) => {
        let changed = false;
        const next = new Set(current);
        for (const key of newlyConnected) {
          if (next.delete(key)) changed = true;
        }
        return changed ? next : current;
      });
      onChanged();
    }
  }, [accounts, onChanged]);

  const nextSlot = useMemo(() => nextAgyAccountSlot(entries, accountNames), [entries, accountNames]);
  const pickerNames = useMemo(
    () =>
      (serverProviders.find((provider) => provider.driver === RUBATO_DRIVER)?.models ?? [])
        .filter((model: ServerProviderModel) => model.slug.startsWith("agy/"))
        .map((model: ServerProviderModel) => model.name),
    [serverProviders],
  );

  // An account is on while any instance on its login is; the switch turns them all together.
  const setAccountEnabled = async (account: AgyAccount, enabled: boolean) => {
    setBusyId(account.key);
    try {
      for (const prompt of account.prompts) {
        const instance = entries.find(([id]) => id === prompt.instanceId)?.[1];
        if (!instance || (instance.enabled !== false) === enabled) continue;
        const result = await persistInstance({
          operation: "upsert",
          instanceId: ProviderInstanceId.make(prompt.instanceId),
          instance: { ...instance, enabled },
        });
        if (result._tag !== "Success") {
          reportError("Could not update Antigravity", "Settings update failed.");
          return;
        }
      }
      onChanged();
    } catch (error) {
      reportError("Could not update Antigravity", error);
    } finally {
      setBusyId(null);
    }
  };

  // An isolated login goes with the other instances that run on it; the sign-in's holder goes last.
  const removeAccount = async (account: AgyAccount, name: string) => {
    if (!(await confirm(`Remove ${name}?`))) return;
    const ids = [
      ...account.prompts.flatMap((prompt) => (prompt.instanceId === account.key ? [] : [prompt.instanceId])),
      ...(account.isolated ? [account.key] : []),
    ];
    setBusyId(account.key);
    try {
      for (const instanceId of ids) {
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
    if (!resolvedBinary) return;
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
      setAddOpen(false);
      toastManager.add({
        type: "success",
        title: `Added ${displayName}`,
        description: "Sign in under it to connect a Google account in your browser.",
      });
      onChanged();
    } catch (error) {
      reportError("Could not add Antigravity account", error);
    } finally {
      setAdding(false);
    }
  };

  const setSignInShown = (key: string, shown: boolean) =>
    setSignInOpen((current) => {
      const next = new Set(current);
      if (shown) next.add(key);
      else next.delete(key);
      return next;
    });

  const accountRows = (account: AgyAccount) => {
    const view = AGY_STATE_VIEW[account.state];
    const isolatedId = account.isolated ? account.key : null;
    const live = isolatedId ? liveById.get(isolatedId) : undefined;
    const on = account.state !== "off";
    const defaultName = account.name ?? "Google account";
    const customName = accountNames?.[account.key]?.trim();
    const name = customName || defaultName;
    const tag = agyPickerTag(account, customName, pickerNames);
    const needsSignIn = account.state === "signin" || account.state === "absent";
    const canSignIn = Boolean(isolatedId && on && live);
    const signInShown = canSignIn && (needsSignIn || signInOpen.has(account.key));
    const busy = busyId === account.key;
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
          <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
            <EditableAccountName
              name={name}
              fallback={defaultName}
              editing={renamingKey === account.key}
              onEditingChange={(editing) => setRenamingKey(editing ? account.key : null)}
              onSave={renameAgyAccount}
            />
            {tag ? (
              <RubatoStatusTag tone="outline">
                <span translate="no">[{tag}]</span>
              </RubatoStatusTag>
            ) : null}
          </span>
        }
        description={
          <span className="inline-flex flex-wrap items-center gap-x-1">
            <StatusParts
              parts={[
                { text: account.isolated ? "Google account" : "Antigravity", name: true },
                { text: view.text, className: stateTextClass(view.tone) },
              ]}
            />
          </span>
        }
        control={
          <div className="flex items-center gap-2">
            <Switch
              checked={on}
              disabled={busy}
              onCheckedChange={(checked) => void setAccountEnabled(account, Boolean(checked))}
              aria-label={`Use ${name}`}
            />
            <AccountMenu busy={busy}>
              {canSignIn && !needsSignIn ? (
                <MenuItem onClick={() => setSignInShown(account.key, !signInOpen.has(account.key))}>
                  <LogInIcon />
                  {signInOpen.has(account.key) ? "Hide sign-in" : "Change Google account"}
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => setRenamingKey(account.key)}>
                <PencilIcon />
                Rename
              </MenuItem>
              {isolatedId ? (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={() => void removeAccount(account, name)}>
                    <Trash2Icon />
                    Remove account
                  </MenuItem>
                </>
              ) : null}
            </AccountMenu>
          </div>
        }
      />,
      // The sign-in belongs to the login above it, so it sits one step in from the card's text axis.
      signInShown && isolatedId && live ? (
        <div key={`${account.key}:sign-in`} className="[&>[data-slot=settings-row]]:ps-8!">
          <ProviderAuthenticationSection
            environmentId={environmentId}
            environmentLabel="this machine"
            instanceId={ProviderInstanceId.make(isolatedId)}
            provider={agySignInView(account, live)}
            readOnly={false}
          />
        </div>
      ) : null,
    ].filter(Boolean);
  };

  const accountsCard = (
    <>
      {accounts.length === 0 ? (
        <SettingsRow
          title="No Antigravity account yet"
          description="Add a Google account below to use Gemini through Antigravity."
        />
      ) : (
        accounts.flatMap(accountRows)
      )}
      {addOpen ? (
        <form
          id={connectTargetId(ANTIGRAVITY_ACP_NAV_ID)}
          onSubmit={(event) => void addAccount(event)}
          className={ROWS_DIVIDED_BETWEEN}
        >
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <label htmlFor="agy-account-label" className="text-[13px] font-medium text-foreground">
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
              <div>
                <label htmlFor="agy-binary-path" className="text-[13px] font-medium text-foreground">
                  Official agy binary path
                </label>
                <p id="agy-path-help" className="text-xs text-muted-foreground">
                  Install the official agy CLI and restart Rubato, or enter its full path.
                </p>
              </div>
              <Input
                id="agy-binary-path"
                aria-describedby="agy-path-help"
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
              Signs in another Google account through Antigravity.
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              {accounts.length > 0 ? (
                <Button type="button" size="xs" variant="ghost" disabled={adding} onClick={() => setAddOpen(false)}>
                  Cancel
                </Button>
              ) : null}
              <Button type="submit" size="xs" variant="outline" disabled={adding || !(detectedBinary || binaryPath.trim())}>
                {adding ? <Spinner className="size-3.5" /> : <PlusIcon className="size-3.5" />}
                Add Google account
              </Button>
            </div>
          </div>
        </form>
      ) : (
        <AddAccountRow
          id={connectTargetId(ANTIGRAVITY_ACP_NAV_ID)}
          methods={[{ id: "google", label: "Add Google account" }]}
          onPick={() => setAddOpen(true)}
        />
      )}
    </>
  );
  const modelsCard = <ProviderModels providerId="agy" name="Antigravity" effort={effort} />;
  const footer = (
    <div className={cn(CAPTION_CLASS, "space-y-1")}>
      <p>Gemini models run through Antigravity.</p>
      <p>Pick the system prompt at the bottom of the composer&apos;s model menu.</p>
    </div>
  );

  if (nested) {
    return (
      <>
        {accountsCard}
        {modelsCard}
        <div className="py-2.5">{footer}</div>
      </>
    );
  }
  return (
    <section id={`rubato-provider-${ANTIGRAVITY_ACP_NAV_ID}`} className="space-y-2.5">
      <ProviderSectionHeader
        id={ANTIGRAVITY_ACP_NAV_ID}
        name={DISPLAY_NAME[ANTIGRAVITY_ACP_NAV_ID]!}
        aside={
          <span className="text-xs text-muted-foreground tabular-nums">
            {accounts.length === 1 ? "1 account" : `${accounts.length} accounts`}
          </span>
        }
      />
      <SettingsGroup>{accountsCard}</SettingsGroup>
      {footer}
      <SettingsGroup>{modelsCard}</SettingsGroup>
    </section>
  );
}
