// Mobile list and navigation sidebar share the same row model, actions and glass controls.
// Replacements retain exact pinned anchors so apply.mjs can undo every edit.
export const mobileWatchLaterOverlays = [
  'apps/mobile/src/features/rubato-shell/watchLaterCopy.ts',
  'apps/mobile/src/features/rubato-shell/watchLater.test.ts',
  'apps/mobile/src/features/rubato-shell/WatchLaterDrawer.tsx',
  'apps/mobile/src/features/rubato-shell/rubatoThreadRowActions.ts',
  'apps/mobile/src/features/rubato-shell/rubatoThreadRowActions.test.ts',
  'apps/mobile/src/features/rubato-shell/rubatoSelectionBarModel.ts',
  'apps/mobile/src/features/rubato-shell/rubatoSelectionBarModel.test.ts',
];

export const mobileWatchLaterEdits = {
  // Keep the saved ordering preference and manual reordering. It no longer creates a shelf.
  'apps/mobile/src/features/settings/ThreadSettingsSections.tsx': [
    ['import { T, useGT, useMessages } from "gt-react-native";\n',
      'import { T, useGT, useMessages, useLocale } from "gt-react-native";\n', 'replace'],
    ['  const workingShelfEnabled =\n', '  const ko = useLocale().startsWith("ko");\n'],
    ['          label={gt`Working section`}\n',
      '          label={ko ? "자동 정렬" : "Automatic ordering"}\n', 'replace'],
    [`        <T>
          Fold working and monitoring threads into a Working section. They return to the top of the
          list when they need you. While this is on, active threads are ordered by time and cannot
          be moved.
        </T>
`, `        {ko ? "응답이 필요한 스레드를 위로 올립니다. 자동 정렬을 끄면 직접 순서를 바꿀 수 있습니다."
          : "Bring threads that need you to the top. Turn off to reorder active threads manually."}
`, 'replace'],
  ],
  'apps/mobile/src/features/home/ThreadListFilters.tsx': [
    [`import { Pressable, ScrollView } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
`,
      `import { useWatchLaterCopy } from "../rubato-shell/watchLaterCopy";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
`, 'replace'],
    [`  readonly selectionActive?: boolean;
  readonly onToggleSelectionMode?: () => void;
`,
      `  readonly projectVisibilityMenu: ReadonlyArray<AppBarMenuItem>;
  readonly projectVisibilityActive: boolean;
  readonly workingFilter?: { readonly count: number; readonly selected: boolean; readonly toggle: () => void } | undefined;
`, 'replace'],
    [`  const { themeAppearance } = useAppearancePreferences();
  const selectedEnvironment = props.environments.find(
    (environment) => environment.environmentId === props.selectedEnvironmentId,
  );
  const selectedProject = props.projects.find(
    (project) => project.key === props.selectedProjectKey,
  );
`,
      `  const copy = useWatchLaterCopy();
  const selectedProject = props.projects.find((project) => project.key === props.selectedProjectKey);
  const selectedEnvironment = props.environments.find((env) => env.environmentId === props.selectedEnvironmentId);
  const visibility = props.projectVisibilityMenu[0];
  const choices = visibility && "items" in visibility ? visibility.items : [];
  const environments = props.environments.map((env) => ({
    id: "environment:" + env.environmentId,
    title: env.label,
    image: env.icon,
    state: env.environmentId === props.selectedEnvironmentId ? "on" as const : "off" as const,
  }));
`, 'replace'],
    [`    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -props.gutter, overflow: "visible" }}
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10, gap: 8 }}
    >
      <ListFilterMenu
        label={selectedEnvironment?.label ?? gt\`All environments\`}
        selectionIcon={selectedEnvironment?.icon}
        accessibilityLabel={gt\`Filter threads by environment\`}
        active={selectedEnvironment !== undefined}
        actions={[
          {
            id: "all",
            title: gt\`All environments\`,
            state: props.selectedEnvironmentId === null ? "on" : "off",
          },
          ...props.environments.map((environment) => ({
            id: JSON.stringify(environment.environmentId),
            title: environment.label,
            image: environment.icon,
            state:
              environment.environmentId === props.selectedEnvironmentId
                ? ("on" as const)
                : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onEnvironmentChange(null);
          else {
            const environment = props.environments.find(
              (candidate) => JSON.stringify(candidate.environmentId) === id,
            );
            if (environment) props.onEnvironmentChange(environment.environmentId);
          }
        }}
      />
      <ListFilterMenu
        label={selectedProject?.label ?? gt\`All projects\`}
        accessibilityLabel={gt\`Filter threads by project\`}
        active={selectedProject !== undefined}
        actions={[
          {
            id: "all",
            title: gt\`All projects\`,
            state: props.selectedProjectKey === null ? "on" : "off",
          },
          ...props.projects.map((project) => ({
            id: JSON.stringify(project.key),
            title: project.label,
            state: project.key === props.selectedProjectKey ? ("on" as const) : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onProjectChange(null);
          else {
            const project = props.projects.find(
              (candidate) => JSON.stringify(candidate.key) === id,
            );
            if (project) props.onProjectChange(project.key);
          }
        }}
      />
      {props.selectedEnvironmentId !== null || props.selectedProjectKey !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt\`Reset thread filters\`}
          className="h-8 w-8 items-center justify-center"
          onPress={() => {
            props.onEnvironmentChange(null);
            props.onProjectChange(null);
          }}
        >
          <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      {props.onToggleSelectionMode ? (
        <Chip
          label={gt({ context: "verb, enters multi-select mode for threads" })\`Select\`}
          accessibilityLabel={props.selectionActive ? gt\`Cancel selection\` : gt\`Select threads\`}
          icon="checkmark.circle"
          selected={props.selectionActive}
          glass
          colorScheme={themeAppearance}
          onPress={props.onToggleSelectionMode}
        />
      ) : null}
    </ScrollView>
`,
      `    <View className="flex-row flex-wrap items-center justify-between gap-2" style={{ paddingHorizontal: Math.max(0, 20 - props.gutter), paddingTop: 2, paddingBottom: 10 }}>
      <View className="min-w-0 shrink items-start">
      <ListFilterMenu
        label={selectedProject?.label ?? gt\`All projects\`}
        accessibilityLabel={gt\`Filter threads by project\`}
        active={selectedProject !== undefined || selectedEnvironment !== undefined || props.projectVisibilityActive}
        actions={[
          { id: "all", title: gt\`All projects\`, state: selectedProject ? "off" : "on" },
          ...(choices.length ? [{
            id: "visibility",
            title: copy("Projects shown"),
            subactions: choices.flatMap((item) => "onPress" in item ? [{
              id: item.id, title: item.title,
              ...(item.selected === undefined ? {} : { state: item.selected ? "on" as const : "off" as const }),
            }] : []),
          }] : []),
          ...(environments.length > 1 || props.selectedEnvironmentId !== null ? [{
            id: "environments",
            title: selectedEnvironment?.label ?? gt\`All environments\`,
            subactions: [
              { id: "environment:all", title: gt\`All environments\`, state: selectedEnvironment ? "off" as const : "on" as const },
              ...environments,
            ],
          }] : []),
          ...props.projects.map((project) => ({
            id: "project:" + project.key, title: project.label,
            state: project.key === props.selectedProjectKey ? "on" as const : "off" as const,
          })),
        ]}
        onSelect={(id) => {
          const choice = choices.find((item) => item.id === id);
          if (choice && "onPress" in choice) choice.onPress();
          else if (id === "all") props.onProjectChange(null);
          else if (id === "environment:all") props.onEnvironmentChange(null);
          else if (id.startsWith("environment:")) {
            const env = props.environments.find((candidate) => "environment:" + candidate.environmentId === id);
            if (env) props.onEnvironmentChange(env.environmentId);
          } else if (id.startsWith("project:")) props.onProjectChange(id.slice("project:".length));
        }}
      />
      </View>
      {props.workingFilter ? (
        <Pressable accessibilityRole="button" accessibilityState={{ selected: props.workingFilter.selected }}
          hitSlop={7} onPress={props.workingFilter.toggle}
          className={props.workingFilter.selected
            ? "min-h-[30px] max-w-full shrink flex-row items-center gap-1.5 rounded-full bg-primary px-3 active:opacity-60"
            : "min-h-[30px] max-w-full shrink flex-row items-center gap-1.5 rounded-full bg-subtle px-3 active:opacity-60"}>
          <SymbolView name="line.3.horizontal.decrease" size={13}
            tintColorClassName={props.workingFilter.selected ? "accent-primary-foreground" : "accent-foreground-muted"} />
          <Text numberOfLines={1} className={props.workingFilter.selected
            ? "shrink text-xs font-t3-medium tabular-nums text-primary-foreground"
            : "shrink text-xs font-t3-medium tabular-nums text-foreground"}>
            {copy("Working")} {props.workingFilter.count}
          </Text>
        </Pressable>
      ) : null}
    </View>
`, 'replace'],
  ],
  'apps/mobile/src/features/home/HomeScreen.tsx': [
    ['  if (!hasAnyThreads) {\n',
      '  if (!hasAnyThreads && !props.projectVisibilityActive) {\n', 'replace'],
    ['  if (Platform.OS === "android" && threadListItems.length === 0) {\n',
      '  if (Platform.OS === "android" && rubatoListItems.length === 0) {\n', 'replace'],
    [`          onProjectChange={props.onProjectChange}
          selectionActive={selectionMode}
          onToggleSelectionMode={
            visibleThreads.length > 0 || selectionMode
              ? () => (selectionMode ? cancelSelection() : startSelection())
              : undefined
          }
        />
`,
      `          onProjectChange={props.onProjectChange}
        />
`, 'replace'],
    [`  );
  const hasVisibleThreads = visibleThreads.length > 0;
  const { onHasSelectableThreadsChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors filtered visible thread availability up to HomeRouteScreen's Android header filter menu
  useEffect(() => {
    onHasSelectableThreadsChange?.(hasVisibleThreads);
  }, [hasVisibleThreads, onHasSelectableThreadsChange]);
  const {
`,
      `  );
  const {
`, 'replace'],
    [`    startSelection,
    toggleSelection,
    cancelSelection,
    selectionBar,
  } = useThreadListSelection({
`,
      `    startSelection,
    toggleSelection,
    selectionBar,
  } = useThreadListSelection({
`, 'replace'],
    [`  ) => void;
  readonly onHasSelectableThreadsChange?: (hasSelectableThreads: boolean) => void;
  readonly bulkActions: BulkThreadListHandlers;
`,
      `  ) => void;
  readonly bulkActions: BulkThreadListHandlers;
`, 'replace'],
    ['    items: threadListItems,\n',
      `    items: threadListItems,
    toggleWatchLater,
`, 'replace'],
    [`    settlementEnvironmentIds,
    pinReorderEnvironmentIds,
`,
      `    settlementEnvironmentIds,
    snoozeEnvironmentIds: NO_SNOOZE_SHELF,
    pinReorderEnvironmentIds,
`, 'replace'],
    ['  ThreadListSnoozedShelfHeader,\n',
      `  WatchLaterDrawer,
  ThreadListSnoozedShelfHeader,
`, 'replace'],
    ['    if (item.type === "list-working-shelf") {\n',
      `    if (item.type === "watch-later") {
      return <WatchLaterDrawer count={item.count} expanded={item.expanded} onToggle={toggleWatchLater}
        pane={sidebarSurface ? "sidebar" : "screen"} />;
    }
    if (item.type === "list-working-shelf") {
`, 'replace'],
    ['        onPinThread={handlePinThread}\n',
      `        onPinThread={handlePinThread}
        onWatchLater={props.bulkActions.setWatchLater}
`, 'replace'],
    ['  threadListRowsAreEqual,\n',
      `  NO_SNOOZE_SHELF,
  threadListRowsAreEqual,
`, 'replace'],
    [`      {Platform.OS === "ios" && workspace ? (
        <ThreadListFilters
          gutter={sidebarSurface ? 8 : 0}
`,
      `      {workspace || props.projectVisibilityMenu.length > 0 || workingFilter ? (
        <ThreadListFilters
          workingFilter={workingFilter}
          gutter={sidebarSurface ? 8 : 0}
`, 'replace'],
    [`            <View
              className="flex-1 items-center justify-center px-4"
`,
      `            {listHeader}
            <View
              className="flex-1 items-center justify-center px-4"
`, 'replace'],
  ],
  'apps/mobile/src/features/home/HomeRouteScreen.tsx': [
    [`import {
  enterThreadSelection,
  exitThreadSelection,
`,
      `import {
  exitThreadSelection,
`, 'replace'],
    [`  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const [hasSelectableThreads, setHasSelectableThreads] = useState(false);
  const setSearchQuery = (query: string) => {
`,
      `  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const setSearchQuery = (query: string) => {
`, 'replace'],
    [`        onSelectionChange={setSelection}
        onHasSelectableThreadsChange={setHasSelectableThreads}
        onStartNewTask={startNewTask}
`,
      `        onSelectionChange={setSelection}
        onStartNewTask={startNewTask}
`, 'replace'],
    [`          accessibilityLabel: gt\`Search threads\`,
        }}
        filter={{
          customized: selectedEnvironmentId !== null || selectedProjectKey !== null,
          items: buildHomeListFilterMenuItems(
            {
              environments,
              projects: projectFilterOptions,
              selectedEnvironmentId,
              selectedProjectKey,
              onEnvironmentChange: setSelectedEnvironmentId,
              onProjectChange: setSelectedProjectKey,
              ...(hasSelectableThreads && !effectiveSelection.active
                ? { onSelectThreads: () => setSelection(enterThreadSelection()) }
                : {}),
            },
            m,
          ),
        }}
      />
`,
      `          accessibilityLabel: gt\`Search threads\`,
        }}
      />
`, 'replace'],
    [`  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "./homeThreadList";
`,
      `  resolveHomeProjectFilterScope,
} from "./homeThreadList";
`, 'replace'],
    ['import { buildHomeListFilterMenuItems, homeListFilterEnvironments } from "./home-list-filter-menu";\n',
      'import { homeListFilterEnvironments } from "./home-list-filter-menu";\n', 'replace'],
    [`  const projectFilterOptions = useMemo(
    () =>
      pickableProjectGroups(
        sortHomeProjectScopes({
          scopes: projectScopes,
          threads,
          pendingTasks: [],
          projectSortOrder: "updated_at",
        }),
      ).map((scope) => ({
        key: scope.key,
        label: scope.title,
      })),
    [projectScopes, threads],
  );
`,
      '  // The list header scopes the projects in its single project chip.\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadNavigationSidebar.tsx': [
    ['    items: threadListItems,\n',
      `    items: threadListItems,
    toggleWatchLater,
`, 'replace'],
    [`    settlementEnvironmentIds,
    pinReorderEnvironmentIds,
`,
      `    settlementEnvironmentIds,
    snoozeEnvironmentIds: NO_SNOOZE_SHELF,
    pinReorderEnvironmentIds,
`, 'replace'],
    ['  ThreadListSnoozedShelfHeader,\n',
      `  WatchLaterDrawer,
  ThreadListSnoozedShelfHeader,
`, 'replace'],
    ['      case "list-working-shelf":\n',
      `      case "watch-later":
        return <WatchLaterDrawer count={item.count} expanded={item.expanded} onToggle={toggleWatchLater} pane="sidebar" />;
      case "list-working-shelf":
`, 'replace'],
    ['            onPinThread={pinThread}\n',
      `            onPinThread={pinThread}
            onWatchLater={threadListActions.setWatchLater}
`, 'replace'],
    ['  threadListRowsAreEqual,\n',
      `  NO_SNOOZE_SHELF,
  threadListRowsAreEqual,
`, 'replace'],
    [`        accessibilityLabel: gt\`Search threads\`,
      }}
      filter={{
        customized: options.selectedEnvironmentId !== null || selectedProjectKey !== null,
        items: buildHomeListFilterMenuItems(
          {
            environments,
            projects: projectFilterOptions,
            selectedEnvironmentId: options.selectedEnvironmentId,
            selectedProjectKey,
            onEnvironmentChange: setSelectedEnvironmentId,
            onProjectChange: setSelectedProjectKey,
            ...(visibleThreads.length > 0 && !selectionMode
              ? { onSelectThreads: () => startSelection() }
              : {}),
          },
          messages,
        ),
      }}
      sidebar={{
`,
      `        accessibilityLabel: gt\`Search threads\`,
      }}
      sidebar={{
`, 'replace'],
    [`import {
  buildHomeListFilterMenuItems,
  homeListFilterEnvironments,
} from "../home/home-list-filter-menu";
`,
      `import { homeListFilterEnvironments } from "../home/home-list-filter-menu";
import { ThreadListFilters } from "../home/ThreadListFilters";
`, 'replace'],
    ['  const header = (\n',
      `  const projectFilter = (
    <ThreadListFilters
      workingFilter={workingFilter}
      gutter={8}
      environments={environments}
      projects={projectFilterOptions}
      selectedEnvironmentId={options.selectedEnvironmentId}
      selectedProjectKey={selectedProjectKey}
      onEnvironmentChange={setSelectedEnvironmentId}
      onProjectChange={setSelectedProjectKey}
      projectVisibilityMenu={projectVisibility.items}
      projectVisibilityActive={projectVisibility.active}
    />
  );
  const header = (
`, 'replace'],
    ['        {listItems.length === 0 ? (\n',
      `        {projectFilter}
        {listItems.length === 0 ? (
`, 'replace'],
    [`                renderScrollComponent={NativeScrollView}
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
`,
      `                renderScrollComponent={NativeScrollView}
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                ListHeaderComponent={projectFilter}
`, 'replace'],
  ],
  'packages/client-runtime/src/state/threadListLayout.ts': [
    ['import { createInboxReturnTracker } from "./threadInbox.ts";\n',
      'import { createInboxReturnTracker, isThreadWorking } from "./threadInbox.ts";\n', 'replace'],
    ['  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;\n',
      '  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId> | undefined;\n  /** Defined on both phone surfaces. Search still ranks across the entire scope. */\n  readonly workingOnly?: boolean;\n'],
    ['  readonly items: ThreadListItem[];\n',
      `  readonly items: ThreadListItem[];
  readonly watchLaterThreads?: readonly EnvironmentThreadShell[];
  readonly liveCount?: number;
`, 'replace'],
    ['export type ThreadListRowItem<P extends ThreadListPendingTask = ThreadListPendingTask> =\n',
      `export interface WatchLaterHeader {
  readonly type: "watch-later";
  readonly key: "watch-later";
  readonly count: number;
  readonly expanded: boolean;
}

export interface RubatoCompanionWorkListItem {
  readonly type: "rubato-companion-work";
  readonly key: "rubato-companion-work";
}

export type ThreadListRowItem<P extends ThreadListPendingTask = ThreadListPendingTask> =
`, 'replace'],
    [`  | ThreadListThreadRow
  | ThreadListGroupListItem
`,
      `  | ThreadListThreadRow
  | ThreadListGroupListItem
  | WatchLaterHeader
  | RubatoCompanionWorkListItem
`, 'replace'],
    ['  switch (item.type) {\n',
      `  switch (item.type) {
    case "rubato-companion-work":
      // The companion block renders live leads from the owning screen, not from its key.
      return false;
    case "watch-later":
      return previous.type === "watch-later" && previous.count === item.count && previous.expanded === item.expanded;
`, 'replace'],
    [`  readonly items: ReadonlyArray<ThreadListItem>;
  readonly pendingTasks: ReadonlyArray<P>;
`,
      `  readonly items: ReadonlyArray<ThreadListItem>;
  readonly pendingTasks: ReadonlyArray<P>;
  readonly watchLaterThreads?: readonly EnvironmentThreadShell[];
  readonly watchLaterExpanded?: boolean;
`, 'replace'],
    ['  const result: ThreadListRowItem<P>[] = [\n',
      `  const later = input.watchLaterThreads;
  const drawer: ThreadListRowItem<P>[] = [];
  if (later?.length) {
    const expanded = input.watchLaterExpanded === true;
    drawer.push({ type: "watch-later", key: "watch-later", expanded, count: later.length });
    if (expanded) {
      drawer.push(...buildThreadListRowItems({
        items: later.map((thread, index) => ({
          // Folder rows are single-line without the settled semantics of slim rows.
          thread, variant: "folder", snoozed: false, pinned: false, wokeAt: null,
          groupEnd: index === later.length - 1, isLast: index === later.length - 1,
        })),
        pendingTasks: [], ...(input.queuedThreadKeys ? { queuedThreadKeys: input.queuedThreadKeys } : {}), resolve,
      }));
    }
  }
  const result: ThreadListRowItem<P>[] = [
`, 'replace'],
    [`    ...pendingItems,
    ...(folders != null
`,
      `    ...drawer,
    ...pendingItems,
    ...(folders != null
`, 'replace'],
    [`  const partition = partitionThreadList({
    threads: input.threads,
`,
      `  // Scope before splitting so a handoff continuation still hides its source across drawers.
  // Search ranks every match, even when the drawer is closed.
  const split = !foldSearchQuery(input.searchQuery) && input.threads.some((thread) => thread.watchLater);
  const visible = split ? filterVisibleThreadListThreads(input.threads, {
    environmentId: input.environmentId, scopedProjectKeys, delegatedUnderParent: input.delegatedUnderParent,
  }) : input.threads;
  const watchLaterThreads = split && !input.workingOnly ? visible.filter((thread) => thread.watchLater) : [];
  const all = partitionThreadList({
    disableSnooze: input.snoozeEnvironmentIds !== undefined && input.snoozeEnvironmentIds.size === 0,
    workingPlacement: input.workingOnly === undefined ? undefined : "inline",
    threads: split ? visible.filter((thread) => !thread.watchLater) : visible,
`, 'replace'],
    ['    sortSettled: sortSettledThreadsReusingLast,\n    sortSections: sortSectionsReusingLast,\n  });\n',
      `    sortSettled: sortSettledThreadsReusingLast,
    sortSections: sortSectionsReusingLast,
  });
  // Filter after scope, handoff suppression and pin inheritance, but before heading/rail layout.
  const workingOnly = input.workingOnly && !foldSearchQuery(input.searchQuery);
  const livePinned = all.pinnedThreads.filter(isThreadWorking);
  const liveActive = all.activeThreads.filter(isThreadWorking);
  const partition = workingOnly ? {
    ...all, pinnedThreads: livePinned, activeThreads: liveActive,
    snoozedThreads: [], settledThreads: [],
  } : all;
`, 'replace'],
    ['    unloadedSettledCount: input.unloadedSettledCount,\n',
      '    unloadedSettledCount: workingOnly ? 0 : input.unloadedSettledCount,\n', 'replace'],
    [`  return {
    items,
    projectFolders: folders,
`,
      `  return {
    items,
    projectFolders: folders,
    watchLaterThreads,
    liveCount: livePinned.length + liveActive.length,
`, 'replace'],
    ['export const threadListInboxReturns = createInboxReturnTracker();\n',
      `export const threadListInboxReturns = createInboxReturnTracker();
// Old snoozes return to the ordinary list, without modifying their server metadata.
export const NO_SNOOZE_SHELF: ReadonlySet<EnvironmentId> = new Set();
`, 'replace'],
  ],
  'apps/mobile/src/features/threads/threadList.ts': [
    ['export type ThreadListRowItem = SharedThreadListRowItem<PendingNewTask>;\n',
      `export {
  buildThreadListItems,
  buildThreadListRowItems,
  NO_SNOOZE_SHELF,
  threadListRowsAreEqual,
  type WatchLaterHeader,
} from "@t3tools/client-runtime/state/thread-list";
export type ThreadListRowItem = SharedThreadListRowItem<PendingNewTask>;
`, 'replace'],
    [`    value.type === "list-thread" ||
    value.type === "list-group" ||
`,
      `    value.type === "watch-later" ||
    value.type === "rubato-companion-work" ||
    value.type === "list-thread" ||
    value.type === "list-group" ||
`, 'replace'],
  ],
  'apps/mobile/src/features/threads/useThreadList.ts': [
    ['  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;\n',
      '  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;\n  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;\n', 'replace'],
    [`  const messages = useMessages();
  const { threads, workingShelfEnabled, projectFolders = null } = input;
`,
      `  const messages = useMessages();
  const { threads, workingShelfEnabled, projectFolders = null } = input;
  const [watchLaterExpanded, setWatchLaterExpanded] = useState(false);
  const [filterWorking, setFilterWorking] = useState(false);
  const workingOnly = filterWorking && !input.searchQuery.trim();
`, 'replace'],
    ['        workingShelfExpanded: input.workingShelfExpanded,\n        projectFolders,\n',
      `        snoozeEnvironmentIds: input.snoozeEnvironmentIds,
        workingShelfExpanded: input.workingShelfExpanded,
        workingOnly,
        projectFolders: workingOnly ? null : projectFolders,
`, 'replace'],
    ['      input.workingShelfExpanded,\n      projectFolders,\n',
      '      input.snoozeEnvironmentIds,\n      workingOnly,\n'],
    ['    return input.pendingTasks.filter(\n', '    if (workingOnly) return [];\n'],
    ['  }, [input.projectRefs, input.searchQuery, input.pendingTasks, input.environmentId]);\n',
      '  }, [input.projectRefs, input.searchQuery, input.pendingTasks, input.environmentId, workingOnly]);\n', 'replace'],
    [`    return buildThreadListRowItems({
      items: layout.items,
`,
      `    return buildThreadListRowItems({
      items: layout.items,
      watchLaterThreads: layout.watchLaterThreads,
      watchLaterExpanded,
`, 'replace'],
    [`    layout,
    pendingTasks,
`,
      `    layout,
    pendingTasks,
    watchLaterExpanded,
`, 'replace'],
    ['  return { layout, items, contentOnlyThreadKeys, olderSettledShelf, olderSettledFailed };\n',
      `  return { layout, items, contentOnlyThreadKeys, olderSettledShelf, olderSettledFailed,
    workingOnly, toggleWorkingFilter: () => setFilterWorking((value) => !value),
    toggleWatchLater: () => setWatchLaterExpanded((expanded) => !expanded) };
`, 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-list-items.tsx': [
    ['import { RowPressable } from "../../components/ui/RowPressable";\n',
      'import { buildRubatoThreadRowActions } from "../rubato-shell/rubatoThreadRowActions";\n'
        + 'import { useWatchLaterCopy } from "../rubato-shell/watchLaterCopy";\n'
        + 'export { WatchLaterDrawer } from "../rubato-shell/WatchLaterDrawer";\n'],
    ['  readonly onPinThread: (thread: EnvironmentThreadShell) => void;\n',
      '  readonly onWatchLater?: (threads: readonly EnvironmentThreadShell[], watchLater: boolean) => Promise<void>;\n'],
    ['  const canUseMenu =\n    canOperateThread || (triageOnly && TRIAGE_MENU_ACTION_IDS.has(swipeActions.primary));\n',
      `  const canUseMenu =
    canOperateThread || (triageOnly && TRIAGE_MENU_ACTION_IDS.has(swipeActions.primary));
  const rubatoCopy = useWatchLaterCopy();
  const rubatoRow = buildRubatoThreadRowActions({
    thread, variant, inFolder, groupEnd: props.groupEnd === true, snoozedRow,
    canOperateThread, triageOnly,
    settlementSupported: props.settlementSupported, pinningSupported: props.pinningSupported,
    copy: rubatoCopy, onWatchLater: props.onWatchLater,
    onSettleThread, onUnsettleThread, onPinThread, onUnpinThread,
    onStartMultiSelect, onRenameThread, onArchiveThread,
  });
  const savedChild = rubatoRow.savedChild;
  const drawerGap = rubatoRow.drawerGap;
`, 'replace'],
    ['const TRIAGE_MENU_ACTION_IDS = new Set(["select", "settle", "snooze", "unsettle", "unsnooze"]);\n',
      'const TRIAGE_MENU_ACTION_IDS = new Set(["select", "settle"]);\n', 'replace'],
    ['      primaryAction === null\n        ? (event: GestureResponderEvent) => {\n',
      '      rubatoRow.primaryAction === null\n        ? (event: GestureResponderEvent) => {\n', 'replace'],
    ['        primaryAction === null &&\n        pressStartX.current !== null &&\n',
      '        rubatoRow.primaryAction === null &&\n        pressStartX.current !== null &&\n', 'replace'],
    [`        style={slimStyle}
      >
`,
      `        style={slimStyle}
      >
        {savedChild ? (
          <ThreadGroupRail end={props.groupEnd === true} active={selected} sidebarPane={sidebarPane} />
        ) : null}
`, 'replace'],
    ['                  "min-h-[38px] py-1.5",\n',
      '                  savedChild ? "min-h-[44px] py-1.5 android:min-h-[48px]" : "min-h-[38px] py-1.5",\n', 'replace'],
    [`  if (props.preview || selectionMode || !canUseMenu)
    return (
      <View style={swipeContainerStyle}>
`,
      `  if (props.preview || selectionMode || !rubatoRow.canUseMenu)
    return (
      <View className={drawerGap} style={swipeContainerStyle}>
`, 'replace'],
    [`        actions={
          triageOnly
            ? menuActions.filter((action) => TRIAGE_MENU_ACTION_IDS.has(action.id ?? ""))
            : menuActions
        }
        onPressAction={handleMenuAction}
`,
      `        actions={
          triageOnly
            ? rubatoRow.menuActions.filter((action) => TRIAGE_MENU_ACTION_IDS.has(action.id ?? ""))
            : rubatoRow.menuActions
        }
        onPressAction={rubatoRow.handleMenuAction}
`, 'replace'],
    [`    <View collapsable={false} onTouchStart={refreshSnoozeMinute}>
      {customSnoozeOpen && (
        <CustomSnoozeSheet onClose={() => setCustomSnoozeOpen(false)} onSnooze={handleSnooze} />
      )}
      {!primaryAction ? (
`,
      `    <View collapsable={false} className={drawerGap}>
      {!rubatoRow.primaryAction ? (
`, 'replace'],
    [`          containerStyle={swipeContainerStyle}
          enableTrackpadSwipe
          fullSwipeAction={buttons.primary === null ? "none" : "primary"}
`,
      `          containerStyle={swipeContainerStyle}
          enableTrackpadSwipe
          fullSwipeAction="primary"
`, 'replace'],
    [`          onDelete={handleDelete}
          onSwipeableClose={props.onSwipeableClose}
          onSwipeableWillOpen={(methods) => {
            refreshSnoozeMinute();
            props.onSwipeableWillOpen(methods);
          }}
`,
      `          onDelete={handleArchive}
          onSwipeableClose={props.onSwipeableClose}
          onSwipeableWillOpen={props.onSwipeableWillOpen}
`, 'replace'],
    [`          primaryAction={primaryAction}
          secondaryAction={secondaryAction}
          resetKey={\`\${thread.environmentId}:\${thread.id}:\${variant}:\${snoozedRow}:\${thread.settledAt}:\${thread.unsettledAt}:\${thread.snoozedUntil}:\${thread.pinnedAt}:\${buttons.primary}:\${buttons.secondary}\`}
`,
      `          primaryAction={rubatoRow.primaryAction}
          secondaryAction={rubatoRow.secondaryAction}
          resetKey={rubatoRow.resetKey}
`, 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadListSelectionBar.tsx': [
    ['import { GlassSurface } from "../../components/ui/GlassSurface";\n',
      'import { buildRubatoSelectionBarModel } from "../rubato-shell/rubatoSelectionBarModel";\n'
        + 'import { useWatchLaterCopy } from "../rubato-shell/watchLaterCopy";\n'],
    ['export interface BulkThreadListHandlers {\n',
      'export interface BulkThreadListHandlers {\n  readonly setWatchLater: (threads: readonly EnvironmentThreadShell[], watchLater: boolean) => Promise<void>;\n', 'replace'],
    ['  const selectionBar = selectionMode ? (\n    <ThreadListSelectionBar\n      plan={plan}\n',
      `  const watchLaterEligible = selectedThreads.filter((thread) =>
    (input.rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS).canOperateThread,
  );
  const watchLaterAdd = watchLaterEligible.filter((thread) => !thread.watchLater);
  const watchLaterRemove = watchLaterEligible.filter((thread) => thread.watchLater);
  const handleWatchLater = (save: boolean) => {
    if (deleting) return;
    cancelSelection();
    void input.actions.setWatchLater(save ? watchLaterAdd : watchLaterRemove, save);
  };
  const selectionBar = selectionMode ? (
    <ThreadListSelectionBar
      plan={plan}
      watchLaterCount={watchLaterAdd.length}
      removeCount={watchLaterRemove.length}
      onWatchLater={handleWatchLater}
`, 'replace'],
    ['function ThreadListSelectionBar(props: {\n  readonly plan: BulkThreadActionsPlan;\n',
      `function ThreadListSelectionBar(props: {
  readonly plan: BulkThreadActionsPlan;
  readonly watchLaterCount: number;
  readonly removeCount: number;
  readonly onWatchLater: (save: boolean) => void;
`, 'replace'],
    ['  const primaryMeta: {\n',
      '  const _upstreamPrimaryMeta: {\n', 'replace'],
    ['  const moreMenuActions: MenuAction[] = [\n',
      '  const _upstreamMoreMenuActions: MenuAction[] = [\n', 'replace'],
    ['  const handleMoreAction = ({\n',
      '  const _upstreamHandleMoreAction = ({\n', 'replace'],
    ['  const secondaryButtonFace = (enabled: boolean) => (\n',
      `  const rubatoCopy = useWatchLaterCopy();
  const rubato = buildRubatoSelectionBarModel({
    plan, selectedCount, busy,
    watchLaterCount: props.watchLaterCount, removeCount: props.removeCount,
    copy: rubatoCopy,
    onSettle: props.onSettle, onUnsettle: props.onUnsettle,
    onWatchLater: props.onWatchLater, onPin: props.onPin, onUnpin: props.onUnpin, onArchive: props.onArchive,
  });
  const primaryMeta = rubato.primaryMeta;
  const rubatoSecondaryButton = true as boolean;
  const moreMenuActions = rubato.moreMenuActions;
  const handleMoreAction = rubato.handleMoreAction;
`],
    ['      <SymbolView\n        name="clock"\n',
      '      <SymbolView\n        name={rubato.secondaryIcon}\n', 'replace'],
    ['        {secondaryLabel}\n      </AppText>\n',
      '        {rubato.secondaryLabel}\n      </AppText>\n', 'replace'],
    ['          {secondaryIsWake ? (\n',
      '          {rubatoSecondaryButton ? (\n', 'replace'],
    [`              accessibilityLabel={secondaryLabel}
              accessibilityState={{ disabled: busy || plan.unsnooze.length === 0 }}
              disabled={busy || plan.unsnooze.length === 0}
              onPress={props.onUnsnooze}
`,
      `              accessibilityLabel={rubato.secondaryAccessibilityLabel}
              accessibilityState={{ disabled: !rubato.canToggle }}
              disabled={!rubato.canToggle}
              onPress={() => props.onWatchLater(rubato.save)}
`, 'replace'],
    ['              {secondaryButtonFace(!busy && plan.unsnooze.length > 0)}\n',
      '              {secondaryButtonFace(rubato.canToggle)}\n', 'replace'],
  ],
  'apps/mobile/src/features/home/useThreadListActions.ts': [
    ['export function useThreadListActions(): {\n',
      `export function useThreadListActions(): {
  readonly setWatchLater: (threads: readonly EnvironmentThreadShell[], watchLater: boolean) => Promise<void>;
`, 'replace'],
    ['  const archiveThread = (thread: EnvironmentThreadShell) => executeAction("archive", thread);\n',
      `  const setWatchLater = async (threads: readonly EnvironmentThreadShell[], watchLater: boolean) => {
    const targets = deduplicateLiveThreads(threads).filter((thread) => !!thread.watchLater !== watchLater);
    if (!targets.length) return;
    selectionHaptic();
    const title = m(msg("Could not update thread"));
    let failure: string | undefined;
    for (const thread of targets) {
      if (!hasThreadOperationPermission(thread)) {
        if (!failure) failure = m(msg("This connection cannot change threads."));
        continue;
      }
      const key = scopedThreadKey(thread.environmentId, thread.id);
      ThreadUndo.invalidate("pin", key);
      ThreadUndo.invalidate("settle", key);
      ThreadUndo.invalidate("snooze", key);
      const result = await updateThreadMetadata({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, watchLater },
      });
      if (result._tag === "Failure" && !failure) failure = causeErrorText(result.cause, m(msg("Try again")), m);
    }
    if (failure) Dialog.alert(title, failure);
  };

  const archiveThread = (thread: EnvironmentThreadShell) => executeAction("archive", thread);
`, 'replace'],
    ['    settleThreads: useStableCallback(settleThreads),\n',
      `    setWatchLater: useStableCallback(setWatchLater),
    settleThreads: useStableCallback(settleThreads),
`, 'replace'],
  ],
  'apps/mobile/src/components/ui/AppSymbol.android.tsx': [
    ['import IconPin from "@tabler/icons-react-native/IconPin";\n',
      `import IconBookmark from "@tabler/icons-react-native/IconBookmark";
import IconBookmarkFilled from "@tabler/icons-react-native/IconBookmarkFilled";
`],
    ['  pin: IconPin,\n',
      `  bookmark: IconBookmark,
  "bookmark.fill": IconBookmarkFilled,
`],
  ],
  'apps/mobile/src/features/layout/workspace/WorkspaceListHeader.types.ts': [
    [`import type { AppBarMenuItem } from "../../../components/ui/AppBar.types";

/** The header of the workspace thread list, on Home and in the sidebar column. */
export interface WorkspaceListHeaderProps {
`,
      `/** The list owns its project filter. The native header owns navigation and search. */
export interface WorkspaceListHeaderProps {
`, 'replace'],
    [`    readonly accessibilityLabel: string;
  };
  readonly filter: {
    readonly customized: boolean;
    readonly items: ReadonlyArray<AppBarMenuItem>;
  };
  /** iOS: a settings button. Android reaches Settings from the workspace navigation. */
  readonly onOpenSettings?: () => void;
`,
      `    readonly accessibilityLabel: string;
  };
  /** iOS: a settings button. Android reaches Settings from the workspace navigation. */
  readonly onOpenSettings?: () => void;
`, 'replace'],
  ],
  'apps/mobile/src/features/layout/workspace/WorkspaceListHeader.android.tsx': [
    ['        connectionState.hasConnections\n',
      '        false && connectionState.hasConnections\n', 'replace'],
    [`                icon: workspaceListFilterIcon(props.filter.customized),
                items: props.filter.items,
`,
      `                icon: workspaceListFilterIcon(false),
                items: [],
`, 'replace'],
  ],
  'apps/mobile/src/features/layout/workspace/WorkspaceListHeader.tsx': [
    [`      accessibilityLabel: gt\`Filter threads\`,
      icon: workspaceListFilterIcon(props.filter.customized),
      title: gt\`Thread list options\`,
      items: props.filter.items,
`,
      `      accessibilityLabel: "",
      icon: "line.3.horizontal.decrease",
      title: "",
      items: [],
`, 'replace'],
  ],
};
