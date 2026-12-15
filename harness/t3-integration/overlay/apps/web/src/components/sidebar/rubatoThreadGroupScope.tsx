// Thread group single-entry focus and quick row assignment, backed by T3's native ThreadGroup
// (thread-groups-edits.mjs). Choosing a group from the rail's Projects window or a home group's
// header narrows the sidebar to that group's threads (replacing any project scope); the thread
// row's hover button adds, moves, or removes a thread from a group without right-clicking.
import {
  listedThreadGroups,
  threadGroups as groupThreadsById,
} from "@t3tools/client-runtime/state/thread-groups";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef, ThreadGroup } from "@t3tools/contracts";
import { CheckIcon, ListTreeIcon, PlusIcon, UngroupIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { cn } from "../../lib/utils";
import {
  readDelegatedUnderParent,
  readThreadShells,
  useDelegatedUnderParent,
  useServerConfigs,
  useThreadShells,
} from "../../state/entities";
import { ThreadGroupIcon } from "../ProjectFavicon";
import { openThreadGroupDialog, ungrouped, useSetThreadGroups } from "../ThreadGroupDialog";
import type { ThreadGroupDestination } from "../Sidebar.logic";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const SCOPE_STORAGE_KEY = "rubato:threadGroupScope:v1";

export interface RubatoThreadGroupItem {
  readonly group: ThreadGroup;
  readonly members: readonly EnvironmentThreadShell[];
  readonly activeCount: number;
  readonly totalCount: number;
}

export interface RubatoThreadGroupsState {
  /** Groups listed in the rail's Projects window: active groups plus any currently scoped group. */
  readonly groups: readonly RubatoThreadGroupItem[];
  /** Every unarchived group, including groups whose members are all settled. */
  readonly byId: ReadonlyMap<string, RubatoThreadGroupItem>;
  readonly anyEnabled: boolean;
  readonly loaded: boolean;
}

type GroupedThreadLike = {
  readonly group?: ThreadGroup | null | undefined;
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
};

/** Pure builder for tests and the sidebar/rail hooks. */
export function buildRubatoThreadGroupItems<T extends GroupedThreadLike>(
  threads: readonly T[],
  scopedGroupId: string | null = null,
): {
  readonly groups: readonly {
    readonly group: ThreadGroup;
    readonly members: readonly T[];
    readonly activeCount: number;
    readonly totalCount: number;
  }[];
  readonly byId: ReadonlyMap<
    string,
    {
      readonly group: ThreadGroup;
      readonly members: readonly T[];
      readonly activeCount: number;
      readonly totalCount: number;
    }
  >;
} {
  const unarchived = threads.filter((thread) => thread.archivedAt === null);
  const grouped = groupThreadsById(unarchived);
  const byId = new Map<
    string,
    {
      readonly group: ThreadGroup;
      readonly members: readonly T[];
      readonly activeCount: number;
      readonly totalCount: number;
    }
  >();
  const listed: {
    readonly group: ThreadGroup;
    readonly members: readonly T[];
    readonly activeCount: number;
    readonly totalCount: number;
  }[] = [];

  for (const [id, members] of grouped) {
    // Prefer a member carrying the group's icon (matches T3's listedThreadGroups).
    const representative = (members.find((t) => t.group?.icon) ?? members[0]!).group!;
    const activeCount = members.filter((t) => t.settledOverride !== "settled").length;
    const item = {
      group: representative,
      members,
      activeCount,
      totalCount: members.length,
    };
    byId.set(id, item);
    if (activeCount > 0 || id === scopedGroupId) {
      listed.push(item);
    }
  }

  listed.sort((a, b) => a.group.name.localeCompare(b.group.name));
  return { groups: listed, byId };
}

/**
 * Chooses which project a new thread starts in while the sidebar is narrowed to a thread group:
 * the currently open thread/draft's project when it belongs to the group, otherwise the group's
 * leading destination.
 */
export function resolveGroupNewThreadProjectRef(input: {
  readonly destinations: readonly Pick<ThreadGroupDestination, "projectRef">[];
  readonly contextProjectRef: ScopedProjectRef | null;
}): ScopedProjectRef | null {
  if (input.destinations.length === 0) return null;
  if (input.contextProjectRef !== null) {
    const match = input.destinations.find(
      ({ projectRef }) =>
        projectRef.environmentId === input.contextProjectRef!.environmentId &&
        projectRef.projectId === input.contextProjectRef!.projectId,
    );
    if (match) return match.projectRef;
  }
  return input.destinations[0]?.projectRef ?? null;
}

// ── Chosen group scope shared by the rail and the sidebar ──

function readStoredScope(): string | null {
  try {
    const value = globalThis.localStorage?.getItem(SCOPE_STORAGE_KEY);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStoredScope(groupId: string | null): void {
  try {
    if (groupId === null) globalThis.localStorage?.removeItem(SCOPE_STORAGE_KEY);
    else globalThis.localStorage?.setItem(SCOPE_STORAGE_KEY, groupId);
  } catch {
    // Storage unavailable (private mode, tests): keep it in memory.
  }
}

let currentScopeId: string | null = readStoredScope();
const scopeListeners = new Set<() => void>();

/** Single-entry focus on one thread group, or null to show the normal list. */
export function setRubatoGroupScope(groupId: string | null): void {
  if (currentScopeId === groupId) return;
  currentScopeId = groupId;
  writeStoredScope(groupId);
  for (const listener of scopeListeners) listener();
}

export function useRubatoGroupScope(): string | null {
  return useSyncExternalStore(
    (listener) => {
      scopeListeners.add(listener);
      return () => scopeListeners.delete(listener);
    },
    () => currentScopeId,
    () => null,
  );
}

export function useRubatoThreadGroups(): RubatoThreadGroupsState {
  const shells = useThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const serverConfigs = useServerConfigs();
  const scopeId = useRubatoGroupScope();

  const anyEnabled = useMemo(() => {
    if (serverConfigs.size === 0) return true;
    for (const config of serverConfigs.values()) {
      if (config.settings.threadGroupsEnabled === true) return true;
    }
    return false;
  }, [serverConfigs]);

  const visible = useMemo(
    () => filterVisibleThreadListThreads(shells, { delegatedUnderParent }),
    [shells, delegatedUnderParent],
  );

  const built = useMemo(
    () => buildRubatoThreadGroupItems(visible, scopeId),
    [visible, scopeId],
  );

  return {
    groups: built.groups,
    byId: built.byId,
    anyEnabled,
    loaded: serverConfigs.size > 0,
  };
}

/**
 * Resolves the active group scope in the sidebar. A chosen project clears the group scope,
 * and dissolving or archiving every thread in the scoped group returns to the full list.
 */
export function useRubatoGroupScopeState(
  groups: RubatoThreadGroupsState,
  projectScopeKey: string | null,
): RubatoThreadGroupItem | null {
  const scopeId = useRubatoGroupScope();
  const resolved =
    projectScopeKey === null && scopeId !== null ? (groups.byId.get(scopeId) ?? null) : null;

  useEffect(() => {
    if (scopeId === null) return;
    if (projectScopeKey !== null) {
      setRubatoGroupScope(null);
      return;
    }
    if (groups.loaded && (!groups.anyEnabled || !groups.byId.has(scopeId))) {
      setRubatoGroupScope(null);
    }
  }, [groups.anyEnabled, groups.byId, groups.loaded, projectScopeKey, scopeId]);

  return resolved;
}

// ── The list's title while narrowed to one thread group ──

export function RubatoGroupScopeLabel(props: {
  group: ThreadGroup;
  count: number;
}) {
  return (
    <h2
      data-rubato-scope-label=""
      data-rubato-group-scope-label=""
      data-rubato-block-handle="threads"
      className="flex min-w-0 items-center gap-2 px-2 pt-2 pb-1 text-base font-semibold text-sidebar-foreground"
    >
      {props.group.icon ? (
        <ThreadGroupIcon icon={props.group.icon} className="size-5 shrink-0" />
      ) : (
        <ListTreeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 truncate">{props.group.name}</span>
      <span className="shrink-0 text-xs font-normal tabular-nums text-sidebar-muted-foreground/70">
        {props.count}
      </span>
      <button
        type="button"
        aria-label="Show all threads"
        title="Show all threads"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => setRubatoGroupScope(null)}
        className="ml-auto inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-sidebar-foreground/8 px-2 text-xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>Show all</span>
        <XIcon className="size-3" />
      </button>
    </h2>
  );
}

// ── Hover quick button on each thread row: add, move, or remove from a thread group ──

export function RubatoThreadGroupMenuButton(props: {
  thread: EnvironmentThreadShell;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact?: boolean;
}) {
  const { thread, open, onOpenChange, compact = false } = props;
  const setThreadGroups = useSetThreadGroups();
  const [groups, setGroups] = useState<readonly ThreadGroup[]>([]);
  const currentGroupId = thread.group?.id ?? null;

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const visible = filterVisibleThreadListThreads(readThreadShells(), {
        delegatedUnderParent: readDelegatedUnderParent(),
      });
      const listed = listedThreadGroups(visible);
      if (thread.group && !listed.some((candidate) => candidate.id === thread.group!.id)) {
        setGroups([...listed, thread.group].sort((a, b) => a.name.localeCompare(b.name)));
      } else {
        setGroups(listed);
      }
    }
    onOpenChange(nextOpen);
  };

  const label = currentGroupId ? "Move to group" : "Add to group";

  return (
    <Menu open={open} onOpenChange={handleOpenChange}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label={label}
                data-rubato-row-group-button=""
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                className={cn(
                  "inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs transition-colors",
                  currentGroupId
                    ? "text-primary hover:text-primary/85"
                    : "text-muted-foreground hover:text-foreground",
                )}
              />
            }
          />
        }
        label={label}
      >
        <ListTreeIcon className={compact ? "size-3" : "size-3.5"} />
      </SharedTooltipTrigger>
      <MenuPopup side="bottom" align="end">
        {groups.map((group) => {
          const selected = group.id === currentGroupId;
          return (
            <MenuItem
              key={group.id}
              onClick={(event) => {
                event.stopPropagation();
                if (!selected) {
                  void setThreadGroups([{ thread, group }]);
                }
              }}
            >
              {group.icon ? (
                <ThreadGroupIcon icon={group.icon} className="size-3.5 shrink-0" />
              ) : (
                <ListTreeIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{group.name}</span>
              {selected ? <CheckIcon className="ml-2 size-3.5 shrink-0 text-primary" /> : null}
            </MenuItem>
          );
        })}
        {groups.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={(event) => {
            event.stopPropagation();
            openThreadGroupDialog({ kind: "add", threads: [thread] });
          }}
        >
          <PlusIcon className="size-3.5 shrink-0" />
          <span>New group…</span>
        </MenuItem>
        {currentGroupId !== null ? (
          <>
            <MenuSeparator />
            <MenuItem
              onClick={(event) => {
                event.stopPropagation();
                void setThreadGroups(ungrouped([thread]));
              }}
            >
              <UngroupIcon className="size-3.5 shrink-0" />
              <span>Remove from group</span>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
