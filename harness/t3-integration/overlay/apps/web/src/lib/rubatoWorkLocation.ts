import { linkedLocations, locationRef, workLocationTarget } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { create } from "zustand";
import { readEnvironment } from "../state/environments";
export { machineLabel as workLocationLabel } from "./rubatoMachines";

type OnLocationSaved = (target: ScopedProjectRef) => void;
export const useWorkLocationRequest = create<{
  project: ScopedProjectRef | null;
  onSaved: OnLocationSaved | undefined;
}>(() => ({ project: null, onSaved: undefined }));
export function openWorkLocations(project: ScopedProjectRef | null, onSaved?: OnLocationSaved) {
  useWorkLocationRequest.setState({ project, onSaved });
}

export type WorkActivity = { state: "syncing" | "moving" | "synced" | "blocked"; error?: string };
export const useWorkActivity = create<Readonly<Record<string, WorkActivity | undefined>>>(() => ({}));

// Settings may change in another window while a failed transfer is still cached here.
export function visibleWorkActivity(activity: WorkActivity | undefined, enabled: boolean) {
  return !enabled && activity?.state === "blocked" ? undefined : activity;
}

export function projectPresence(ids: readonly string[], online: boolean, activity?: WorkActivity) {
  if (activity?.state === "moving" || activity?.state === "syncing") return activity.state;
  if (!online) return "offline";
  if (activity?.state === "blocked") return "blocked";
  if (new Set(ids).size <= 1) return "single";
  return activity?.state === "synced" ? "synced" : "multiple";
}

export function newWorkProject(
  settings: ClientSettings,
  project: EnvironmentProject,
  projects: readonly EnvironmentProject[],
) {
  const target = workLocationTarget(settings.rubatoWorkLocations, project, projects);
  if (!target || (hasWorkLocation(settings, locationRef(project)) &&
    readEnvironment(target.environmentId)?.connection.phase !== "connected")) {
    openWorkLocations(locationRef(project));
    return null;
  }
  return target;
}

export function hasWorkLocation(settings: ClientSettings, project: ScopedProjectRef) {
  return Boolean(linkedLocations(settings.rubatoWorkLocations, project));
}
