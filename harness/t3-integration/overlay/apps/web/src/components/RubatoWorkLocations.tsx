import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  automaticSyncPair, deriveLogicalProjectKeyFromSettings, linkedLocations, locationRef, sameLocation, saveWorkLocations,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  findProjectByPath, ensureBrowseDirectoryPath, inferProjectTitleFromPath, isFilesystemBrowseQuery,
} from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, resolveEnvironmentMachineKind, type ScopedProjectRef } from "@t3tools/contracts";
import { CheckIcon, FolderIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getClientSettings, persistClientSettingsUpdate, useClientSettings, useClientSettingsHydrationStatus } from "../hooks/useSettings";
import { openWorkLocations, projectPresence, useWorkActivity, useWorkLocationRequest, visibleWorkActivity, workLocationLabel } from "../lib/rubatoWorkLocation";
import { machineId, routeMachine, visibleMachines } from "../lib/rubatoMachines";
import { newProjectId } from "../lib/utils";
import { uiText } from "../rubatoI18n";
import { readProjects, useProjects, waitForProject } from "../state/entities";
import { readPrimaryEnvironmentId, useEnvironments } from "../state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { postRubato } from "../state/rubatoHttp";
import { useWithoutCompanionProjects } from "../state/rubatoCompanion";
import { syncWorkMemory } from "../state/rubatoWorkMemory";
import { transferProjectFiles } from "../state/rubatoProjectTransfer";
import { readEnvironmentScope } from "../state/session";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { useAtomCommand } from "../state/use-atom-command";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectPresenceIcon } from "./RubatoProjectPresence";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

export type WorkLocationRelayCommand =
  | { readonly kind: "schedule"; readonly body: Record<string, unknown> }
  | { readonly kind: "connect_machine"; readonly targetEnvironmentId: ScopedProjectRef["environmentId"] }
  | { readonly kind: "prefer_work_location"; readonly targetEnvironmentId: string; readonly targetProjectId: string }
  | { readonly kind: "list_work_locations"; readonly environmentId?: string }
  | {
      readonly kind: "create_project";
      readonly environmentId?: string;
      readonly workspaceRoot?: string;
      readonly title?: string;
      readonly createWorkspaceRootIfMissing?: boolean;
    }
  | {
      readonly kind: "link_work_location";
      readonly operation?: "link" | "move" | "sync";
      /** Internal scheduler only. Never create a project, link memory, or change preferences. */
      readonly automatic?: boolean;
      readonly sourceEnvironmentId?: string;
      readonly sourceProjectId?: string;
      readonly sourceWorkspaceRoot?: string;
      readonly targetEnvironmentId?: string;
      readonly targetProjectId?: string;
      readonly targetWorkspaceRoot?: string;
      readonly targetTitle?: string;
      readonly createWorkspaceRootIfMissing?: boolean;
      readonly syncFiles?: boolean;
      readonly setAsDefault?: boolean;
    }
  | {
      readonly kind: "reset_work_location" | "pause_sync" | "resume_sync";
      readonly sourceEnvironmentId?: string;
      readonly sourceProjectId?: string;
      readonly sourceWorkspaceRoot?: string;
    };

type RelayEnvironmentLike = {
  readonly environmentId: string;
  readonly label: string;
  readonly connection: { readonly phase: string };
  readonly serverConfig?: { readonly environment: { readonly platform: { readonly os: string };
    readonly capabilities?: { readonly windowsDrivePaths?: boolean } } } | null;
};

type RelayProjectLike = ReturnType<typeof readProjects>[number];

export interface WorkLocationRelayDeps {
  readonly primaryEnvironmentId: () => string | null;
  readonly environments: () => readonly RelayEnvironmentLike[];
  readonly projects: () => readonly RelayProjectLike[];
  readonly createProject: (args: {
    readonly environmentId: ScopedProjectRef["environmentId"];
    readonly input: {
      readonly projectId: ScopedProjectRef["projectId"];
      readonly workspaceRoot: string;
      readonly title: string;
      readonly createWorkspaceRootIfMissing: boolean;
      readonly defaultModelSelection: RelayProjectLike["defaultModelSelection"];
    };
  }) => Promise<{ readonly _tag: string }>;
  readonly waitForProject?: typeof waitForProject;
  readonly canOperate?: (environmentId: ScopedProjectRef["environmentId"]) => boolean;
  readonly syncMemory?: typeof syncWorkMemory;
  readonly transfer?: typeof transferProjectFiles;
  readonly getSettings?: typeof getClientSettings;
  readonly persistSettings?: typeof persistClientSettingsUpdate;
}

