// The project rail and the project-aware home (intent sidebar-rail-home).
//
// T3's new sidebar is one time-ordered list; the legacy tree groups by project
// but loses recency. Rubato keeps the new sidebar and adds a rail to its left:
//
// - The rail (sidebar/RubatoProjectRail.tsx): app controls only. Home, one
//   Projects button whose window lists projects by name and edits the list
//   (sidebar/RubatoProjectPicker.tsx), narrowing the thread list through the
//   scope key T3's own project filter already persists
//   (uiStateStore.sidebarProjectScopeKeys, one key from the rail); then the
//   pages (scheduled tasks,
//   memory, pull requests, usage, settings), which replace the sidebar's
//   footer row. AppSidebarLayout places it before the sidebar and moves the
//   fixed sidebar one rail to the right; collapsing the sidebar leaves the
//   rail. The rail shows wherever the sidebar does.
// - The Recent box (sidebar/RubatoRecentBox.tsx): while one project is
//   selected, the head of the all-projects inbox stays in the sidebar, as many
//   rows as the client setting rubatoRecentLimit. It and the project's title
//   are sections of the thread list (sidebar-blocks-edits.mjs); only an empty
//   list shows them here, above where the list would be.
// - The home filter (sidebar/RubatoHomeProjectFilter.tsx): with no project
//   selected, a button beside Add project checks which projects the
//   all-projects list shows. Unchecked ones leave that list and the Recent
//   box; pinned threads and search keep them.
// - The home row (chat/RubatoHomeProjects.tsx): on the new-thread screen, the
//   project tabs and the selected project's newest threads along the bottom,
//   inside the composer's width; the composer stays centered. Off by default:
//   the client setting rubatoHomeProjects turns it on (Settings > Threads &
//   Projects, settings/RubatoHomeProjectsSetting.tsx).
// - New thread inside a project: while the list is narrowed to one project,
//   the sidebar's new-thread button and chat.new open the thread in that
//   project instead of the "New thread in..." picker
//   (rubatoProjectRail.logic.ts scopedNewThreadProjectRef). Shift+click and
//   chat.newLocal keep T3's "current thread's project".
// - Memory and Scheduled Tasks leave Settings for their own pages
//   (routes/memory.tsx, routes/scheduled.tsx; the route tree in
//   route-tree-edits.mjs). Their Settings addresses redirect there. The nav
//   lists what settingsSearch lists, so these never appear in it; upstream's
//   own Settings > Scheduled tasks page now shares that address and stays in
//   the nav (a UX decision, not this module's).
//
// The project window and the home tabs share one project list (sidebar/rubatoProjectList.ts),
// whose order every other project list follows too (project-order-edits.mjs).
export const projectRailOverlays = [
  'apps/web/src/components/chat/RubatoSegnoSidebar.tsx',
  'apps/web/src/components/settings/RubatoScheduleSettings.test.tsx',
  'apps/web/src/components/sidebar/rubatoProjectRail.logic.ts',
  'apps/web/src/components/sidebar/rubatoProjectRail.logic.test.ts',
  'apps/web/src/components/sidebar/rubatoProjectList.ts',
  'apps/web/src/components/sidebar/RubatoProjectRail.tsx',
  'apps/web/src/components/sidebar/rubatoCompanionRailAction.ts',
  'apps/web/src/components/sidebar/RubatoProjectPicker.tsx',
  'apps/web/src/components/sidebar/RubatoScopeLabel.tsx',
  'apps/web/src/components/sidebar/RubatoThreadLine.tsx',
  'apps/web/src/components/sidebar/RubatoRecentBox.tsx',
  'apps/web/src/components/sidebar/RubatoHomeProjectFilter.tsx',
  'apps/web/src/components/sidebar/RubatoSidebarStability.browser.test.tsx',
  'apps/web/src/components/chat/RubatoHomeProjects.tsx',
  'apps/web/src/components/chat/RubatoHomeProjects.browser.test.tsx',
  'apps/web/src/components/settings/RubatoHomeProjectsSetting.tsx',
  'apps/web/src/components/settings/RubatoHomeProjectsSetting.test.ts',
  'apps/web/src/components/RubatoStandalonePage.tsx',
  'apps/web/src/routes/memory.tsx',
  'apps/web/src/routes/scheduled.tsx',
];

