import "./rubatoDeviceMap.css";
import { useAtomValue } from "@effect/atom-react";
import { isClientSessionLive } from "@t3tools/client-runtime/environment-access";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import { locationRef } from "@t3tools/client-runtime/state/project-grouping";
import { AuthOrchestrationOperateScope, type EnvironmentId, type PeerLinkSummary } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { CheckIcon, ChevronRightIcon, FolderIcon, Link2Icon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { machineId, machineLabel, visibleMachines } from "../../lib/rubatoMachines";
import { openWorkLocations, useWorkLocationRequest } from "../../lib/rubatoWorkLocation";
import { uiText } from "../../rubatoI18n";
import { useProjects } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId, type EnvironmentPresentation } from "../../state/environments";
import { addEnvironmentPrefillAtom } from "../../state/linkedThreadView";
import { peerLinkEnvironment, usePeerLinkHosts } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useWithoutCompanionProjects } from "../../state/rubatoCompanion";
import { postRubato } from "../../state/rubatoHttp";
import { connectDesktopPeer } from "../../state/rubatoPeerConnection";
import { useEnvironmentsWithScope } from "../../state/session";
import { useRubatoRemoveProject } from "../sidebar/rubatoRemoveProject";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { ClientDetails, useAccessClients } from "./AccessClientsSettings";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { EnvironmentTransportLabel } from "./EnvironmentRow";
import { DevicesSettingsPanel } from "./IntegrationsSettings";
import { LoadBalancingSettings } from "./LoadBalancingSettings";
import { scopeProjectSettingsGroup } from "./ProjectSettingsPanel.logic";
import { AddDeviceDialog, RegisterFolderDialog } from "./RubatoDeviceDialogs";
import { RubatoDeviceArt, type DeviceKind } from "./RubatoDeviceArt";
import { projectDeviceMap } from "./rubatoDeviceMap";
import { RubatoSectionScope } from "./rubatoSectionFilter";
import { SettingsPageContainer, useSettingsSearchTargetId } from "./settingsLayout";
import { AccessScopeSentence } from "./SettingsScopeSentence";
import { useOptionalSettingsScope } from "./SettingsScopeContext";

function useDeviceMap() {
  const primaryId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const writable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const access = useAccessClients(null);
  const phones = access.rows.filter(row => (row.kind === "device" || row.kind === "sessions") &&
    (row.deviceType === "mobile" || row.deviceType === "tablet" || /^(iphone|ipad|ios|android)\b/i.test(row.name)));
  const peerHost = usePeerLinkHosts().find(e => e.environmentId === primaryId);
  const peers = useEnvironmentQuery(peerHost ? peerLinkEnvironment.list({ environmentId: peerHost.environmentId, input: {} }) : null, useMessages());
  const projects = useWithoutCompanionProjects(useProjects());
  const links = useClientSettings(s => s.rubatoWorkLocations);
  const physical = new Map(environments.map(e => [e.environmentId, machineId(e, environments)]));
  const machines = visibleMachines(environments, environments, primaryId).map(env => ({
    id: machineId(env, environments), label: machineLabel(env, environments), env,
    connected: env.connection.phase === "connected",
  }));
  const folders = projects.filter(p => physical.has(p.environmentId) && !p.isScratch && p.archivedAt == null).map(p => ({
    ...locationRef(p), title: p.title, path: p.workspaceRoot, machineId: physical.get(p.environmentId) ?? p.environmentId,
  }));
  const catalog = projectDeviceMap(machines, (peers.data?.links ?? []).filter(p => !physical.has(p.environmentId) || physical.get(p.environmentId) === p.environmentId),
    folders, links, primaryId, phones.length);
  const balancing = orderPinnedEnvironmentsFirst(
    environments.filter(e => (e.environmentId === primaryId || e.entry.enabled) && e.connection.phase !== "unsupported"), e => e.pinned,
  );
  const canRegister = environments.some(e => writable.has(e.environmentId) && e.connection.phase === "connected");
  return { ...catalog, access, phones, primaryId, balancing, canRegister, writable };
}

