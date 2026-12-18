import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings, linkedLocations, locationRef, sameLocation, saveWorkLocations,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  findProjectByPath, ensureBrowseDirectoryPath, inferProjectTitleFromPath, isFilesystemBrowseQuery,
} from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, resolveEnvironmentMachineKind, type ScopedProjectRef } from "@t3tools/contracts";
import { CheckIcon, FolderIcon } from "lucide-react";
import { useState } from "react";
import { getClientSettings, persistClientSettingsUpdate, useClientSettings } from "../hooks/useSettings";
import { openWorkLocations, useWorkLocationRequest, workLocationLabel } from "../lib/rubatoWorkLocation";
import { newProjectId } from "../lib/utils";
import { uiText } from "../rubatoI18n";
import { readProjects, useProjects, waitForProject } from "../state/entities";
import { readEnvironment, useEnvironments } from "../state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { useWithoutCompanionProjects } from "../state/rubatoCompanion";
import { syncWorkMemory } from "../state/rubatoWorkMemory";
import { readEnvironmentScope } from "../state/session";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { useAtomCommand } from "../state/use-atom-command";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

export function RubatoWorkLocationsHost() {
  const project = useWorkLocationRequest((state) => state.project);
  return project ? <WorkLocations key={scopedProjectKey(project)} source={project} /> : null;
}

