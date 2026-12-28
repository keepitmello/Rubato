import { useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { connectionErrorText, connectionStatusTitle } from "@t3tools/client-runtime/connection";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  resolveEnvironmentMachineKind,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  agyAccounts,
  agyPickerTag,
  agySignInView,
  nextAgyAccountSlot,
  type AgyAccount,
  type AgyAccountState,
} from "@t3tools/shared/rubatoAgyAccounts";
import { normalizeAccountName, rubatoAuthAccountNameKey } from "@t3tools/shared/rubatoAccountPrefs";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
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
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { uiText } from "../../rubatoI18n";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentModelPreferences,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { rubatoAccountLabel, rubatoAccountOrder } from "../../rubatoAccountLabel";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import {
  rubatoAuth,
  type AuthStatus,
  type ConnectionState,
  type CustomModelEntry,
  type LoginJob,
  type LoginMethod,
  type ProviderAccount,
  type ProviderStatus,
} from "../../state/rubatoAuth";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentSessionState, usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { RubatoOnboardingEntry } from "../onboarding/RubatoOnboardingEntry";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ModelEffortControl, useEffortSettings, type EffortState } from "./RubatoEffortSettings";
import { RubatoStatusTag, type RubatoStatusTone } from "./RubatoSettingsPatterns";
import { SettingsGroup } from "./SettingsGroup";
import { ANTIGRAVITY_ACP_NAV_ID, DISPLAY_NAME } from "./rubatoProviderNames";
import {
  accountRemoveConfirmMessage,
  agyBinaryPlaceholder,
  baseModelCandidates,
  buildProviderEnvironmentOptions,
  initialProviderEnvironmentId,
  canAddCustomModel,
  classifyAgyInstallPhase,
  formatCommandFailure,
  isAgyProviderActive,
  isRubatoProviderActive,
  modelIdFromSlug,
  partitionProviderItems,
  pendingCustomModelEntries,
  resolveAgyWizardStep,
  resolveProviderStatusErrorMessage,
  resolveRemoteOperateAccess,
  resolveSelectedProviderId,
  resolveSelectedProviderEnvironmentId,
  shouldShowAccountTag,
  shouldShowProviderDeviceTabs,
  type AgyWizardStep,
  type ProviderNavItem,
} from "./rubatoProviders.logic";
import { SettingsPageContainer, SettingsRow, useSettingsSearchTarget } from "./settingsLayout";

type EnvironmentId = ReturnType<typeof usePrimaryEnvironmentId>;
type ReadyEnvironmentId = NonNullable<EnvironmentId>;
type AgyEntries = ReadonlyArray<readonly [string, ProviderInstanceConfig]>;

const RUBATO_DRIVER = "rubato-pi";
const ANTIGRAVITY_DRIVER = "antigravity";
const LOCAL_AGY_AGENT_ENV = "RUBATO_LOCAL_AGY_AGENT";
const LOCAL_AGY_ISOLATED_ENV = "RUBATO_LOCAL_AGY_ISOLATED";

const STATE_VIEW: Record<ConnectionState, { label: string; tone: RubatoStatusTone }> = {
  connected: { label: "Connected", tone: "success" },
  blocked: { label: "Rate limited", tone: "warning" },
  stale: { label: "Needs sign-in", tone: "warning" },
  absent: { label: "Not connected", tone: "neutral" },
};

const AGY_STATE_VIEW: Record<AgyAccountState, { tone: RubatoStatusTone; text: string }> = {
  connected: { tone: "success", text: "Connected" },
  checking: { tone: "neutral", text: "Checking" },
  signin: { tone: "warning", text: "Needs sign-in" },
  absent: { tone: "warning", text: "Needs sign-in" },
  off: { tone: "neutral", text: "Off" },
};

const TYPE_LABEL: Record<string, string> = {
  oauth: "OAuth",
  api_key: "API key",
  "setup-token": "Setup token",
};

export const METHOD_LABEL: Record<LoginMethod, string> = {
  oauth: "Sign in with browser",
  api_key: "Add API key",
  "setup-token": "Paste setup token",
};

const ADD_ROW_CLASS =
  "flex w-full items-center justify-between gap-4 px-4 py-(--rb-row-pad-y) text-left text-[13px] font-medium text-primary transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

function stateTextClass(tone: RubatoStatusTone): string | undefined {
  if (tone === "success") return "text-success";
  if (tone === "warning") return "text-warning-foreground";
  if (tone === "error") return "text-destructive-foreground";
  return undefined;
}

function statusDotClass(tone: RubatoStatusTone): string | null {
  if (tone === "success") return "bg-success";
  if (tone === "warning") return "bg-warning";
  if (tone === "error") return "bg-destructive";
  return null;
}

function StatusParts({ parts }: { parts: ReadonlyArray<{ text: string; className?: string | undefined; name?: boolean }> }) {
  return (
    <>
      {parts.map((part, index) => (
        <span key={`${index}:${part.text}`} className="inline-flex items-center gap-x-1">
          {index > 0 ? <span aria-hidden className="text-muted-foreground/50">·</span> : null}
          <span className={part.className} translate={part.name ? "no" : undefined}>
            {part.text}
          </span>
        </span>
      ))}
    </>
  );
}

function displayName(provider: Pick<ProviderStatus, "id" | "label">): string {
  return DISPLAY_NAME[provider.id] ?? provider.label;
}

function ProviderIcon({ id, className }: { id: string; className?: string }) {
  const iconId = id === ANTIGRAVITY_ACP_NAV_ID ? "google-antigravity" : id;
  const Icon = iconForProviderModel(RUBATO_DRIVER as never, { slug: `${iconId}/_` });
  return Icon ? <Icon className={cn("size-4 shrink-0", className)} aria-hidden /> : null;
}

