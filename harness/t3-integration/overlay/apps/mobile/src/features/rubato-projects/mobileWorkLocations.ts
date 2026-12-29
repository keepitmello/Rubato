import {
  linkedLocations, locationRef, workLocationTarget, type WorkLocations,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ClientSettingsSchema } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";

export const workLocationsAtom = Atom.make<ReadonlyMap<EnvironmentId, WorkLocations>>(new Map())
  .pipe(Atom.keepAlive, Atom.withLabel("rubato:desktop-work-locations"));

export const decodeDesktopLocations = Schema.decodeUnknownSync(Schema.Struct({
  values: Schema.Struct({ rubatoWorkLocations: ClientSettingsSchema.fields.rubatoWorkLocations }),
}));

// undefined delegates to T3's provider fallback. null means a configured target
// is missing: retain the selected checkout for drafting, confirm before sending.
export function mobileWorkTarget<T extends Pick<EnvironmentProject, "id" | "environmentId" | "archivedAt">>(
  byHost: ReadonlyMap<EnvironmentId, WorkLocations>, project: T,
  projects: readonly T[], connected: readonly EnvironmentId[],
): T | null | undefined {
  const ref = locationRef(project);
  const link = linkedLocations(byHost.get(project.environmentId), ref);
  if (!link) return undefined;
  if (!connected.includes(link.preferred.environmentId)) return null;
  return workLocationTarget([link], project, projects);
}
