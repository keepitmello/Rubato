// The window the rail's Projects button opens. Projects are told apart here by
// name, never by a bare icon on the rail: a search field, All projects, the
// user's projects, the others, Add project and Edit projects. The same window
// edits the shared list (rubatoProjectList.ts): rows reorder by drag, − moves a
// project to the others, + brings one back, and the context menu removes one
// from Rubato (rubatoRemoveProject.ts). Edit projects opens Settings > Projects,
// where every row shows its handle and its trash. Above the projects, T3's native thread groups
// (rubatoThreadGroupScope.tsx): choosing one narrows the list to that group's threads in a
// single click, ⌘1-9 choose the first nine, and the context menu opens T3's edit/ungroup dialog.
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { LayersIcon, ListTreeIcon, MinusIcon, PencilIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { mSource } from "gt-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { ProjectFavicon, ThreadGroupIcon } from "../ProjectFavicon";
import { RubatoProjectPresence } from "../RubatoProjectPresence";
import type { RubatoThreadGroupItem } from "./rubatoThreadGroupScope";
import {
  RUBATO_SIGNAL_DOT,
  RUBATO_SIGNAL_LABEL,
  filterProjectList,
  urgentSignal,
  type RubatoProjectList,
  type RubatoSignal,
} from "./rubatoProjectRail.logic";

/** "3m", "2d": how long since a project last moved. */
export function activityLabel(ms: number | undefined): string {
  if (!ms) return "";
  const label = formatRelativeTimeLabel(new Date(ms).toISOString(), mSource);
  if (label === "just now") return "now";
  return label.endsWith(" ago") ? label.slice(0, -4) : label;
}

export interface RubatoProjectPickerProps {
  list: RubatoProjectList<SidebarProjectSnapshot>;
  signals: ReadonlyMap<string, RubatoSignal>;
  lastActivity: ReadonlyMap<string, number>;
  scopeKey: string | null;
  onChoose: (projectKey: string | null) => void;
  onRemove: (projectKey: string) => void;
  onAdd: (projectKey: string) => void;
  onMove: (projectKey: string, overKey: string) => void;
  onAddProject: () => void;
  onEditProjects: () => void;
  onProjectSettings: (group: SidebarProjectSnapshot) => void;
  onRemoveProject: (group: SidebarProjectSnapshot) => void;
  threadGroups: ReadonlyArray<RubatoThreadGroupItem>;
  threadGroupsEnabled: boolean;
  groupScopeId: string | null;
  onChooseGroup: (groupId: string) => void;
  onEditGroup: (item: RubatoThreadGroupItem, kind: "rename" | "dissolve") => void;
}

type Row =
  | { kind: "all" }
  | { kind: "group"; item: RubatoThreadGroupItem }
  | { kind: "project"; group: SidebarProjectSnapshot; listed: boolean };

function GroupRow(props: {
  item: RubatoThreadGroupItem;
  shortcut: number | null;
  selected: boolean;
  highlighted: boolean;
  onChoose: () => void;
  onContextMenu: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  const { group, activeCount, totalCount } = props.item;
  return (
    <div
      role="option"
      aria-selected={props.selected}
      data-highlighted={props.highlighted ? "" : undefined}
      data-rubato-group-row=""
      onClick={props.onChoose}
      onContextMenu={props.onContextMenu}
      className={cn(
        "group/row flex h-8 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm text-foreground/90",
        props.selected && "bg-accent text-foreground",
        props.highlighted && !props.selected && "bg-accent/60",
        !props.selected && "hover:bg-accent/60",
      )}
    >
      {group.icon ? (
        <ThreadGroupIcon icon={group.icon} className="size-4 shrink-0" />
      ) : (
        <ListTreeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1 truncate">{group.name}</span>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground/80">
        {activeCount > 0 ? activeCount : totalCount}
      </span>
      {props.shortcut !== null ? (
        <kbd className="shrink-0 font-sans text-[10px] text-muted-foreground/60">⌘{props.shortcut}</kbd>
      ) : null}
    </div>
  );
}

function ProjectRow(props: {
  group: SidebarProjectSnapshot;
  listed: boolean;
  selected: boolean;
  highlighted: boolean;
  sortable: boolean;
  signal: RubatoSignal | null;
  activity: string;
  onChoose: () => void;
  onToggleListed: () => void;
  onContextMenu: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  const sortable = useSortable({ id: props.group.projectKey, disabled: !props.sortable });
  return (
    <div
      ref={sortable.setNodeRef}
      role="option"
      aria-selected={props.selected}
      data-highlighted={props.highlighted ? "" : undefined}
      onContextMenu={props.onContextMenu}
      className={cn(
        "group/row relative flex h-8 items-center gap-2.5 rounded-md pr-1.5 pl-2.5 text-sm outline-hidden",
        props.listed ? "text-foreground/90" : "text-muted-foreground",
        props.selected && "bg-accent text-foreground",
        props.highlighted && !props.selected && "bg-accent/60",
        !props.selected && "hover:bg-accent/60",
        sortable.isDragging && "z-10 bg-accent shadow-md",
      )}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
    >
      <button
        type="button"
        {...(props.sortable ? sortable.attributes : {})}
        {...(props.sortable ? sortable.listeners : {})}
        tabIndex={-1}
        onClick={props.onChoose}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2.5 self-stretch text-left outline-hidden",
          props.sortable && "cursor-default active:cursor-grabbing",
        )}
      >
        <span className={cn("flex shrink-0", !props.listed && "opacity-60")}>
          <ProjectFavicon project={props.group} className="size-4" />
        </span>
        <span className="min-w-0 flex-1 truncate">{props.group.displayName}</span>
        <RubatoProjectPresence group={props.group} />
        {props.signal ? (
          <span
            aria-label={RUBATO_SIGNAL_LABEL[props.signal]}
            className={cn("size-1.5 shrink-0 rounded-full", RUBATO_SIGNAL_DOT[props.signal])}
          />
        ) : null}
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground/80 group-hover/row:hidden">
          {props.activity}
        </span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={
          props.listed
            ? `Hide ${props.group.displayName} from My projects`
            : `Add ${props.group.displayName} to My projects`
        }
        title={props.listed ? "Hide from My projects" : "Add to My projects"}
        onClick={props.onToggleListed}
        className="hidden size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-foreground group-hover/row:flex"
      >
        {props.listed ? <MinusIcon className="size-3.5" /> : <PlusIcon className="size-3.5" />}
      </button>
    </div>
  );
}

export function RubatoProjectPicker(props: RubatoProjectPickerProps) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const listboxRef = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => filterProjectList(props.list, query), [props.list, query]);
  const searching = query.trim().length > 0;
  const visibleGroups = useMemo(() => {
    if (!props.threadGroupsEnabled) return [];
    const needle = query.trim().toLocaleLowerCase();
    return needle.length === 0
      ? props.threadGroups
      : props.threadGroups.filter((item) => item.group.name.toLocaleLowerCase().includes(needle));
  }, [props.threadGroups, props.threadGroupsEnabled, query]);
  const rows = useMemo<Row[]>(
    () => [
      ...(searching ? [] : [{ kind: "all" } as const]),
      ...visibleGroups.map((item) => ({ kind: "group", item }) as const),
      ...visible.listed.map((group) => ({ kind: "project", group, listed: true }) as const),
      ...visible.quiet.map((group) => ({ kind: "project", group, listed: false }) as const),
    ],
    [searching, visible, visibleGroups],
  );
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const activeHighlight =
    rows.length === 0 ? 0 : Math.min(Math.max(0, highlight), rows.length - 1);

  useEffect(() => {
    const item = listboxRef.current?.querySelector<HTMLElement>("[data-highlighted]");
    item?.scrollIntoView({ block: "nearest" });
  }, [activeHighlight, rows.length]);

  const choose = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === "group") props.onChooseGroup(row.item.group.id);
    else props.onChoose(row.kind === "all" ? null : row.group.projectKey);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if ((event.metaKey || event.ctrlKey) && /^[1-9]$/.test(event.key)) {
      const item = props.threadGroupsEnabled ? props.threadGroups[Number(event.key) - 1] : undefined;
      if (item) {
        event.preventDefault();
        props.onChooseGroup(item.group.id);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight(Math.min(Math.max(0, rows.length - 1), activeHighlight + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight(Math.max(0, activeHighlight - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(rows[activeHighlight]);
    }
  };
  const onDragEnd = (event: DragEndEvent) => {
    if (event.over && event.active.id !== event.over.id) {
      props.onMove(String(event.active.id), String(event.over.id));
    }
  };
  const showMenu = async (
    event: MouseEvent<HTMLDivElement>,
    group: SidebarProjectSnapshot,
    listed: boolean,
  ) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const clicked = await api.contextMenu.show(
      [
        listed
          ? { id: "unlist", label: "Hide from My projects" }
          : { id: "list", label: "Add to My projects" },
        { id: "settings", label: "Project settings…" },
        { id: "remove", label: "Remove project from Rubato…", destructive: true },
      ],
      { x: event.clientX, y: event.clientY },
    );
    if (clicked === "unlist") props.onRemove(group.projectKey);
    else if (clicked === "list") props.onAdd(group.projectKey);
    else if (clicked === "settings") props.onProjectSettings(group);
    else if (clicked === "remove") props.onRemoveProject(group);
  };

  const showGroupMenu = async (event: MouseEvent<HTMLDivElement>, item: RubatoThreadGroupItem) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const clicked = await api.contextMenu.show(
      [
        { id: "rename", label: "Edit group" },
        { id: "dissolve", label: "Ungroup threads", destructive: true },
      ],
      { x: event.clientX, y: event.clientY },
    );
    if (clicked === "rename" || clicked === "dissolve") props.onEditGroup(item, clicked);
  };
  const rowIndex = (key: string) =>
    rows.findIndex((row) => row.kind === "project" && row.group.projectKey === key);
  const groupRowIndex = (groupId: string) =>
    rows.findIndex((row) => row.kind === "group" && row.item.group.id === groupId);
  const renderRow = (group: SidebarProjectSnapshot, listed: boolean) => (
    <ProjectRow
      key={group.projectKey}
      group={group}
      listed={listed}
      selected={props.scopeKey === group.projectKey}
      highlighted={activeHighlight === rowIndex(group.projectKey)}
      sortable={listed && !searching}
      signal={urgentSignal(props.signals.get(group.projectKey))}
      activity={activityLabel(props.lastActivity.get(group.projectKey))}
      onChoose={() => props.onChoose(group.projectKey)}
      onToggleListed={() =>
        listed ? props.onRemove(group.projectKey) : props.onAdd(group.projectKey)
      }
      onContextMenu={(event) => void showMenu(event, group, listed)}
    />
  );

  return (
    <div className="flex w-[17rem] flex-col p-1.5" data-rubato-project-picker="">
      <label className="mb-1 flex h-8 items-center gap-2 rounded-md bg-black/15 px-2.5 text-sm dark:bg-black/20">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Find a group or project"
          aria-label="Find a group or project"
          className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground"
        />
      </label>
      <div ref={listboxRef} role="listbox" aria-label="Projects" className="max-h-[min(28rem,70vh)] overflow-y-auto overscroll-contain">
        {searching ? null : (
          <div
            role="option"
            aria-selected={props.scopeKey === null && props.groupScopeId === null}
            data-highlighted={activeHighlight === 0 ? "" : undefined}
            onClick={() => props.onChoose(null)}
            className={cn(
              "flex h-8 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm text-foreground/90",
              props.scopeKey === null && props.groupScopeId === null
                ? "bg-accent text-foreground"
                : "hover:bg-accent/60",
              activeHighlight === 0 && (props.scopeKey !== null || props.groupScopeId !== null) && "bg-accent/60",
            )}
          >
            <LayersIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">All projects</span>
          </div>
        )}
        {props.threadGroupsEnabled && (!searching || visibleGroups.length > 0) ? (
          <>
            <div className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted-foreground">
              Thread groups
            </div>
            {visibleGroups.map((item, index) => (
              <GroupRow
                key={item.group.id}
                item={item}
                shortcut={!searching && index < 9 ? index + 1 : null}
                selected={props.groupScopeId === item.group.id}
                highlighted={activeHighlight === groupRowIndex(item.group.id)}
                onChoose={() => props.onChooseGroup(item.group.id)}
                onContextMenu={(event) => void showGroupMenu(event, item)}
              />
            ))}
            {!searching && props.threadGroups.length === 0 ? (
              <p className="px-2.5 py-1 text-xs text-muted-foreground/70">
                Group threads from any project using a thread’s group button.
              </p>
            ) : null}
          </>
        ) : null}
        {visible.listed.length > 0 ? (
          <>
            <div className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted-foreground">
              My projects
            </div>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis, restrictToParentElement]}
              onDragEnd={onDragEnd}
            >
              <SortableContext
                items={visible.listed.map((group) => group.projectKey)}
                strategy={verticalListSortingStrategy}
              >
                <div className="flex flex-col">{visible.listed.map((group) => renderRow(group, true))}</div>
              </SortableContext>
            </DndContext>
          </>
        ) : null}
        {visible.quiet.length > 0 ? (
          <>
            <div className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted-foreground">
              Other projects
            </div>
            {visible.quiet.map((group) => renderRow(group, false))}
          </>
        ) : null}
        {searching && rows.length === 0 ? (
          <p className="px-2.5 py-3 text-sm text-muted-foreground">No matching groups or projects.</p>
        ) : null}
      </div>
      <div aria-hidden="true" className="mx-1 my-1 h-px bg-border" />
      <button
        type="button"
        onClick={props.onAddProject}
        className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground outline-hidden hover:bg-accent/60 hover:text-foreground"
      >
        <PlusIcon className="size-4 shrink-0" />
        Add project
      </button>
      <button
        type="button"
        onClick={props.onEditProjects}
        className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground outline-hidden hover:bg-accent/60 hover:text-foreground"
      >
        <PencilIcon className="size-4 shrink-0" />
        Edit projects
      </button>
    </div>
  );
}