export const projectRailEdits = {
  // The fixed sidebar starts at --sidebar-offset-left instead of the window edge.
  // Collapsed, it parks a full width off-screen as upstream's does, not at
  // offset - width: that left its last 52px behind the rail, and the rail's
  // translucent window material showed the thread list's times and icons
  // through the rail's own buttons. Unset, the offset is 0 and the sidebar
  // behaves as upstream's.
  'apps/web/src/components/ui/sidebar.tsx': [
    [
      '              ? "left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]"\n',
      '              ? "left-[var(--sidebar-offset-left,0px)] group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]"\n',
      'replace',
    ],
    [
      '        container.style.left = restorePending ? "0px" : `${-width}px`;\n',
      '        container.style.left = restorePending ? "var(--sidebar-offset-left, 0px)" : `${-width}px`;\n',
      'replace',
    ],
    [
      '      className="fixed top-1/2 left-[8px] z-41 h-16 w-[16px] -translate-y-1/2 [-webkit-app-region:no-drag]"\n',
      '      className="fixed top-1/2 left-[calc(var(--sidebar-offset-left,0px)+8px)] z-41 h-16 w-[16px] -translate-y-1/2 [-webkit-app-region:no-drag]"\n',
      'replace',
    ],
    [
      '      if (canCollapse) sidebarContainer.style.left = collapsePending ? `${-value}px` : "0px";\n',
      '      if (canCollapse) sidebarContainer.style.left = collapsePending ? `${-value}px` : "var(--sidebar-offset-left, 0px)";\n',
      'replace',
    ],
  ],
  'apps/web/src/components/AppSidebarLayout.tsx': [
    ['import { SidebarBrandWidthProbe } from "./sidebar/SidebarChrome";\n',
      'import { RubatoThreadSidebar, useThreadSidebarShown } from "./chat/RubatoSegnoSidebar";\nimport { RubatoProjectRail, RUBATO_RAIL_TITLEBAR_STYLE } from "./sidebar/RubatoProjectRail";\nimport { useSectionScaleFactor } from "./sidebar/RubatoSectionScale";\n'],
    [
      '  const sidebarMaximumWidth = resolveThreadSidebarMaximumWidth(viewportWidth, sidebarMinimumWidth);\n',
      '  const showThreadSidebar = useThreadSidebarShown(showSidebar, viewportWidth);\n  const railScale = useSectionScaleFactor("rail");\n  const railOffset = showSidebar && viewportWidth >= 768 ? Math.ceil(52 * railScale) : 0;\n  const sidebarMaximumWidth = resolveThreadSidebarMaximumWidth(viewportWidth - railOffset, sidebarMinimumWidth);\n',
      'replace',
    ],
    [
      '                shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) =>\n                  nextWidth <= currentWidth ||\n                  wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,\n',
      '                shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) => {\n                  const railWidth = wrapper.querySelector<HTMLElement>("[data-rubato-rail]")?.getBoundingClientRect().width ?? 0;\n                  return (\n                    nextWidth <= currentWidth ||\n                    wrapper.clientWidth - railWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH\n                  );\n                },\n',
      'replace',
    ],
    // v0.1.11 keeps one sidebar (the legacy tree is gone), so the rail needs no
    // switch; it follows the sidebar itself.
    ['    ...windowControlsInsetStyle,\n', '    ...(showSidebar ? RUBATO_RAIL_TITLEBAR_STYLE : {}),\n'],
    [
      '        className="h-dvh! min-h-0!"\n',
      '        className={cn("h-dvh! min-h-0!", showSidebar && "md:[--sidebar-offset-left:52px]")}\n',
      'replace',
    ],
    [
      '            <Sidebar\n              side="left"\n',
      '            <RubatoProjectRail />\n            <RubatoThreadSidebar shown={showThreadSidebar}>\n            <Sidebar\n              side="left"\n',
      'replace',
    ],
    ['            </Sidebar>\n', '            </Sidebar>\n            </RubatoThreadSidebar>\n', 'replace'],
    ['        <SidebarControl showSidebar={showSidebar} />\n', '        <SidebarControl showSidebar={showThreadSidebar} />\n', 'replace'],
  ],
  // The rail carries Settings, Pull Requests and Usage; the footer row would
  // repeat them. Phones have no rail, so their sheet keeps the row.
  'apps/web/src/components/sidebar/SidebarChrome.tsx': [
    [
      '  const { isMobile, setOpenMobile } = useSidebarMobile();\n',
      '  const { isMobile, setOpenMobile } = useSidebarMobile();\n  const rubatoRailShown = !isMobile; // the rail replaces this row (project-rail-edits.mjs)\n',
      'replace',
    ],
    ['      {isOnUtilityPage ? (\n', '      {rubatoRailShown ? null : isOnUtilityPage ? (\n', 'replace'],
  ],
  // The Recent box folds running threads into the Working shelf as the sidebar does
  // (sidebar/rubatoProjectRail.logic.ts reads the sidebar's own logic module).
  'apps/web/src/components/Sidebar.logic.ts': [
    ['import { THREAD_STATUS_TEXT } from "@t3tools/client-runtime/state/thread-activity-announcement";\n',
      'import { THREAD_STATUS_TEXT } from "@t3tools/client-runtime/state/thread-activity-announcement";\nexport { isThreadWorking as isSidebarThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";\n',
      'replace'],
  ],
  'apps/web/src/components/chat/DraftHeroHeadline.tsx': [
    ['import { InlineButton } from "../ui/button";\n', 'import { Button, InlineButton } from "../ui/button";\n', 'replace'],
    ['            <InlineButton\n              tone="muted"\n', '            <Button variant="ghost" size="sm"\n', 'replace'],
    ['          <T>or start without a project</T>\n', '          <T>Start without a project</T>\n', 'replace'],
  ],
  'apps/web/src/components/BranchToolbar.tsx': [
    ['      {showGitControls ? (\n        <div className="contents @xl/composer-surface:hidden">\n',
      '      {!isServerThread && !activeProject.isScratch && showGitControls && (\n        <span translate="no" title={activeProject.title} className="min-w-0 max-w-[25%] truncate font-medium text-foreground">{activeProject.title}</span>\n      )}\n      {showGitControls ? (\n        <div className="contents @xl/composer-surface:hidden">\n', 'replace'],
  ],
  'apps/web/src/components/ChatView.tsx': [
    ['import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";\n',
      'import { RubatoHomeProjects } from "./chat/RubatoHomeProjects";\n'],
    // The optional row shares the hero flex column (rubatoPolish.css).
    ['              <div ref={draftHeroTransitionGroupRef} className="chat-composer-lane w-full">\n',
      [
        '              {isDraftHeroState ? (',
        '                <RubatoHomeProjects draftId={draftId} activeProjectRef={activeProjectRef} />',
        '              ) : null}',
        '',
      ].join('\n')],
  ],
  // chat.new follows the sidebar's new-thread button: inside the selected
  // project it opens the thread there. v0.1.11 moved the command out of the
  // route into the chat route's command installer.
  'apps/web/src/shortcuts/chatRouteCommands.ts': [
    [
      'import { useUiStateStore } from "../uiStateStore";\n',
      'import { scopedNewThreadProjectRef } from "../components/sidebar/rubatoProjectRail.logic";\n',
    ],
    [
      '  const claim = (event: KeyboardEvent) => {\n',
      [
        '  // Rubato: the one project the rail narrows the list to (project-rail-edits.mjs).',
        '  const readRubatoScopedProjectGroup = (excludedEnvironmentIds: ReadonlySet<EnvironmentId>) => {',
        '    const keys = useUiStateStore.getState().sidebarProjectScopeKeys;',
        '    if (keys.length === 0) return null;',
        '    const scoped = readProjectGroups(excludedEnvironmentIds).filter(',
        '      (group) => !group.archived && keys.includes(group.projectKey),',
        '    );',
        '    return scoped.length === 1 ? (scoped[0] ?? null) : null;',
        '  };',
        '  const claim = (event: KeyboardEvent) => {',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '        const groups = readProjectGroups(excludedEnvironmentIds);\n',
      [
        '        // Rubato: inside the selected project, open the thread there instead',
        '        // of asking which project (project-rail-edits.mjs).',
        '        const rubatoContext = readThreadContext();',
        '        const rubatoScopedRef = scopedNewThreadProjectRef({',
        '          group: readRubatoScopedProjectGroup(excludedEnvironmentIds),',
        '          contextProjectRef: rubatoContext.activeThread ?? rubatoContext.activeDraftThread ?? null,',
        '        });',
        '        if (rubatoScopedRef !== null) {',
        '          claim(event);',
        '          void handleNewThread(rubatoScopedRef);',
        '          return;',
        '        }',
        '        const groups = readProjectGroups(excludedEnvironmentIds);',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  // The home row's switch, off until turned on, and how many rows Recent
  // shows (1-15, sidebar/rubatoSidebarBlocks.ts clamps it): device settings.
  'packages/contracts/src/settings.ts': [
    ['  composerRichTextEnabled: Schema.Boolean.pipe(',
      '  // Rubato: the project row on the new-thread screen (project-rail-edits.mjs).\n'
        + '  rubatoHomeProjects: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),\n'
        + '  // Rubato: how many threads the Recent box shows (project-rail-edits.mjs).\n'
        + '  rubatoRecentLimit: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(5))),\n'],
  ],
};