function WorkLocations({ source }: { source: ScopedProjectRef }) {
  const onSaved = useWorkLocationRequest((state) => state.onSaved);
  const settings = useClientSettings();
  const projects = useWithoutCompanionProjects(useProjects()).filter((project) => !project.isScratch);
  const current = projects.find((p) => sameLocation(locationRef(p), source));
  const key = current && deriveLogicalProjectKeyFromSettings(current, settings);
  const members = projects.filter((p) => deriveLogicalProjectKeyFromSettings(p, settings) === key);
  const link = settings.rubatoWorkLocations.find((item) => item.key === key);
  const { environments } = useEnvironments();
  const targets = environments.filter((env) => !members.some((p) => p.environmentId === env.environmentId));
  // Do not silently retarget a typed path if the chosen device disconnects or disappears.
  const [targetId, setTargetId] = useState(() => targets.find((env) => env.connection.phase === "connected")?.environmentId ?? targets[0]?.environmentId);
  const target = targets.find((env) => env.environmentId === targetId);
  const hasSnapshot = useEnvironmentShellHasSnapshot(targetId ?? null);
  const canBrowse = useFilesystemReadAccess(targetId ?? null);
  const connected = target?.connection.phase === "connected" && !!target.serverConfig && hasSnapshot;
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounced = useDebouncedValue(path.trim(), 160);
  const validPath = debounced === path.trim() && !debounced.startsWith(".") &&
    isFilesystemBrowseQuery(debounced, target?.serverConfig?.environment.platform.os);
  const directory = useEnvironmentQuery(connected && canBrowse.canReadFiles && validPath ?
    filesystemEnvironment.browse({ environmentId: target.environmentId, input: { partialPath: ensureBrowseDirectoryPath(debounced) } }) : null);
  const choices = projects.filter((p) => p.environmentId === targetId && !p.archivedAt &&
    !linkedLocations(settings.rubatoWorkLocations, locationRef(p)));
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const close = () => openWorkLocations(null);
  const save = async (choice: ScopedProjectRef | "link" | "reset") => {
    if (!key || !current || busy) return;
    setBusy(true);
    setError(null);
    try {
      let preferred: ScopedProjectRef | "reset";
      if (choice === "link") {
        const root = directory.data?.parentPath;
        if (!target || !connected || !validPath || !directory.isSuccess || !root ||
          readEnvironment(target.environmentId)?.connection.phase !== "connected") {
          throw new Error(uiText("Check the folder and device connection."));
        }
        const environmentId = target.environmentId;
        const existing = findProjectByPath(readProjects().filter((p) => p.environmentId === environmentId), root);
        if (existing && !choices.some((p) => p.id === existing.id)) {
          throw new Error(uiText("This folder is unavailable or already linked to another project."));
        }
        if (existing) preferred = locationRef(existing);
        else {
          if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
            throw new Error(uiText("This connection cannot add projects."));
          }
          const projectId = newProjectId();
          // This registers an existing directory only. No clone, mkdir, copy, or project deletion.
          const result = await create({ environmentId, input: {
            projectId, workspaceRoot: root, title: inferProjectTitleFromPath(root),
            createWorkspaceRootIfMissing: false, defaultModelSelection: null,
          } });
          if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          preferred = scopeProjectRef(environmentId, projectId);
          await waitForProject(preferred);
        }
      } else preferred = choice;
      const before = getClientSettings().rubatoWorkLocations;
      if (JSON.stringify(before) !== JSON.stringify(settings.rubatoWorkLocations)) {
        throw new Error(uiText("Project settings changed. Try again."));
      }
      if (preferred === "reset" && link?.members.some(({ environmentId }) =>
        readEnvironment(environmentId)?.connection.phase !== "connected")) {
        throw new Error(uiText("Check the folder and device connection."));
      }
      const after = preferred === "reset" ? before.filter((item) => item.key !== key) :
        saveWorkLocations(before, key, source, preferred);
      if (after === before) throw new Error(uiText("This folder is unavailable or already linked to another project."));
      await syncWorkMemory(before, after, readProjects());
      try {
        await persistClientSettingsUpdate((latest) => {
          if (JSON.stringify(latest.rubatoWorkLocations) === JSON.stringify(before)) {
            return { ...latest, rubatoWorkLocations: after };
          }
          throw new Error(uiText("Project settings changed. Try again."));
        });
      } catch (failure) {
        await syncWorkMemory(after, getClientSettings().rubatoWorkLocations, readProjects());
        throw failure;
      }
      close();
      if (preferred !== "reset") onSaved?.(preferred);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : uiText("Could not save the work location."));
      setBusy(false);
    }
  };
  const selectedMissing = link && !members.some((p) => !p.archivedAt && sameLocation(locationRef(p), link.preferred) &&
    environments.some((env) => env.environmentId === p.environmentId && env.connection.phase === "connected"));
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogPopup className="max-w-md" data-rubato-work-locations="">
        <DialogHeader>
          <DialogTitle>Work location</DialogTitle>
          <DialogDescription translate="no">{current?.title}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          {(!current || selectedMissing) && <div role="alert" className="break-keep text-sm text-warning">
            <p>The default work location is unavailable.</p>
            <p>Reconnect or choose another default.</p>
          </div>}
          <div className="space-y-1">
            <h3 className="text-xs font-medium text-muted-foreground">Default for new chats</h3>
            {members.map((p) => {
              const ref = locationRef(p);
              const env = environments.find((item) => item.environmentId === p.environmentId);
              const selected = link && sameLocation(link.preferred, ref);
              const offline = env?.connection.phase !== "connected";
              return (
                <button key={scopedProjectKey(ref)} type="button" aria-pressed={!!selected}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm enabled:hover:bg-accent disabled:cursor-default"
                  disabled={busy || offline || p.archivedAt != null || !!selected || (!link && sameLocation(source, ref))}
                  onClick={() => void save(ref)}>
                  <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(env?.serverConfig ?? null)} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1" translate="no">
                    <span className="block truncate">{env ? workLocationLabel(env, environments) : p.environmentId}</span>
                    <span className="block truncate text-xs text-muted-foreground" title={p.workspaceRoot}>{p.workspaceRoot}</span>
                  </span>
                  {offline && <span className="text-xs text-muted-foreground">Offline</span>}
                  {selected && <CheckIcon className="size-4 text-primary" />}
                </button>
              );
            })}
          </div>
          {targets.length > 0 && <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Link an existing folder</h3>
              <Select value={target?.environmentId ?? null} disabled={busy}
                items={targets.map((env) => ({ value: env.environmentId, label: workLocationLabel(env, environments) }))}
                onValueChange={(id) => { if (id) { setTargetId(id); setPath(""); setError(null); } }}>
                <SelectTrigger size="sm" className="max-w-1/2" aria-label={uiText("Choose a device")}><SelectValue /></SelectTrigger>
                <SelectPopup>{targets.map((env) => <SelectItem key={env.environmentId} value={env.environmentId}>
                  <span translate="no">{workLocationLabel(env, environments)}</span>
                </SelectItem>)}</SelectPopup>
              </Select>
            </div>
            <Input disabled={!connected || busy} value={path} onChange={(event) => { setPath(event.target.value); setError(null); }}
              placeholder={uiText("Folder path on this device")} aria-label={uiText("Folder path on this device")} />
            {!connected ? <p className="text-xs text-muted-foreground">Reconnect this device to link a folder.</p> : !canBrowse.canReadFiles ?
              <p className="text-xs text-muted-foreground">{canBrowse.error}</p> : !path && choices.length > 0 ? (
              <div className="max-h-32 overflow-y-auto">
                {choices.map((p) => <button type="button" key={p.id} disabled={busy} onClick={() => setPath(p.workspaceRoot)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent">
                  <FolderIcon className="size-3.5 shrink-0" />
                  <span className="truncate" translate="no">{p.workspaceRoot}</span>
                </button>)}
              </div>
            ) : path && debounced === path.trim() && (!validPath || directory.error) ?
              <p className="text-xs text-warning">Enter an existing folder’s full path.</p> : null}
          </div>}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </DialogPanel>
        <DialogFooter className="flex-wrap">
          {link && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save("reset")}>Reset links</Button>}
          <Button variant="outline" size="sm" disabled={busy} onClick={close}>Cancel</Button>
          {targets.length > 0 && <Button size="sm" disabled={busy || !connected || !validPath || !directory.isSuccess || directory.isPending || !current}
            onClick={() => void save("link")}>Link as default</Button>}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
