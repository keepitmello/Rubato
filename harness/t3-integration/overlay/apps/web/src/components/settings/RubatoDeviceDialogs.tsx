import { ensureBrowseDirectoryPath, findProjectByPath, isFilesystemBrowseQuery } from "@t3tools/client-runtime/state/projects";
import { AuthAccessWriteScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { machineLabel, routeMachine, visibleMachines } from "../../lib/rubatoMachines";
import { uiText } from "../../rubatoI18n";
import { readPrimaryEnvironmentId, useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useWithoutCompanionProjects } from "../../state/rubatoCompanion";
import { useEnvironmentsWithScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { executeWorkLocationCommand } from "../RubatoWorkLocations";
import { Button } from "../ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { AddEnvironmentDialog } from "./AddEnvironmentDialog";
import { RubatoDeviceArt, type DeviceKind } from "./RubatoDeviceArt";
import { RubatoPhoneConnectWizard } from "./RubatoPhoneConnectWizard";
import { RubatoPageTabs } from "./RubatoSettingsPatterns";

export function AddDeviceDialog({ close, manage, access }: {
  close: () => void; manage: () => void; access: () => void;
}) {
  const [mode, setMode] = useState<"phone" | "remote" | "ssh" | null>(null);
  const [platform, setPlatform] = useState<"ios" | "android">("ios");
  const [error, setError] = useState<string | null>(null);
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const canPair = useEnvironmentScope(primary, AuthAccessWriteScope);
  if (mode === "remote" || mode === "ssh") {
    // Only its trigger is redundant. The live upstream popup is portalled.
    return <div hidden><AddEnvironmentDialog open initialMode={mode} routeTarget={null} error={error}
      savedEnvironments={environments.filter(e => e.entry.target._tag !== "PrimaryConnectionTarget")}
      onOpenChange={open => { if (!open) close(); }} onErrorChange={setError} /></div>;
  }
  const choice = (kind: DeviceKind, name: string, detail: string, onClick: () => void) => (
    <button type="button" className="rb-device-choice" onClick={onClick}>
      <RubatoDeviceArt kind={kind} />
      <span className="min-w-0 flex-1"><span className="block text-base font-semibold" translate="no">{uiText(name)}</span>
        <span className="mt-1 block text-[13px] text-muted-foreground">{uiText(detail)}</span></span>
      <ChevronRightIcon className="size-4 text-muted-foreground" />
    </button>
  );
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogPopup className={mode ? "sm:max-w-xl" : "sm:max-w-md"}>
      <DialogHeader><DialogTitle className="flex items-center gap-2">
        {mode && <Button size="icon-sm" variant="ghost" aria-label={uiText("Back")} onClick={() => setMode(null)}><ChevronLeftIcon /></Button>}
        {mode ? "Phone pairing" : "Add a device"}
      </DialogTitle></DialogHeader>
      <DialogPanel>
        {mode ? <>
          <RubatoPageTabs ariaLabel={uiText("Phone")} value={platform} onValueChange={setPlatform}
            items={[{ value: "ios", label: <span translate="no">iPhone</span> }, { value: "android", label: <span translate="no">Android</span> }]} />
          <RubatoPhoneConnectWizard key={`${primary}:${platform}`} guided={platform} onAccess={access} />
        </> : <div>
          {canPair && choice("phone", "iPhone / Android phone", "Scan a QR code to continue your chats.", () => setMode("phone"))}
          {choice("desktop", "Another PC / Mac", "Paste a pairing link or enter a host and code.", () => setMode("remote"))}
          {window.desktopBridge && choice("server", "Linux server / VM (SSH)", "Connect with a host name or alias.", () => setMode("ssh"))}
          {hasCloudPublicConfig() && <Button variant="ghost" onClick={manage} translate="no">{uiText("Manage T3 Connect")}</Button>}
        </div>}
      </DialogPanel>
    </DialogPopup>
  </Dialog>;
}

export function RegisterFolderDialog({ close, initial }: { close: () => void; initial: string | null }) {
  const { environments } = useEnvironments();
  const allowed = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const choices = visibleMachines(environments.filter(e => allowed.has(e.environmentId) && e.connection.phase === "connected"), environments);
  const [id, setId] = useState(() => choices.find(e => e.environmentId === initial)?.environmentId ?? choices[0]?.environmentId);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selected = choices.find(e => e.environmentId === id);
  const target = selected && routeMachine(selected, environments, path.trim());
  const access = useFilesystemReadAccess(target?.environmentId ?? null);
  const value = useDebouncedValue(path.trim(), 180);
  const valid = value === path.trim() && !value.startsWith(".") && isFilesystemBrowseQuery(value, target?.serverConfig?.environment.platform.os);
  const directory = useEnvironmentQuery(target && allowed.has(target.environmentId) && access.canReadFiles && valid ?
    filesystemEnvironment.browse({ environmentId: target.environmentId, input: { partialPath: ensureBrowseDirectoryPath(value) } }) : null);
  const root = valid && directory.isSuccess ? directory.data?.parentPath : null;
  const projects = useWithoutCompanionProjects(useProjects());
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  async function register() {
    if (!target || !root || busy) return;
    const existing = findProjectByPath(projects.filter(p => !p.isScratch && p.environmentId === target.environmentId), root);
    if (existing?.archivedAt != null) {
      setError(uiText("This folder belongs to an archived project. Unarchive it in project settings."));
      return;
    }
    setBusy(true);
    try {
      await executeWorkLocationCommand({ kind: "create_project", environmentId: target.environmentId, workspaceRoot: root }, {
        primaryEnvironmentId: readPrimaryEnvironmentId, projects: () => projects, environments: () => environments,
        createProject: args => create(args),
      });
      close();
    } catch (cause) {
      setError(cause instanceof Error ? uiText(cause.message) : uiText("Could not register this folder."));
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogPopup className="sm:max-w-md">
      <DialogHeader><DialogTitle>Register an existing folder</DialogTitle></DialogHeader>
      <DialogPanel className="space-y-3">
        <Select value={selected?.environmentId ?? null} disabled={busy}
          items={choices.map(e => ({ value: e.environmentId, label: machineLabel(e, environments) }))}
          onValueChange={next => { if (next) { setId(next); setPath(""); setError(null); } }}>
          <SelectTrigger className="w-full" aria-label={uiText("Choose a device")}><SelectValue /></SelectTrigger>
          <SelectPopup>{choices.map(e => <SelectItem key={e.environmentId} value={e.environmentId}>
            <span translate="no">{machineLabel(e, environments)}</span></SelectItem>)}</SelectPopup>
        </Select>
        <Input aria-label={uiText("Folder path on this device")} placeholder={uiText("Folder path on this device")}
          value={path} disabled={!selected || busy} onChange={e => { setPath(e.target.value); setError(null); }} />
        {root ? <p className="break-all text-xs text-muted-foreground" translate="no">{root}</p> :
          <p className="text-xs text-muted-foreground">{access.error ?? "Enter an existing folder’s full path."}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogPanel>
      <DialogFooter><Button disabled={!root || !target || busy} onClick={() => void register()}>Register project</Button></DialogFooter>
    </DialogPopup>
  </Dialog>;
}
