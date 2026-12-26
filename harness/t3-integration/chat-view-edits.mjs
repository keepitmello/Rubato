// ChatView binds upstream state to the Rubato overlays. The project rail owns
// the separate home-project slot; legacy provider handoff stays with local-agy.
const lines = (...parts) => parts.join('\n');

export const chatViewOverlays = [
  'apps/web/src/components/chat/RubatoChatSurfaces.tsx',
  'apps/web/src/components/chat/useRubatoEditedSend.ts',
  'apps/web/src/components/preview/RubatoPanel.browser.test.tsx',
  'apps/web/src/components/preview/RubatoMirror.browser.test.tsx',
];

export const chatViewEdits = {
  'apps/web/src/components/ChatView.tsx': [
    ['import { useSideChat } from "./chat/useSideChat";\n', lines(
      'import { companionComposerSettings, isCompanionThread } from "../state/rubatoCompanion";',
      'import { RubatoCompanionThreadBar } from "./chat/RubatoCompanionThreadBar";',
      'import { RubatoChatHosts, useRubatoChatSurfaces } from "./chat/RubatoChatSurfaces";',
      'import { useRubatoEditedSend } from "./chat/useRubatoEditedSend";',
      '')],
    ['      <RevertConfirmHost\n',
      '      <RubatoChatHosts threadKey={routeThreadKey} thread={activeThreadRef} server={isServerThread} embedded={embedded} />\n'],
    ['  const onCompactContext = () => {\n', lines(
      '  useRubatoEditedSend({',
      '    routeThreadKey, environmentId, activeThread, activeEnvironmentUnavailable, timelineMessages,',
      '    phase, isSendBusy, isRevertingCheckpoint, composerRef, composerDraftTarget, sendInFlightRef,',
      '    beginLocalDispatch, setThreadError, setOptimisticUserMessages, resetLocalDispatch,',
      '    persistThreadSettingsForNextTurn, localCheckoutBranchMismatch, runtimeMode, clearUsageLimitsFor,',
      '    routeThreadRef, supportsConversationRollback, createAttachmentAssetUrl, scrollToEnd,',
      '  });', '', '')],
    ['          onAddFiles={addFilesSurfaceStable}',
      '          noteTarget={activeWorkspaceRoot ? { threadRef: activeThreadRef, cwd: activeWorkspaceRoot } : undefined}\n'],
    [lines(
      '  const proactiveSubagents =',
      '    isServerThread && !embedded',
      '      ? deriveProactiveSubagentsKey({',
      '          subagents: projectedSubagents,',
      '          childSubagentShells,',
      '          reopenedRemoteTaskIds: reopenedRemoteTasks,',
      '        })',
      '      : { key: null, activeKey: null };',
      ''), lines(
      '  const { rubatoSessionState, agentPanelModel, sessionSpeedLabel, panelActions } =',
      '    useRubatoChatSurfaces(activeThreadRef, isServerThread, serverProjection?.subagents,',
      '      rightPanelOpen && activeRightPanelSurface?.kind === "agents");',
      '  // Rubato has one Agents surface. Never auto-open a second Subagents tab.',
      '  const proactiveSubagents = { key: null, activeKey: null };',
      ''), 'replace'],
    ['  deriveProactiveSubagentsKey,\n', '', 'replace'],
    ['    addSubagentsSurfaceStable,\n',
      '    // Rubato: upstream Subagents surface hidden in favor of Rubato Agents (agents-surface-edits.mjs).\n', 'replace'],
    ['      onBackToSubagents={subagentsSurfaceAvailable ? addSubagentsSurfaceStable : undefined}\n',
      '      onBackToSubagents={activeThreadRef ? panelActions.onAddAgents : undefined}\n', 'replace'],
    ['      sideChatParentPanel={sideChatParentPanel}\n', lines(
      '      agentPanelModel={agentPanelModel}',
      '      cwd={gitCwd}',
      '      onOpenThread={onOpenRelatedThreadStable}',
      '')],
    ['                                canOperateThread={canOperateThread}\n                                reportedModelSelection={reportedModelSelection}\n',
      '                                sessionSpeedLabel={sessionSpeedLabel}\n'],
    ['          onAddDevice={addDeviceSurfaceStable}\n          onAddSubagents={isServerThread ? addSubagentsSurfaceStable : undefined}\n          onAddSideChat=',
      '          onAddDevice={addDeviceSurfaceStable}\n          {...panelActions}\n          onAddSideChat=', 'replace'],

    ['                  onDeleteProjectScript={deleteProjectScriptStable}\n',
      '                  rubatoAgents={agentPanelModel}\n                  onOpenThread={onOpenRelatedThreadStable}\n'],

    [
      '          // `undefined` selects the hook\'s single app-wide key.\n          widthStorageKey={\n            settings.sharedPanelWidth ? undefined : `t3code:preview-panel-width:${activeThreadKey}`\n          }\n',
      '          // Rubato: one width for every thread (right-panel-edits.mjs).\n          widthStorageKey="rubato:right-panel-width"\n',
      'replace',
    ],

    ['  const compactDisabled = compactThreadUnavailable || isWorking || missingWorkspace !== null;\n',
      [
        '  const rubatoCompactDisabledReason = compactThreadUnavailable',
        '    ? !canOperateThread',
        '      ? "This connection cannot change threads."',
        '      : !activeProject',
        '        ? "Choose a project before compacting"',
        '        : !manualCompactionProviderAvailable',
        '          ? "Compaction is unavailable for this provider"',
        '          : "Compacting is unavailable right now"',
        '    : null;',
        '',
      ].join('\n')],
    ['    resumeCompactionTokens,\n',
      '    rubatoCache: rubatoSessionState.cache,\n    rubatoContextWindow: activeContextWindow,\n'],
    ['                                compactThreadUnavailable={compactThreadUnavailable}\n',
      [
        '                                rubatoContextWindow={activeContextWindow}',
        '                                rubatoCache={rubatoSessionState.cache}',
        '                                rubatoReserveContextRing={threadDetailLoading && isServerThread}',
        '                                rubatoCompactAvailable={manualCompactionProviderAvailable}',
        '                                rubatoCompactDisabledReason={rubatoCompactDisabledReason}',
        '',
      ].join('\n')],

    ['import { appAtomRegistry } from "../rpc/atomRegistry";\n', lines(
      'import { isStepCutRun, RubatoStepRewindComposerTag } from "./chat/RubatoStepRewind";',
      '')],
    // A run a step rewind cut continues from the card, not with T3's Resume prompt.
    [lines(
      '  const resumableRunId = isServerThread ? (serverRunState?.resumableRunId ?? null) : null;',
      ''), lines(
      '  const resumableRunId = (() => {',
      '    if (!isServerThread || serverProjection === null) return null;',
      '    const runId = serverRunState?.resumableRunId ?? null;',
      '    // Rubato: a step rewind cut this run; its card continues it (RubatoStepRewind.tsx).',
      '    return runId !== null && isStepCutRun(serverProjection.runs, runId) ? null : runId;',
      '  })();',
      ''), 'replace'],
    ['                      <ComposerSurface.Shell contextRow={showComposerContextStrip}>\n',
      '                      <RubatoStepRewindComposerTag threadKey={routeThreadKey} />\n'],

    ['            />\n          </header>\n        )}\n',
      '            />\n          </header>\n        )}\n'
      + '        <RubatoCompanionThreadBar environmentId={activeThread.environmentId} threadId={activeThread.id} />\n',
      'replace'],
    // A companion's room sends during its work as a steer, whatever Settings › Chat says
    // (companionComposerSettings, user item 6b6a88c5).
    ['                              settings={settings}\n',
      '                              settings={companionComposerSettings(settings, activeThread?.id)}\n',
      'replace'],
    // Segno's thread has no workspace or version control of its own: the floating thread details
    // (workspace, open in editor, branch, publish, changes), the hosts beside it and the button
    // that toggles them stay out of Segno's space (user 2026-10-21). Every other thread keeps
    // them. v0.1.11 renders the panel outside the `embedded` guard.
    ['            {embedded ? null : (\n',
      '            {embedded || rubatoCompanionOverlay ? null : (\n',
      'replace'],
    ['      showThreadPanelControl={!inlineRightPanelOwnsTitleBar}\n',
      '      showThreadPanelControl={!inlineRightPanelOwnsTitleBar && !rubatoCompanionOverlay}\n',
      'replace'],
    // Companion rooms never open an inline coding right panel: attachments and HTML previews float
    // in a right overlay drawer over the companion stage and records panel (RubatoCompanionOverlayDrawer),
    // leaving the chat column untouched and keeping ordinary panel toggle buttons out of the title bar.
    ['  const rightPanelPresent = rightPanelPresence.present;\n'
        + '  const rightPanelControlsInPanel =\n'
        + '    shouldUsePlanSidebarSheet && rightPanelPresent && rightPanelOpen;\n'
        + '  const rightPanelControlsAtRoot = rightPanelPresent && !shouldUsePlanSidebarSheet;\n',
      '  const rightPanelPresent = rightPanelPresence.present;\n'
        + '  const rubatoCompanionOverlay = isCompanionThread(activeThread?.id ?? "");\n'
        + '  const rightPanelControlsInPanel =\n'
        + '    shouldUsePlanSidebarSheet && rightPanelPresent && rightPanelOpen && !rubatoCompanionOverlay;\n'
        + '  const rightPanelControlsAtRoot =\n'
        + '    rightPanelPresent && !shouldUsePlanSidebarSheet && !rubatoCompanionOverlay;\n',
      'replace'],
    ['  const rightPanelMaximized =\n'
        + '    !embedded && canMaximizeRightPanel && rightPanelState.maximized === true;\n'
        + '  const inlineRightPanelOwnsTitleBar = rightPanelOpen && !shouldUsePlanSidebarSheet;\n',
      '  const rightPanelMaximized =\n'
        + '    !embedded && !rubatoCompanionOverlay && canMaximizeRightPanel && rightPanelState.maximized === true;\n'
        + '  const inlineRightPanelOwnsTitleBar =\n'
        + '    rightPanelOpen && !shouldUsePlanSidebarSheet && !rubatoCompanionOverlay;\n',
      'replace'],
    ['  const panelLayoutControls = (\n', '  const panelLayoutControls = rubatoCompanionOverlay ? null : (\n', 'replace'],
    ['        <ChatRightPanel\n          ref={rightPanelTabsRef}\n          threadRef={activeThreadRef}\n          sheet={shouldUsePlanSidebarSheet}\n',
      '        <ChatRightPanel\n          ref={rightPanelTabsRef}\n          threadRef={activeThreadRef}\n          sheet={shouldUsePlanSidebarSheet}\n          companionOverlay={rubatoCompanionOverlay}\n',
      'replace'],
    // Segno's thread is a chat room (chat/RubatoSegnoChat.tsx, user f38c36a6): it reads the same
    // timeline as the ordinary one and draws it as bubbles. Every other thread keeps the timeline.
    // Its rewind is the timeline's own, with files left as they are (user f8828a9f): straight to
    // the confirmed revert, no dialog. Its pencil edit answers to the thread's edit host
    // (RubatoMessageEdit.tsx, user 97580a28). v0.1.11 resolves the entries inside
    // chat/ThreadTimeline.tsx, so ChatView names the room here and ThreadTimeline draws it.
    ['                <ThreadTimeline\n                  turnNavigationRef={turnNavigationRef}\n                  pendingApprovals={pendingApprovals}\n',
      '                <ThreadTimeline\n'
        + '                  rubatoSegno={\n'
        + '                    rubatoCompanionOverlay\n'
        + '                      ? {\n'
        + '                          threadId: activeThread.id,\n'
        + '                          threadKey: routeThreadKey,\n'
        + '                          scrollToEndClearance,\n'
        + '                          onRewind: (messageId) => onConfirmRevertStable(0, messageId, false),\n'
        + '                        }\n'
        + '                      : null\n'
        + '                  }\n'
        + '                  turnNavigationRef={turnNavigationRef}\n'
        + '                  pendingApprovals={pendingApprovals}\n',
      'replace'],
    // The room floats its own "Scroll to end", from its own scroll (RubatoSegnoChat.tsx).
    ['              {showScrollToBottom && !isThreadFindActive && (\n',
      '              {showScrollToBottom && !isThreadFindActive && !rubatoCompanionOverlay && (\n',
      'replace'],

  ],
};
