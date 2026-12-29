// Client preference only. A link names server records, never a folder name, SSH alias or token.
// Keep the source group's existing key: sidebar filters, project order and drafts use it too.
import type { ScopedProjectRef } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { EnvironmentProject } from "./models.ts";

export type WorkLocations = ClientSettings["rubatoWorkLocations"];
type Member = Pick<EnvironmentProject, "id" | "environmentId">;
export function sameLocation(a: ScopedProjectRef, b: ScopedProjectRef) {
  return a.environmentId === b.environmentId && a.projectId === b.projectId;
}
export function locationRef(project: Member): ScopedProjectRef {
  return { environmentId: project.environmentId, projectId: project.id };
}
export function linkedLocations(links: WorkLocations | undefined, ref: ScopedProjectRef) {
  return links?.find((link) => link.members.some((item) => sameLocation(item, ref)));
}

// Only the chosen checkout joins. A Git match is not a work-location link.
// The first member owns the original memory, independently of the current default.
export function saveWorkLocations(
  links: WorkLocations,
  key: string,
  source: ScopedProjectRef,
  preferred: ScopedProjectRef,
): WorkLocations {
  const previous = links.find((link) => link.key === key);
  if ([source, preferred].some((ref) => {
    const owner = linkedLocations(links, ref);
    return owner && owner.key !== key;
  })) return links;
  const members = previous?.members ?? [source];
  const next = members.some((item) => sameLocation(item, preferred)) ? members : [...members, preferred];
  if (next.length < 2) return links;
  return [...links.filter((link) => link !== previous), { ...previous, key, members: next, preferred }];
}

// A matching Git remote groups checkouts; only a linked pair can opt into recurring transfers.
export function automaticSyncPair<T extends Member & {
  archivedAt?: string | null | undefined;
  isScratch?: boolean | undefined;
}>(group: readonly T[], link: WorkLocations[number] | undefined,
  machine: (p: T) => string): readonly [T, T] | null {
  if (!link?.syncFiles || link.members.length !== 2) return null;
  const active = group.filter(p => !p.isScratch && p.archivedAt == null);
  const [a, b] = link.members.map(ref => active.find(p => sameLocation(locationRef(p), ref)));
  return a && b && machine(a) !== machine(b) ? [a, b] : null;
}

/** Missing is distinct from unconfigured. A missing default must never become local work. */
export function workLocationTarget<T extends Member & Pick<EnvironmentProject, "archivedAt">>(
  links: WorkLocations | undefined,
  project: T,
  projects: readonly T[],
): T | null {
  const link = linkedLocations(links, locationRef(project));
  if (!link) return project;
  return projects.find((candidate) => candidate.archivedAt == null &&
    sameLocation(locationRef(candidate), link.preferred)) ?? null;
}
