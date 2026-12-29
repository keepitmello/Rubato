// Settings > Projects before a project is chosen: the one place that adds,
// orders and puts away projects for every surface that lists them
// (sidebar/rubatoProjectOrder.ts, project-order-edits.mjs). Rows reorder by
// drag (or the keyboard). Moving between lists preserves threads. Removing
// a project from Rubato requires a confirmation that names what is
// deleted (sidebar/rubatoRemoveProject.ts), Add project opens the command
// palette's add flow, and a name opens that project's own settings.
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useNavigate } from "@tanstack/react-router";
import {
  FolderPlusIcon,
  GripVerticalIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { useCallback } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { cn } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { ConnectedProjectMachines, RubatoProjectPresence } from "../RubatoProjectPresence";
import { machineId } from "../../lib/rubatoMachines";
import { useEnvironments } from "../../state/environments";
import { activityLabel } from "../sidebar/RubatoProjectPicker";
import { useRubatoProjectList } from "../sidebar/rubatoProjectList";
import { useRubatoRemoveProject } from "../sidebar/rubatoRemoveProject";
import { Button } from "../ui/button";
import { scopeProjectSettingsGroup } from "./ProjectSettingsPanel.logic";
import { RubatoHomeProjectsSettingsRow } from "./RubatoHomeProjectsSetting";
import { RUBATO_PROJECT_LIST_ANCHOR } from "./rubatoSettingsSurface";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

/** Search that leaves the chosen project, which is what shows the list instead of one project's settings. */
export function rubatoProjectListSearch<Search extends object>(previous: Search) {
  return { ...previous, project: undefined, checkout: undefined };
}

/** Opens the list from anywhere: the command palette, the legacy sidebar's menu. */
export function useOpenRubatoProjectList() {
  const navigate = useNavigate();
  return useCallback(
    () => navigate({ to: "/settings/projects", search: rubatoProjectListSearch }),
    [navigate],
  );
}

// Show both actions by default, including on devices without hover.
const actionVisibility = "[@media(hover:hover)_and_(pointer:fine)]:group-[:not(:hover):not(:focus-within)]/row:hidden";

function ProjectListRow(props: {
  group: SidebarProjectSnapshot;
  listed: boolean;
  activity: string;
  onOpen: () => void;
  onToggleListed: () => void;
  onRemove: () => void;
}) {
  const sortable = useSortable({ id: props.group.projectKey, disabled: !props.listed });
  const name = props.group.displayName;
  return (
    <div
      ref={sortable.setNodeRef}
      data-rubato-project-row=""
      className={cn(
        "group/row relative flex flex-wrap items-center gap-2 py-(--rb-row-pad-y) pr-(--rb-card-inset) pl-1.5",
        sortable.isDragging && "z-10 rounded-lg bg-popover shadow-md",
      )}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
    >
      {props.listed ? (
        <button
          type="button"
          {...sortable.attributes}
          {...sortable.listeners}
          aria-label={`Reorder ${name}`}
          className="flex size-6 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground/70 outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        >
          <GripVerticalIcon className="size-3.5" />
        </button>
      ) : (
        <span aria-hidden="true" className="size-6 shrink-0" />
      )}
      <button
        type="button"
        onClick={props.onOpen}
        title="Project settings"
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={cn("flex shrink-0", !props.listed && "opacity-60")}>
          <ProjectFavicon project={props.group} className="size-4" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span
            className={cn(
              "truncate text-sm",
              props.listed ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {name}
          </span>
          {props.group.workspaceRoot ? (
            <span className="truncate text-xs text-muted-foreground/70" translate="no">
              {props.group.workspaceRoot}
            </span>
          ) : null}
        </span>
      </button>
      <RubatoProjectPresence group={props.group} manage />
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground/70">{props.activity}</span>
      <div className="ml-auto flex max-w-full flex-wrap justify-end gap-1 @max-[38rem]:basis-full [@media(hover:hover)_and_(pointer:fine)]:group-[:not(:hover):not(:focus-within)]/row:basis-auto">
        <Button
          size="xs"
          variant="ghost"
          aria-label={props.listed ? `Move ${name} to other projects` : `Move ${name} to my projects`}
          onClick={props.onToggleListed}
        >
          {props.listed ? <ArrowDownIcon aria-hidden /> : <ArrowUpIcon aria-hidden />}
          <span className={actionVisibility}>
            {props.listed ? "Move to other projects" : "Move to my projects"}
          </span>
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Remove ${name} from Rubato`}
          className={cn(actionVisibility, "text-muted-foreground")}
          onClick={props.onRemove}
        >
          <Trash2Icon aria-hidden />
          <span>Remove project from Rubato</span>
        </Button>
      </div>
    </div>
  );
}

export function RubatoProjectListSettings() {
  const { list: all, lastActivity, remove, add, move, reset, edited } = useRubatoProjectList();
  const removeProject = useRubatoRemoveProject();
  const { selectScope, search } = useSettingsScope();
  const { environments } = useEnvironments();
  const physical = (id: string) => {
    const env = environments.find(entry => entry.environmentId === id);
    return env ? machineId(env, environments) : id;
  };
  // Keep the shared order but never display or remove another machine's checkout
  // while this settings page is scoped to just one machine.
  const scoped = (groups: readonly SidebarProjectSnapshot[]) => groups.flatMap((group) => {
    const members = group.memberProjects.filter((member) => search.machine && physical(member.environmentId) === physical(search.machine));
    return members.length ? [scopeProjectSettingsGroup(group, members)] : [];
  });
  const list = search.machine == null ? all : { listed: scoped(all.listed), quiet: scoped(all.quiet) };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (event: DragEndEvent) => {
    if (event.over && event.active.id !== event.over.id) {
      move(String(event.active.id), String(event.over.id));
    }
  };
  const row = (group: SidebarProjectSnapshot, listed: boolean) => (
    <ProjectListRow
      key={group.projectKey}
      group={group}
      listed={listed}
      activity={activityLabel(lastActivity.get(group.projectKey))}
      onOpen={() => selectScope({ ...search, project: group.projectKey, checkout: undefined })}
      onToggleListed={() => (listed ? remove(group.projectKey) : add(group.projectKey))}
      onRemove={() => void removeProject(group)}
    />
  );

  return (
    <SettingsPageContainer>
      {!search.machine && <ConnectedProjectMachines />}
      <SettingsSection
        id={RUBATO_PROJECT_LIST_ANCHOR}
        title="My projects"
        headerAction={
          <div className="flex items-center gap-1">
            {edited ? (
              <Button size="xs" variant="ghost" onClick={reset}>
                <RotateCcwIcon className="size-3.5" />
                Sort by recent activity
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={() => openCommandPalette({ open: "add-project" })}>
              <FolderPlusIcon className="size-3.5" />
              Add project
            </Button>
          </div>
        }
      >
        {list.listed.length > 0 ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis, restrictToParentElement]}
            onDragEnd={onDragEnd}
          >
            <SortableContext
              items={list.listed.map((group) => group.projectKey)}
              strategy={verticalListSortingStrategy}
            >
              <div data-rubato-rows="" className="@container flex flex-col">
                {list.listed.map((group) => row(group, true))}
              </div>
            </SortableContext>
          </DndContext>
        ) : (
          <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
            Move a project here from Other projects.
          </p>
        )}
      </SettingsSection>
      {list.quiet.length > 0 ? (
        <SettingsSection title="Other projects">
          <div data-rubato-rows="" className="@container flex flex-col">
            {list.quiet.map((group) => row(group, false))}
          </div>
        </SettingsSection>
      ) : null}
      {/* The new-thread screen's project row (project-rail-edits.mjs). */}
      <SettingsSection title="Options">
        <RubatoHomeProjectsSettingsRow />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