type Overview = ReturnType<typeof useDeviceMap>;
type Card = Overview["cards"][number];
type Folder = Card["rows"][number]["folder"];
const next = <ChevronRightIcon aria-hidden className="rb-device-next size-4 shrink-0 text-muted-foreground" />;
const caption = "text-[13px] text-muted-foreground";

function hardware(env?: EnvironmentPresentation): DeviceKind {
  const p = env?.serverConfig?.environment.platform;
  if (p?.machine === "laptop" || (p?.os === "darwin" && !p.machine)) return "laptop";
  if (p?.machine === "server" || p?.machine === "cloud" || p?.os === "linux" || env?.entry.target._tag === "SshConnectionTarget") return "server";
  return "desktop";
}
function DeviceHead({ card, home, primary, onClick }: { card: Card; home?: boolean; primary?: Card | undefined; onClick: () => void }) {
  const env = card.machine?.env;
  const platform = env?.serverConfig?.environment.platform;
  const os = platform?.os === "darwin" ? "macOS" : platform?.os === "windows" ? "Windows" : platform?.os === "linux" ? "Linux" : null;
  const spec = [os, platform?.arch === "arm64" ? "ARM64" : platform?.arch === "x64" ? "x64" : null].filter(Boolean).join(" · ");
  const tailscale = card.peer?.urls.some(url => /\.ts\.net(?=[:/]|$)|\/\/100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./i.test(url));
  return <button className="rb-device-head" type="button" onClick={onClick}>
    <RubatoDeviceArt kind={hardware(env)} />
    <span>
      <span className="text-[17px] font-semibold tracking-tight" translate="no" title={card.label}>{card.label}</span>
      {!home && <span className={caption}>{card.peer && !card.workLocationConnected ? <><Link2Icon className="mr-1 inline size-3.5" /><span translate="no">{primary?.label}</span> · {uiText(tailscale ? "Tailscale peer" : "Peer link")}</> : spec ? <span translate="no">{spec}</span> : uiText("Computer")}</span>}
      <span className={card.reachable && (card.peerOnly || card === primary) ? "text-[13px] text-primary" : caption}>
        {!card.reachable ? uiText("Offline") : env && card.workLocationConnected ? <><EnvironmentTransportLabel environment={env} />{home && spec ? <span translate="no"> · {spec}</span> : null}</> : uiText("Connected")}
      </span>
    </span>
    {!home && next}
  </button>;
}

type PeerPage = { environmentId: string; projects: { projectId: string; title: string; workspaceRoot: string; archived?: boolean }[]; nextCursor: number | null };
function PeerFolders({ source, peer }: { source: EnvironmentId; peer: PeerLinkSummary }) {
  const [projects, setProjects] = useState<PeerPage["projects"] | null>(null);
  const [error, setError] = useState(false);
  const [status, setStatus] = useState("");
  const [attempt, setAttempt] = useState(0);
  const canConnect = useAtomValue(peerLinkEnvironment.pairClient.permissionAtom(source));
  const id = peer.environmentId;
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const result: PeerPage["projects"] = [];
      let cursor = 0;
      while (!controller.signal.aborted) {
        const page: PeerPage = await postRubato(source, "/rubato/peer", "projects", {
          environmentId: id, includeWorkLocations: false, cursor, limit: 100,
        }, "projects", controller.signal);
        if (page.environmentId !== id) throw new Error("Unexpected project owner");
        result.push(...page.projects.filter(p => !p.archived));
        if (page.nextCursor === null || page.nextCursor <= cursor) break;
        cursor = page.nextCursor;
      }
      if (!controller.signal.aborted) setProjects(result);
    };
    void load().catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [source, id, attempt]);
  async function connect() {
    setStatus("connecting");
    setStatus(await connectDesktopPeer(source, id));
  }
  return <div className="rb-device-line px-2 pt-2">
    <p className="mb-1 text-xs text-muted-foreground">{uiText("Projects")} {projects?.length ?? ""}</p>
    {projects?.map(p => <div key={p.projectId} className="flex h-[34px] items-center gap-2 text-sm" title={p.workspaceRoot}>
      <FolderIcon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate" translate="no">{p.title}</span>
    </div>)}
    {error ? <Button size="sm" variant="ghost" onClick={() => { setError(false); setAttempt(a => a + 1); }}>Retry loading projects</Button> :
      !projects && <p className={caption}>Loading…</p>}
    {window.desktopBridge && canConnect && peer.access === "full-access" && <Button className="mt-2 w-full" variant="secondary" size="sm"
      disabled={status === "connecting"} onClick={() => void connect()}>Connect as work location</Button>}
    {status && <p role="status" className={caption}>{["connecting", "registered", "connected"].includes(status) ? "Connecting…" : "Check the device connection and permissions."}</p>}
  </div>;
}