function reportError(title: string, error: unknown) {
  console.error("[RubatoProvidersSettings]", title, error);
  toastManager.add({
    type: "error",
    title: uiText(title),
    description: uiText("Check the connection and try again."),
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

function isAgyConfig(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function agyBinaryPathOf(entries: AgyEntries): string {
  for (const [, instance] of entries) {
    const config = instance.config;
    if (isAgyConfig(config) && typeof config.binaryPath === "string" && config.binaryPath.trim()) {
      return config.binaryPath.trim();
    }
  }
  return "";
}

type ConnectModalState =
  | { readonly kind: "rubato"; readonly providerId: string }
  | { readonly kind: "antigravity"; readonly existingInstanceId?: string | undefined };

export function RubatoProvidersSettingsPanel() {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const location = useLocation();
  const options = useMemo(
    () => buildProviderEnvironmentOptions(environments, primaryEnvironmentId),
    [environments, primaryEnvironmentId],
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId>(() =>
    initialProviderEnvironmentId(location.search as Record<string, unknown>, primaryEnvironmentId),
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const fromHash = location.hash.replace(/^#/, "").trim();
    if (fromHash === ANTIGRAVITY_ACP_NAV_ID) return fromHash;
    const searchRecord = location.search as Record<string, unknown> | undefined;
    const fromSearch = typeof searchRecord?.provider === "string" ? searchRecord.provider.trim() : "";
    return fromSearch || null;
  });

  const effectiveEnvironmentId = resolveSelectedProviderEnvironmentId(
    options,
    selectedEnvironmentId,
    primaryEnvironmentId,
  );
  const selectedEnvironment =
    options.find((environment) => environment.environmentId === effectiveEnvironmentId) ?? null;
  const showDeviceTabs = shouldShowProviderDeviceTabs(
    options.map((environment) => ({
      environmentId: String(environment.environmentId),
      isPrimaryTarget: environment.entry.target._tag === "PrimaryConnectionTarget",
    })),
  );

  const deviceTabs = showDeviceTabs ? (
    <ScrollArea radius="none" hideScrollbars scrollFade className="min-w-0">
      <ToggleGroup
        aria-label={uiText("Devices")}
        variant="segmented"
        value={effectiveEnvironmentId ? [effectiveEnvironmentId] : []}
        onValueChange={(next) => {
          const environment = options.find((option) => option.environmentId === next[0]);
          if (environment) setSelectedEnvironmentId(environment.environmentId);
        }}
      >
        {options.map((environment) => (
          <Toggle key={environment.environmentId} value={environment.environmentId}>
            <EnvironmentMachineIcon
              kind={resolveEnvironmentMachineKind(environment.serverConfig)}
              className="size-3.5 shrink-0"
              aria-hidden
            />
            <span className="max-w-40 truncate" translate="no">
              {environment.label}
            </span>
            {environment.connection.phase !== "connected" ? (
              <ConnectionStatusDot
                dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
              />
            ) : null}
          </Toggle>
        ))}
      </ToggleGroup>
    </ScrollArea>
  ) : null;

  const sectionRef = useSettingsSearchTarget<HTMLElement>("rubato-providers");

  if (selectedEnvironment === null) {
    return (
      <SettingsPageContainer>
        <section id="rubato-providers" ref={sectionRef} tabIndex={-1} className="space-y-4">
          <div data-settings-scroll-target="" className="flex min-h-7 items-center justify-between gap-4">
            <h2 className="text-[13px] font-semibold text-foreground">Providers</h2>
          </div>
          {deviceTabs}
          <SettingsGroup>
            <SettingsRow title="Reading provider accounts" control={<Spinner className="size-4" />} />
          </SettingsGroup>
        </section>
      </SettingsPageContainer>
    );
  }

  return (
    <EnvironmentRubatoProviders
      key={selectedEnvironment.environmentId}
      environment={selectedEnvironment}
      isPrimary={selectedEnvironment.environmentId === primaryEnvironmentId}
      deviceTabs={deviceTabs}
      selectedId={selectedId}
      onSelectProvider={setSelectedId}
    />
  );
}

function EnvironmentRubatoProviders({
  environment,
  isPrimary,
  deviceTabs,
  selectedId,
  onSelectProvider,
}: {
  environment: EnvironmentPresentation;
  isPrimary: boolean;
  deviceTabs: ReactNode;
  selectedId: string | null;
  onSelectProvider: (id: string | null) => void;
}) {
  const targetEnvironmentId = environment.environmentId;
  const prepared = usePreparedConnection(targetEnvironmentId);
  const isConnected = environment.connection.phase === "connected";
  const environmentId = isConnected && Option.isSome(prepared) ? targetEnvironmentId : null;
  const m = useMessages();
  const sessionState = useEnvironmentSessionState(targetEnvironmentId);
  const operateAccess = resolveRemoteOperateAccess({
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  const readOnly = operateAccess === "denied";
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [connectModal, setConnectModal] = useState<ConnectModalState | null>(null);
  const [firstLogin, setFirstLogin] = useState<string | null>(null);
  const firstAccount = useRef(false);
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
      console.error("[RubatoProvidersSettings] load status failed", cause);
      setError(uiText(resolveProviderStatusErrorMessage(cause)));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [environmentId]);

  const refreshModels = useCallback(() => {
    if (environmentId === null) return;
    void refreshServerProviders({ environmentId, input: { refreshModels: true } });
  }, [environmentId, refreshServerProviders]);

  const effort = useEffortSettings(environmentId, refreshModels);
  const customModels = useCustomModels(environmentId, refreshModels);

  const onProviderChanged = useCallback(() => {
    void loadStatus();
    customModels.reload();
    refreshModels();
  }, [loadStatus, customModels.reload, refreshModels]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const serverProviders =
    useAtomValue(serverEnvironment.providersValueAtom(targetEnvironmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(targetEnvironmentId);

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
  const connect = (modal: ConnectModalState) => {
    // Capture before opening the dialog: ACP reports a live account before
    // its dialog finishes saving the display name.
    firstAccount.current = status !== null &&
      !status.providers.some(provider => !provider.disabled && provider.state === "connected") &&
      !agyList.some(account => account.state === "connected");
    setConnectModal(modal);
  };
  const finishConnection = () => {
    if (firstAccount.current && connectModal) {
      setFirstLogin(connectModal.kind === "antigravity" ? "agy" : connectModal.providerId);
    }
    setConnectModal(null);
    onProviderChanged();
  };

  const { connected, notConnected, allItems } = useMemo(() => {
    const list: ProviderNavItem[] = (status?.providers ?? []).map((provider) => ({
      kind: "rubato" as const,
      id: provider.id,
      provider,
      active: isRubatoProviderActive(provider),
    }));
    if (environmentId !== null && (status !== null || error !== null)) {
      list.push({
        kind: "antigravity-acp",
        id: ANTIGRAVITY_ACP_NAV_ID,
        active: isAgyProviderActive(agyList),
      });
    }
    const groups = partitionProviderItems(list);
    return { ...groups, allItems: [...groups.connected, ...groups.notConnected] };
  }, [status, error, environmentId, agyList]);

  const resolvedSelectedId = resolveSelectedProviderId(selectedId, connected, notConnected);
  const selectedItem = allItems.find((item) => item.id === resolvedSelectedId) ?? null;

  const openConnect = (id: string) => {
    onSelectProvider(id);
    if (id === ANTIGRAVITY_ACP_NAV_ID) {
      connect({ kind: "antigravity" });
    } else {
      connect({ kind: "rubato", providerId: id });
    }
  };

  const connectRubatoProvider =
    connectModal?.kind === "rubato"
      ? (status?.providers.find((provider) => provider.id === connectModal.providerId) ?? null)
      : null;

  return (
    <SettingsPageContainer>
      {isPrimary && environmentId && firstLogin ? (
        <RubatoOnboardingEntry environmentId={environmentId} connected={[firstLogin]} autoStart />
      ) : null}
      <section id="rubato-providers" ref={sectionRef} tabIndex={-1} className="@container/providers space-y-4">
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
              <MenuTrigger render={<Button size="xs" variant="default" disabled={allItems.length === 0} />}>
                <PlusIcon className="size-3.5" />
                Add account
                <ChevronDownIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end">
                {allItems.map((item) => (
                  <MenuItem key={item.id} onClick={() => openConnect(item.id)}>
                    <ProviderIcon id={item.id} />
                    <span translate="no">
                      {item.kind === "antigravity-acp" ? DISPLAY_NAME[ANTIGRAVITY_ACP_NAV_ID] : displayName(item.provider)}
                    </span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </div>
        </div>
        {deviceTabs}

        {!isConnected ? (
          <SettingsGroup>
            <SettingsRow
              title={
                environment.connection.phase === "error"
                  ? "Could not connect to this device"
                  : "Device unavailable"
              }
              description={
                connectionErrorText(environment.connection, m) ??
                connectionStatusTitle(environment.connection, m)
              }
            />
          </SettingsGroup>
        ) : error || status === null ? (
          <SettingsGroup>
            {error ? (
              <SettingsRow title="Could not read provider accounts" description={error} />
            ) : (
              <SettingsRow title="Reading provider accounts" control={<Spinner className="size-4" />} />
            )}
          </SettingsGroup>
        ) : (
          <SettingsGroup divided={false} className="overflow-hidden @min-[700px]/providers:grid @min-[700px]/providers:grid-cols-[15rem_minmax(0,1fr)]">
            <nav
              aria-label="Providers"
              className="border-b-[0.5px] border-(--rb-hairline-strong) bg-muted/20 p-2 @min-[700px]/providers:border-e-[0.5px] @min-[700px]/providers:border-b-0"
            >
              {connected.length > 0 ? (
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground">
                    <span>Connected</span>
                    <span className="tabular-nums">{connected.length}</span>
                  </div>
                  {connected.map((item) => (
                    <ProviderRailItem
                      key={item.id}
                      item={item}
                      agyList={agyList}
                      selected={item.id === resolvedSelectedId}
                      onSelect={() => onSelectProvider(item.id)}
                    />
                  ))}
                </div>
              ) : null}

              {connected.length > 0 && notConnected.length > 0 ? (
                <div className="my-2 mx-2.5 h-[0.5px] bg-(--rb-hairline)" />
              ) : null}

              {notConnected.length > 0 ? (
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground">
                    <span>Not connected</span>
                    <span className="tabular-nums">{notConnected.length}</span>
                  </div>
                  {notConnected.map((item) => (
                    <ProviderRailItem
                      key={item.id}
                      item={item}
                      agyList={agyList}
                      selected={item.id === resolvedSelectedId}
                      onSelect={() => onSelectProvider(item.id)}
                    />
                  ))}
                </div>
              ) : null}
            </nav>

            <div className="min-w-0 p-5">
              {selectedItem && environmentId !== null ? (
                selectedItem.kind === "antigravity-acp" ? (
                  <AntigravityDetailPane
                    environmentId={environmentId}
                    entries={agyEntries}
                    accounts={agyList}
                    effort={effort}
                    onChanged={onProviderChanged}
                    onOpenConnect={(existingInstanceId) =>
                      connect({ kind: "antigravity", existingInstanceId })
                    }
                  />
                ) : (
                  <RubatoProviderDetailPane
                    environmentId={environmentId}
                    provider={selectedItem.provider}
                    effort={effort}
                    customModels={customModels}
                    onChanged={onProviderChanged}
                    onOpenConnect={() => connect({ kind: "rubato", providerId: selectedItem.provider.id })}
                  />
                )
              ) : null}
            </div>
          </SettingsGroup>
        )}

        {environmentId !== null && connectRubatoProvider ? (
          <ConnectRubatoDialog
            environmentId={environmentId}
            provider={connectRubatoProvider}
            onClose={() => setConnectModal(null)}
            onConnected={finishConnection}
          />
        ) : null}

        {environmentId !== null && connectModal?.kind === "antigravity" ? (
          <AntigravityConnectDialog
            environmentId={environmentId}
            environmentLabel={environment.label}
            readOnly={readOnly}
            entries={agyEntries}
            liveById={liveById}
            existingInstanceId={connectModal.existingInstanceId}
            onClose={() => setConnectModal(null)}
            onConnected={finishConnection}
          />
        ) : null}
      </section>
    </SettingsPageContainer>
  );
}

function ProviderRailItem({
  item,
  agyList,
  selected,
  onSelect,
}: {
  item: ProviderNavItem;
  agyList: ReadonlyArray<AgyAccount>;
  selected: boolean;
  onSelect: () => void;
}) {
  const isAgy = item.kind === "antigravity-acp";
  const label = isAgy ? DISPLAY_NAME[ANTIGRAVITY_ACP_NAV_ID]! : displayName(item.provider);

  let subtitle: string | null = null;
  let dotTone: RubatoStatusTone = "neutral";

  if (isAgy) {
    const activeCount = agyList.filter((account) => account.state !== "off").length;
    const connectedCount = agyList.filter((account) => account.state === "connected").length;
    const needsSignIn = agyList.some((account) => account.state === "signin" || account.state === "absent");
    if (agyList.length === 0) {
      subtitle = null;
    } else if (activeCount === 0) {
      subtitle = "Off";
    } else if (needsSignIn) {
      subtitle = "Needs sign-in";
      dotTone = "warning";
    } else {
      subtitle = connectedCount === 1 ? "1 account" : `${activeCount} accounts`;
      dotTone = connectedCount > 0 ? "success" : "neutral";
    }
  } else {
    const { provider } = item;
    if (provider.disabled) {
      subtitle = "Off";
    } else if (provider.accounts.length > 0) {
      const state = STATE_VIEW[provider.state];
      dotTone = state.tone;
      subtitle =
        state.tone === "warning"
          ? state.label
          : provider.accounts.length === 1
            ? "1 account"
            : `${provider.accounts.length} accounts`;
    } else if (provider.state !== "absent") {
      dotTone = STATE_VIEW[provider.state].tone;
      subtitle = STATE_VIEW[provider.state].label;
    }
  }

  const dotClass = statusDotClass(dotTone);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected ? "bg-accent/15 text-foreground" : "hover:bg-accent/10",
        !item.active && !selected && "opacity-75",
      )}
    >
      <ProviderIcon id={item.id} className="size-4.5" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span
            className={cn("truncate text-[13px]", selected || item.active ? "font-medium text-foreground" : "text-foreground/85")}
            translate="no"
          >
            {label}
          </span>
          {dotClass ? <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClass)} /> : null}
        </span>
        {subtitle ? <span className="block truncate text-[11px] text-muted-foreground">{subtitle}</span> : null}
      </span>
    </button>
  );
}

function useProviderEnabled(environmentId: ReadyEnvironmentId, provider: ProviderStatus, onChanged: () => void) {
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

function DetailHeader({
  id,
  name,
  accountCount,
  control,
}: {
  id: string;
  name: string;
  accountCount: number;
  control?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-b-[0.5px] border-(--rb-hairline) pb-3.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <ProviderIcon id={id} className="size-5" />
        <h3 className="truncate text-[15px] font-semibold text-foreground" translate="no">
          {name}
        </h3>
        {accountCount > 0 ? (
          <RubatoStatusTag tone="neutral">
            {accountCount === 1 ? "1 account" : `${accountCount} accounts`}
          </RubatoStatusTag>
        ) : null}
      </div>
      {control ? <div className="flex shrink-0 items-center gap-2">{control}</div> : null}
    </div>
  );
}

function RubatoProviderDetailPane({
  environmentId,
  provider,
  effort,
  customModels,
  onChanged,
  onOpenConnect,
}: {
  environmentId: ReadyEnvironmentId;
  provider: ProviderStatus;
  effort: EffortState;
  customModels: CustomModelsState;
  onChanged: () => void;
  onOpenConnect: () => void;
}) {
  const name = displayName(provider);
  const enabled = provider.disabled !== true;
  const { switching, setEnabled } = useProviderEnabled(environmentId, provider, onChanged);
  const accounts = provider.accounts.toSorted(
    (a, b) => rubatoAccountOrder(a.modelSuffix) - rubatoAccountOrder(b.modelSuffix),
  );
  const hasAccounts = accounts.length > 0;
  const [balancing, setBalancing] = useState(false);

  const toggleLoadBalancing = async (next: boolean) => {
    setBalancing(true);
    try {
      await rubatoAuth.setLoadBalancing(environmentId, provider.id, next);
      onChanged();
    } catch (error) {
      reportError("Could not update account load balancing", error);
    } finally {
      setBalancing(false);
    }
  };

  return (
    <div className="space-y-5">
      <DetailHeader
        id={provider.id}
        name={name}
        accountCount={accounts.length}
        control={
          hasAccounts ? (
            <Switch
              checked={enabled}
              disabled={switching}
              onCheckedChange={(checked) => void setEnabled(Boolean(checked))}
              aria-label={`Use ${name}`}
            />
          ) : null
        }
      />

      {!hasAccounts ? (
        <SettingsGroup>
          <SettingsRow
            title="Not connected"
            control={
              <Button size="xs" variant="default" onClick={onOpenConnect}>
                Connect
              </Button>
            }
          />
        </SettingsGroup>
      ) : (
        <>
          <div className="space-y-2">
            <h4 className="px-1 text-xs font-semibold text-muted-foreground">Accounts</h4>
            <SettingsGroup>
              {accounts.map((account) => (
                <AccountRow
                  key={account.name}
                  environmentId={environmentId}
                  provider={provider}
                  account={account}
                  onChanged={onChanged}
                />
              ))}
              <button type="button" data-rubato-list-row="" onClick={onOpenConnect} className={ADD_ROW_CLASS}>
                <span className="inline-flex items-center gap-2">
                  <PlusIcon aria-hidden className="size-3.5 shrink-0" />
                  <span>Add account</span>
                </span>
              </button>
            </SettingsGroup>
          </div>

          {provider.id === "anthropic" ? (
            <SettingsGroup>
              <SettingsRow
                title="Balance across accounts"
                description="New chats use the account with the most quota left."
                control={
                  <Switch
                    checked={provider.loadBalancing === true}
                    disabled={balancing}
                    onCheckedChange={(checked) => void toggleLoadBalancing(Boolean(checked))}
                    aria-label="Balance across accounts"
                  />
                }
              />
            </SettingsGroup>
          ) : null}

          <ProviderModelsSection
            key={provider.id}
            environmentId={environmentId}
            providerId={provider.id}
            effort={effort}
            customModels={customModels}
          />
        </>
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
    <span className="inline-flex max-w-full flex-wrap items-center gap-1">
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
        className="h-6 w-40 min-w-0 max-w-full px-2 text-xs"
      />
      <span className="inline-flex shrink-0 items-center gap-1">
        <Button size="icon-xs" variant="ghost" disabled={saving} onClick={() => void commit()} aria-label="Save name">
          <CheckIcon className="size-3.5" />
        </Button>
        <Button size="icon-xs" variant="ghost" disabled={saving} onClick={() => onEditingChange(false)} aria-label="Cancel rename">
          <XIcon className="size-3.5" />
        </Button>
      </span>
    </span>
  );
}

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
  environmentId: ReadyEnvironmentId;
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
          title: `${displayTitle}: ${result.kind === "ok" ? "working" : result.kind === "unsupported" ? "cannot pre-check" : "needs attention"}`,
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
      if (!(await confirm(accountRemoveConfirmMessage(displayName(provider), account)))) return;
      try {
        await rubatoAuth.remove(environmentId, provider.id, account.name);
        onChanged();
      } catch (error) {
        reportError("Could not remove the account", error);
      }
    });

  return (
    <SettingsRow
      className={renaming ? "[&_h3]:min-w-0" : undefined}
      title={
        <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-2">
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
          {account.modelSuffix && shouldShowAccountTag(displayTitle, account.modelSuffix.slice(1)) ? (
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
              ...(account.type ? [{ text: TYPE_LABEL[account.type] ?? account.type, name: account.type === "oauth" }] : []),
              { text: state.label, className: stateTextClass(state.tone) },
              ...(account.source === "env" ? [{ text: "Environment variable" }] : []),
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
              {account.pinned ? "Use all accounts" : "Use only this account"}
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

/** A running sign-in flow; shared by the connect modal and the first-run welcome screen. */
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
  const [pollError, setPollError] = useState<string | null>(null);
  const pollFailuresRef = useRef(0);
  const running = job.status === "running";
  const promptId = job.prompt?.id;

  useEffect(() => {
    setValue("");
  }, [promptId]);

  useEffect(() => {
    setCopied(false);
  }, [job.authUrl?.url]);

  useEffect(() => {
    if (!running || environmentId === null) return;
    let alive = true;
    pollFailuresRef.current = 0;
    setPollError(null);
    const poll = async () => {
      try {
        const next = await rubatoAuth.loginState(environmentId, job.id);
        if (alive) {
          pollFailuresRef.current = 0;
          setPollError(null);
          onJob(next);
        }
      } catch (error) {
        console.error("[RubatoProvidersSettings] login poll failed", error);
        if (!alive) return;
        pollFailuresRef.current += 1;
        if (pollFailuresRef.current >= 3) {
          setPollError(uiText("Sign-in service unreachable. Cancel and try again."));
        }
      }
    };
    const timer = window.setInterval(() => void poll(), 700);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [environmentId, job.id, running, onJob]);

  useEffect(() => {
    if (!running) {
      if (job.status === "error" && job.message) {
        console.error("[RubatoProvidersSettings] sign-in failed", job.id, job.message);
      }
      onFinished(job);
    }
  }, [job, running, onFinished]);

  const answer = async (reply: string) => {
    if (promptId === undefined || environmentId === null) return;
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
    <div className="space-y-3 text-[13px]">
      {job.authUrl ? (
        <div className="space-y-2.5 rounded-lg border-[0.5px] border-(--rb-hairline-strong) bg-muted/20 p-3.5">
          <p className="text-foreground">{job.authUrl.instructions ?? "Finish signing in with your browser."}</p>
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
        <div className="space-y-2.5 rounded-lg border-[0.5px] border-(--rb-hairline-strong) bg-muted/20 p-3.5">
          <p>Enter this code on the verification page:</p>
          <div className="flex flex-wrap items-center gap-3">
            <code className="rounded-md bg-muted px-3 py-1.5 font-mono text-lg tracking-widest">
              {job.deviceCode.userCode}
            </code>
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
            <p>{prompt.message}</p>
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
            <p className="whitespace-pre-line text-xs text-muted-foreground">
              {prompt.kind === "manual_code"
                ? "If the browser is on another device, paste the code or redirect URL here."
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
      {running && pollError ? <p className="text-xs text-destructive-foreground">{pollError}</p> : null}

      {!running && job.status !== "done" ? (
        <p className={job.status === "error" ? "text-destructive-foreground" : "text-muted-foreground"}>
          {job.status === "cancelled" ? uiText("Sign-in cancelled.") : uiText("Sign-in failed. Try again.")}
        </p>
      ) : null}

      <div className="flex justify-end pt-1">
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

function ConnectRubatoDialog({
  environmentId,
  provider,
  onClose,
  onConnected,
}: {
  environmentId: ReadyEnvironmentId;
  provider: ProviderStatus;
  onClose: () => void;
  onConnected: () => void;
}) {
  const name = displayName(provider);
  const [job, setJob] = useState<LoginJob | null>(null);
  const [starting, setStarting] = useState(false);
  const autoStartedRef = useRef(false);
  const doneRef = useRef(false);

  const startMethod = useCallback(
    async (method: LoginMethod) => {
      setStarting(true);
      try {
        setJob(await rubatoAuth.login(environmentId, provider.id, method));
      } catch (error) {
        reportError(`Could not start ${name} sign-in`, error);
      } finally {
        setStarting(false);
      }
    },
    [environmentId, name, provider.id],
  );

  useEffect(() => {
    if (autoStartedRef.current || provider.methods.length !== 1) return;
    autoStartedRef.current = true;
    const only = provider.methods[0];
    if (only) void startMethod(only);
  }, [provider.methods, startMethod]);

  const handleClose = useCallback(() => {
    if (job && job.status === "running") {
      void rubatoAuth.cancel(environmentId, job.id).catch(() => {});
    }
    onClose();
  }, [environmentId, job, onClose]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) handleClose(); }}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <ProviderIcon id={provider.id} className="size-4.5" />
            <span>
              Connect <span translate="no">{name}</span>
            </span>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {job ? (
            <LoginFlow
              environmentId={environmentId}
              job={job}
              onJob={setJob}
              onFinished={(finished) => {
                if (finished.status === "done" && !doneRef.current) {
                  doneRef.current = true;
                  toastManager.add({
                    type: "success",
                    title: `${name} connected`,
                    description: finished.message ?? undefined,
                  });
                  onConnected();
                }
              }}
              onClose={handleClose}
            />
          ) : starting ? (
            <div className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
              <Spinner className="size-4" />
              <span>Starting…</span>
            </div>
          ) : (
            <div className="space-y-2">
              {provider.methods.map((method, index) => (
                <button
                  key={method}
                  type="button"
                  onClick={() => void startMethod(method)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border-[0.5px] border-(--rb-hairline-strong) bg-card px-4 py-3 text-left transition-colors hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="text-[13px] font-medium text-foreground">{METHOD_LABEL[method] ?? method}</span>
                  {index === 0 ? <RubatoStatusTag tone="neutral">Recommended</RubatoStatusTag> : <ChevronRightIcon className="size-4 text-muted-foreground" />}
                </button>
              ))}
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** Direct per-provider model list; saves visibility to server model preferences so toggles persist. */
interface CustomModelsState {
  readonly byProvider: Readonly<Record<string, readonly CustomModelEntry[]>>;
  readonly busy: boolean;
  readonly reload: () => void;
  readonly add: (
    provider: string,
    input: { readonly id: string; readonly baseId: string; readonly name?: string },
  ) => Promise<boolean>;
  readonly remove: (provider: string, id: string) => Promise<boolean>;
}

function useCustomModels(environmentId: EnvironmentId, onChanged: () => void): CustomModelsState {
  const [byProvider, setByProvider] = useState<Readonly<Record<string, readonly CustomModelEntry[]>>>({});
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    if (environmentId === null) return;
    rubatoAuth
      .customModels(environmentId)
      .then((res) => setByProvider(res.providers ?? {}))
      .catch(() => undefined);
  }, [environmentId]);

  useEffect(() => {
    reload();
  }, [reload]);

  const add = useCallback(
    async (
      provider: string,
      input: { readonly id: string; readonly baseId: string; readonly name?: string },
    ): Promise<boolean> => {
      if (environmentId === null) return false;
      setBusy(true);
      try {
        const res = await rubatoAuth.addCustomModel(environmentId, { provider, ...input });
        setByProvider(res.providers ?? {});
        toastManager.add({ type: "success", title: `Added custom model ${input.name?.trim() || input.id}` });
        onChanged();
        return true;
      } catch (error) {
        reportError("Could not add custom model", error);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [environmentId, onChanged],
  );

  const remove = useCallback(
    async (provider: string, id: string): Promise<boolean> => {
      if (environmentId === null) return false;
      setBusy(true);
      try {
        const res = await rubatoAuth.removeCustomModel(environmentId, provider, id);
        setByProvider(res.providers ?? {});
        toastManager.add({ type: "success", title: `Removed custom model ${id}` });
        onChanged();
        return true;
      } catch (error) {
        reportError("Could not remove custom model", error);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [environmentId, onChanged],
  );

  return { byProvider, busy, reload, add, remove };
}

function ProviderModelsSection({
  environmentId,
  providerId,
  effort,
  customModels,
}: {
  environmentId: ReadyEnvironmentId;
  providerId: string;
  effort: EffortState;
  customModels?: CustomModelsState;
}) {
  const serverProviders =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(environmentId);
  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const [savingSlug, setSavingSlug] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [optimisticHidden, setOptimisticHidden] = useState<ReadonlySet<string> | null>(null);
  const pendingHiddenRef = useRef<Set<string> | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSavesRef = useRef(0);
  const latestSettingsRef = useRef(settings);
  latestSettingsRef.current = settings;
  const rubato = serverProviders.find((provider) => provider.driver === RUBATO_DRIVER);
  const models = (rubato?.models ?? []).filter((model: ServerProviderModel) => model.slug.startsWith(`${providerId}/`));
  const providerCustom = customModels?.byProvider[providerId] ?? [];
  const pendingCustom = pendingCustomModelEntries(providerId, models, providerCustom);
  const baseCandidates = baseModelCandidates(providerId, models, providerCustom);
  if (!rubato || (models.length === 0 && pendingCustom.length === 0)) return null;

  const customById = new Map(providerCustom.map((entry) => [entry.id, entry]));
  const baseLabelById = new Map(baseCandidates.map((candidate) => [candidate.id, candidate.name]));
  const allowCustom = Boolean(customModels) && canAddCustomModel(providerId) && baseCandidates.length > 0;

  const instanceId = rubato.instanceId as ProviderInstanceId;
  const preferences = settings.providerModelPreferences?.[instanceId] ?? { hiddenModels: [], modelOrder: [] };
  const hidden = optimisticHidden ?? new Set(preferences.hiddenModels);

  const setShown = (slug: string, shown: boolean) => {
    const base = pendingHiddenRef.current ?? new Set(latestSettingsRef.current.providerModelPreferences?.[instanceId]?.hiddenModels ?? []);
    const next = new Set(base);
    if (shown) next.delete(slug);
    else next.add(slug);
    pendingHiddenRef.current = next;
    setOptimisticHidden(new Set(next));
    pendingSavesRef.current += 1;
    setSavingSlug(slug);
    const hiddenSnapshot = [...next];
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        const currentSettings = latestSettingsRef.current;
        const currentPrefs = currentSettings.providerModelPreferences?.[instanceId] ?? {
          hiddenModels: [],
          modelOrder: [],
        };
        await updateModelPreferences({
          providerModelPreferences: {
            ...currentSettings.providerModelPreferences,
            [instanceId]: {
              ...currentPrefs,
              hiddenModels: hiddenSnapshot,
              modelOrder: [...currentPrefs.modelOrder],
            },
          },
        });
      })
      .finally(() => {
        pendingSavesRef.current -= 1;
        if (pendingSavesRef.current <= 0) {
          pendingSavesRef.current = 0;
          pendingHiddenRef.current = null;
          setOptimisticHidden(null);
          setSavingSlug(null);
        }
      });
  };

  const handleRemove = async (id: string) => {
    if (!customModels) return;
    setRemovingId(id);
    try {
      await customModels.remove(providerId, id);
    } finally {
      setRemovingId(null);
    }
  };

  const totalCount = models.length + pendingCustom.length;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h4 className="text-xs font-semibold text-muted-foreground">Models</h4>
        <span className="text-xs text-muted-foreground tabular-nums">{totalCount}</span>
      </div>
      <SettingsGroup>
        {models.map((model: ServerProviderModel) => {
          const modelId = modelIdFromSlug(providerId, model.slug);
          const customEntry = model.isCustom ? customById.get(modelId) : undefined;
          const isHidden = hidden.has(model.slug);
          const baseLabel = customEntry ? (baseLabelById.get(customEntry.baseId) ?? customEntry.baseId) : null;
          const showInlineId = !customEntry && modelId !== model.name;
          return (
            <SettingsRow
              key={model.slug}
              title={
                <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
                  <span translate="no" className={cn("truncate", isHidden && "text-muted-foreground")}>
                    {model.name}
                  </span>
                  {showInlineId ? (
                    <span
                      translate="no"
                      className="hidden truncate font-mono text-[11px] font-normal text-muted-foreground/65 sm:inline"
                    >
                      {modelId}
                    </span>
                  ) : null}
                  {customEntry ? <RubatoStatusTag tone="outline">Custom</RubatoStatusTag> : null}
                </span>
              }
              description={
                customEntry ? (
                  <span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                    <span translate="no" className="font-mono text-[11px]">
                      {modelId}
                    </span>
                    <span aria-hidden>·</span>
                    <span>{`Based on ${baseLabel}`}</span>
                  </span>
                ) : undefined
              }
              control={
                <div className="flex items-center gap-2">
                  {customEntry ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={removingId === modelId || customModels?.busy}
                            className="text-muted-foreground hover:text-destructive"
                            aria-label="Remove custom model"
                            onClick={() => void handleRemove(modelId)}
                          />
                        }
                      >
                        {removingId === modelId ? <Spinner className="size-3.5" /> : <Trash2Icon className="size-3.5" />}
                      </TooltipTrigger>
                      <TooltipPopup>Remove custom model</TooltipPopup>
                    </Tooltip>
                  ) : null}
                  <ModelEffortControl slug={model.slug} name={model.name} capabilities={model.capabilities} effort={effort} />
                  <Switch
                    checked={!isHidden}
                    disabled={savingSlug === model.slug}
                    onCheckedChange={(checked) => void setShown(model.slug, Boolean(checked))}
                    aria-label={`Show ${model.name}`}
                  />
                </div>
              }
            />
          );
        })}

        {pendingCustom.map((entry) => {
          const baseLabel = baseLabelById.get(entry.baseId) ?? entry.baseId;
          return (
            <SettingsRow
              key={`custom-pending:${entry.id}`}
              title={
                <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
                  <span translate="no" className="truncate">
                    {entry.name || entry.id}
                  </span>
                  <RubatoStatusTag tone="outline">Custom</RubatoStatusTag>
                </span>
              }
              description={
                <span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                  <span translate="no" className="font-mono text-[11px]">
                    {entry.id}
                  </span>
                  <span aria-hidden>·</span>
                  <span>{`Based on ${baseLabel}`}</span>
                  <span aria-hidden>·</span>
                  <span>Updating…</span>
                </span>
              }
              control={
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={removingId === entry.id || customModels?.busy}
                        className="text-muted-foreground hover:text-destructive"
                        aria-label="Remove custom model"
                        onClick={() => void handleRemove(entry.id)}
                      />
                    }
                  >
                    {removingId === entry.id ? <Spinner className="size-3.5" /> : <Trash2Icon className="size-3.5" />}
                  </TooltipTrigger>
                  <TooltipPopup>Remove custom model</TooltipPopup>
                </Tooltip>
              }
            />
          );
        })}

        {allowCustom ? (
          <button
            type="button"
            data-rubato-list-row=""
            onClick={() => setAdding(true)}
            className={ADD_ROW_CLASS}
          >
            <span className="inline-flex items-center gap-2">
              <PlusIcon aria-hidden className="size-3.5 shrink-0" />
              <span>Add model</span>
            </span>
          </button>
        ) : null}
      </SettingsGroup>

      {adding && customModels ? (
        <AddCustomModelDialog
          providerId={providerId}
          baseCandidates={baseCandidates}
          busy={customModels.busy}
          onClose={() => setAdding(false)}
          onSubmit={async (input) => {
            const ok = await customModels.add(providerId, input);
            if (ok) setAdding(false);
          }}
        />
      ) : null}
    </div>
  );
}

function AddCustomModelDialog({
  providerId,
  baseCandidates,
  busy,
  onClose,
  onSubmit,
}: {
  providerId: string;
  baseCandidates: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: { readonly id: string; readonly baseId: string; readonly name?: string }) => Promise<void>;
}) {
  const [newId, setNewId] = useState("");
  const [selectedBaseId, setSelectedBaseId] = useState(baseCandidates[0]?.id ?? "");
  const [displayName, setDisplayName] = useState("");
  const baseLabelById = new Map(baseCandidates.map((candidate) => [candidate.id, candidate.name]));
  const effectiveBaseId =
    selectedBaseId && baseCandidates.some((candidate) => candidate.id === selectedBaseId)
      ? selectedBaseId
      : (baseCandidates[0]?.id ?? "");

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedId = newId.trim();
    if (!trimmedId || !effectiveBaseId) return;
    const trimmedName = displayName.trim();
    await onSubmit({
      id: trimmedId,
      baseId: effectiveBaseId,
      ...(trimmedName ? { name: trimmedName } : {}),
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add model</DialogTitle>
        </DialogHeader>
        <form onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`custom-model-id-${providerId}`}>
                Model ID
              </label>
              <Input
                id={`custom-model-id-${providerId}`}
                size="sm"
                autoFocus
                spellCheck={false}
                value={newId}
                onChange={(event) => setNewId(event.target.value)}
                placeholder={effectiveBaseId}
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Copy settings from</label>
              <Select value={effectiveBaseId} onValueChange={(next) => next && setSelectedBaseId(next)}>
                <SelectTrigger size="sm" aria-label="Copy settings from" className="w-full text-xs">
                  <SelectValue>
                    <span className="flex w-full items-center justify-between gap-2">
                      <span translate="no" className="truncate">
                        {baseLabelById.get(effectiveBaseId) ?? effectiveBaseId}
                      </span>
                      <span translate="no" className="truncate font-mono text-[11px] text-muted-foreground">
                        {effectiveBaseId}
                      </span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  {baseCandidates.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      <span className="flex w-full items-center justify-between gap-3">
                        <span translate="no">{candidate.name}</span>
                        <span translate="no" className="font-mono text-[11px] text-muted-foreground">
                          {candidate.id}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`custom-model-name-${providerId}`}>
                Display name (optional)
              </label>
              <Input
                id={`custom-model-name-${providerId}`}
                size="sm"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="Defaults to model ID"
              />
            </div>

            <p className="text-xs leading-relaxed text-muted-foreground">
              Uses the base model&apos;s limits and pricing. Replaced automatically when officially added.
            </p>
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="ghost" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" type="submit" disabled={busy || !newId.trim() || !effectiveBaseId}>
              {busy ? <Spinner className="size-3.5" /> : null}
              Add model
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function AntigravityDetailPane({
  environmentId,
  entries,
  accounts,
  effort,
  onChanged,
  onOpenConnect,
}: {
  environmentId: ReadyEnvironmentId;
  entries: AgyEntries;
  accounts: ReadonlyArray<AgyAccount>;
  effort: EffortState;
  onChanged: () => void;
  onOpenConnect: (existingInstanceId?: string) => void;
}) {
  const persistInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const { names: accountNames, saveName } = useRubatoAccountNames(environmentId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);

  const pickerNames = useMemo(
    () =>
      accounts.map((account) => accountNames?.[account.key]?.trim() || account.name || "Google account"),
    [accounts, accountNames],
  );

  const setAccountEnabled = async (account: AgyAccount, enabled: boolean) => {
    const byId = new Map(entries);
    const targets = account.prompts
      .map((prompt) => [prompt.instanceId, byId.get(prompt.instanceId)] as const)
      .filter((entry): entry is readonly [string, ProviderInstanceConfig] => Boolean(entry[1]));
    if (targets.length === 0) return;
    setBusyId(account.key);
    try {
      for (const [instanceId, instance] of targets) {
        const result = await persistInstance({
          operation: "upsert",
          instanceId: ProviderInstanceId.make(instanceId),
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

  const removeAccount = async (account: AgyAccount, name: string) => {
    if (!account.isolated) return;
    if (!(await confirm(`Remove '${name}' from Antigravity? You can sign in again later.`))) return;
    const ids = new Set([account.key, ...account.prompts.map((prompt) => prompt.instanceId)]);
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

  return (
    <div className="space-y-5">
      <DetailHeader
        id={ANTIGRAVITY_ACP_NAV_ID}
        name={DISPLAY_NAME[ANTIGRAVITY_ACP_NAV_ID]!}
        accountCount={accounts.length}
      />

      {accounts.length === 0 ? (
        <SettingsGroup>
          <SettingsRow
            title="Not connected"
            control={
              <Button size="xs" variant="default" onClick={() => onOpenConnect()}>
                Connect
              </Button>
            }
          />
        </SettingsGroup>
      ) : (
        <>
          <div className="space-y-2">
            <h4 className="px-1 text-xs font-semibold text-muted-foreground">Accounts</h4>
            <SettingsGroup>
              {accounts.map((account) => {
                const view = AGY_STATE_VIEW[account.state];
                const isolatedId = account.isolated ? account.key : null;
                const on = account.state !== "off";
                const defaultName = account.name ?? "Google account";
                const customName = accountNames?.[account.key]?.trim();
                const name = customName || defaultName;
                const tag = agyPickerTag(account, customName, pickerNames);
                const needsSignIn = account.state === "signin" || account.state === "absent";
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

                return (
                  <SettingsRow
                    key={account.key}
                    className={renamingKey === account.key ? "[&_h3]:min-w-0" : undefined}
                    title={
                      <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-2">
                        <EditableAccountName
                          name={name}
                          fallback={defaultName}
                          editing={renamingKey === account.key}
                          onEditingChange={(editing) => setRenamingKey(editing ? account.key : null)}
                          onSave={renameAgyAccount}
                        />
                        {tag && shouldShowAccountTag(name, tag) ? (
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
                        {isolatedId && on && needsSignIn ? (
                          <Button size="xs" variant="outline" onClick={() => onOpenConnect(isolatedId)}>
                            Sign in
                          </Button>
                        ) : null}
                        <Switch
                          checked={on}
                          disabled={busy}
                          onCheckedChange={(checked) => void setAccountEnabled(account, Boolean(checked))}
                          aria-label={`Use ${name}`}
                        />
                        <AccountMenu busy={busy}>
                          {isolatedId && on ? (
                            <MenuItem onClick={() => onOpenConnect(isolatedId)}>
                              <LogInIcon />
                              {needsSignIn ? "Sign in" : "Change Google account"}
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
                  />
                );
              })}
              <button type="button" data-rubato-list-row="" onClick={() => onOpenConnect()} className={ADD_ROW_CLASS}>
                <span className="inline-flex items-center gap-2">
                  <PlusIcon aria-hidden className="size-3.5 shrink-0" />
                  <span>Add Google account</span>
                </span>
              </button>
            </SettingsGroup>
          </div>

          <ProviderModelsSection environmentId={environmentId} providerId="agy" effort={effort} />
        </>
      )}
    </div>
  );
}

function AgyStepBar({ step }: { step: AgyWizardStep }) {
  const steps: ReadonlyArray<{ id: AgyWizardStep; num: number; label: string }> = [
    { id: "runtime", num: 1, label: "Setup" },
    { id: "signin", num: 2, label: "Google sign-in" },
    { id: "done", num: 3, label: "Done" },
  ];
  const order: Record<AgyWizardStep, number> = { runtime: 0, signin: 1, done: 2 };
  const current = order[step];
  return (
    <div className="flex items-center gap-2 border-y-[0.5px] border-(--rb-hairline) bg-muted/20 px-6 py-2.5 text-xs">
      {steps.map((entry, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <div key={entry.id} className="flex items-center gap-2">
            {index > 0 ? <div className="h-[0.5px] w-5 bg-(--rb-hairline-strong)" /> : null}
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  "inline-flex size-4.5 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums",
                  done
                    ? "bg-success/15 text-success"
                    : active
                      ? "bg-accent text-accent-foreground"
                      : "bg-muted text-muted-foreground",
                )}
              >
                {done ? <CheckIcon className="size-3" /> : entry.num}
              </span>
              <span
                className={cn(
                  done ? "text-success" : active ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {entry.label}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AntigravityConnectDialog({
  environmentId,
  environmentLabel = "this machine",
  readOnly = false,
  entries,
  liveById,
  existingInstanceId,
  onClose,
  onConnected,
}: {
  environmentId: ReadyEnvironmentId;
  environmentLabel?: string | undefined;
  readOnly?: boolean | undefined;
  entries: AgyEntries;
  liveById: ReadonlyMap<string, ServerProvider>;
  existingInstanceId?: string | undefined;
  onClose: () => void;
  onConnected: () => void;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const persistInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const { saveName } = useRubatoAccountNames(environmentId);
  const nextSlot = useMemo(() => nextAgyAccountSlot(entries), [entries]);
  const installation = settings.providerInstances?.[ProviderInstanceId.make("rubato")]?.config as
    | { readonly agyBinaryPath?: unknown }
    | undefined;
  const staticBinary =
    agyBinaryPathOf(entries) ||
    (typeof installation?.agyBinaryPath === "string" ? installation.agyBinaryPath.trim() : "");

  const [probedBinary, setProbedBinary] = useState<string>("");
  const [probing, setProbing] = useState<boolean>(!existingInstanceId);
  const [customPathOpen, setCustomPathOpen] = useState(false);
  const [customBinaryPath, setCustomBinaryPath] = useState("");
  const [label, setLabel] = useState("");
  const [instanceId, setInstanceId] = useState<string | null>(existingInstanceId ?? null);
  const [createdInstanceId, setCreatedInstanceId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [forceRuntimeStep, setForceRuntimeStep] = useState(false);
  const [liveWaitTimedOut, setLiveWaitTimedOut] = useState(false);
  const completedRef = useRef(false);
  const cancelledRef = useRef(false);
  const autoCreateAttemptedRef = useRef(false);

  useEffect(() => {
    let alive = true;
    void rubatoAuth
      .prepareAgy(environmentId)
      .then((res) => {
        if (alive && res.agyBinaryPath) setProbedBinary(res.agyBinaryPath);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setProbing(false);
      });
    return () => {
      alive = false;
    };
  }, [environmentId]);

  const detectedBinary = probedBinary || staticBinary;
  const existingInstalled = Array.from(liveById.values()).some(
    (provider) => provider.driver === ANTIGRAVITY_DRIVER && provider.installed,
  );

  const live = instanceId ? liveById.get(instanceId) : undefined;
  const isAuthenticated = Boolean(live && (live.auth?.status === "authenticated" || live.status === "ready"));

  const ensureInstance = useCallback(
    async (binaryOverride: string, options?: { readonly clearBinary?: boolean }): Promise<string | null> => {
      if (instanceId) {
        const existingConfig = entries.find(([id]) => id === instanceId)?.[1];
        const config = isAgyConfig(existingConfig?.config) ? existingConfig.config : {};
        const currentBinary = typeof config.binaryPath === "string" ? config.binaryPath : "";
        const shouldUpdateBinary =
          options?.clearBinary === true ? currentBinary !== "" : Boolean(binaryOverride) && binaryOverride !== currentBinary;
        if (!shouldUpdateBinary) return instanceId;
        setCreating(true);
        setInstallError(null);
        try {
          const updated: ProviderInstanceConfig = existingConfig
            ? {
                ...existingConfig,
                config: { ...config, binaryPath: binaryOverride },
              }
            : {
                driver: ProviderDriverKind.make(ANTIGRAVITY_DRIVER),
                displayName: label.trim() || nextSlot.defaultLabel,
                enabled: true,
                environment: [
                  { name: LOCAL_AGY_AGENT_ENV, value: "rubato-lead", sensitive: false },
                  { name: LOCAL_AGY_ISOLATED_ENV, value: "1", sensitive: false },
                ],
                config: {
                  authMethod: "oauth-personal",
                  binaryPath: binaryOverride,
                },
              };
          const result = await persistInstance({
            operation: "upsert",
            instanceId: ProviderInstanceId.make(instanceId),
            instance: updated,
          });
          if (result._tag !== "Success") {
            setInstallError(uiText(formatCommandFailure(result, "Could not update the Antigravity binary path.")));
            return null;
          }
          return instanceId;
        } catch (error) {
          console.error("[RubatoProvidersSettings] update Antigravity binary path failed", error);
          setInstallError(uiText("Could not update the Antigravity binary path."));
          return null;
        } finally {
          setCreating(false);
        }
      }
      const displayNameText = label.trim() || nextSlot.defaultLabel;
      setCreating(true);
      setInstallError(null);
      try {
        const instance: ProviderInstanceConfig = {
          driver: ProviderDriverKind.make(ANTIGRAVITY_DRIVER),
          displayName: displayNameText,
          enabled: true,
          environment: [
            { name: LOCAL_AGY_AGENT_ENV, value: "rubato-lead", sensitive: false },
            { name: LOCAL_AGY_ISOLATED_ENV, value: "1", sensitive: false },
          ],
          config: {
            authMethod: "oauth-personal",
            binaryPath: binaryOverride,
          },
        };
        const result = await persistInstance({
          operation: "create",
          instanceId: ProviderInstanceId.make(nextSlot.id),
          instance,
        });
        if (result._tag !== "Success") {
          setInstallError(uiText(formatCommandFailure(result, "Could not add the Antigravity account.")));
          return null;
        }
        if (cancelledRef.current) {
          void persistInstance({
            operation: "remove",
            instanceId: ProviderInstanceId.make(nextSlot.id),
          }).catch(() => {});
          return null;
        }
        setInstanceId(nextSlot.id);
        setCreatedInstanceId(nextSlot.id);
        return nextSlot.id;
      } catch (error) {
        console.error("[RubatoProvidersSettings] create Antigravity account failed", error);
        setInstallError(uiText("Could not add the Antigravity account."));
        return null;
      } finally {
        setCreating(false);
      }
    },
    [entries, instanceId, label, nextSlot.defaultLabel, nextSlot.id, persistInstance],
  );

  useEffect(() => {
    if (probing || existingInstanceId || instanceId || creating || autoCreateAttemptedRef.current) return;
    if (!detectedBinary && !existingInstalled) return;
    autoCreateAttemptedRef.current = true;
    void ensureInstance(detectedBinary);
  }, [probing, existingInstanceId, instanceId, creating, detectedBinary, existingInstalled, ensureInstance]);

  useEffect(() => {
    if (!createdInstanceId || !isAuthenticated || completedRef.current) return;
    completedRef.current = true;
    const finish = async () => {
      const trimmed = label.trim();
      if (trimmed) {
        await saveName(createdInstanceId, trimmed).catch(() => {});
        const existing = entries.find(([id]) => id === createdInstanceId)?.[1];
        if (existing) {
          await persistInstance({
            operation: "upsert",
            instanceId: ProviderInstanceId.make(createdInstanceId),
            instance: { ...existing, displayName: trimmed },
          }).catch(() => {});
        }
      }
      toastManager.add({ type: "success", title: "Antigravity connected" });
      onConnected();
    };
    void finish();
  }, [createdInstanceId, entries, isAuthenticated, label, onConnected, persistInstance, saveName]);

  const handleClose = useCallback(() => {
    cancelledRef.current = true;
    if (createdInstanceId && !completedRef.current && !isAuthenticated) {
      void persistInstance({
        operation: "remove",
        instanceId: ProviderInstanceId.make(createdInstanceId),
      }).catch(() => {});
    }
    onClose();
  }, [createdInstanceId, isAuthenticated, onClose, persistInstance]);

  const activeInstanceId = instanceId ? ProviderInstanceId.make(instanceId) : null;
  const runtimeReady = Boolean(live?.installed || detectedBinary || existingInstalled);
  const step = resolveAgyWizardStep({
    runtimeReady,
    signedIn: Boolean(createdInstanceId && isAuthenticated),
    forceRuntime: forceRuntimeStep,
  });
  const pathPlaceholder = agyBinaryPlaceholder(typeof navigator !== "undefined" ? navigator.platform : "");

  useEffect(() => {
    if (step !== "signin" || !activeInstanceId || live || installError) {
      setLiveWaitTimedOut(false);
      return;
    }
    const timer = window.setTimeout(() => setLiveWaitTimedOut(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [step, activeInstanceId, live, installError]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) handleClose(); }}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <ProviderIcon id={ANTIGRAVITY_ACP_NAV_ID} className="size-4.5" />
            <span>Connect Antigravity</span>
          </DialogTitle>
        </DialogHeader>
        <AgyStepBar step={step} />
        <DialogPanel>
          {probing ? (
            <div className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
              <Spinner className="size-4" />
              <span>Checking Antigravity runtime…</span>
            </div>
          ) : step === "runtime" ? (
            <AntigravityRuntimeStep
              environmentId={environmentId}
              instanceId={activeInstanceId}
              creating={creating}
              installError={installError}
              customPathOpen={customPathOpen}
              onCustomPathOpenChange={setCustomPathOpen}
              customBinaryPath={customBinaryPath}
              onCustomBinaryPathChange={setCustomBinaryPath}
              pathPlaceholder={pathPlaceholder}
              onEnsureManagedSlot={() => ensureInstance("", { clearBinary: true })}
              onUseCustomPath={async () => {
                const trimmed = customBinaryPath.trim();
                if (!trimmed) return;
                const id = await ensureInstance(trimmed);
                if (id) {
                  setProbedBinary(trimmed);
                  setForceRuntimeStep(false);
                }
              }}
              onRuntimeInstalled={() => {
                setForceRuntimeStep(false);
                void rubatoAuth
                  .prepareAgy(environmentId)
                  .then((res) => {
                    if (res.agyBinaryPath) setProbedBinary(res.agyBinaryPath);
                  })
                  .catch(() => {});
              }}
            />
          ) : (
            <div className="space-y-4">
              {!existingInstanceId ? (
                <div className="space-y-1.5">
                  <label htmlFor="agy-modal-account-label" className="text-xs font-medium text-foreground">
                    Account name (optional)
                  </label>
                  <Input
                    id="agy-modal-account-label"
                    size="sm"
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                    placeholder={nextSlot.defaultLabel}
                  />
                </div>
              ) : null}

              {activeInstanceId && live ? (
                <div className="space-y-2.5">
                  <div className="overflow-hidden rounded-lg border-[0.5px] border-(--rb-hairline-strong) bg-card">
                    <ProviderAuthenticationSection
                      environmentId={environmentId}
                      environmentLabel={environmentLabel}
                      instanceId={activeInstanceId}
                      provider={agySignInView({ state: "signin" }, live)}
                      readOnly={readOnly}
                    />
                  </div>
                  {!live.installed ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-[0.5px] border-(--rb-hairline-strong) bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                      <span>{live.message?.trim() || "Antigravity is not set up on this device."}</span>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setInstallError(null);
                          setForceRuntimeStep(true);
                        }}
                      >
                        Install or change path
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : installError && !activeInstanceId ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" disabled={creating} onClick={() => void ensureInstance(detectedBinary)}>
                    Retry
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={creating}
                    onClick={() => {
                      setInstallError(null);
                      setCustomPathOpen(true);
                      setForceRuntimeStep(true);
                    }}
                  >
                    Install or change path
                  </Button>
                </div>
              ) : liveWaitTimedOut ? (
                <div className="space-y-2.5 rounded-lg border-[0.5px] border-(--rb-hairline-strong) bg-muted/20 p-3 text-xs text-muted-foreground">
                  <p>
                    Antigravity did not respond in time. You can reinstall it automatically or use an existing app path.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setLiveWaitTimedOut(false);
                        setForceRuntimeStep(true);
                      }}
                    >
                      Install or change path
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2 py-3 text-[13px] text-muted-foreground">
                  <Spinner className="size-4" />
                  <span>Preparing Google sign-in…</span>
                </div>
              )}

              {installError ? <p className="text-xs text-destructive-foreground">{installError}</p> : null}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" variant="ghost" onClick={handleClose}>
            {existingInstanceId && isAuthenticated ? "Done" : "Cancel"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AntigravityRuntimeStep({
  environmentId,
  instanceId,
  creating,
  installError,
  customPathOpen,
  onCustomPathOpenChange,
  customBinaryPath,
  onCustomBinaryPathChange,
  pathPlaceholder,
  onEnsureManagedSlot,
  onUseCustomPath,
  onRuntimeInstalled,
}: {
  environmentId: ReadyEnvironmentId;
  instanceId: ProviderInstanceId | null;
  creating: boolean;
  installError: string | null;
  customPathOpen: boolean;
  onCustomPathOpenChange: (open: boolean) => void;
  customBinaryPath: string;
  onCustomBinaryPathChange: (value: string) => void;
  pathPlaceholder: string;
  onEnsureManagedSlot: () => Promise<string | null>;
  onUseCustomPath: () => Promise<void>;
  onRuntimeInstalled: () => void;
}) {
  const [startingInstall, setStartingInstall] = useState(false);
  const [installActive, setInstallActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });

  const handleInstall = async () => {
    setStartingInstall(true);
    setLocalError(null);
    try {
      const targetId = await onEnsureManagedSlot();
      if (!targetId) return;
      const result = await startInstall({
        environmentId,
        input: { instanceId: ProviderInstanceId.make(targetId) },
      });
      if (result._tag === "Failure") {
        setLocalError(
          uiText(
            formatCommandFailure(
              result,
              "Automatic installation failed. Try again or use an existing app path.",
            ),
          ),
        );
      }
    } catch (error) {
      console.error("[RubatoProvidersSettings] start Antigravity install failed", error);
      setLocalError(uiText("Automatic installation failed. Try again or use an existing app path."));
    } finally {
      setStartingInstall(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-lg border-[0.5px] border-(--rb-hairline-strong) bg-muted/20 p-4">
        <div className="space-y-1">
          <p className="text-[13px] font-medium text-foreground">Install Antigravity</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Downloads Antigravity for this device and continues to Google sign-in.
          </p>
        </div>

        {instanceId ? (
          <AntigravityInstallProgress
            environmentId={environmentId}
            instanceId={instanceId}
            onInstalled={onRuntimeInstalled}
            onActiveChange={setInstallActive}
            retrying={creating || startingInstall}
            onRetry={() => void handleInstall()}
            onOpenCustomPath={() => onCustomPathOpenChange(true)}
            onCancel={(operationId) => {
              void cancelInstall({ environmentId, input: { instanceId, operationId } });
            }}
          />
        ) : null}

        <div className="flex items-center gap-2">
          <Button size="sm" disabled={creating || startingInstall || installActive} onClick={() => void handleInstall()}>
            {creating || startingInstall || installActive ? (
              <Spinner className="size-3.5" />
            ) : (
              <DownloadIcon className="size-3.5" />
            )}
            Install and continue
          </Button>
        </div>

        {localError || installError ? (
          <p className="text-xs text-destructive-foreground">{localError ?? installError}</p>
        ) : null}
      </div>

      <Collapsible open={customPathOpen} onOpenChange={onCustomPathOpenChange}>
        <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 transition-transform duration-150", customPathOpen && "rotate-90")}
          />
          <span>Use an existing app path</span>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <form
            className="mt-2.5 flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void onUseCustomPath();
            }}
          >
            <Input
              size="sm"
              value={customBinaryPath}
              onChange={(event) => onCustomBinaryPathChange(event.target.value)}
              placeholder={pathPlaceholder}
              disabled={creating}
              className="flex-1"
            />
            <Button size="sm" variant="outline" type="submit" disabled={creating || !customBinaryPath.trim()}>
              Continue
            </Button>
          </form>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function AntigravityInstallProgress({
  environmentId,
  instanceId,
  onInstalled,
  onActiveChange,
  retrying,
  onRetry,
  onOpenCustomPath,
  onCancel,
}: {
  environmentId: ReadyEnvironmentId;
  instanceId: ProviderInstanceId;
  onInstalled: () => void;
  onActiveChange: (active: boolean) => void;
  retrying: boolean;
  onRetry: () => void;
  onOpenCustomPath: () => void;
  onCancel: (operationId: string) => void;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.providerInstallState({ environmentId, input: { instanceId } }),
    useMessages(),
  );
  const installation = query.data;
  const phaseView = classifyAgyInstallPhase(installation);
  const notifiedRef = useRef(false);

  useEffect(() => {
    onActiveChange(phaseView.kind === "active");
    return () => onActiveChange(false);
  }, [phaseView.kind, onActiveChange]);

  useEffect(() => {
    if (query.error) {
      console.error("[RubatoProvidersSettings] installation progress query failed", query.error);
    }
  }, [query.error]);

  useEffect(() => {
    if ((installation?.phase === "failed" || installation?.phase === "cancelled") && installation.message) {
      console.warn("[RubatoProvidersSettings] Antigravity installation ended:", installation.phase, installation.message);
    }
  }, [installation?.phase, installation?.message]);

  useEffect(() => {
    if (phaseView.kind === "active" || phaseView.kind === "failed") {
      notifiedRef.current = false;
      return;
    }
    if (phaseView.kind === "installed" && !notifiedRef.current) {
      notifiedRef.current = true;
      onInstalled();
    }
  }, [phaseView.kind, onInstalled]);

  if (!installation) {
    if (query.error) {
      return (
        <p className="text-xs text-destructive-foreground">
          {uiText("Could not read Antigravity installation progress.")}
        </p>
      );
    }
    return null;
  }

  if (phaseView.kind === "failed") {
    return (
      <div className="space-y-2 rounded-md border-[0.5px] border-destructive/40 bg-destructive/10 p-3 text-xs">
        <p className="text-destructive-foreground">{uiText(phaseView.message)}</p>
        <div className="flex flex-wrap items-center gap-2">
          {phaseView.canRetry ? (
            <Button size="xs" variant="outline" disabled={retrying} onClick={onRetry}>
              Retry install
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={onOpenCustomPath}>
            Use an existing app path
          </Button>
        </div>
      </div>
    );
  }

  if (phaseView.kind !== "active") return null;

  const pct =
    installation.phase === "downloading" && installation.totalBytes && installation.totalBytes > 0
      ? Math.min(100, Math.round((installation.downloadedBytes / installation.totalBytes) * 100))
      : null;

  const label =
    installation.phase === "downloading"
      ? installation.totalBytes
        ? `Downloading ${(installation.downloadedBytes / 1_000_000).toFixed(1)} MB of ${(installation.totalBytes / 1_000_000).toFixed(1)} MB`
        : `Downloading ${(installation.downloadedBytes / 1_000_000).toFixed(1)} MB`
      : installation.phase === "extracting"
        ? "Extracting runtime…"
        : "Verifying runtime…";

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Spinner className="size-3" />
          <span>{label}</span>
        </span>
        <div className="flex items-center gap-2">
          {pct !== null ? <span className="tabular-nums">{pct}%</span> : null}
          {installation.operationId ? (
            <Button size="xs" variant="ghost" onClick={() => onCancel(installation.operationId!)}>
              Cancel
            </Button>
          ) : null}
        </div>
      </div>
      {pct !== null ? (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}