function resolveEnvironmentTarget(
  environments: readonly RelayEnvironmentLike[],
  selector: string | undefined,
  fallbackId: string | null,
  path?: string,
  projectId?: string,
  projects: readonly RelayProjectLike[] = [],
): RelayEnvironmentLike | undefined {
  const needle = selector?.trim() || fallbackId;
  if (!needle) return undefined;
  const exact = environments.find((env) => env.environmentId === needle);
  const lower = needle.toLowerCase();
  const matches = exact ? [exact] : environments.filter((env) =>
    env.label.trim().toLowerCase() === lower || workLocationLabel(env, environments).toLowerCase() === lower);
  const ids = new Set(matches.map(env => machineId(env, environments)));
  if (ids.size !== 1 || !matches[0]) return undefined;
  if (projectId) {
    const owners = environments.filter(env => ids.has(machineId(env, environments)) &&
      projects.some(project => project.environmentId === env.environmentId && project.id === projectId));
    if (owners.length === 1) return owners[0];
    if (owners.length > 1) return exact && owners.includes(exact) ? exact : undefined;
  }
  return path ? routeMachine(matches[0], environments, path) : matches[0];
}

function resolveProjectFromCommand(
  projects: readonly RelayProjectLike[],
  environmentId: string,
  projectId?: string,
  workspaceRoot?: string,
): RelayProjectLike | undefined {
  const inEnv = projects.filter((p) => p.environmentId === environmentId && !p.isScratch);
  if (projectId) {
    const project = inEnv.find(p => p.id === projectId);
    if (project && workspaceRoot && !findProjectByPath([project], workspaceRoot))
      throw new Error("Project and folder do not match.");
    return project;
  }
  if (workspaceRoot) return findProjectByPath(inEnv, workspaceRoot) ?? undefined;
  return undefined;
}

let changingLocations = false;

export async function executeWorkLocationCommand(
  command: WorkLocationRelayCommand,
  deps: WorkLocationRelayDeps,
): Promise<unknown> {
  if (command.kind === "schedule") return (await import("../state/rubatoScheduleRelay")).relaySchedule(command.body, deps);
  if (command.kind === "list_work_locations") return runCommand(command, deps);
  // Memory routes are replaced as a complete set. Never let an overlapping
  // settings write or transfer roll back another transaction's route.
  if (changingLocations) throw new Error(uiText("Another transfer is in progress."));
  changingLocations = true;
  let key: string | undefined;
  try {
    if (command.kind === "link_work_location" && command.operation && command.operation !== "link") {
      const projects = deps.projects();
      const env = resolveEnvironmentTarget(deps.environments(), command.sourceEnvironmentId, deps.primaryEnvironmentId(),
        command.sourceWorkspaceRoot, command.sourceProjectId, projects);
      const source = env && resolveProjectFromCommand(projects, env.environmentId, command.sourceProjectId, command.sourceWorkspaceRoot);
      if (source) {
        key = deriveLogicalProjectKeyFromSettings(source, (deps.getSettings ?? getClientSettings)());
        useWorkActivity.setState({ [key]: { state: command.operation === "move" ? "moving" : "syncing" } });
      }
    }
    const result = await runCommand(command, deps);
    if (key) useWorkActivity.setState({ [key]: { state: "synced" } });
    return result;
  } catch (cause) {
    if (key) useWorkActivity.setState({ [key]: { state: "blocked", error: cause instanceof Error ? cause.message : String(cause) } });
    throw cause;
  } finally {
    changingLocations = false;
  }
}

