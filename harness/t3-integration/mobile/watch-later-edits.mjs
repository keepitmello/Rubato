// Mobile list and navigation sidebar share the same row model, actions and glass controls.
// Replacements retain exact pinned anchors so apply.mjs can undo every edit.
export const mobileWatchLaterOverlays = [
  'apps/mobile/src/features/rubato-shell/watchLaterCopy.ts',
  'apps/mobile/src/features/rubato-shell/watchLater.test.ts',
];

export const mobileWatchLaterEdits = {
  // Keep the saved ordering preference and manual reordering. It no longer creates a shelf.
  'apps/mobile/src/features/settings/ThreadSettingsSections.tsx': [
    ['import { T, useGT, msg, useMessages } from "gt-react-native";\n',
      'import { T, useGT, msg, useMessages, useLocale } from "gt-react-native";\n', 'replace'],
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
      `    <View className="flex-row items-center justify-between gap-2" style={{ paddingHorizontal: 20 - props.gutter, paddingTop: 2, paddingBottom: 10 }}>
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
            ? "min-h-[30px] flex-row items-center gap-1.5 rounded-full bg-primary px-3 active:opacity-60"
            : "min-h-[30px] flex-row items-center gap-1.5 rounded-full bg-subtle px-3 active:opacity-60"}>
          <SymbolView name="line.3.horizontal.decrease" size={13}
            tintColorClassName={props.workingFilter.selected ? "accent-primary-foreground" : "accent-foreground-muted"} />
          <Text className={props.workingFilter.selected
            ? "text-xs font-t3-medium tabular-nums text-primary-foreground"
            : "text-xs font-t3-medium tabular-nums text-foreground"}>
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
    snoozeEnvironmentIds,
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
    [`          <View
            className="flex-1 items-center justify-center px-4"
`,
      `          {listHeader}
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
    snoozeEnvironmentIds,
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
  'apps/mobile/src/features/threads/threadList.ts': [
    ['import { createInboxReturnTracker } from "@t3tools/client-runtime/state/thread-inbox";\n',
      'import { createInboxReturnTracker, isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";\n', 'replace'],
    ['  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;\n',
      '  /** Defined on both phone surfaces. Search still ranks across the entire scope. */\n  readonly workingOnly?: boolean;\n'],
    ['  readonly items: ThreadListItem[];\n',
      `  readonly items: ThreadListItem[];
  readonly watchLaterThreads?: readonly EnvironmentThreadShell[];
  readonly liveCount?: number;
`, 'replace'],
    ['export type ThreadListRowItem =\n',
      `export interface WatchLaterHeader {
  readonly type: "watch-later";
  readonly key: "watch-later";
  readonly count: number;
  readonly expanded: boolean;
}

export type ThreadListRowItem =
`, 'replace'],
    [`  | ThreadListThreadRow
  | ThreadListGroupListItem
`,
      `  | ThreadListThreadRow
  | ThreadListGroupListItem
  | WatchLaterHeader
  | import("../rubato-shell/workingAgentsModel").CompanionWorkListItem
`, 'replace'],
    [`    value.type === "list-thread" ||
    value.type === "list-group" ||
`,
      `    value.type === "watch-later" ||
    value.type === "rubato-companion-work" ||
    value.type === "list-thread" ||
    value.type === "list-group" ||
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
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
`,
      `  readonly items: ReadonlyArray<ThreadListItem>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly watchLaterThreads?: readonly EnvironmentThreadShell[];
  readonly watchLaterExpanded?: boolean;
`, 'replace'],
    ['  const result: ThreadListRowItem[] = [\n',
      `  const later = input.watchLaterThreads;
  const drawer: ThreadListRowItem[] = [];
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
        pendingTasks: [], queuedThreadKeys: input.queuedThreadKeys, resolve,
      }));
    }
  }
  const result: ThreadListRowItem[] = [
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
    workingPlacement: input.workingOnly === undefined ? undefined : "inline",
    threads: split ? visible.filter((thread) => !thread.watchLater) : visible,
`, 'replace'],
    ['    sortSettled: sortSettledThreadsReusingLast,\n  });\n',
      `    sortSettled: sortSettledThreadsReusingLast,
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
`,
      `  return {
    items,
    watchLaterThreads,
    liveCount: livePinned.length + liveActive.length,
`, 'replace'],
    ['export const threadListInboxReturns = createInboxReturnTracker();\n',
      `export const threadListInboxReturns = createInboxReturnTracker();
// Old snoozes return to the ordinary list, without modifying their server metadata.
export const NO_SNOOZE_SHELF: ReadonlySet<EnvironmentId> = new Set();
`, 'replace'],
  ],
  'apps/mobile/src/features/threads/useThreadList.ts': [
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
      `        workingShelfExpanded: input.workingShelfExpanded,
        workingOnly,
        projectFolders: workingOnly ? null : projectFolders,
`, 'replace'],
    ['      input.workingShelfExpanded,\n      projectFolders,\n',
      '      workingOnly,\n'],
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
    ['function ThreadListShelfHeader(\n',
      `export function WatchLaterDrawer(props: ThreadListShelfHeaderProps) {
  const copy = useWatchLaterCopy();
  const sidebar = props.pane === "sidebar";
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className={cn("min-h-[44px] flex-row items-center gap-2 active:opacity-60", sidebar ? "px-3" : "px-5")}>
      <SymbolView name={props.expanded ? "chevron.down" : "chevron.right"} size={12}
        tintColorClassName={sidebar ? "accent-drawer-foreground-muted" : "accent-foreground-muted"} />
      <SymbolView name="bookmark" size={16} weight="regular" tintColorClassName="accent-primary" />
      <Text numberOfLines={1} className={cn("min-w-0 flex-1 text-[15px] font-t3-semibold tabular-nums",
        sidebar ? "text-drawer-foreground" : "text-foreground")}>
        {copy("Watch Later")} ({props.count})
      </Text>
    </Pressable>
  );
}

function ThreadListShelfHeader(
`, 'replace'],
    ['  readonly onPinThread: (thread: EnvironmentThreadShell) => void;\n',
      `  readonly onPinThread: (thread: EnvironmentThreadShell) => void;
  readonly onWatchLater?: (threads: readonly EnvironmentThreadShell[], watchLater: boolean) => Promise<void>;
`, 'replace'],
    [`    onDeleteThread,
    onRenameThread,
    onRegenerateThreadTitle,
    onNewThreadOnBranch,
    onSettleThread,
    onSnoozeThread,
    onUnsnoozeThread,
    onUnsettleThread,
    onArchiveThread,
    onPinThread,
    onUnpinThread,
    onSetThreadAutoSettle,
    onMoveThread,
`,
      `    onRenameThread,
    onSettleThread,
    onUnsettleThread,
    onWatchLater,
    onArchiveThread,
    onPinThread,
    onUnpinThread,
`, 'replace'],
    [`  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  const handleAcknowledgeWoke = useCallback(() => {
`,
      `  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const handleAcknowledgeWoke = useCallback(() => {
`, 'replace'],
    [`  const handleDelete = useCallback(() => onDeleteThread(thread), [onDeleteThread, thread]);
  const handleRename = useCallback(() => onRenameThread(thread), [onRenameThread, thread]);
  const { canOperateThread, triageOnly, canShareWithGuest } = props;
  const canContinueElsewhere = props.canMoveThreads && threadCanStartHandoff(thread.handoff);
  const canMoveWorkspace =
    useCanMoveThreadWorkspace(thread.environmentId) &&
    thread.lineage.relationshipToParent !== "subagent" &&
    threadCanStartHandoff(thread.handoff) &&
    thread.archivedAt === null;
`,
      '  const { canOperateThread, triageOnly } = props;\n', 'replace'],
    [`  const handleRegenerateTitle = useCallback(
    () => onRegenerateThreadTitle(thread),
    [onRegenerateThreadTitle, thread],
  );
  const handleSettle = useCallback(() => onSettleThread(thread), [onSettleThread, thread]);
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  // Recycling changes identity without remounting; clear local UI directly because equality may skip the render closure.
  const rowIdentity = \`\${thread.environmentId}:\${thread.id}\`;
  const [boundIdentity, setBoundIdentity] = useState(rowIdentity);
  if (boundIdentity !== rowIdentity) {
    setBoundIdentity(rowIdentity);
    setCustomSnoozeOpen(false);
  }
  const handleSnooze = useCallback(
    (snoozedUntil: string) => onSnoozeThread(thread, snoozedUntil),
    [onSnoozeThread, thread],
  );
  const handleUnsnooze = useCallback(() => onUnsnoozeThread(thread), [onUnsnoozeThread, thread]);
  const handleUnsettle = useCallback(() => onUnsettleThread(thread), [onUnsettleThread, thread]);
  const handlePin = useCallback(() => onPinThread(thread), [onPinThread, thread]);
  const handleUnpin = useCallback(() => onUnpinThread(thread), [onUnpinThread, thread]);
  const handleSetAutoSettle = useCallback(
    (enabled: boolean) => onSetThreadAutoSettle(thread, enabled),
    [onSetThreadAutoSettle, thread],
  );
  const handleMoveUp = useCallback(() => onMoveThread?.(thread, "up"), [onMoveThread, thread]);
  const handleMoveDown = useCallback(() => onMoveThread?.(thread, "down"), [onMoveThread, thread]);
  const handleArchive = useCallback(() => onArchiveThread(thread), [onArchiveThread, thread]);

  const canUnsettle = variant === "slim";
  // The gate's only time-dependent edge is the queued-turn grace window, so its
  // expiry is known without a clock: evaluate at the message's own timestamp.
  // A gate held by runtime status has no expiry, and no clock tick opens it.
  const snoozeGateExpiryMs = props.snoozeSupported
    ? resolveThreadListSnoozeGateExpiryMs(thread, { now: thread.latestUserMessageAt ?? "" })
    : null;
  // The window is inclusive, so wake just past it.
  const snoozeGateNowMs = useNowAfter(snoozeGateExpiryMs === null ? null : snoozeGateExpiryMs + 1);
  const snoozeGateNow = new Date(snoozeGateNowMs).toISOString();
  const swipeActions = resolveThreadListSwipeActions({
    variant,
    settlementSupported: props.settlementSupported,
    snoozeSupported: props.snoozeSupported,
    snoozable: canSnooze(thread, { now: snoozeGateNow }),
    snoozed: snoozedRow,
  });
  const snoozePresets =
    swipeActions.secondary === "snooze" && props.snoozePresetMinute && props.resolvedSnoozePresets
      ? props.resolvedSnoozePresets
      : resolveThreadListSnoozePresets(
          {
            secondary: swipeActions.secondary,
            now: props.snoozePresetMinute ?? snoozeGateNow,
            presets: props.snoozePresets,
          },
          m,
        );
  const snoozePresetActions = useMemo(
    () => [
      ...snoozePresets.map((preset) => ({
        id: \`snooze:\${preset.id}\`,
        title: preset.label,
        subtitle: preset.whenLabel,
      })),
      { id: "snooze:custom", title: gt({ context: "custom snooze time" })\`Custom…\`, subtitle: "" },
    ],
    [gt, snoozePresets],
  );
  const reorderMenuItems = useMemo<MenuAction[]>(
    () =>
      props.reorderSupported === true
        ? [
            { id: "arrange", title: gt\`Arrange threads…\`, image: "line.3.horizontal" },
            {
              id: "move-up",
              title: gt\`Move up\`,
              image: "arrow.up",
              attributes: { disabled: props.canMoveUp !== true },
            } satisfies MenuAction,
            {
              id: "move-down",
              title: gt\`Move down\`,
              image: "arrow.down",
              attributes: { disabled: props.canMoveDown !== true },
            } satisfies MenuAction,
          ]
        : props.pinningSupported
          ? [{ id: "arrange", title: gt\`Arrange threads…\`, image: "line.3.horizontal" }]
          : [],
    [gt, props.canMoveDown, props.canMoveUp, props.pinningSupported, props.reorderSupported],
  );
  const pinMenuItems = useMemo<MenuAction[]>(
    () =>
      props.pinningSupported
        ? [
            thread.pinnedAt != null
              ? {
                  id: "unpin",
                  title: gt({ context: "verb, thread action" })\`Unpin\`,
                  image: "pin.slash",
                }
              : { id: "pin", title: gt({ context: "verb, thread action" })\`Pin\`, image: "pin" },
          ]
        : [],
    [gt, props.pinningSupported, thread.pinnedAt],
  );
  const autoSettleMenuItems = useMemo<MenuAction[]>(
    () =>
      props.autoSettleOptOutSupported
        ? [
            {
              id: "auto-settle",
              title: gt\`Auto-settle behavior\`,
              image: "timer",
              subactions: [
                {
                  id: "auto-settle:enabled",
                  title: gt\`Follow settings\`,
                  state: thread.autoSettleDisabledAt == null ? "on" : "off",
                },
                {
                  id: "auto-settle:disabled",
                  title: gt({ context: "never auto-settle this thread" })\`Never\`,
                  state: thread.autoSettleDisabledAt == null ? "off" : "on",
                },
              ],
            } satisfies MenuAction,
          ]
        : [],
    [gt, props.autoSettleOptOutSupported, thread.autoSettleDisabledAt],
  );
  const canTurnIntoProject = canTurnThreadIntoProject(thread);
  const groupMenuItems = useMemo<MenuAction[]>(() => {
    if (props.canGroupThreads !== true) return [];
    const joinable = (props.threadGroups ?? []).filter((group) => group.id !== thread.group?.id);
    const grouped = thread.group != null;
    // iOS menus hold three levels, so a grouped thread's moves and removal share one submenu.
    if (grouped && Platform.OS === "ios") {
      return [
        {
          id: "group-menu",
          title: gt({ context: "submenu, a thread's group actions" })\`Group\`,
          image: "list.bullet.indent",
          subactions: [
            ...joinable.map((group) => ({ id: \`group:join:\${group.id}\`, title: group.name })),
            { id: "group:new", title: gt\`New group…\`, image: "plus" },
            { id: "group:remove", title: gt\`Remove from group\`, image: "minus" },
          ],
        },
      ];
    }
    const title = grouped
      ? gt({ context: "submenu, moves a thread into another thread group" })\`Move to group\`
      : gt({ context: "submenu, adds a thread to a thread group" })\`Add to group\`;
    return [
      joinable.length === 0
        ? { id: "group:new", title: \`\${title}…\`, image: "list.bullet.indent" }
        : {
            id: "group-menu",
            title,
            image: "list.bullet.indent",
            subactions: [
              ...joinable.map((group) => ({ id: \`group:join:\${group.id}\`, title: group.name })),
              { id: "group:new", title: gt\`New group…\`, image: "plus" },
            ],
          },
      ...(grouped ? [{ id: "group:remove", title: gt\`Remove from group\`, image: "minus" }] : []),
    ];
  }, [gt, props.canGroupThreads, props.threadGroups, thread.group]);
  const secondaryMetaItems = useMemo<MenuAction[]>(
    () => [
      ...(thread.latestRun?.completedAt != null && threadCanArchive(thread.runtime)
        ? [{ id: "mark-unread", title: gt\`Mark unread\`, image: "envelope.badge" }]
        : []),
      ...buildThreadTitleRegenerationMenuItems(
        {
          supported: props.titleRegenerationSupported,
          isRegenerating: isRegeneratingTitle,
        },
        m,
      ),
    ],
    [
      gt,
      m,
      props.titleRegenerationSupported,
      thread.latestRun,
      thread.runtime,
      isRegeneratingTitle,
    ],
  );
  const menuActions = useMemo<MenuAction[]>(() => {
    const localized = (action: UnresolvedMenuAction): MenuAction => ({
      ...action,
      title: m(action.title),
    });
    const quickTail: MenuAction[] = [
      ...(onStartMultiSelect
        ? [
            {
              id: "select",
              title: gt({ context: "verb, enters multi-select mode for threads" })\`Select\`,
              image: "checkmark.circle",
            },
          ]
        : []),
      {
        id: "rename",
        title: gt({ context: "verb, thread action" })\`Rename\`,
        image: "square.and.pencil",
      },
    ];
    // iOS MenuView encodes only three menu levels, so More > Organize > group
    // submenu would lose its children there.
    const groupsUnderMore = Platform.OS === "ios";
    const organizeBase: MenuAction[] = [
      ...(groupsUnderMore ? [] : groupMenuItems),
      ...(canMoveWorkspace
        ? [
            {
              id: "move-workspace",
              title: gt\`Move to project…\`,
              image: "folder",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(canTurnIntoProject
        ? [
            {
              id: "turn-into-project",
              title: gt\`Turn into project\`,
              image: "folder.badge.plus",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(thread.branch
        ? [
            {
              id: "new-thread-on-branch",
              title: getThreadListNewBranchMenuTitle(thread.branch, m),
              image: "square.and.pencil",
            },
          ]
        : []),
    ];
    const handOffActions: MenuAction[] = [
      ...(canContinueElsewhere
        ? [
            {
              id: "continue-elsewhere",
              title: gt\`Continue on another machine\`,
              image: "arrow.up.right",
              // The server refuses a move while a turn runs.
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(canShareWithGuest
        ? [{ id: "share-guest", title: gt\`Share with guest\`, image: "person.badge.plus" }]
        : []),
    ];
    const copyActions: MenuAction[] = [
      { id: "copy-thread", title: gt\`Copy thread\`, image: "text.bubble" },
      { id: "copy-thread-id", title: gt\`Copy thread ID\`, image: "doc.on.doc" },
    ];
    const archiveAction = localized(LEGACY_MENU_ACTIONS[0]!);
    const shared = {
      secondary: groupsUnderMore ? [...secondaryMetaItems, ...groupMenuItems] : secondaryMetaItems,
      handOff: handOffActions,
    };
    const trailingWithArchive = [...copyActions, ...autoSettleMenuItems, archiveAction];
    if (snoozedRow) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [localized(SNOOZED_MENU_ACTIONS[0]!), ...quickTail],
          organize: organizeBase,
          trailing: trailingWithArchive,
          destructive: [localized(SNOOZED_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    if (!props.settlementSupported) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [archiveAction, ...pinMenuItems, ...quickTail],
          organize: [...organizeBase, ...reorderMenuItems],
          trailing: copyActions,
          destructive: [localized(LEGACY_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    if (canUnsettle) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [localized(SLIM_MENU_ACTIONS[0]!), ...pinMenuItems, ...quickTail],
          organize: [
            ...organizeBase,
            ...reorderMenuItems.filter(
              (action) => action.id !== "move-up" && action.id !== "move-down",
            ),
          ],
          trailing: trailingWithArchive,
          destructive: [localized(SLIM_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    return layoutThreadListRowMenuActions(
      {
        ...shared,
        direct: [
          localized(CARD_MENU_ACTIONS[0]!),
          ...(swipeActions.secondary === "snooze"
            ? [
                {
                  id: "snooze",
                  title: gt({ context: "verb, thread action" })\`Snooze\`,
                  image: "clock",
                  subactions: snoozePresetActions,
                },
              ]
            : []),
          ...pinMenuItems,
          ...quickTail,
        ],
        organize: [...organizeBase, ...reorderMenuItems],
        trailing: trailingWithArchive,
        destructive: [localized(CARD_MENU_ACTIONS[1]!)],
      },
      m,
    );
  }, [
    autoSettleMenuItems,
    canShareWithGuest,
    canContinueElsewhere,
    canMoveWorkspace,
    canTurnIntoProject,
    groupMenuItems,
    onStartMultiSelect,
    thread.runtime,
    canUnsettle,
    pinMenuItems,
    props.settlementSupported,
    reorderMenuItems,
    secondaryMetaItems,
    snoozePresetActions,
    snoozedRow,
    gt,
    m,
    swipeActions.secondary,
    thread.branch,
  ]);
  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (nativeEvent.event === "select") {
        onStartMultiSelect?.(thread);
        return;
      }
      if (nativeEvent.event === "new-thread-on-branch") onNewThreadOnBranch(thread);
      if (nativeEvent.event === "group:new") addThreadToNewGroup(thread);
      if (nativeEvent.event === "group:remove") removeThreadFromGroup(thread);
      if (nativeEvent.event.startsWith("group:join:")) {
        const id = nativeEvent.event.slice("group:join:".length);
        const group = props.threadGroups?.find((candidate) => candidate.id === id);
        if (group) joinThreadGroup(thread, group);
      }
      if (nativeEvent.event === "settle") handleSettle();
      if (nativeEvent.event === "unsettle") handleUnsettle();
      if (nativeEvent.event === "unsnooze") handleUnsnooze();
      if (nativeEvent.event === "pin") handlePin();
      if (nativeEvent.event === "unpin") handleUnpin();
      if (nativeEvent.event === "auto-settle:enabled") handleSetAutoSettle(true);
      if (nativeEvent.event === "auto-settle:disabled") handleSetAutoSettle(false);
      if (nativeEvent.event === "arrange") appAtomRegistry.set(threadArrangementOpenAtom, true);
      if (nativeEvent.event === "move-up") handleMoveUp();
      if (nativeEvent.event === "move-down") handleMoveDown();
      if (nativeEvent.event === "archive") handleArchive();
      if (nativeEvent.event === "rename") handleRename();
      if (nativeEvent.event === "regenerate-title") handleRegenerateTitle();
      if (nativeEvent.event === "turn-into-project") void turnThreadIntoProject(thread);
      if (nativeEvent.event === "mark-unread") {
        void markThreadUnread({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
      }
      if (nativeEvent.event === "copy-thread") {
        const target = threadChipCopyTarget(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.title,
          undefined,
          m,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (!didCopy) Dialog.alert(target.failureTitle, gt\`Try copying this thread again.\`);
        });
      }
      if (nativeEvent.event === "copy-thread-id") {
        copyTextWithHaptic(thread.id, { target: "thread-id" });
      }
      if (nativeEvent.event === "share-guest") {
        navigation.navigate("ThreadGuestShare", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      }
      if (nativeEvent.event === "move-workspace") {
        navigation.navigate("ThreadWorkspace", {
          environmentId: thread.environmentId,
          threadId: thread.id,
          mode: "project",
        });
      }
      if (nativeEvent.event === "continue-elsewhere") {
        navigation.navigate("ThreadHandoff", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      }
      if (nativeEvent.event === "delete") handleDelete();
      if (nativeEvent.event === "snooze:custom") {
        setCustomSnoozeOpen(true);
        return;
      }
      const snoozeSelection = resolveThreadListSnoozeMenuSelection({
        event: nativeEvent.event,
        displayedPresets: snoozePresets,
        now: new Date(),
        presets: props.snoozePresets,
      });
      if (snoozeSelection._tag === "selected") {
        handleSnooze(snoozeSelection.preset.snoozedUntil);
      } else if (snoozeSelection._tag === "expired") {
        Dialog.alert(
          gt\`Could not snooze thread\`,
          gt\`That snooze time has passed. Choose another time.\`,
        );
      }
    },
    [
      gt,
      m,
      onNewThreadOnBranch,
      onStartMultiSelect,
      thread,
      navigation,
      handleArchive,
      handleDelete,
      handleRegenerateTitle,
      handleRename,
      handleMoveDown,
      handleMoveUp,
      handlePin,
      handleSettle,
      handleSnooze,
      handleSetAutoSettle,
      handleUnpin,
      handleUnsettle,
      handleUnsnooze,
      markThreadUnread,
      setCustomSnoozeOpen,
      snoozePresets,
      props.snoozePresets,
      props.threadGroups,
    ],
  );
  const defaultAction = useMemo(() => {
    if (swipeActions.primary === "archive") {
      return {
        accessibilityLabel: gt\`Archive \${{ title: thread.title }}\`,
        icon: "archivebox" as const,
        label: gt({ context: "verb, thread action" })\`Archive\`,
        swipeHint: gt\`Opens the thread. Swipe left to archive.\`,
        swipeSnoozeHint: gt\`Opens the thread. Swipe left for archive and snooze actions.\`,
        onPress: handleArchive,
      };
    }
    if (swipeActions.primary === "unsnooze") {
      return {
        accessibilityLabel: gt\`Wake \${{ title: thread.title }} now\`,
        icon: "clock" as const,
        label: gt({ context: "verb, thread action" })\`Wake\`,
        swipeHint: gt\`Opens the thread. Swipe left to wake.\`,
        swipeSnoozeHint: gt\`Opens the thread. Swipe left for wake and snooze actions.\`,
        onPress: handleUnsnooze,
      };
    }
    return swipeActions.primary === "unsettle"
      ? {
          accessibilityLabel: gt\`Un-settle \${{ title: thread.title }}\`,
          icon: "arrow.uturn.backward" as const,
          label: gt({ context: "verb, thread action" })\`Un-settle\`,
          swipeHint: gt\`Opens the thread. Swipe left to un-settle.\`,
          swipeSnoozeHint: gt\`Opens the thread. Swipe left for un-settle and snooze actions.\`,
          onPress: handleUnsettle,
        }
      : {
          accessibilityLabel: gt\`Settle \${{ title: thread.title }}\`,
          icon: "checkmark" as const,
          label: gt({ context: "verb, thread action" })\`Settle\`,
          swipeHint: gt\`Opens the thread. Swipe left to settle.\`,
          swipeSnoozeHint: gt\`Opens the thread. Swipe left for settle and snooze actions.\`,
          onPress: handleSettle,
        };
  }, [
    gt,
    handleArchive,
    handleSettle,
    handleUnsettle,
    handleUnsnooze,
    swipeActions.primary,
    thread.title,
  ]);
  const buttons = resolveThreadSwipeButtons(
    swipeActions,
    props.threadSwipes,
    thread,
    canOperateThread,
    props.pinningSupported,
  );
  function swipeButton(id: typeof buttons.primary) {
    if (id === null) return null;
    if (id === swipeActions.primary) return defaultAction;
    if (id === "snooze") {
      const title = gt\`Snooze until\`;
      return {
        accessibilityLabel: gt\`Choose when to snooze \${{ title: thread.title }}\`,
        icon: "clock" as const,
        label: gt({ context: "verb, thread action" })\`Snooze\`,
        menu: { actions: snoozePresetActions, onPressAction: handleMenuAction, title },
        onPress: () =>
          Dialog.choose(
            title,
            snoozePresetActions.map((item) => ({
              text: [item.title, item.subtitle].filter(Boolean).join(" · "),
              onPress: () => handleMenuAction({ nativeEvent: { event: item.id } }),
            })),
          ),
      };
    }
    const [label, icon] =
      id === "pin"
        ? ([gt({ context: "verb, thread action" })\`Pin\`, "pin"] as const)
        : id === "unpin"
          ? ([gt({ context: "verb, thread action" })\`Unpin\`, "pin.slash"] as const)
          : id === "copy-thread"
            ? ([gt\`Copy\`, "text.bubble"] as const)
            : ([
                gt({ context: "short swipe button to mark a thread unread" })\`Unread\`,
                "envelope.badge",
              ] as const);
    const name =
      id === "copy-thread" ? gt\`Copy thread\` : id === "mark-unread" ? gt\`Mark unread\` : label;
    return {
      label,
      icon,
      accessibilityLabel: \`\${name}, \${thread.title}\`,
      onPress: () => handleMenuAction({ nativeEvent: { event: id } }),
    };
  }
  const primaryAction = swipeButton(buttons.primary ?? buttons.secondary);
  const secondaryAction = buttons.primary === null ? null : swipeButton(buttons.secondary);
  const canUseMenu =
    canOperateThread || (triageOnly && TRIAGE_MENU_ACTION_IDS.has(swipeActions.primary));
  const swipeAccessibilityHint =
    !canUseMenu || !primaryAction
      ? gt\`Opens the thread\`
      : primaryAction === defaultAction &&
          (secondaryAction === null || buttons.secondary === "snooze")
        ? secondaryAction === null
          ? defaultAction.swipeHint
          : defaultAction.swipeSnoozeHint
        : gt\`Opens the thread. Swipe left for \${{ actions: [primaryAction.label, secondaryAction?.label].filter(Boolean).join(", ") }}.\`;
`,
      `  const copy = useWatchLaterCopy();
  // The menu and swipe strip dispatch the same two triage actions. Offline triage
  // may queue settlement; metadata, pinning and archive require operate scope.
  const saved = thread.watchLater === true;
  const savedChild = saved && inFolder;
  const drawerGap = savedChild && props.groupEnd ? "mb-2" : undefined;
  const settled = variant === "slim" && !snoozedRow;
  const watchLabel = saved ? copy("Remove from Watch Later") : copy("Watch Later");
  const settleLabel = settled ? copy("Unsettle") : copy("Settle");
  const settleIcon = settled ? "arrow.uturn.backward" as const : "checkmark" as const;
  const canUseMenu = canOperateThread || (triageOnly && props.settlementSupported);
  const canSave = canOperateThread && onWatchLater !== undefined;
  const handleWatchLater = () => { if (canSave) void onWatchLater([thread], !saved); };
  const handleSettle = () => {
    if (!props.settlementSupported) return;
    if (settled) onUnsettleThread(thread);
    else void onSettleThread(thread);
  };
  const handleArchive = () => {
    if (canOperateThread && threadCanArchive(thread.runtime)) onArchiveThread(thread);
  };
  const menuActions: MenuAction[] = [
    { id: "settle", title: settleLabel, image: settleIcon, attributes: { disabled: !props.settlementSupported } },
    { id: "watch-later", title: watchLabel, image: saved ? "bookmark.fill" : "bookmark", attributes: { disabled: !canSave } },
    { id: "pin", title: thread.pinnedAt != null ? copy("Unpin") : copy("Pin"),
      image: thread.pinnedAt != null ? "pin.slash" : "pin", attributes: { disabled: !props.pinningSupported } },
    { id: "select", title: copy("Select"), image: "checkmark.circle" },
    { id: "rename", title: copy("Rename"), image: "square.and.pencil" },
    { id: "archive", title: copy("Archive"), image: "archivebox", attributes: { disabled: !threadCanArchive(thread.runtime) } },
  ];
  const handleMenuAction = ({ nativeEvent: { event } }: { nativeEvent: { event: string } }) => {
    if (event === "select") onStartMultiSelect?.(thread);
    if (event === "settle") handleSettle();
    if (!canOperateThread) return;
    if (event === "watch-later") handleWatchLater();
    if (event === "pin" && props.pinningSupported) (thread.pinnedAt != null ? onUnpinThread : onPinThread)(thread);
    if (event === "rename") onRenameThread(thread);
    if (event === "archive") handleArchive();
  };
  const laterAction = {
    label: saved ? copy("Unsave") : copy("Later"),
    accessibilityLabel: watchLabel + ", " + thread.title,
    icon: saved ? "bookmark.fill" as const : "bookmark" as const,
    onPress: handleWatchLater,
  };
  const settleAction = props.settlementSupported ? {
    label: settleLabel, accessibilityLabel: settleLabel + ", " + thread.title, icon: settleIcon, onPress: handleSettle,
  } : null;
  const primaryAction = settleAction ?? (canSave ? laterAction : null);
  const secondaryAction = settleAction && canSave ? laterAction : null;
  const swipeAccessibilityHint = canUseMenu && primaryAction
    ? gt\`Opens the thread. Swipe left for \${{ actions: [primaryAction.label, secondaryAction?.label].filter(Boolean).join(", ") }}.\`
    : gt\`Opens the thread\`;
`, 'replace'],
    ['const TRIAGE_MENU_ACTION_IDS = new Set(["select", "settle", "snooze", "unsettle", "unsnooze"]);\n',
      'const TRIAGE_MENU_ACTION_IDS = new Set(["select", "settle"]);\n', 'replace'],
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
    ['    return <View style={swipeContainerStyle}>{rowContent(() => {})}</View>;\n',
      '    return <View className={drawerGap} style={swipeContainerStyle}>{rowContent(() => {})}</View>;\n', 'replace'],
    [`    <View collapsable={false}>
      {customSnoozeOpen && (
        <CustomSnoozeSheet onClose={() => setCustomSnoozeOpen(false)} onSnooze={handleSnooze} />
      )}
      {!primaryAction ? (
`,
      `    <View collapsable={false} className={drawerGap}>
      {!primaryAction ? (
`, 'replace'],
    ['          fullSwipeAction={buttons.primary === null ? "none" : "primary"}\n',
      '          fullSwipeAction="primary"\n', 'replace'],
    ['          onDelete={handleDelete}\n',
      '          onDelete={handleArchive}\n', 'replace'],
    ['          resetKey={`${thread.environmentId}:${thread.id}:${variant}:${snoozedRow}:${thread.settledAt}:${thread.unsettledAt}:${thread.snoozedUntil}:${thread.pinnedAt}:${buttons.primary}:${buttons.secondary}`}\n',
      '          resetKey={`${thread.environmentId}:${thread.id}:${variant}:${saved}:${thread.pinnedAt}:${canSave}:${props.settlementSupported}`}\n', 'replace'],
    [`type UnresolvedMenuAction = Omit<MenuAction, "title"> & { readonly title: string | Msg };

const CARD_MENU_ACTIONS: UnresolvedMenuAction[] = [
  { id: "settle", title: msg({ context: "verb, thread action" })\`Settle\`, image: "checkmark" },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })\`Delete\`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const SLIM_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "unsettle",
    title: msg({ context: "verb, thread action" })\`Un-settle\`,
    image: "arrow.uturn.backward",
  },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })\`Delete\`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const SNOOZED_MENU_ACTIONS: UnresolvedMenuAction[] = [
  { id: "unsnooze", title: msg("Wake thread"), image: "clock" },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })\`Delete\`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const LEGACY_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "archive",
    title: msg({ context: "verb, thread action" })\`Archive\`,
    image: "archivebox",
  },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })\`Delete\`,
    image: "trash",
    attributes: { destructive: true },
  },
];

function ThreadListSection(props: {
  readonly label: string;
`,
      `type UnresolvedMenuAction = Omit<MenuAction, "title"> & { readonly title: string | Msg };

function ThreadListSection(props: {
  readonly label: string;
`, 'replace'],
    [`import type { ThreadGroupRow } from "@t3tools/client-runtime/state/thread-groups";
import { useAtomValue } from "@effect/atom-react";
import * as Dialog from "../../components/ui/Dialog";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import {
  THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_GROUP_INSETS,
  THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_ROW_DIVIDERS,
  THREAD_LIST_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
  selectedThreadRowColors,
  getThreadListNewBranchMenuTitle,
  getThreadListRowAppearance,
} from "./thread-list-row-appearance";
import { RowPressable } from "../../components/ui/RowPressable";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import { staleThreadRowEnvironmentIdsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
`,
      `import { useWatchLaterCopy } from "../rubato-shell/watchLaterCopy";
import type { ThreadGroupRow } from "@t3tools/client-runtime/state/thread-groups";
import { useAtomValue } from "@effect/atom-react";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import {
  THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_GROUP_INSETS,
  THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_ROW_DIVIDERS,
  THREAD_LIST_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
  selectedThreadRowColors,
  getThreadListRowAppearance,
} from "./thread-list-row-appearance";
import { RowPressable } from "../../components/ui/RowPressable";
import { staleThreadRowEnvironmentIdsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
`, 'replace'],
    [`import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { canSnooze, type SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { shouldRecedeThreadListRow } from "@t3tools/client-runtime/state/thread-status";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import type { MenuAction } from "@react-native-menu/menu";
import { StackActions, useNavigation } from "@react-navigation/native";
`,
      `import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { shouldRecedeThreadListRow } from "@t3tools/client-runtime/state/thread-status";
import type { MenuAction } from "@react-native-menu/menu";
import { StackActions, useNavigation } from "@react-navigation/native";
`, 'replace'],
    [`} from "../../components/ProviderIcon";
import { useNowAfter } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { flattenThemeColor, themeColorWithAlpha } from "../../lib/mobileTheme";
import { useControlTheme } from "../../components/ui/useControlTheme";
`,
      `} from "../../components/ProviderIcon";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { flattenThemeColor, themeColorWithAlpha } from "../../lib/mobileTheme";
import { useControlTheme } from "../../components/ui/useControlTheme";
`, 'replace'],
    [`import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { buildThreadTitleRegenerationMenuItems } from "./thread-title-regeneration-menu";
import { useCanMoveThreadWorkspace } from "./useThreadWorkspace";
import { canTurnThreadIntoProject, turnThreadIntoProject } from "./turnThreadIntoProject";
import {
  addThreadToNewGroup,
  joinThreadGroup,
  removeThreadFromGroup,
  renameThreadGroup,
  ungroupThreadGroup,
} from "./threadGroupActions";
import {
  resolveThreadListSwipeActions,
  resolveThreadSwipeButtons,
  type ThreadSwipePreferences,
} from "@t3tools/client-runtime/state/thread-list";
import { threadCanArchive } from "../home/threadArchive";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import {
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadListShowMoreAccessibilityLabel,
  resolveThreadListSnoozeGateExpiryMs,
  resolveThreadListSnoozeMenuSelection,
  resolveThreadListSnoozePresets,
  threadHasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  resolveThreadListProviderStack,
  layoutThreadListRowMenuActions,
  threadListRowAccessibilityLabel,
  type ThreadListStatus,
} from "./threadList";
`,
      `import { ThreadSwipeable } from "../home/thread-swipe-actions";
import {
  renameThreadGroup,
  ungroupThreadGroup,
} from "./threadGroupActions";
import {
  type ThreadSwipePreferences,
} from "@t3tools/client-runtime/state/thread-list";
import { threadCanArchive } from "../home/threadArchive";
import {
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadListShowMoreAccessibilityLabel,
  threadHasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  threadListRowAccessibilityLabel,
  type ThreadListStatus,
} from "./threadList";
`, 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadListSelectionBar.tsx': [
    ['export interface BulkThreadListHandlers {\n',
      `export interface BulkThreadListHandlers {
  readonly setWatchLater: (threads: readonly EnvironmentThreadShell[], watchLater: boolean) => Promise<void>;
`, 'replace'],
    [`import {
  areAllVisibleThreadsSelected,
  beginThreadSelectionDelete,
  enterThreadSelection,
  exitThreadSelection,
  finishThreadSelectionDelete,
  pruneThreadSelection,
  resolveBulkThreadActions,
  threadSelectionKey,
  toggleSelectAllThreads,
  toggleThreadSelection,
  type BulkThreadActionsPlan,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import * as Haptics from "expo-haptics";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { GlassSurface } from "../../components/ui/GlassSurface";
`,
      `import { useWatchLaterCopy } from "../rubato-shell/watchLaterCopy";
import {
  areAllVisibleThreadsSelected,
  enterThreadSelection,
  exitThreadSelection,
  pruneThreadSelection,
  resolveBulkThreadActions,
  threadSelectionKey,
  toggleSelectAllThreads,
  toggleThreadSelection,
  type BulkThreadActionsPlan,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import * as Haptics from "expo-haptics";
import { part, plural, useGT } from "gt-react-native";
import { useEffect, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
`, 'replace'],
    [`} from "../keyboard/hardwareKeyboardCommands";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { resolveThreadListSnoozeMenuSelection, resolveThreadListSnoozePresets } from "./threadList";

`,
      '} from "../keyboard/hardwareKeyboardCommands";\n\n', 'replace'],
    [`} {
  const m = useMessages();

  const { active, selection, onSelectionChange } = input;
`,
      `} {
  const { active, selection, onSelectionChange } = input;
`, 'replace'],
    [`  });
  const finishDelete = useStableCallback((deletedKeys: ReadonlySet<string>) => {
    input.onSelectionChange((current) =>
      finishThreadSelectionDelete(current, deletedKeys, visibleKeySet),
    );
  });

  useSuppressAndroidHomeFab(selectionMode);
`,
      `  });
  useSuppressAndroidHomeFab(selectionMode);
`, 'replace'],
    [`  const snoozeEnvironmentId = plan.snooze[0]?.environmentId;
  const snoozePresetSettings =
    snoozeEnvironmentId === undefined
      ? undefined
      : input.listEnvironments.snoozePresetsByEnvironmentId.get(snoozeEnvironmentId);
  const snoozePresets =
    snoozeEnvironmentId === undefined
      ? EMPTY_PRESETS
      : (input.resolvedSnoozePresets.get(snoozeEnvironmentId) ??
        resolveThreadListSnoozePresets(
          { secondary: "snooze", now: input.now, presets: snoozePresetSettings },
          m,
        ));

`,
      `  const eligible = selectedThreads.filter((thread) =>
    (input.rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS).canOperateThread,
  );
  const add = eligible.filter((thread) => !thread.watchLater);
  const remove = eligible.filter((thread) => thread.watchLater);
  const handleWatchLater = (save: boolean) => {
    if (deleting) return;
    cancelSelection();
    void input.actions.setWatchLater(save ? add : remove, save);
  };
`, 'replace'],
    [`  };
  const handleDelete = () => {
    if (deleting || plan.delete.length === 0) return;
    input.onSelectionChange((current) => beginThreadSelectionDelete(current));
    input.actions.confirmDeleteThreads(plan.delete, undefined, finishDelete);
  };

  const selectionBar = selectionMode ? (
`,
      `  };
  const selectionBar = selectionMode ? (
`, 'replace'],
    [`      snoozePresets={snoozePresets}
      snoozePresetSettings={snoozePresetSettings}
      onCancel={cancelSelection}
      onToggleSelectAll={toggleSelectAll}
      onSettle={handleSettle}
      onUnsettle={handleUnsettle}
      onSnooze={handleSnooze}
      onUnsnooze={handleUnsnooze}
      onPin={handlePin}
      onUnpin={handleUnpin}
      onRegenerateTitles={handleRegenerateTitles}
      onMarkUnread={handleMarkUnread}
      onArchive={handleArchive}
      onDelete={handleDelete}
`,
      `      watchLaterCount={add.length}
      removeCount={remove.length}
      onWatchLater={handleWatchLater}
      onCancel={cancelSelection}
      onToggleSelectAll={toggleSelectAll}
      onSettle={handleSettle}
      onUnsettle={handleUnsettle}
      onPin={handlePin}
      onUnpin={handleUnpin}
      onArchive={handleArchive}
`, 'replace'],
    [`const EMPTY_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];
const EMPTY_PRESETS: ReadonlyArray<SnoozePreset> = [];
const SELECTION_DISMISS_COMMANDS: ReadonlyArray<HardwareKeyboardCommand> = [
`,
      `const EMPTY_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];
const SELECTION_DISMISS_COMMANDS: ReadonlyArray<HardwareKeyboardCommand> = [
`, 'replace'],
    [`  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  readonly snoozePresetSettings: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly onCancel: () => void;
  readonly onToggleSelectAll: () => void;
  readonly onSettle: () => void;
  readonly onUnsettle: () => void;
  readonly onSnooze: (snoozedUntil: string) => void;
  readonly onUnsnooze: () => void;
  readonly onPin: () => void;
  readonly onUnpin: () => void;
  readonly onRegenerateTitles: () => void;
  readonly onMarkUnread: () => void;
  readonly onArchive: () => void;
  readonly onDelete: () => void;
`,
      `  readonly watchLaterCount: number;
  readonly removeCount: number;
  readonly onWatchLater: (save: boolean) => void;
  readonly onCancel: () => void;
  readonly onToggleSelectAll: () => void;
  readonly onSettle: () => void;
  readonly onUnsettle: () => void;
  readonly onPin: () => void;
  readonly onUnpin: () => void;
  readonly onArchive: () => void;
`, 'replace'],
    [`  const { colorScheme } = useControlTheme();
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  const { plan, selectedCount, busy } = props;
`,
      `  const { colorScheme } = useControlTheme();
  const { plan, selectedCount, busy } = props;
`, 'replace'],
    [`  const snoozePresetActions: MenuAction[] = [
    ...props.snoozePresets.map((preset) => ({
      id: \`snooze:\${preset.id}\`,
      title: preset.label,
      subtitle: preset.whenLabel,
    })),
    { id: "snooze:custom", title: gt({ context: "custom snooze time" })\`Custom…\` },
  ];

  const handleSnoozeEvent = (event: string) => {
    if (event === "snooze:custom") {
      setCustomSnoozeOpen(true);
      return;
    }
    const selection = resolveThreadListSnoozeMenuSelection({
      event,
      displayedPresets: props.snoozePresets,
      now: new Date(),
      presets: props.snoozePresetSettings,
    });
    if (selection._tag === "selected") {
      props.onSnooze(selection.preset.snoozedUntil);
    } else if (selection._tag === "expired") {
      Dialog.alert(
        gt\`Could not snooze thread\`,
        gt\`That snooze time has passed. Choose another time.\`,
      );
    }
  };

  const settleLabel = isSubset(plan.settle.length)
    ? gt\`Settle (\${{ count: plan.settle.length }})\`
    : gt({ context: "verb, thread action" })\`Settle\`;
  const unsettleLabel = isSubset(plan.unsettle.length)
    ? gt\`Un-settle (\${{ count: plan.unsettle.length }})\`
    : gt({ context: "verb, thread action" })\`Un-settle\`;
  const archiveLabel = isSubset(plan.archive.length)
    ? gt\`Archive (\${{ count: plan.archive.length }})\`
    : gt({ context: "verb, thread action" })\`Archive\`;
  const snoozeLabel = isSubset(plan.snooze.length)
    ? gt\`Snooze (\${{ count: plan.snooze.length }})\`
    : gt({ context: "verb, thread action" })\`Snooze\`;
  const wakeLabel = isSubset(plan.unsnooze.length)
    ? gt\`Wake (\${{ count: plan.unsnooze.length }})\`
    : gt({ context: "verb, thread action" })\`Wake\`;
  const pinLabel = isSubset(plan.pin.length)
    ? gt\`Pin (\${{ count: plan.pin.length }})\`
    : gt({ context: "verb, thread action" })\`Pin\`;
  const unpinLabel = isSubset(plan.unpin.length)
    ? gt\`Unpin (\${{ count: plan.unpin.length }})\`
    : gt({ context: "verb, thread action" })\`Unpin\`;
  const regenerateTitlesLabel = isSubset(plan.regenerateTitle.length)
    ? gt\`Regenerate titles (\${{ count: plan.regenerateTitle.length }})\`
    : gt\`Regenerate titles\`;
  const markUnreadLabel = isSubset(plan.markUnread.length)
    ? gt\`Mark unread (\${{ count: plan.markUnread.length }})\`
    : gt\`Mark unread\`;
  const deleteLabel = isSubset(plan.delete.length)
    ? gt\`Delete (\${{ count: plan.delete.length }})\`
    : gt({ context: "verb, thread action" })\`Delete\`;
`,
      `  const copy = useWatchLaterCopy();
  const label = (title: string, count: number) => isSubset(count) ? title + " (" + count + ")" : title;
  const settleLabel = label(copy("Settle"), plan.settle.length);
  const unsettleLabel = label(copy("Unsettle"), plan.unsettle.length);
  const archiveLabel = label(copy("Archive"), plan.archive.length);
  const pinLabel = label(copy("Pin"), plan.pin.length);
  const unpinLabel = label(copy("Unpin"), plan.unpin.length);
`, 'replace'],
    [`  const secondaryIsWake = plan.secondaryAction === "unsnooze";
  const snoozeEnabled = !busy && plan.snooze.length > 0;
  const secondaryLabel = secondaryIsWake ? wakeLabel : snoozeLabel;

  const moreMenuActions: MenuAction[] = [
    ...(plan.primaryAction !== "unsettle" && plan.unsettle.length > 0
      ? [{ id: "unsettle", title: unsettleLabel, image: "arrow.uturn.backward" }]
      : []),
    ...(!secondaryIsWake && plan.unsnooze.length > 0
      ? [{ id: "unsnooze", title: wakeLabel, image: "clock" }]
      : []),
    ...(secondaryIsWake && plan.snooze.length > 0
      ? [
          {
            id: "snooze",
            title: snoozeLabel,
            image: "clock",
            subactions: snoozePresetActions,
          },
        ]
      : []),
    ...(plan.pin.length > 0 ? [{ id: "pin", title: pinLabel, image: "pin" }] : []),
    ...(plan.unpin.length > 0 ? [{ id: "unpin", title: unpinLabel, image: "pin.slash" }] : []),
    ...(plan.regenerateTitle.length > 0
      ? [{ id: "regenerate-title", title: regenerateTitlesLabel, image: "arrow.clockwise" }]
      : []),
    ...(plan.markUnread.length > 0
      ? [{ id: "mark-unread", title: markUnreadLabel, image: "envelope.badge" }]
      : []),
    ...(plan.primaryAction !== "archive" && plan.archive.length > 0
      ? [{ id: "archive", title: archiveLabel, image: "archivebox" }]
      : []),
    ...(plan.delete.length > 0
      ? [
          {
            id: "delete",
            title: deleteLabel,
            image: "trash",
            attributes: { destructive: true },
          },
        ]
      : []),
  ];

  const handleMoreAction = ({
    nativeEvent,
  }: {
    readonly nativeEvent: { readonly event: string };
  }) => {
    const event = nativeEvent.event;
    if (event === "unsettle") props.onUnsettle();
    else if (event === "unsnooze") props.onUnsnooze();
    else if (event === "pin") props.onPin();
    else if (event === "unpin") props.onUnpin();
    else if (event === "regenerate-title") props.onRegenerateTitles();
    else if (event === "mark-unread") props.onMarkUnread();
    else if (event === "archive") props.onArchive();
    else if (event === "delete") props.onDelete();
    else if (event.startsWith("snooze:")) handleSnoozeEvent(event);
  };
`,
      `  const save = props.watchLaterCount > 0 || props.removeCount === 0;
  const canToggle = !busy && props.watchLaterCount + props.removeCount > 0;
  const secondaryLabel = save ? label(copy("Watch Later"), props.watchLaterCount) : copy("Unsave");
  const moreMenuActions: MenuAction[] = [
    ...(plan.primaryAction !== "unsettle" && plan.unsettle.length > 0
      ? [{ id: "unsettle", title: unsettleLabel, image: "arrow.uturn.backward" }]
      : []),
    ...(save && props.removeCount > 0
      ? [{ id: "remove", title: label(copy("Remove from Watch Later"), props.removeCount), image: "bookmark.fill" }]
      : []),
    ...(plan.pin.length > 0 ? [{ id: "pin", title: pinLabel, image: "pin" }] : []),
    ...(plan.unpin.length > 0 ? [{ id: "unpin", title: unpinLabel, image: "pin.slash" }] : []),
    ...(plan.primaryAction !== "archive" && plan.archive.length > 0
      ? [{ id: "archive", title: archiveLabel, image: "archivebox" }]
      : []),
  ];
  const handleMoreAction = ({ nativeEvent: { event } }: { nativeEvent: { event: string } }) => {
    if (event === "unsettle") props.onUnsettle();
    else if (event === "remove") props.onWatchLater(false);
    else if (event === "pin") props.onPin();
    else if (event === "unpin") props.onUnpin();
    else if (event === "archive") props.onArchive();
  };
`, 'replace'],
    ['        name="clock"\n',
      '        name={save ? "bookmark" : "bookmark.fill"}\n', 'replace'],
    [`          {secondaryIsWake ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={secondaryLabel}
              accessibilityState={{ disabled: busy || plan.unsnooze.length === 0 }}
              disabled={busy || plan.unsnooze.length === 0}
              onPress={props.onUnsnooze}
              className="flex-1 active:opacity-75"
            >
              {secondaryButtonFace(!busy && plan.unsnooze.length > 0)}
            </Pressable>
          ) : snoozeEnabled ? (
            <Menu
              accessibilityLabel={secondaryLabel}
              title={gt\`Snooze until\`}
              actions={snoozePresetActions}
              onPressAction={({ nativeEvent }) => handleSnoozeEvent(nativeEvent.event)}
              style={{ flex: 1 }}
            >
              {secondaryButtonFace(true)}
            </Menu>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={secondaryLabel}
              accessibilityState={{ disabled: true }}
              disabled
              className="flex-1"
            >
              {secondaryButtonFace(false)}
            </Pressable>
          )}
`,
      `          <Pressable
            accessibilityRole="button"
            accessibilityLabel={save ? secondaryLabel : copy("Remove from Watch Later")}
            accessibilityState={{ disabled: !canToggle }}
            disabled={!canToggle}
            onPress={() => props.onWatchLater(save)}
            className="flex-1 active:opacity-75"
          >
            {secondaryButtonFace(canToggle)}
          </Pressable>
`, 'replace'],
    [`    <>
      {customSnoozeOpen ? (
        <CustomSnoozeSheet
          onClose={() => setCustomSnoozeOpen(false)}
          onSnooze={(snoozedUntil) => {
            setCustomSnoozeOpen(false);
            props.onSnooze(snoozedUntil);
          }}
        />
      ) : null}
      {Platform.OS === "ios" ? (
`,
      `    <>
      {Platform.OS === "ios" ? (
`, 'replace'],
    [`    void input.actions.unsettleThreads(plan.unsettle);
  };
  const handleSnooze = (snoozedUntil: string) => {
    if (deleting || plan.snooze.length === 0) return;
    cancelSelection();
    void input.actions.snoozeThreads(plan.snooze, snoozedUntil);
  };
  const handleUnsnooze = () => {
    if (deleting || plan.unsnooze.length === 0) return;
    cancelSelection();
    void input.actions.unsnoozeThreads(plan.unsnooze);
  };
  const handlePin = () => {
    if (deleting || plan.pin.length === 0) return;
`,
      `    void input.actions.unsettleThreads(plan.unsettle);
  };
  const handlePin = () => {
    if (deleting || plan.pin.length === 0) return;
`, 'replace'],
    [`    void input.actions.unpinThreads(plan.unpin);
  };
  const handleRegenerateTitles = () => {
    if (deleting || plan.regenerateTitle.length === 0) return;
    cancelSelection();
    void input.actions.regenerateThreadTitles(plan.regenerateTitle);
  };
  const handleMarkUnread = () => {
    if (deleting || plan.markUnread.length === 0) return;
    cancelSelection();
    void input.actions.markThreadsUnread(plan.markUnread);
  };
  const handleArchive = () => {
    if (deleting || plan.archive.length === 0) return;
`,
      `    void input.actions.unpinThreads(plan.unpin);
  };
  const handleArchive = () => {
    if (deleting || plan.archive.length === 0) return;
`, 'replace'],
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
        failure ??= m(msg("This connection cannot change threads."));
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
      if (result._tag === "Failure") failure ??= causeErrorText(result.cause, m(msg("Try again")));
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
    [`      menus={
        connectionState.hasConnections
          ? [
              {
                title: gt\`Filter threads\`,
                icon: workspaceListFilterIcon(props.filter.customized),
                items: [
                  ...props.filter.items,
                  ...(searchHistory.menu
                    ? [
                        {
                          id: "search-history",
                          title: searchHistory.menu.title,
                          items: searchHistory.menu.items,
                        },
                      ]
                    : []),
                ],
              },
            ]
          : undefined
      }
`,
      '      menus={connectionState.hasConnections && searchHistory.menu ? [searchHistory.menu] : undefined}\n', 'replace'],
    [`import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { useNavigation, useNavigationState } from "@react-navigation/native";
import { BackHandler, Keyboard, type TextInputInstance } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { useWorkspaceConnectionState } from "../../../state/workspace";
import { useHardwareKeyboardCommand } from "../../keyboard/hardwareKeyboardCommands";
import { WorkspaceBrandTitle } from "./WorkspaceBrandTitle";
import { useWorkspaceTabControls, useWorkspaceTabsSelector } from "./WorkspaceTabsContext";
import { useThreadSearchHistory } from "../../home/useThreadSearchHistory";
import {
  workspaceListFilterIcon,
  type WorkspaceListHeaderProps,
} from "./WorkspaceListHeader.types";

export function WorkspaceListHeader(props: WorkspaceListHeaderProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const workspace = useWorkspaceTabControls();
`,
      `import { useEffect, useRef, useState } from "react";
import { useNavigation, useNavigationState } from "@react-navigation/native";
import { BackHandler, Keyboard, type TextInputInstance } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { useWorkspaceConnectionState } from "../../../state/workspace";
import { useHardwareKeyboardCommand } from "../../keyboard/hardwareKeyboardCommands";
import { WorkspaceBrandTitle } from "./WorkspaceBrandTitle";
import { useWorkspaceTabControls, useWorkspaceTabsSelector } from "./WorkspaceTabsContext";
import { useThreadSearchHistory } from "../../home/useThreadSearchHistory";
import type { WorkspaceListHeaderProps } from "./WorkspaceListHeader.types";

export function WorkspaceListHeader(props: WorkspaceListHeaderProps) {
  const navigation = useNavigation();
  const workspace = useWorkspaceTabControls();
`, 'replace'],
  ],
  'apps/mobile/src/features/layout/workspace/WorkspaceListHeader.tsx': [
    [`import { useGT, useMessages } from "gt-react-native";
import { useRef } from "react";
import type { SearchBarCommands } from "react-native-screens";

import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { useHardwareKeyboardCommand } from "../../keyboard/hardwareKeyboardCommands";
import { getConnectionAwareBrandHeaderOptions } from "./brand-header-options";
import { createWorkspaceListHeaderItems } from "./workspace-list-header-items";
import { useThreadSearchHistory } from "../../home/useThreadSearchHistory";
import {
  workspaceListFilterIcon,
  type WorkspaceListHeaderProps,
} from "./WorkspaceListHeader.types";

export function WorkspaceListHeader(props: WorkspaceListHeaderProps) {
`,
      `import { useGT, useMessages } from "gt-react-native";
import { useRef } from "react";
import type { SearchBarCommands } from "react-native-screens";

import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { useHardwareKeyboardCommand } from "../../keyboard/hardwareKeyboardCommands";
import { getConnectionAwareBrandHeaderOptions } from "./brand-header-options";
import { createWorkspaceListHeaderItems } from "./workspace-list-header-items";
import { useThreadSearchHistory } from "../../home/useThreadSearchHistory";
import type { WorkspaceListHeaderProps } from "./WorkspaceListHeader.types";

export function WorkspaceListHeader(props: WorkspaceListHeaderProps) {
`, 'replace'],
    [`  const items = createWorkspaceListHeaderItems({
    filter: {
      accessibilityLabel: gt\`Filter threads\`,
      icon: workspaceListFilterIcon(props.filter.customized),
      title: gt\`Thread list options\`,
      items: [
        ...props.filter.items,
        ...(searchHistory.menu
          ? [
              {
                id: "search-history",
                title: searchHistory.menu.title,
                items: searchHistory.menu.items,
              },
            ]
          : []),
      ],
    },
    onOpenSettings: props.onOpenSettings,
    resolve: m,
  });
`,
      `  const items = createWorkspaceListHeaderItems({
    filter: {
      accessibilityLabel: gt\`Recent searches\`,
      icon: "clock",
      title: gt\`Recent searches\`,
      items: searchHistory.menu?.items ?? [],
    },
    onOpenSettings: props.onOpenSettings,
    resolve: m,
  }).filter((item) => item.type !== "menu" || searchHistory.menu !== null);
`, 'replace'],
  ],
};
