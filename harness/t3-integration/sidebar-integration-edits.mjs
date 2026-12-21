import { sidebarActionEdits, rowActionEdits } from "./sidebar-watch-actions-edits.mjs";

// The only hooks into T3's Sidebar and SidebarThreadRow. Every anchor below
// targets the upstream pin directly, never the result of another feature edit.
// React state, list composition, and actions live in components/sidebar/.
export const sidebarIntegrationEdits = {
  'packages/client-runtime/src/state/threadList.ts': [
    ['  readonly workingShelfEnabled?: boolean | undefined;\n',
      `  /** Rubato: preserve the inbox ordering policy independently of where live rows appear. */
  readonly workingPlacement?: "standalone" | "inline" | undefined;
`],
    ['  placePinnedGroups(pinned, active, working);\n',
      `  // Apply after optimistic drops too, before sorting or laying out group headings.
  // Explicitly parked, settled and pinned rows never enter this bucket.
  if (input.workingPlacement && working.length) {
    const inline = input.workingPlacement === "inline";
    for (const thread of working.splice(0)) {
      (inline || thread.group ? active : working).push(thread);
    }
  }
`],
  ],
  'apps/web/src/components/Sidebar.tsx': [
    ['  pickableProjectGroups,\n',
      '', 'replace'],
    ['import { environmentPresentations } from "../state/presentation";\n',
      `import { isCompanionThread } from "../state/rubatoCompanion";
import { useSidebarCompanionWork } from "../state/rubatoSidebarCompanionWork";
`],
    [`import {
  buildDraftActionMenuItems,
`,
      'import { sidebarThreadMenu, handleCompanionAction, forkAndNavigate } from "./sidebar/rubatoSidebarActions";\n'],
    ['  buildSidebarThreadMenuItems,\n',
      '', 'replace'],
    ['import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";\n',
      `import { RubatoHomeProjectFilter } from "./sidebar/RubatoHomeProjectFilter";
import { useRubatoSidebarScope } from "./sidebar/useRubatoSidebarScope";
import { useRubatoSidebarSections } from "./sidebar/RubatoSidebarSections";
import { sidebarSpacerMarker, watchLaterDrop } from "./sidebar/rubatoSidebarBlocks";
import { setRubatoGroupScope } from "./sidebar/rubatoThreadGroupScope";
import { useWorkingAgentThreadKeys } from "../state/rubatoWorkingAgents";
import { workingRowLayout } from "./sidebar/rubatoWorkingDensity";
`],
    // Reuse the parked partition after T3's visibility checks, not its wake timer.
    // Legacy snoozes stay in the normal list. Never reveal the route in a folded drawer.
    ['const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";\n',
      'const WATCH_LATER_EXPANDED_KEY = "rubato:sidebar:watch-later-expanded";\n', 'replace'],
    ['    SNOOZED_SHELF_EXPANDED_KEY,\n', '    WATCH_LATER_EXPANDED_KEY,\n', 'replace'],
    ['    snoozeEnvironmentIds: serverConfigs,\n', '    snoozeEnvironmentIds: new Set<EnvironmentId>(),\n', 'replace'],
    [`    overrideThread:
      optimisticDrop === null
        ? undefined
        : (thread, threadKey) => {
`,
      `    overrideThread: (thread, threadKey) => {
            if (thread.watchLater && optimisticDrop?.key !== threadKey) {
              return { section: "snoozed", thread };
            }
            if (optimisticDrop === null) return null;
`, 'replace'],
    [`    visibleSnoozedThreads,
    visibleWorkingThreads,
  } = shelves;
`,
      `    visibleWorkingThreads,
  } = shelves;
  const visibleSnoozedThreads = snoozedShelfExpanded ? snoozedThreads : EMPTY_THREADS;
`, 'replace'],
    ['  const orderedThreads = [\n    ...pinnedThreads,\n', '  const orderedThreads = [\n    ...visibleSnoozedThreads,\n    ...pinnedThreads,\n', 'replace'],
    ['    ...visibleWorkingThreads,\n    ...visibleSnoozedThreads,\n', '    ...visibleWorkingThreads,\n', 'replace'],
    ['    [snoozedThreads, "snoozed"],\n', '    [snoozedThreads, "watchLater"],\n', 'replace'],
    ['  const canonicalSection = effectiveSnoozed(thread, { now })\n    ? "snoozed"\n',
      '  const canonicalSection = thread.watchLater\n    ? "watchLater"\n    : effectiveSnoozed(thread, { now }) ? "snoozed"\n', 'replace'],
    ['          !effectiveSnoozed(thread, { now })\n', '          !thread.watchLater &&\n'],
    ['    showFolderMoveTarget(null);\n',
      '    threadListRef.current?.querySelector("[data-testid=sidebar-watch-later-toggle]")?.removeAttribute("data-drop");\n'],
    ['  const moveThreadContextDrag = (point: { x: number; y: number }) => {\n',
      `  const watchLaterTarget = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    if (!key || searchResultsListRef.current) return null;
    return watchLaterDrop(threadListRef.current, point, sectionByThreadKeyRef.current.get(key), projectFolders !== null);
  };
`],
    ['    const folderMove = contextDrag ? null : resolveFolderMove(point);\n',
      `    threadListRef.current?.querySelector("[data-testid=sidebar-watch-later-toggle]")
      ?.toggleAttribute("data-drop", !contextDrag && watchLaterTarget(point) === true);
`],
    ['    if (!pointerOutsideThreadList(point)) return false;\n    restoreDragScroll();\n',
      `    const watchLater = watchLaterTarget(point);
    if (watchLater !== null) {
      const thread = threadByKeyRef.current.get(contextDragKeyRef.current ?? "");
      if (thread && Boolean(thread.watchLater) !== watchLater) {
        void setSidebarWatchLater(scopeThreadRef(thread.environmentId, thread.id), watchLater);
      }
      return true;
    }
`],
    ['          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))\n',
      `          if (activeThread.watchLater && !(await run(updateThreadMetadata({
            environmentId: activeThread.environmentId,
            input: { threadId: activeThread.id, watchLater: false },
          }), gt\`An error occurred.\`))) return;
`],
    ['      viewport && projectFolders === null && activeSection !== "working" && !draggedGroup\n',
      '      viewport && projectFolders === null && activeSection !== "working" && activeSection !== "watchLater" && !draggedGroup\n', 'replace'],
    ['      activeSection === "settled" || activeSection === "snoozed"\n',
      '      activeSection === "settled" || activeSection === "watchLater"\n', 'replace'],
    ['  // Snooze wakes, the queued-turn grace and the Working shelf\'s exit grace depend\n',
      `  /** Rubato: threads with an agent at work, which stay in Working (status-board-edits.mjs). */
  readonly rubatoAgentThreads: ReadonlySet<string>;
`],
    ['  const partition = partitionSidebarThreads({\n',
      '  const rubatoAgentThreads = useWorkingAgentThreadKeys();\n'],
    ['    clockKey: `${nowMinute}:${snoozeWakeClock}:${inboxReturnsVersion}`,\n',
      '    rubatoAgentThreads,\n'],
    [`    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
`,
      '    workingShelfEnabled,\n'],
    ['    isWorking: inboxObservation.isWorking,\n',
      `    workingPlacement: "standalone",
    isWorking: (thread) =>
      inboxObservation.isWorking(thread) ||
      // Rubato: a thread stays in Working while an agent it started is at work (status-board-edits.mjs).
      input.rubatoAgentThreads.has(threadShellKey(thread)),
`, 'replace'],
    ['  const [threadSearchQuery, setThreadSearchQuery] = useState("");\n',
      `  // Rubato: the narrow-window project picker opens under the search field (sidebar-look-edits.mjs).
  const rubatoSearchFieldRef = useRef<HTMLDivElement>(null);
`],
    ['  const scopeGroups = pickableProjectGroups(projectGroups);\n',
      '  const scopeGroups = projectGroups.filter((group) => !group.archived);\n', 'replace'],
    ['  const threads = useQuietThreadShells(isSearchingThreads);\n',
      `  // Companion rooms and, by default, the work they start stay out of the sidebar.
  const threads = useSidebarCompanionWork(useQuietThreadShells(isSearchingThreads));
`, 'replace'],
    ['  const searchEnvironmentLabels =\n',
      `  const scope = useRubatoSidebarScope({
    projectScopeKey, projectGroups, scopedProjectGroups, listedThreads,
    allProjects: scopedProjectKeys === null,
  });
  const { group: rubatoThreadGroup, project: scopedProjectGroup } = scope;
`],
    [`    workingShelfExpanded,
    toggleWorkingShelf,
`,
      '    workingShelfEnabled,\n'],
    ['    threads: listedThreads,\n',
      '    threads: scope.threads,\n', 'replace'],
    [`      sections: [
        ["pinned", pinnedThreads],
        ["active", projectFolders === null ? activeThreads : []],
        ["working", workingShelfExpanded ? visibleWorkingThreads : []],
        ["snoozed", snoozedShelfExpanded ? visibleSnoozedThreads : []],
        ["settled", settledShelfExpanded ? renderedSettledThreads : []],
      ],
`,
      `      sections:
        rubatoThreadGroup !== null
          ? []
          : [
              ["pinned", pinnedThreads],
              ["active", projectFolders === null ? activeThreads : []],
              ["working", workingShelfExpanded ? visibleWorkingThreads : []],
              ["settled", settledShelfExpanded ? renderedSettledThreads : []],
            ],
`, 'replace'],
    ['        : \'[data-testid="sidebar-pinned-header"]\',\n',
      '        : draggedGroup ? \'[data-testid="sidebar-pinned-header"]\' : \'[data-testid="sidebar-watch-later-header"]\',\n', 'replace'],
    [`      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top -
        listRect.top +
        (draggedGroup ? 0 : labelHeight * scale);
`, '      dragLabelOffsetRef.current = header.getBoundingClientRect().top - listRect.top;\n', 'replace'],
    ['  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {\n',
      `  const rubatoBlocks = useRubatoSidebarSections({
    threadListRef, workingShelfEnabled, workingShelfExpanded,
    watchLater: { count: snoozedThreads.length, expanded: snoozedShelfExpanded, toggle: toggleSnoozedShelf },
    recentThreads: scope.recent({ threads, serverConfigs, workingShelfEnabled, returnedAt: inboxReturns.returnedAt, delegatedUnderParent }),
    project: isMobile ? null : scopedProjectGroup,
    group: isMobile ? null : rubatoThreadGroup?.group ?? null,
    groupCount: searchableThreads.length,
    navigation: {
      projectFor: (thread) => projectByKey.get(\`\${thread.environmentId}:\${thread.projectId}\`) ?? null,
      activeThreadKey: routeThreadKey,
      ...(isMobile ? { onNavigate: () => setOpenMobile(false) } : {}),
    },
    settled: { olderSettledShelf, olderSettledFailed, hiddenSettledCount, showMoreSettled, className: REVEAL_ROW_CLASS_NAME },
  });
`],
    ['        settledCount ===\n',
      '        rubatoBlocks.leadCount +\n'],
    [`    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    const pinnedRows = rowsOf(pinnedThreads, "pinned");
    items.push(...pinnedRows);
    items.push({ kind: "marker", marker: "pinned-divider" });
    const activeRows = rowsOf(activeThreads, "active");
    items.push({ kind: "marker", marker: "active-placeholder" });
    items.push(...activeRows);
    if (workingThreads.length > 0) {
      items.push({ kind: "marker", marker: "working-header" });
      items.push(...rowsOf(visibleWorkingThreads, "working"));
    }
    if (snoozedThreads.length > 0) {
      items.push({ kind: "marker", marker: "snoozed-header" });
      items.push(...rowsOf(visibleSnoozedThreads, "snoozed"));
    }
    items.push({ kind: "marker", marker: "settled-header" });
    const settledRows = rowsOf(renderedSettledThreads, "settled");
    items.push({ kind: "marker", marker: "settled-placeholder" });
    items.push(...settledRows);
    return items;
`,
      `    return rubatoBlocks.buildItems({
      pinned: rowsOf(pinnedThreads, "pinned"),
      active: rowsOf(activeThreads, "active"),
      working: workingThreads.length > 0 ? rowsOf(visibleWorkingThreads, "working") : null,
      watchLater: rowsOf(visibleSnoozedThreads, "watchLater"),
      settled: rowsOf(renderedSettledThreads, "settled"),
      settledMore: settledShelfExpanded && hiddenSettledCount > 0,
    });
`, 'replace'],
    ['            buildSidebarThreadMenuItems({\n',
      '            sidebarThreadMenu(thread, {\n', 'replace'],
    ...sidebarActionEdits,
    ['          case "rename":\n',
      `          case "fork":
            return forkAndNavigate(threadRef, navigateToThread);
`],
    ['  const handleNewThreadClick = (event?: ReactMouseEvent) => {\n',
      `  const groupDestinations = (groupId: string) =>
    threadGroupDestinations({
      members: threads.filter(
        (t) => t.group?.id === groupId && t.archivedAt === null,
      ),
      projectLabel: (projectRef) => {
        const key = \`\${projectRef.environmentId}:\${projectRef.projectId}\` as const;
        const project = projectByKey.get(key);
        return project &&
          project.archivedAt == null &&
          connectedEnvironmentIds.includes(projectRef.environmentId) &&
          readEnvironmentThreadGroupsEnabled(projectRef.environmentId) &&
          readEnvironmentScope(projectRef.environmentId, AuthOrchestrationOperateScope)
          ? (projectDisplayNameByKey.get(key) ?? project.title)
          : null;
      },
      environmentLabel: (environmentId) => environmentLabelById.get(environmentId) ?? null,
    });

  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const target = event?.shiftKey ? null : scope.newThread(
      newThreadContext.activeThread ?? newThreadContext.activeDraftThread ?? null,
      groupDestinations,
    );
    if (target) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(target.projectRef, target.options);
      return;
    }
`, 'replace'],
    [`        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
`,
      `        activeThread:
          newThreadContext.activeThread && !isCompanionThread(newThreadContext.activeThread.id)
            ? newThreadContext.activeThread
            : undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
`, 'replace'],
    ['      <SidebarChromeHeader isElectron={isElectron} />\n',
      '      {rubatoBlocks.overlay}\n'],
    ['          <SidebarGroup className="z-[1]">\n',
      '          <SidebarGroup className="z-[1]" data-rubato-thread-header>\n', 'replace'],
    ['                <SidebarProjectScopeMenu\n',
      `                // Rubato: the rail narrows the list on desktop (project-rail-edits.mjs).
                isMobile ? (
`],
    [`                  onOpenAddProject={openAddProjectCommandPalette}
                />
`,
      `                  anchorRef={rubatoSearchFieldRef}
                  onOpenAddProject={openAddProjectCommandPalette}
                />
                ) : scopedProjectGroup === null && rubatoThreadGroup === null ? (
                  <RubatoHomeProjectFilter groups={projectGroups} threads={threads} />
                ) : null
`, 'replace'],
    [`              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
`,
      '              searchFieldRef={rubatoSearchFieldRef}\n'],
    ['                  id="sidebar-thread-search-results"\n',
      '                  data-rubato-section="cards"\n'],
    ['          {showEmptyState ? (\n',
      '          {showEmptyState && rubatoBlocks.leadCount === 0 ? (\n', 'replace'],
    ['              ) : scopedProjectGroups.length > 0 ? (\n',
      `              ) : rubatoThreadGroup !== null ? (
                <span>{\`No threads in \${rubatoThreadGroup.group.name} yet\`}</span>
`],
    ['          {!isSearchingThreads ? (\n',
      '          {!isSearchingThreads && sidebarListItems.length === 0 ? rubatoBlocks.empty : null}\n'],
    ['                  ref={attachTreeRef}\n',
      '                  onPointerDownCapture={rubatoBlocks.onPointerDownCapture}\n'],
    ['                  role="presentation"\n',
      '                  data-rubato-section="cards"\n'],
    ['                      const rowVariant = outline\n',
      '                      const rowVariant = section === "watchLater" || outline\n', 'replace'],
    ['                            outline?.collapsed === true || outline?.members.at(-1) === thread\n',
      `                            section === "watchLater"
                              ? visibleSnoozedThreads.at(-1) === thread
                              : outline?.collapsed === true || outline?.members.at(-1) === thread
`, 'replace'],
    ['                          variant={rowVariant}\n',
      '                          variant={section === "working" && rubatoBlocks.density === "slim" ? "slim" : rowVariant}\n', 'replace'],
    ['                          layout={rowLayout}\n',
      '                          layout={section === "working" ? workingRowLayout(rowLayout, rubatoBlocks.density) : rowLayout}\n', 'replace'],
    ['                    const from =\n',
      '                    const rubatoSpacer = sidebarSpacerMarker(sidebarListItems);\n'],
    ['                    const items: ReactNode[] = [\n                      <SidebarDraftBlock\n',
      '                    const drafts = (\n                      <SidebarDraftBlock\n', 'replace'],
    [`                        onDraftContextMenu={handleDraftContextMenu}
                      />,
                    ];
                    for (const item of sidebarListItems) {
`,
      `                        onDraftContextMenu={handleDraftContextMenu}
                      />
                    );
                    const dock = rubatoBlocks.createDock();
                    const items: ReactNode[] = [];
                    let draftsPlaced = false;
                    for (const item of sidebarListItems) {
                      if (!draftsPlaced && item.kind === "marker" && item.marker !== "watch-later-header") {
                        items.push(drafts);
                        draftsPlaced = true;
                      }
                      dock.visit(item, items.length);
`, 'replace'],
    ['                            contextDrag={isContextDrag}\n',
      '                            {...(!isMobile && rubatoThreadGroup === null ? { onFocusGroup: () => { setProjectScopeKeys([]); setRubatoGroupScope(outline.group.id); } } : {})}\n'],
    [`                            newThreadDestinations={() =>
                              threadGroupDestinations({
                                members: threads.filter(
                                  (t) => t.group?.id === outline.group.id && t.archivedAt === null,
                                ),
                                projectLabel: (projectRef) => {
                                  const key =
                                    \`\${projectRef.environmentId}:\${projectRef.projectId}\` as const;
                                  const project = projectByKey.get(key);
                                  return project &&
                                    project.archivedAt == null &&
                                    connectedEnvironmentIds.includes(projectRef.environmentId) &&
                                    readEnvironmentThreadGroupsEnabled(projectRef.environmentId) &&
                                    readEnvironmentScope(
                                      projectRef.environmentId,
                                      AuthOrchestrationOperateScope,
                                    )
                                    ? (projectDisplayNameByKey.get(key) ?? project.title)
                                    : null;
                                },
                                environmentLabel: (environmentId) =>
                                  environmentLabelById.get(environmentId) ?? null,
                              })
                            }
`,
      '                            newThreadDestinations={() => groupDestinations(outline.group.id)}\n', 'replace'],
    ['                        case "pinned-header":\n',
      `                        case "watch-later-header":
                        case "rubato-recent":
                        case "rubato-title":
                        case "rubato-companion-work":
                        case "rubato-settled-more":
                          items.push(rubatoBlocks.marker(item.marker, rubatoSpacer === item.marker));
                          break;
`],
    [`                              className="mt-auto"
                              label={gt({ context: "sidebar section" })\`Working\`}
                              count={workingThreads.length}
`,
      `                              className={cn(rubatoSpacer === "working-header" && "mt-auto")}
                              label={gt({ context: "sidebar section" })\`Working\`}
                              count={workingThreads.length + rubatoBlocks.leadCount}
`, 'replace'],
    [`                        case "snoozed-header":
                          items.push(
                            <SidebarSectionHeader
                              key="snoozed-shelf-header"
                              marker="snoozed-header"
                              className={cn(workingThreads.length === 0 && "mt-auto")}
                              label={gt({ context: "sidebar section" })\`Snoozed\`}
                              count={snoozedThreads.length}
                              toggle={{
                                expanded: snoozedShelfExpanded,
                                onToggle: toggleSnoozedShelf,
                              }}
                            />,
                          );
                          break;
`, '', 'replace'],
    ['                            folderRow ??\n', '                            (section === "watchLater" ? "shelf:watchLater" : undefined) ??\n'],
    [`                              className={cn(
                                workingThreads.length + snoozedThreads.length === 0 && "mt-auto",
                              )}
`,
      '                              className={cn(rubatoSpacer === "settled-header" && "mt-auto")}\n', 'replace'],
    [`                    return items;
                  })()}
                  {settledShelfExpanded && hiddenSettledCount > 0 ? (
                    <li className="list-none">
                      <button
                        type="button"
                        data-sidebar-row="settled:more"
                        data-sidebar-parent="shelf:settled"
                        aria-disabled={olderSettledShelf.loading}
                        onClick={() => {
                          if (olderSettledShelf.loading) return;
                          olderSettledShelf.retry();
                          // A failed page was already counted when it was first asked for.
                          if (!olderSettledFailed) showMoreSettled();
                        }}
                        className={REVEAL_ROW_CLASS_NAME}
                      >
                        {/* Plus means "add", so revealing more uses a chevron. */}
                        <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                        {olderSettledShelf.loading
                          ? gt\`Loading\`
                          : olderSettledFailed
                            ? gt\`Could not load older threads. Retry\`
                            : gt\`\${plural(
                                {
                                  count: Math.min(
                                    hiddenSettledCount,
                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                  ),
                                },
                                {
                                  one: part\`Show \${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more\`,
                                  other: part\`Show \${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more\`,
                                },
                              )}\`}
                      </button>
                    </li>
                  ) : null}
`,
      `                    if (!draftsPlaced) items.push(drafts);
                    return dock.render(items, rubatoSpacer === "working-header");
                  })()}
`, 'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    [`    const multiline = variant === "folder-multiline" || outline;
    const inFolder = variant === "folder" || multiline;
`,
      `    const savedChild = props.section === "watchLater";
    const multiline = variant === "folder-multiline" || (outline && !savedChild);
    const inFolder = variant === "folder" || multiline || outline;
`, 'replace'],
    ['          outline && "relative",\n',
      '          savedChild && props.lastInGroup && "mb-2",\n'],
    ['import { ThreadTerminalStatusButton } from "../ThreadStatusIndicators";\n',
      `import { useRubatoThreadRow } from "./useRubatoThreadRow";
import { RubatoCacheHoverRow } from "./RubatoCacheCapsule";
`],
    ['import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";\n',
      'import { threadModelIcon } from "./rubatoThreadModelIcon";\n'],
    ['import { MiddleTruncate } from "../ui/middle-truncate";\n',
      'import { isDefaultBranchName } from "./rubatoDefaultBranch";\n'],
    [`  const showInstanceBadge = shouldShowInstanceBadge(
    currentEntry,
    props.providerEntryByInstanceId.values(),
  );
  const current = (
`,
      `  const ModelIcon = threadModelIcon(currentEntry.driverKind, props.thread.modelSelection.model);
  const current = ModelIcon ? (
    <ModelIcon className="size-3.5 shrink-0 opacity-60" aria-hidden />
  ) : (
`, 'replace'],
    ['      showBadge={showInstanceBadge}\n',
      '      showBadge={false}\n', 'replace'],
    ['  const worktreePath = thread.worktreePath?.trim();\n',
      '  const TooltipModelIcon = threadModelIcon(driverKind, thread.modelSelection.model);\n'],
    ['            <ProviderInstanceIcon\n',
      `            {TooltipModelIcon ? (
              <TooltipModelIcon className="size-3 shrink-0 opacity-60" aria-hidden />
            ) : (
`],
    [`            <div className="min-w-0 truncate text-foreground/75">
              {showInstanceBadge && providerEntry
`,
      '            )}\n'],
    ['        {previousProviderNames.length > 0 ? (\n',
      '        <RubatoCacheHoverRow environmentId={thread.environmentId} threadId={thread.id} />\n'],
    [`export const draftSurfaceClassName = "bg-warning/4 hover:bg-warning/8";
export const draftPenClassName = "size-3 shrink-0 text-warning-foreground";
`,
      `// Rubato: an unsent draft is a state, not a warning (polish-edits.mjs).
export const draftSurfaceClassName = "bg-transparent hover:bg-sidebar-row-hover";
export const draftPenClassName = "size-3 shrink-0 text-sidebar-muted-foreground";
`, 'replace'],
    ...rowActionEdits,
    [`      "[&:not(:hover):not(:focus-within)_*:not(.live-activity-focus_*)]:text-secondary-label",
    props.isActive
      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
      : isSelected || props.sweepAction !== null
        ? "bg-sidebar-row-selected text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
`,
      `      "[&:not(:hover):not(:focus-within)_*:not(.live-activity-focus_*)]:text-secondary-label/70",
    props.isActive
      ? // Rubato: no light-theme rim on the open row (sidebar-look-edits.mjs).
        "bg-sidebar-row-active text-sidebar-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
      : isSelected || props.sweepAction !== null
        ? "bg-sidebar-row-selected text-sidebar-foreground"
`, 'replace'],
    [`    shouldRecede &&
      (status === "preparing" || status === "working") &&
      "opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",
`,
      '    // Rubato: a working row keeps full opacity; its status says it runs (polish-edits.mjs).\n', 'replace'],
    [`                  ? "text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"
                  : status === "failed" && !isUnread && !isWoke
                    ? "text-sidebar-foreground/95"
                    : "text-sidebar-foreground",
`,
      `                  ? "text-sidebar-foreground/80"
                  : isUnread || isWoke || status === "input" || status === "request"
                    ? "text-sidebar-foreground"
                    : status === "failed"
                      ? "text-sidebar-foreground/95"
                      : "text-sidebar-foreground/90",
`, 'replace'],
    ['                  ? "text-secondary-label"\n',
      '                  ? "text-secondary-label/70"\n', 'replace'],
    ['              "truncate font-normal text-secondary-label text-xs",\n',
      `              "truncate text-secondary-label text-xs",
              shouldRecede ? "font-normal" : "font-medium",
`, 'replace'],
    ['            <span className="min-w-0 truncate" dir={textDirection(props.environmentLabel)}>\n',
      '            <span className="min-w-0 truncate text-muted-foreground/40" dir={textDirection(props.environmentLabel)}>\n', 'replace'],
    ['        if (!checkoutThread.branch) return null;\n',
      '        if (!checkoutThread.branch || isDefaultBranchName(checkoutThread.branch)) return null;\n', 'replace'],
    ['            <span className="flex min-w-0">{branchName}</span>\n',
      '            <span className="flex min-w-0 text-muted-foreground/40">{branchName}</span>\n', 'replace'],
    // Outside Working keep the compact, labelled slot. While the roster loads only the count is known.
    ['  BotIcon,\n', '', 'replace'],
    ['  const runningSubagents = thread.runningSubagentCount ?? 0;\n',
      '  const runningSubagents = rubatoRow.agentCount;\n', 'replace'],
    ['        <BotIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />\n        {runningSubagents}\n',
      '        {rubatoRow.marks ?? runningSubagents}\n', 'replace'],
    ['        return subagentsBadge;\n',
      '        return rubatoRow.summary ?? subagentsBadge;\n', 'replace'],
    ['          keepLines: props.layout.keepLines,\n',
      '          keepLines: props.layout.keepLines.length > 0 ? props.layout.keepLines : ["bottom"],\n', 'replace'],
    [`            {sortable?.isDragging ? (
              dragDestination
            ) : (
              <span
                className={cn(
                  "relative ml-auto flex h-6 shrink-0 items-center justify-end",
`,
      '            {rubatoRow.slimStatus(providerIcon)}\n'],
    ['      </li>\n',
      '        {rubatoRow.lines(true)}\n'],
    ['            titleGrows ? "min-h-(--sidebar-card-height)" : "h-(--sidebar-card-height)",\n',
      '            titleGrows || rubatoRow.unfolded ? "min-h-(--sidebar-card-height)" : "h-(--sidebar-card-height)",\n', 'replace'],
    [`              {/* Left of the status slot, the pin would slide when hover swaps the
                  label for the wider row controls. */}
              {pinIndicator}
              {hostPressureIcon}
              {renderLine("top", topTokens.slice(leadingTopTokens))}
`,
      `              {hostPressureIcon}
              {renderLine("top", topTokens.slice(leadingTopTokens))}
              {/* Rubato: the pin beside the time, as on v0.1.0 (sidebar-look-edits.mjs). */}
              {pinIndicator}
`, 'replace'],
    [`        </div>
      </ThreadHoverCardTrigger>
`,
      '          {rubatoRow.lines()}\n'],
  ],
};
