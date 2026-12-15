// The only hooks into T3's Sidebar and SidebarThreadRow. Every anchor below
// targets the upstream pin directly, never the result of another feature edit.
// React state, list composition, and actions live in components/sidebar/.
export const sidebarIntegrationEdits = {
  'apps/web/src/components/Sidebar.tsx': [
    ['import { attachSidebarTree } from "../lib/sidebarTree";\n',
      'import { readSectionScales } from "./sidebar/rubatoSectionScale.logic";\n'],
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
import { sidebarSpacerMarker } from "./sidebar/rubatoSidebarBlocks";
import { setRubatoGroupScope } from "./sidebar/rubatoThreadGroupScope";
import { useWorkingAgentThreadKeys } from "../state/rubatoWorkingAgents";
import { workingRowLayout } from "./sidebar/rubatoWorkingDensity";
`],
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
      `    isWorking: (thread) =>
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
              ["snoozed", snoozedShelfExpanded ? visibleSnoozedThreads : []],
              ["settled", settledShelfExpanded ? renderedSettledThreads : []],
            ],
`, 'replace'],
    ['        : \'[data-testid="sidebar-pinned-header"]\',\n',
      '        : \'[data-testid="sidebar-pinned-header"], [data-testid="sidebar-settled-header"]\',\n', 'replace'],
    ['        (draggedGroup ? 0 : labelHeight * scale);\n',
      '        (draggedGroup || header.dataset.testid === "sidebar-settled-header" ? 0 : labelHeight * scale * (readSectionScales(window.localStorage).cards / 100));\n', 'replace'],
    ['  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {\n',
      `  const rubatoBlocks = useRubatoSidebarSections({
    threadListRef, workingShelfEnabled, workingShelfExpanded,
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
      snoozed: snoozedThreads.length > 0 ? rowsOf(visibleSnoozedThreads, "snoozed") : null,
      settled: rowsOf(renderedSettledThreads, "settled"),
      settledMore: settledShelfExpanded && hiddenSettledCount > 0,
    });
`, 'replace'],
    ['            buildSidebarThreadMenuItems({\n',
      '            sidebarThreadMenu(thread, {\n', 'replace'],
    ['        if (clicked.value?.startsWith("snooze:")) {\n',
      `        if (handleCompanionAction(thread, clicked.value, () => {
          toastManager.add({ type: "error", title: gt\`Could not update companion alerts\` });
        })) return;
`],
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
    ['                          variant={rowVariant}\n',
      '                          variant={section === "working" && rubatoBlocks.density === "slim" ? "slim" : rowVariant}\n', 'replace'],
    ['                          layout={rowLayout}\n',
      '                          layout={section === "working" ? workingRowLayout(rowLayout, rubatoBlocks.density) : rowLayout}\n', 'replace'],
    ['                          snoozeSupported={serverConfigs.has(thread.environmentId)}\n',
      '                          threadGroupsEnabled={serverConfigs.get(thread.environmentId)?.settings.threadGroupsEnabled === true}\n'],
    ['                    const from =\n',
      '                    const rubatoSpacer = sidebarSpacerMarker(sidebarListItems);\n'],
    ['                    for (const item of sidebarListItems) {\n',
      `                    const dock = rubatoBlocks.createDock();
                    for (const item of sidebarListItems) {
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
      `                        case "rubato-recent":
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
    ['                              className={cn(workingThreads.length === 0 && "mt-auto")}\n',
      '                              className={cn(rubatoSpacer === "snoozed-header" && "mt-auto")}\n', 'replace'],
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
      `                    return dock.render(items, rubatoSpacer === "working-header");
                  })()}
`, 'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    ['import { ThreadTerminalStatusButton } from "../ThreadStatusIndicators";\n',
      `import { useRubatoThreadRow } from "./useRubatoThreadRow";
import { RubatoCacheHoverRow } from "./RubatoCacheCapsule";
`],
    ['import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";\n',
      'import { threadModelIcon } from "./rubatoThreadModelIcon";\n'],
    [`import {
  SidebarThreadHostPressureIcon,
`,
      'import { RubatoThreadGroupMenuButton } from "./rubatoThreadGroupScope";\n'],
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
    ['  snoozeSupported: boolean;\n',
      `  /** Rubato: show the hover Group button when thread groups are enabled (thread-groups-edits.mjs). */
  threadGroupsEnabled?: boolean | undefined;
`],
    [`  const hasStatusSlotControls = props.settlementSupported || showSnoozeButton || hasUnsentDraft;
  const jumpHintLabel = snoozeMenuOpen ? null : props.jumpLabel;
`,
      `  const showGroupButton = canTriageThread && props.threadGroupsEnabled === true && !props.preview;
  const rubatoRow = useRubatoThreadRow(thread, {
    working: props.navigationParent === "shelf:working", canGroup: showGroupButton, snoozeMenuOpen,
  });
  const { anyRowMenuOpen } = rubatoRow;
  const hasStatusSlotControls =
    props.settlementSupported || showSnoozeButton || showGroupButton || hasUnsentDraft;
  const jumpHintLabel = anyRowMenuOpen ? null : props.jumpLabel;
`, 'replace'],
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
    ['        return subagentsBadge;\n',
      '        return rubatoRow.summary ?? subagentsBadge;\n', 'replace'],
    ['          keepLines: props.layout.keepLines,\n',
      '          keepLines: props.layout.keepLines.length > 0 ? props.layout.keepLines : ["bottom"],\n', 'replace'],
    ['        : props.settlementSupported || (variantAction !== "unsettle" && showSnoozeButton);\n',
      `        : props.settlementSupported ||
          (variantAction !== "unsettle" && (showSnoozeButton || showGroupButton));
`, 'replace'],
    ['          disabled={isRenaming || snoozeMenuOpen || sortable?.isDragging || props.preview}\n',
      '          disabled={isRenaming || anyRowMenuOpen || sortable?.isDragging || props.preview}\n', 'replace'],
    [`            {sortable?.isDragging ? (
              dragDestination
            ) : (
              <span
                className={cn(
                  "relative ml-auto flex h-6 shrink-0 items-center justify-end",
`,
      '            {rubatoRow.slimStatus(providerIcon)}\n'],
    [`                      ((variantAction === "settle" && showSnoozeButton) || outline) &&
                      "group-any-hover/sidebar-row:pointer-events-none group-any-hover/sidebar-row:absolute group-any-hover/sidebar-row:right-0",
                    // The open menu takes the row's hover, so it holds the label where hover put it.
                    snoozeMenuOpen && "pointer-events-none absolute right-0 opacity-0",
`,
      `                      ((variantAction === "settle" && (showSnoozeButton || showGroupButton)) || outline) &&
                      "group-any-hover/sidebar-row:pointer-events-none group-any-hover/sidebar-row:absolute group-any-hover/sidebar-row:right-0",
                    // The open menu takes the row's hover, so it holds the label where hover put it.
                    anyRowMenuOpen && "pointer-events-none absolute right-0 opacity-0",
`, 'replace'],
    [`                      showSnoozeButton && "group-any-hover/sidebar-row:static",
                      controlsTakeRoom,
                      showSnoozeButton && "has-[:focus-visible]:static",
                      snoozeMenuOpen && "pointer-events-auto static opacity-100",
                    )}
                  >
`,
      `                      (showSnoozeButton || showGroupButton) && "group-any-hover/sidebar-row:static",
                      controlsTakeRoom,
                      (showSnoozeButton || showGroupButton) && "has-[:focus-visible]:static",
                      anyRowMenuOpen && "pointer-events-auto static opacity-100",
                    )}
                  >
                    {showGroupButton ? (
                      <RubatoThreadGroupMenuButton {...rubatoRow.groupMenu} compact />
                    ) : null}
`, 'replace'],
    ['      </li>\n',
      '        {rubatoRow.lines(true)}\n'],
    [`        card={detailsTooltip}
        disabled={isRenaming || snoozeMenuOpen || sortable?.isDragging || props.preview}
`,
      `        card={detailsTooltip}
        disabled={isRenaming || anyRowMenuOpen || sortable?.isDragging || props.preview}
`, 'replace'],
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
    [`                          snoozeMenuOpen && "absolute right-0 opacity-0",
                        ),
                    "flex items-center self-center justify-self-end tabular-nums text-secondary-label",
`,
      `                          anyRowMenuOpen && "absolute right-0 opacity-0",
                        ),
                    "flex items-center self-center justify-self-end tabular-nums text-secondary-label transition-opacity",
`, 'replace'],
    [`                      "pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100",
                      snoozeMenuOpen && "pointer-events-auto static opacity-100",
`,
      `                      "pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100",
                      anyRowMenuOpen && "pointer-events-auto static opacity-100",
`, 'replace'],
    [`                    ) : null}
                    {showSnoozeButton ? (
                      <SnoozeMenuButton
                        open={snoozeMenuOpen}
                        onOpenChange={setSnoozeMenuOpen}
                        onSnooze={handleSnoozePreset}
                        timestampFormat={props.timestampFormat}
                        environmentId={thread.environmentId}
                        onDismissWoke={handleDismissWoke}
                      />
                    ) : null}
                    {props.settlementSupported ? (
                      <SharedTooltipTrigger
                        side="right"
                        render={
                          <button
                            type="button"
                            aria-label={gt\`Settle thread\`}
                            onClick={handleSettleClick}
                            onPointerDown={handleActionPointerDown}
                            className="-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
`,
      `                    ) : null}
                    {showGroupButton ? (
                      <RubatoThreadGroupMenuButton {...rubatoRow.groupMenu} />
`],
    [`        </div>
      </ThreadHoverCardTrigger>
`,
      '          {rubatoRow.lines()}\n'],
  ],
};