async function runCommand(
  command: WorkLocationRelayCommand,
  deps: WorkLocationRelayDeps,
): Promise<unknown> {
  const getSettings = deps.getSettings ?? getClientSettings;
  const persistSettings = deps.persistSettings ?? persistClientSettingsUpdate;
  const syncMemory = deps.syncMemory ?? syncWorkMemory;
  const waitProject = deps.waitForProject ?? waitForProject;
  const canOperate = deps.canOperate ?? ((envId) => readEnvironmentScope(envId, AuthOrchestrationOperateScope));
  const primaryId = deps.primaryEnvironmentId();
  const environments = deps.environments();
  const projects = deps.projects().filter((project) => !project.isScratch);

  if (command.kind === "connect_machine") {
    if (!primaryId) throw new Error("Primary device is unavailable.");
    const { connectDesktopPeer } = await import("../state/rubatoPeerConnection");
    const status = await connectDesktopPeer(primaryId as ScopedProjectRef["environmentId"], command.targetEnvironmentId);
    return { status, environmentId: command.targetEnvironmentId, workLocationConnected: status === "connected" };
  }

  if (command.kind === "prefer_work_location") {
    const env = resolveEnvironmentTarget(environments, command.targetEnvironmentId, null, undefined,
      command.targetProjectId, projects);
    const target = projects.find(p => p.environmentId === env?.environmentId && p.id === command.targetProjectId);
    if (!target || target.archivedAt != null || env?.connection.phase !== "connected" || !canOperate(target.environmentId))
      throw new Error(uiText("Check the folder and device connection."));
    const preferred = locationRef(target);
    const before = getSettings().rubatoWorkLocations;
    const link = linkedLocations(before, preferred);
    if (!link) throw new Error("This folder is not linked.");
    await persistSettings(latest => {
      if (JSON.stringify(latest.rubatoWorkLocations) !== JSON.stringify(before))
        throw new Error(uiText("Project settings changed. Try again."));
      return { ...latest, rubatoWorkLocations: before.map(item => item.key === link.key ? { ...item, preferred } : item) };
    });
    return { key: link.key, preferred };
  }

  if (command.kind === "list_work_locations") {
    const settings = getSettings();
    const filterEnv = command.environmentId
      ? resolveEnvironmentTarget(environments, command.environmentId, null)
      : undefined;
    if (command.environmentId && !filterEnv) {
      throw new Error(`Environment not found: ${command.environmentId}`);
    }
    const filteredProjects = filterEnv
      ? projects.filter((project) => project.environmentId === filterEnv.environmentId)
      : projects;
    return {
      primaryEnvironmentId: primaryId,
      environments: environments.map((env) => ({
        environmentId: env.environmentId,
        label: workLocationLabel(env, environments),
        machineId: machineId(env, environments),
        machineLabel: workLocationLabel(env, environments),
        phase: env.connection.phase,
        isPrimary: env.environmentId === primaryId,
        os: env.serverConfig?.environment?.platform?.os ?? null,
      })),
      projects: filteredProjects.map((project) => {
        const ref = locationRef(project);
        const link = linkedLocations(settings.rubatoWorkLocations, ref);
        const logicalKey = deriveLogicalProjectKeyFromSettings(project, settings);
        const group = projects.filter(p => p.archivedAt == null &&
          deriveLogicalProjectKeyFromSettings(p, settings) === logicalKey);
        const members = link?.members ?? group.map(locationRef);
        const devices = members.map(member => environments.find(e => e.environmentId === member.environmentId));
        const paused = settings.rubatoPausedWorkSync.includes(logicalKey);
        const syncFiles = !paused && Boolean(automaticSyncPair(group, link, p => {
          const env = environments.find(e => e.environmentId === p.environmentId);
          return env ? machineId(env, environments) : p.environmentId;
        }));
        const activity = visibleWorkActivity(useWorkActivity.getState()[logicalKey], syncFiles);
        return {
          environmentId: project.environmentId,
          projectId: project.id,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
          archived: project.archivedAt != null,
          logicalKey,
          presence: projectPresence(devices.map(env => env ? machineId(env, environments) : ""),
            devices.every(env => env?.connection.phase === "connected"), activity),
          syncFiles,
          syncPaused: paused,
          ...(activity?.error ? { syncError: activity.error } : {}),
          linked: Boolean(link),
          preferred: link ? sameLocation(link.preferred, ref) : false,
        };
      }),
      workLocations: settings.rubatoWorkLocations,
    };
  }

  if (command.kind === "create_project") {
    const targetEnv = resolveEnvironmentTarget(environments, command.environmentId, primaryId, command.workspaceRoot);
    if (!targetEnv || targetEnv.connection.phase !== "connected") {
      throw new Error("Target environment is not connected.");
    }
    const root = command.workspaceRoot?.trim();
    if (!root) throw new Error("Missing required workspaceRoot.");
    const envId = targetEnv.environmentId as ScopedProjectRef["environmentId"];
    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === envId),
      root,
    );
    if (existing) {
      return {
        created: false,
        project: {
          environmentId: existing.environmentId,
          projectId: existing.id,
          title: existing.title,
          workspaceRoot: existing.workspaceRoot,
        },
      };
    }
    if (!canOperate(envId)) throw new Error("This connection cannot add projects.");
    const projectId = newProjectId();
    const title = command.title?.trim() || inferProjectTitleFromPath(root);
    const result = await deps.createProject({
      environmentId: envId,
      input: {
        projectId,
        workspaceRoot: root,
        title,
        createWorkspaceRootIfMissing: Boolean(command.createWorkspaceRootIfMissing),
        defaultModelSelection: null,
      },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result as never);
    const createdRef = scopeProjectRef(envId, projectId);
    await waitProject(createdRef);
    const created = deps.projects().find((p) => sameLocation(locationRef(p), createdRef));
    return {
      created: true,
      project: {
        environmentId: envId,
        projectId,
        title: created?.title ?? title,
        workspaceRoot: created?.workspaceRoot ?? root,
      },
    };
  }

  if (command.kind === "link_work_location") {
    const sourceEnv = resolveEnvironmentTarget(environments, command.sourceEnvironmentId, primaryId,
      command.sourceWorkspaceRoot, command.sourceProjectId, projects);
    if (!sourceEnv || sourceEnv.connection.phase !== "connected") throw new Error("Source environment is not connected.");
    const sourceProject = resolveProjectFromCommand(
      projects,
      sourceEnv.environmentId,
      command.sourceProjectId,
      command.sourceWorkspaceRoot,
    );
    if (!sourceProject || sourceProject.archivedAt != null) {
      throw new Error("Source project not found. Call peer_projects first to inspect exact projectId or workspaceRoot.");
    }
    const targetEnv = resolveEnvironmentTarget(environments, command.targetEnvironmentId, null,
      command.targetWorkspaceRoot, command.targetProjectId, projects);
    if (!targetEnv || targetEnv.connection.phase !== "connected") {
      throw new Error("Target environment is not connected.");
    }
    if (targetEnv.environmentId === sourceProject.environmentId) {
      throw new Error("Target environment must be different from the source project's environment.");
    }
    const targetEnvId = targetEnv.environmentId as ScopedProjectRef["environmentId"];
    const settingsBefore = getSettings();
    const before = settingsBefore.rubatoWorkLocations;
    const sourceRef = locationRef(sourceProject);
    const key = deriveLogicalProjectKeyFromSettings(sourceProject, settingsBefore);
    const previous = before.find(item => item.key === key);
    const operation = command.operation ?? "link";
    const transfer = operation !== "link";
    if (!canOperate(sourceProject.environmentId) || !canOperate(targetEnvId)) throw new Error("This connection cannot change projects.");
    if (previous && !previous.members.some(ref => sameLocation(ref, sourceRef))) throw new Error("This folder is not linked.");

    let targetProject = resolveProjectFromCommand(
      projects,
      targetEnvId,
      command.targetProjectId,
      command.targetWorkspaceRoot,
    );
    if (command.targetProjectId && !targetProject) throw new Error("Target project not found.");
    const root = targetProject?.workspaceRoot ?? command.targetWorkspaceRoot?.trim();
    if (!root) throw new Error("Provide targetProjectId or targetWorkspaceRoot to link.");
    const owner = targetProject && linkedLocations(before, locationRef(targetProject));
    if (targetProject?.archivedAt != null || (owner && owner !== previous))
      throw new Error(uiText("This folder is unavailable or already linked to another project."));
    if (command.automatic && (!previous?.syncFiles || !targetProject || operation !== "sync" || settingsBefore.rubatoPausedWorkSync.includes(key)))
      throw new Error(uiText("Project settings changed. Try again."));
    if (transfer) {
      if (previous && (previous.members.length !== 2 || owner !== previous)) throw new Error("Check the linked work locations.");
      await (deps.transfer ?? transferProjectFiles)(sourceProject, { environmentId: targetEnvId, workspaceRoot: root }, operation);
    }
    // A Git match is not consent to replace either machine's project or user
    // memory. Retrying/resuming this same pair must remain file-only too.
    if (targetProject && (command.automatic || (operation === "sync" && !previous &&
      sourceProject.repositoryIdentity?.canonicalKey &&
      sourceProject.repositoryIdentity.canonicalKey === targetProject.repositoryIdentity?.canonicalKey))) {
      if (!command.automatic && settingsBefore.rubatoPausedWorkSync.includes(key)) {
        await persistSettings(latest => ({
          ...latest, rubatoPausedWorkSync: latest.rubatoPausedWorkSync.filter(k => k !== key),
        }));
      }
      return { key, filesSynced: true, memorySynced: Boolean(previous), source: sourceRef, target: locationRef(targetProject) };
    }
    let createdRemoteProject = false;
    if (!targetProject) {
      const projectId = newProjectId();
      const title = command.targetTitle?.trim() || sourceProject.title || inferProjectTitleFromPath(root);
      const result = await deps.createProject({
        environmentId: targetEnvId,
        input: {
          projectId,
          workspaceRoot: root,
          title,
          createWorkspaceRootIfMissing: !transfer && Boolean(command.createWorkspaceRootIfMissing),
          defaultModelSelection: sourceProject.defaultModelSelection ?? null,
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result as never);
      const createdRef = scopeProjectRef(targetEnvId, projectId);
      await waitProject(createdRef);
      createdRemoteProject = true;
      targetProject = deps.projects().find((p) => sameLocation(locationRef(p), createdRef)) ??
        readProjects().find((p) => sameLocation(locationRef(p), createdRef));
      if (!targetProject) {
        throw new Error("Created remote project did not appear in the live project list.");
      }
    }

    const targetRef = locationRef(targetProject);
    if (previous && owner === previous && operation === "sync") {
      // A retry can enable file sync, but must never rewrite the memory routes.
      if (!previous.syncFiles || settingsBefore.rubatoPausedWorkSync.includes(key)) {
        await updateFileSync(key, true, before);
      }
      return { key, preferred: previous.preferred, memorySynced: true, filesSynced: true, source: sourceRef, target: targetRef };
    }
    const linkedAfter = saveWorkLocations(before, key, sourceRef, targetRef);
    if (linkedAfter === before) throw new Error(uiText("This folder is unavailable or already linked to another project."));
    const preferred = operation === "sync" ? sourceRef :
      operation === "move" || command.setAsDefault !== false ? targetRef : sourceRef;
    const syncFiles = transfer || (command.syncFiles ?? (!sourceProject.repositoryIdentity && !targetProject.repositoryIdentity));
    const after = linkedAfter.map(item => item.key === key
      ? { ...item, preferred, syncFiles: syncFiles && item.members.length === 2 } : item);
    const latestProjects = [...deps.projects(), targetProject];
    await syncMemory(before, after, latestProjects);
    try {
      await persistSettings((latest) => {
        if (JSON.stringify(latest.rubatoWorkLocations) === JSON.stringify(before)) {
          return { ...latest, rubatoWorkLocations: after, rubatoPausedWorkSync: latest.rubatoPausedWorkSync.filter(k => k !== key) };
        }
        throw new Error("Project settings changed. Try again.");
      });
    } catch (failure) {
      await syncMemory(after, getSettings().rubatoWorkLocations, deps.projects());
      throw failure;
    }
    // A new link supersedes the status of any previous transfer.
    if (!transfer) useWorkActivity.setState({ [key]: undefined });
    return {
      key,
      source: {
        environmentId: sourceProject.environmentId,
        projectId: sourceProject.id,
        title: sourceProject.title,
        workspaceRoot: sourceProject.workspaceRoot,
      },
      target: {
        environmentId: targetProject.environmentId,
        projectId: targetProject.id,
        title: targetProject.title,
        workspaceRoot: targetProject.workspaceRoot,
      },
      preferred,
      filesSynced: transfer,
      createdRemoteProject,
      memorySynced: true,
    };
  }

  async function updateFileSync(key: string, enabled: boolean, before: ReturnType<typeof getSettings>["rubatoWorkLocations"]) {
    await persistSettings(latest => {
      if (JSON.stringify(latest.rubatoWorkLocations) !== JSON.stringify(before))
        throw new Error(uiText("Project settings changed. Try again."));
      const paused = latest.rubatoPausedWorkSync.filter(k => k !== key);
      return {
        ...latest,
        rubatoWorkLocations: before.map(item => item.key === key ? { ...item, syncFiles: enabled } : item),
        rubatoPausedWorkSync: enabled ? paused : [...paused, key],
      };
    });
    useWorkActivity.setState({ [key]: undefined });
  }

  if (command.kind === "reset_work_location" || command.kind === "pause_sync" || command.kind === "resume_sync") {
    const sourceEnv = resolveEnvironmentTarget(environments, command.sourceEnvironmentId, primaryId,
      command.sourceWorkspaceRoot, command.sourceProjectId, projects);
    if (!sourceEnv) throw new Error("Source environment not found.");
    const sourceProject = resolveProjectFromCommand(
      projects,
      sourceEnv.environmentId,
      command.sourceProjectId,
      command.sourceWorkspaceRoot,
    );
    if (!sourceProject) {
      throw new Error("Source project not found.");
    }
    const settingsBefore = getSettings();
    const before = settingsBefore.rubatoWorkLocations;
    const key = deriveLogicalProjectKeyFromSettings(sourceProject, settingsBefore);
    const link = before.find((item) => item.key === key);
    if (command.kind !== "reset_work_location") {
      if (!link || !link.members.some(ref => sameLocation(ref, locationRef(sourceProject))))
        throw new Error("This folder is not linked.");
      const enabled = command.kind === "resume_sync";
      if (enabled && link.members.length !== 2) throw new Error("Check the linked work locations.");
      await updateFileSync(key, enabled, before);
      return { key, preferred: link.preferred, syncFiles: enabled, syncPaused: !enabled };
    }
    if (link?.members.some(({ environmentId }) => {
      const env = environments.find((item) => item.environmentId === environmentId);
      return env?.connection.phase !== "connected";
    })) {
      throw new Error(uiText("Check the folder and device connection."));
    }
    const after = before.filter((item) => item.key !== key);
    if (link) await syncMemory(before, after, deps.projects());
    try {
      await persistSettings((latest) => {
        if (JSON.stringify(latest.rubatoWorkLocations) === JSON.stringify(before)) {
          return { ...latest, rubatoWorkLocations: after, rubatoPausedWorkSync: [...new Set([...latest.rubatoPausedWorkSync, key])] };
        }
        throw new Error("Project settings changed. Try again.");
      });
    } catch (failure) {
      if (link) await syncMemory(after, getSettings().rubatoWorkLocations, deps.projects());
      throw failure;
    }
    useWorkActivity.setState({ [key]: undefined });
    return { key, reset: Boolean(link), syncPaused: true, memorySynced: Boolean(link) };
  }

  throw new Error("Unsupported work-location command.");
}

export async function reconcileWorkLocations(deps: WorkLocationRelayDeps, stopped = () => false) {
  const environments = deps.environments();
  if (visibleMachines(environments).length < 2) return;
  const settings = (deps.getSettings ?? getClientSettings)();
  const groups = new Map<string, RelayProjectLike[]>();
  for (const project of deps.projects()) {
    if (project.isScratch || project.archivedAt != null) continue;
    const key = deriveLogicalProjectKeyFromSettings(project, settings);
    const group = groups.get(key) ?? [];
    group.push(project);
    groups.set(key, group);
  }
  const machine = (project: RelayProjectLike) => {
    const env = environments.find(item => item.environmentId === project.environmentId);
    return env && machineId(env, environments) || project.environmentId;
  };
  for (const [key, group] of groups) {
    if (stopped() || changingLocations) return;
    const latest = (deps.getSettings ?? getClientSettings)();
    // A conflict or unsupported checkout needs a deliberate retry, not an
    // entire rescan on every timer, React remount or unrelated settings edit.
    if (latest.rubatoPausedWorkSync.includes(key) || useWorkActivity.getState()[key]?.state === "blocked") continue;
    const link = latest.rubatoWorkLocations.find(item => item.key === key);
    const pair = automaticSyncPair(group, link, machine);
    if (!pair || !pair.every(p => environments.some(env =>
      env.environmentId === p.environmentId && env.connection.phase === "connected"))) continue;
    const [source, target] = pair;
    await executeWorkLocationCommand({
      kind: "link_work_location", operation: "sync", automatic: true, sourceEnvironmentId: source.environmentId,
      sourceProjectId: source.id, targetEnvironmentId: target.environmentId, targetProjectId: target.id,
    }, deps).catch(() => {}); // The shared status records the failed project; continue with the others.
  }
}

/** Holds the same controller open for automatic checks, agent commands and the project list. */
export function RubatoWorkLocationCommandRelay() {
  const { environments } = useEnvironments();
  const nonCompanionProjects = useWithoutCompanionProjects(useProjects());
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const primaryId = readPrimaryEnvironmentId();
  const primaryConnected = Boolean(
    primaryId && environments.some((env) => env.environmentId === primaryId && env.connection.phase === "connected"),
  );
  const envRef = useRef(environments);
  envRef.current = environments;
  const projectRef = useRef(nonCompanionProjects);
  projectRef.current = nonCompanionProjects;
  const createRef = useRef(create);
  createRef.current = create;
  const hydration = useClientSettingsHydrationStatus();
  const deps = useRef<WorkLocationRelayDeps>({
    primaryEnvironmentId: readPrimaryEnvironmentId,
    environments: () => envRef.current,
    projects: () => projectRef.current,
    createProject: args => createRef.current(args),
  });
  const connected = environments.filter(env => env.connection.phase === "connected").map(env => env.environmentId).sort().join(",");
  const configured = useClientSettings(s => s.rubatoWorkLocations);
  useEffect(() => {
    if (!primaryConnected || hydration !== "ready" || !connected.includes(",")) return;
    let stopped = false;
    let timer: number;
    const tick = async () => {
      try {
        await reconcileWorkLocations(deps.current, () => stopped);
      } finally {
        if (!stopped) timer = window.setTimeout(tick, 60_000);
      }
    };
    timer = window.setTimeout(tick, 1500);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [primaryConnected, hydration, connected, nonCompanionProjects.length, configured]);

  useEffect(() => {
    if (!primaryId || !primaryConnected) return;
    let stopped = false;
    const controller = new AbortController();
    async function listen() {
      while (!stopped) {
        try {
          const polled = await postRubato<{ request: { id: string; command: WorkLocationRelayCommand } | null }>(
            primaryId!,
            "/rubato/peer",
            "client_poll",
            { timeoutMs: 15_000 },
            "work locations",
            controller.signal,
          );
          if (!polled?.request || stopped) continue;
          const { id, command } = polled.request;
          // Keep answering status requests while a transfer is in flight.
          void executeWorkLocationCommand(command, deps.current).then(
            data => ({ id, ok: true, data }),
            (cause: unknown) => ({ id, ok: false, error: cause instanceof Error ? cause.message : String(cause) }),
          ).then(reply => postRubato(primaryId!, "/rubato/peer", "client_reply", reply,
            "work locations", AbortSignal.timeout(10_000))).catch(() => {});
        } catch {
          if (!stopped) await new Promise((resolve) => window.setTimeout(resolve, 1500));
        }
      }
    }
    void listen();
    return () => {
      stopped = true;
      controller.abort();
    };
  }, [primaryId, primaryConnected]);

  return null;
}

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
  const grouped = projects.filter((p) => deriveLogicalProjectKeyFromSettings(p, settings) === key);
  const link = settings.rubatoWorkLocations.find((item) => item.key === key);
  const { environments } = useEnvironments();
  const machine = (id: string) => {
    const env = environments.find(item => item.environmentId === id);
    return env ? machineId(env, environments) : id;
  };
  const members = [...new Map([...grouped, ...(current ? [current] : []),
    ...grouped.filter(p => link && sameLocation(locationRef(p), link.preferred))].map(p => [machine(p.environmentId), p])).values()];
  const targets = visibleMachines(environments).filter((env) => !members.some((p) => machine(p.environmentId) === machine(env.environmentId)));
  // Do not silently retarget a typed path if the chosen device disconnects or disappears.
  const [targetId, setTargetId] = useState(() => targets.find((env) => env.connection.phase === "connected")?.environmentId ?? targets[0]?.environmentId);
  const [path, setPath] = useState("");
  const selectedTarget = targets.find((env) => env.environmentId === targetId);
  const target = selectedTarget && routeMachine(selectedTarget, environments, path.trim());
  const hasSnapshot = useEnvironmentShellHasSnapshot(target?.environmentId ?? null);
  const canBrowse = useFilesystemReadAccess(target?.environmentId ?? null);
  const connected = target?.connection.phase === "connected" && !!target.serverConfig && hasSnapshot;
  const [saving, setBusy] = useState(false);
  const paused = !!key && settings.rubatoPausedWorkSync.includes(key);
  const activity = useWorkActivity(s => key ? visibleWorkActivity(s[key], !!link?.syncFiles && !paused) : undefined);
  const busy = saving || activity?.state === "syncing" || activity?.state === "moving";
  const [error, setError] = useState<string | null>(null);
  const debounced = useDebouncedValue(path.trim(), 160);
  const validPath = debounced === path.trim() && !debounced.startsWith(".") &&
    isFilesystemBrowseQuery(debounced, target?.serverConfig?.environment.platform.os);
  const directory = useEnvironmentQuery(connected && canBrowse.canReadFiles && validPath ?
    filesystemEnvironment.browse({ environmentId: target.environmentId, input: { partialPath: ensureBrowseDirectoryPath(debounced) } }) : null);
  const home = useEnvironmentQuery(connected && canBrowse.canReadFiles && !path ?
    filesystemEnvironment.browse({ environmentId: target.environmentId, input: { partialPath: "~/" } }) : null);
  const suggestedRoot = home.data?.parentPath && current &&
    `${ensureBrowseDirectoryPath(home.data.parentPath)}${inferProjectTitleFromPath(current.workspaceRoot)}`;
  const choices = projects.filter((p) => targetId && machine(p.environmentId) === machine(targetId) && !p.archivedAt &&
    !linkedLocations(settings.rubatoWorkLocations, locationRef(p)));
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const close = () => openWorkLocations(null);
  const other = members.length === 2 ? members.find(p => machine(p.environmentId) !== machine(source.environmentId)) : null;
  const canPause = link?.syncFiles && !paused;
  const save = async (choice: ScopedProjectRef | "link" | "pause_sync" | "reset" | "sync" | "move") => {
    if (!key || !current || busy) return;
    setBusy(true);
    setError(null);
    try {
      const before = getClientSettings().rubatoWorkLocations;
      if (JSON.stringify(before) !== JSON.stringify(settings.rubatoWorkLocations)) {
        throw new Error(uiText("Project settings changed. Try again."));
      }
      const origin = { sourceEnvironmentId: source.environmentId, sourceProjectId: source.projectId };
      const deps: WorkLocationRelayDeps = {
        environments: () => environments, primaryEnvironmentId: readPrimaryEnvironmentId,
        projects: () => projects, createProject: args => create(args),
      };
      if (choice === "pause_sync") {
        await executeWorkLocationCommand({ kind: choice, ...origin }, deps);
      } else if (choice === "reset") {
        await executeWorkLocationCommand({ kind: "reset_work_location", ...origin }, deps);
      } else if (typeof choice !== "string" && link?.members.some(item => sameLocation(item, choice))) {
        // Changing the default alone needs only that checkout; the memory owner never changes.
        await executeWorkLocationCommand({ kind: "prefer_work_location",
          targetEnvironmentId: choice.environmentId, targetProjectId: choice.projectId }, deps);
        onSaved?.(choice);
      } else {
        const operation = typeof choice === "string" ? choice : "link";
        const ref = typeof choice !== "string" ? choice : choice === "sync" && other ? locationRef(other) : undefined;
        const root = choice === "move" ? path.trim() || suggestedRoot : directory.data?.parentPath;
        if (!ref && (!target || !root || !connected || (choice === "link" && (!validPath || !directory.isSuccess))))
          throw new Error(uiText("Check the folder and device connection."));
        const result = await executeWorkLocationCommand({
          kind: "link_work_location", ...origin, operation, ...(ref ?
            { targetEnvironmentId: ref.environmentId, targetProjectId: ref.projectId } :
            { targetEnvironmentId: target!.environmentId, targetWorkspaceRoot: root! }),
        }, deps) as { preferred: ScopedProjectRef };
        if (operation !== "sync") onSaved?.(result.preferred);
      }
      close();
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
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">Default for new chats</h3>
              <ProjectPresenceIcon detailed linked={!!link} devices={[]} state={projectPresence(members.map(p => machine(p.environmentId)),
                !selectedMissing && members.every(p => environments.some(env =>
                  env.environmentId === p.environmentId && env.connection.phase === "connected")), activity)} />
            </div>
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
              {targets.length === 1 && selectedTarget ?
                <span className="truncate text-xs text-muted-foreground" translate="no">{workLocationLabel(selectedTarget, environments)}</span> :
              <Select value={selectedTarget?.environmentId ?? null} disabled={busy}
                items={targets.map((env) => ({ value: env.environmentId, label: workLocationLabel(env, environments) }))}
                onValueChange={(id) => { if (id) { setTargetId(id); setPath(""); setError(null); } }}>
                <SelectTrigger size="sm" className="max-w-1/2" aria-label={uiText("Choose a device")}><SelectValue /></SelectTrigger>
                <SelectPopup>{targets.map((env) => <SelectItem key={env.environmentId} value={env.environmentId}>
                  <span translate="no">{workLocationLabel(env, environments)}</span>
                </SelectItem>)}</SelectPopup>
              </Select>}
            </div>
            <Input disabled={!selectedTarget || busy} value={path} onChange={(event) => { setPath(event.target.value); setError(null); }}
              placeholder={uiText("Folder path on this device")} aria-label={uiText("Folder path on this device")} />
            {!connected ? <p className="text-xs text-muted-foreground">Reconnect this device to link a folder.</p> : !canBrowse.canReadFiles ?
              <p className="text-xs text-muted-foreground">{canBrowse.error}</p> : !path && choices.length > 0 ? (
              <div className="max-h-32 overflow-y-auto">
                {choices.map((p) => <button type="button" key={scopedProjectKey(locationRef(p))} disabled={busy} onClick={() => setPath(p.workspaceRoot)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent">
                  <FolderIcon className="size-3.5 shrink-0" />
                  <span className="truncate" translate="no">{p.workspaceRoot}</span>
                </button>)}
              </div>
            ) : path && debounced === path.trim() && (!validPath || (link && directory.error)) ?
              <p className="text-xs text-warning">Enter an existing folder’s full path.</p> : null}
          </div>}
          {targets.length > 0 && !link && connected && (validPath || (!path && suggestedRoot)) &&
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 text-xs text-muted-foreground">
                <p>Copy project and use for new chats</p>
                <p className="truncate" translate="no">{path || suggestedRoot}</p>
              </div>
              <Button variant="outline" size="sm" disabled={busy || !current}
                onClick={() => void save("move")}>Move project</Button>
            </div>}
          {(error || activity?.error) && <p className={`break-words text-sm ${error || link ? "text-destructive" : "text-muted-foreground"}`}
            role="alert">{uiText(error || activity?.error || "")}</p>}
        </DialogPanel>
        <DialogFooter className="flex-wrap">
          {link && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save("reset")}>Reset links</Button>}
          {canPause && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save("pause_sync")}>Pause automatic sync</Button>}
          <Button variant="outline" size="sm" disabled={busy} onClick={close}>Cancel</Button>
          {other && <Button size="sm" disabled={busy || !current} onClick={() => void save("sync")}>
            {paused ? "Resume sync" : "Sync now"}
          </Button>}
          {targets.length > 0 && <Button size="sm" disabled={busy || !connected || !validPath || !directory.isSuccess || directory.isPending || !current}
            onClick={() => void save("link")}>Link as default</Button>}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