function useFolderRemoval() {
  const groups = useOptionalSettingsScope()?.groups ?? [];
  const remove = useRubatoRemoveProject();
  const removals = new Map<string, () => void>();
  for (const group of groups) {
    for (const member of group.memberProjects) {
      removals.set(scopedProjectKey(locationRef(member)), () => void remove(scopeProjectSettingsGroup(group, [member])));
    }
  }
  return (folder: Folder) => removals.get(scopedProjectKey(folder));
}

function DeviceMap({ overview, select, phone, register }: {
  overview: Overview; select: (card: Card) => void; phone: (key: string) => void; register: () => void;
}) {
  const { cards, primaryId, phones, canRegister, writable } = overview;
  const [hover, setHover] = useState<string | null>(null);
  const selected = useWorkLocationRequest(s => s.project);
  const active = selected ? cards.flatMap(c => c.rows).find(r => scopedProjectKey(r.folder) === scopedProjectKey(selected))?.group : hover;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const remove = useFolderRemoval();
  const primary = cards.find(c => c.id === primaryId);
  const shared = cards.some(c => c.rows.some(r => r.group !== null));
  const columns = Math.min(4, Math.max(1, cards.length + Number(phones.length > 0 && cards.length < 3)));
  const clients = phones.map(row => {
    const connected = row.places.some(place => place.sessions.some(isClientSessionLive));
    const hosts = row.places.map(place => place.environment.label).join(", ");
    return <button key={row.key} type="button" className="rb-device-phone rb-device-card hover:bg-accent" onClick={() => phone(row.key)}>
      <RubatoDeviceArt kind="phone" />
      <span className="min-w-0 flex-1"><span className="block truncate text-base font-semibold" translate="no">{row.name}</span>
        <span className="block truncate text-xs text-muted-foreground" translate="no" title={hosts}>{hosts}</span>
        <span className={connected ? "text-xs text-primary" : caption}>{connected ? "Connected" : "Paired"}</span>
      </span>{next}
    </button>;
  });
  const registerButton = canRegister && <Button size="sm" variant="ghost" className="ml-auto text-primary" onClick={register}><PlusIcon />Register project</Button>;
  function rows(card: Card) {
    return card.rows.map(({ folder, group, preferred, bridge, others, showNames }) => {
      const onRemove = !group && writable.has(folder.environmentId) && card.workLocationConnected ? remove(folder) : null;
      return <div className="rb-folder group/folder" key={scopedProjectKey(folder)} data-lit={group && active === group ? "" : undefined}
        onMouseEnter={() => setHover(group)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(group)} onBlur={() => setHover(null)}>
        <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left text-sm"
          title={[folder.path, ...others].join("\n")} onClick={() => openWorkLocations({ environmentId: folder.environmentId, projectId: folder.projectId })}>
          <FolderIcon className={`size-4 shrink-0 ${preferred ? "text-primary" : "text-muted-foreground"}`} />
          <span translate="no" className="truncate">{folder.title}</span>
          {group && <span className={`${showNames ? "flex" : "rb-device-mobile"} ml-auto min-w-0 max-w-[42%] items-center gap-1 text-xs text-muted-foreground`}>
            <Link2Icon className="size-3.5 shrink-0" /><span translate="no" className="truncate">{others.join(", ")}</span>
          </span>}
          {preferred && <CheckIcon aria-label={uiText("Default device for new chats")} className="ml-auto size-4 shrink-0 text-primary" />}
        </button>
        {onRemove && <Button size="icon-xs" variant="ghost" className="mr-1 text-muted-foreground opacity-0 group-hover/folder:opacity-100 group-focus-within/folder:opacity-100 pointer-coarse:opacity-100"
          aria-label={`${uiText("Remove project")} · ${folder.title}`} onClick={onRemove}><Trash2Icon /></Button>}
        {bridge && <span aria-hidden className="rb-bridge"><Link2Icon className="size-5" /></span>}
      </div>;
    });
  }
  if (overview.welcome && primary) return <Collapsible className="rb-device-card mt-5 px-4">
    <CollapsibleTrigger className="group flex w-full items-center gap-2 py-3 text-sm font-medium">
      {uiText("Projects on this computer")}<span className="ml-auto text-muted-foreground">{primary.rows.length}</span><ChevronRightIcon className="size-4 group-data-open:rotate-90" />
    </CollapsibleTrigger>
    <CollapsiblePanel><div className="pb-3">{rows(primary)}{registerButton}</div></CollapsiblePanel>
  </Collapsible>;
  return <>
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {shared && <><span className="flex items-center gap-1"><Link2Icon className="size-4 text-primary" />Linked folders</span>
        <span className="flex items-center gap-1"><CheckIcon className="size-4 text-primary" />Default device for new chats</span></>}
      {registerButton}
    </div>
    <div className="rb-device-grid" data-many={cards.length > 3 ? "" : undefined} style={{ "--device-columns": columns } as CSSProperties}>
      {cards.map((card, index) => {
        const open = expanded[card.id] ?? (card.id !== primaryId && card.rows.some(r => r.preferred));
        return <div key={card.id} className="min-w-0 space-y-4">
          <div className="rb-device-card rb-device-computer">
            <DeviceHead card={card} primary={primary} onClick={() => select(card)} />
            {card.peerOnly && card.peer && primaryId && card.reachable ? <PeerFolders key={`${primaryId}:${card.id}`} source={primaryId} peer={card.peer} /> : !card.peerOnly && <>
              <div className="rb-device-line rb-device-wide px-2 pt-2.5 pb-1 text-xs text-muted-foreground">{uiText("Projects")} {card.rows.length}</div>
              <button type="button" className="rb-device-line rb-device-mobile w-full items-center justify-between px-2 pt-3 pb-1 text-xs text-muted-foreground"
                aria-expanded={open} onClick={() => setExpanded(old => ({ ...old, [card.id]: !open }))}>
                {uiText("Projects")} {card.rows.length}<ChevronRightIcon className={`size-4 ${open ? "rotate-90" : ""}`} />
              </button>
              <div className={open ? "" : "rb-device-wide"}>{rows(card)}</div>
            </>}
          </div>
          {index === 2 && clients}
        </div>;
      })}
      {cards.length < 3 && phones.length > 0 && <div className="space-y-4">{clients}</div>}
    </div>
  </>;
}

