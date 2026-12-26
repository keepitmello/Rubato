// The one project order (project-order-edits.mjs). Every surface that lists
// projects reads it from here: the rail's Projects window and the home tabs
// (through rubatoProjectList.ts), the command palette's "New thread in...",
// the headline's picker on the new-thread screen, the sidebar's project groups
// (the phone filter, Pull Requests), the default project for a new thread and
// the legacy sidebar. One place edits it: Settings > Projects
// (settings/RubatoProjectListSettings.tsx); the Projects window and the home
// tabs edit the same state in place. T3's own manual order and its project
// sort setting no longer decide anything.
import { useCallback, useMemo } from "react";
import * as Schema from "effect/Schema";

import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useQuietThreadShells } from "../../state/entities";
import {
  EMPTY_PROJECT_LIST_STATE,
  lastActivityByGroup,
  projectListInOrder,
  resolveProjectList,
  type RubatoGroupLike,
  type RubatoProjectList,
  type RubatoProjectListState,
} from "./rubatoProjectRail.logic";

export const RUBATO_PROJECT_LIST_KEY = "rubato:project-list:v1";

const ProjectListStateSchema = Schema.Struct({
  order: Schema.NullOr(Schema.Array(Schema.String)),
  hidden: Schema.Array(Schema.String),
});

/** The stored list. useLocalStorage tells every reader in the window when it changes. */
export function useRubatoProjectListState() {
  return useLocalStorage<RubatoProjectListState, unknown>(
    RUBATO_PROJECT_LIST_KEY,
    EMPTY_PROJECT_LIST_STATE,
    ProjectListStateSchema as unknown as Schema.Codec<RubatoProjectListState, unknown>,
  );
}

export interface RubatoProjectOrder<G> {
  /** The groups in the shared order: the user's projects, then the others. */
  readonly ordered: readonly G[];
  readonly list: RubatoProjectList<G>;
  readonly lastActivity: ReadonlyMap<string, number>;
  readonly state: RubatoProjectListState;
  readonly setState: (state: RubatoProjectListState) => void;
}

/** Puts any set of project groups in the shared order. */
export function useRubatoProjectOrder<G extends RubatoGroupLike>(
  groups: readonly G[],
): RubatoProjectOrder<G> {
  // Activity lags a streaming thread's ticks until its next real change, so a reply that
  // streams does not re-render every list in the shared order with each token.
  const threads = useQuietThreadShells();
  const [state, setStoredState] = useRubatoProjectListState();
  const lastActivity = useMemo(() => lastActivityByGroup(groups, threads), [groups, threads]);
  const list = useMemo(
    () => resolveProjectList({ groups, state, lastActivity, now: Date.now() }),
    [groups, lastActivity, state],
  );
  const ordered = useMemo(() => projectListInOrder(list), [list]);
  const setState = useCallback(
    (next: RubatoProjectListState) => setStoredState(next),
    [setStoredState],
  );
  return { ordered, list, lastActivity, state, setState };
}

/** Picker entries back in the shared order; T3 lifts the current project to the top. */
export function inProjectOrder<E extends { readonly group: { readonly projectKey: string } }>(
  entries: readonly E[],
  ordered: readonly RubatoGroupLike[],
): E[] {
  const index = new Map(ordered.map((group, position) => [group.projectKey, position] as const));
  const at = (entry: E) => index.get(entry.group.projectKey) ?? Number.MAX_SAFE_INTEGER;
  return entries.toSorted((a, b) => at(a) - at(b));
}

/**
 * The order T3 picks a new thread's project from when no project was used last: every
 * checkout of the user's projects in the shared order. The no-project home is not a
 * project to start in.
 */
export function defaultProjectOrderKeys(
  groups: ReadonlyArray<{
    readonly isScratch?: boolean | undefined;
    readonly memberProjects: ReadonlyArray<Parameters<typeof getProjectOrderKey>[0]>;
  }>,
): string[] {
  return groups
    .filter((group) => group.isScratch !== true)
    .flatMap((group) => group.memberProjects.map(getProjectOrderKey));
}

/** Enumerate My projects and Other projects as one continuous shortcut list in CommandPalette. */
export function rubatoEnumerateProjectGroups<
  Item extends { readonly kind: string; readonly value: string },
  ActionItem extends Item,
  Group extends { readonly value: string; readonly items: ReadonlyArray<Item> },
>(
  searchedGroups: ReadonlyArray<Group>,
  groupValues: ReadonlySet<string>,
  isEligible: (item: Item) => item is ActionItem,
  enumerate: (items: ReadonlyArray<ActionItem>) => ReadonlyArray<ActionItem>,
): Group[] {
  const jumpItems = new Map(
    enumerate(
      searchedGroups
        .filter((group) => groupValues.has(group.value))
        .flatMap((group) => group.items)
        .filter(isEligible),
    ).map((item) => [item.value, item] as const),
  );
  return searchedGroups.map((group) =>
    groupValues.has(group.value)
      ? { ...group, items: group.items.map((item) => jumpItems.get(item.value) ?? item) }
      : group,
  );
}
