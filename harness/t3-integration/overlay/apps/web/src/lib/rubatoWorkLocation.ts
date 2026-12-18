import { linkedLocations, locationRef, workLocationTarget } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { create } from "zustand";
import { readEnvironment, type EnvironmentPresentation } from "../state/environments";

type OnLocationSaved = (target: ScopedProjectRef) => void;
export const useWorkLocationRequest = create<{
  project: ScopedProjectRef | null;
  onSaved: OnLocationSaved | undefined;
}>(() => ({ project: null, onSaved: undefined }));
export function openWorkLocations(project: ScopedProjectRef | null, onSaved?: OnLocationSaved) {
  useWorkLocationRequest.setState({ project, onSaved });
}

// A machine name is not unique. In particular, Windows and its WSL instance can share one.
export function workLocationLabel(env: EnvironmentPresentation, all: readonly EnvironmentPresentation[]) {
  const descriptor = env.serverConfig?.environment;
  const wsl = descriptor?.platform.os === "linux" && descriptor.capabilities?.windowsDrivePaths;
  const label = wsl && !/\bwsl\b/i.test(env.label) ? `${env.label} · WSL` : env.label;
  return all.some((other) => other.environmentId !== env.environmentId && other.label === env.label)
    ? `${label} · ${env.environmentId.slice(-6)}` : label;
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