function Disclosure({ label, show, children }: { label: string; show: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(show);
  const [requested, setRequested] = useState(show);
  // A search can arrive while the page is already mounted. Keep the section
  // open after T3 consumes and clears the hash.
  if (show !== requested) {
    setRequested(show);
    if (show) setOpen(true);
  }
  return <Collapsible open={open} onOpenChange={setOpen} className="rb-device-card px-4">
    <CollapsibleTrigger className="group flex w-full items-center justify-between py-3 text-sm font-medium">
      {uiText(label)}<ChevronRightIcon className="size-4 text-muted-foreground group-data-open:rotate-90" />
    </CollapsibleTrigger>
    <CollapsiblePanel><div className="space-y-5 pt-1 pb-4"><RubatoSectionScope>{children}</RubatoSectionScope></div></CollapsiblePanel>
  </Collapsible>;
}

function ConnectionsOverview() {
  const overview = useDeviceMap();
  const { cards, primaryId, balancing, welcome } = overview;
  const primary = cards.find(c => c.id === primaryId);
  const [dialog, setDialog] = useState<"add" | "register" | { id: string } | { client: string } | null>(null);
  const selected = typeof dialog === "object" && dialog && "id" in dialog ? cards.find(c => c.id === dialog.id) : null;
  const close = () => setDialog(null);
  const navigate = useNavigate();
  const target = useSettingsSearchTargetId();
  const prefill = useAtomValue(addEnvironmentPrefillAtom);
  const manage = !!prefill || ["this-app", "local-environment", "remote-environments", "linked-environments", "pull-request-routing"].includes(target ?? "");
  const hub = ["devices", "device-sources", "device-hub", "agent-device-access", "device-platform-support"].includes(target ?? "");
  const jump = (hash: string, machine?: string) => {
    close();
    void navigate({ to: "/settings/connections", search: { machine }, hash, resetScroll: false });
  };
  const access = () => jump("connections-environment", selected?.machine?.env.environmentId ?? primaryId ?? undefined);
  const manageConnections = () => jump("remote-environments");
  const add = <Button onClick={() => setDialog("add")}><PlusIcon />Add device</Button>;
  return <div className="rb-devices">
    <div className="mb-5 flex items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">Connections &amp; Devices</h1>
      {!welcome && add}
    </div>
    {welcome && primary && <div className="rb-device-card rb-device-home">
      <DeviceHead card={primary} primary={primary} home onClick={() => setDialog({ id: primary.id })} />
      <div className="max-w-[340px] break-keep">
        <h2 className="text-xl font-semibold tracking-tight">Continue on another device</h2>
        <p className="mt-2 mb-5 text-[15px] leading-relaxed text-muted-foreground">Continue chats on your iPhone or Android phone, or run projects on another computer or Linux server.</p>
        {add}
      </div>
    </div>}
    <DeviceMap overview={overview} select={card => setDialog({ id: card.id })}
      phone={client => setDialog({ client })} register={() => setDialog("register")} />
    <div className="mt-6 space-y-2">
      <Disclosure label="Network access" show={(!!target && !hub && target !== "load-balancing") || !!prefill}>
        {!manage && !hub && target !== "load-balancing" && <><AccessScopeSentence /><ConnectionsSettings view="access" /></>}
        <Disclosure label="Manage connections and routes" show={manage}>
          <ConnectionsSettings view="environments" />
        </Disclosure>
      </Disclosure>
      <LoadBalancingSettings environments={balancing} />
      <Disclosure label="Device hub and simulators" show={hub}><DevicesSettingsPanel /></Disclosure>
    </div>
    {dialog === "add" && <AddDeviceDialog close={close} manage={manageConnections} access={access} />}
    {dialog === "register" && <RegisterFolderDialog close={close} initial={primaryId} />}
    {typeof dialog === "object" && dialog && "client" in dialog && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogPopup><ClientDetails clientKey={dialog.client} access={overview.access} sharing={undefined} onClose={close} /></DialogPopup>
    </Dialog>}
    {selected && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader><DialogTitle><span translate="no">{selected.label}</span></DialogTitle></DialogHeader>
        <DialogPanel className="space-y-3">
          <div className="flex justify-center"><RubatoDeviceArt kind={hardware(selected.machine?.env)} /></div>
          {selected.machine && <Button variant="outline" className="w-full" onClick={access}>Server version and network access</Button>}
          <Button variant="outline" className="w-full" onClick={manageConnections}>Manage connections and routes</Button>
        </DialogPanel>
      </DialogPopup>
    </Dialog>}
  </div>;
}

export function RubatoConnectionsAndDevicesPage() {
  return <SettingsPageContainer width="wide" searchTargetFallbacks={{ "authorized-clients": "all-clients", "create-pairing-link": "all-clients" }}><ConnectionsOverview /></SettingsPageContainer>;
}
