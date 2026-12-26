// Thin literal seams against the pinned T3 sources. Imported only by sidebar-integration-edits.
// Bulk context menu logic lives in rubatoSidebarActions.ts; quick row buttons live in useRubatoThreadRow.tsx.
export const sidebarActionEdits = [
  ['import { discardComposerDraft } from "../lib/discardComposerDraft";\n',
    'import { uiText } from "../rubatoI18n";\n'],
  ['  const snoozeThreads = async (\n',
    `  const setSidebarWatchLater = useStableCallback(async (ref: ScopedThreadRef, watchLater: boolean) => {
    if (!checkThreadOperations([ref], undefined, messages)) return;
    const result = await updateThreadMetadata({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, watchLater },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(stackedThreadToast({
        type: "error",
        title: uiText("Failed to update Watch Later"),
        description: thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt\`An error occurred.\`,
      }));
    }
  });

`],
  [`      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
`,
    `      if (true as boolean) return showRubatoMultiSelectMenu({
        api,
        position,
        source,
        threadKeys,
        selectedThreads,
        count,
        messages,
        confirmThreadArchive,
        archiveFailedTitle: gt\`Failed to archive threads\`,
        fallbackErrorDescription: gt\`An error occurred.\`,
        getThread: (key) => threadByKeyRef.current.get(key),
        isSettled: (key) => settledThreadKeysRef.current.has(key),
        canOperateThreads,
        checkThreadOperations,
        joinableGroups,
        setThreadGroups,
        openThreadGroupDialog,
        ungrouped,
        settleThreads,
        attemptUnsettle,
        attemptPin,
        attemptUnpin,
        setSidebarWatchLater,
        archiveThread,
        removeFromSelection,
        clearSelection,
      });
`],
  ['        const isPinned = thread.pinnedAt != null;\n',
    `        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some((ref) =>
            ref.environmentId === thread.environmentId && ref.projectId === thread.projectId),
        );
`],
  [`                isSnoozed,
                canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
                isRegeneratingTitle,
`,
    `                hasPath: !!threadWorkspacePath,
                hasProject: !!projectGroup,
`, 'replace'],
  ['                hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),\n',
    '', 'replace'],
  [`                  snooze: configLoaded,
                  pinning: configLoaded,
                  titleRegeneration: configLoaded,
                },
                snoozePresets,
                confirmsDelete: confirmThreadDelete,
`,
    `                  pinning: configLoaded,
                },
`, 'replace'],
  ['        if (clicked.value?.startsWith("snooze:")) {\n',
    `        if (handleCompanionAction(thread, clicked.value, () => {
          toastManager.add({ type: "error", title: gt\`Could not update companion alerts\` });
        })) return;
        if (clicked.value === "watch-later" || clicked.value === "remove-watch-later") {
          return setSidebarWatchLater(threadRef, clicked.value === "watch-later");
        }
        if (clicked.value === "project-settings") {
          if (projectGroup) openProjectSettings(projectGroup, {
            environmentId: thread.environmentId, projectId: thread.projectId,
          });
          return;
        }
`],
  ['                            onSnooze={(choice) => void snoozeThreads(outline.members, choice)}\n',
    `                            onWatchLater={(watchLater) => {
                              if (!checkThreadOperations(outline.members, undefined, messages)) return;
                              for (const member of outline.members)
                                void setSidebarWatchLater(scopeThreadRef(member.environmentId, member.id), watchLater);
                            }}
`],
  ['                          onSnooze={attemptSnooze}\n',
    '                          onWatchLater={setSidebarWatchLater}\n'],
];

export const rowActionEdits = [
  ['  onSettle: (threadRef: ScopedThreadRef) => void;\n',
    '  onWatchLater?: (threadRef: ScopedThreadRef, watchLater: boolean) => void;\n'],
  [`  const handleDoubleClick = (event: ReactMouseEvent) => {
    if (
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
`,
    `  const handleDoubleClick = (event: ReactMouseEvent) => {
    if (
      props.preview ||
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
`, 'replace'],
  ['    if ((event.target as HTMLElement).closest("button, a, input")) return;\n',
    '    event.stopPropagation();\n', 'replace'],
  [`  const hasStatusSlotControls = props.settlementSupported || showSnoozeButton || hasUnsentDraft;
  const jumpHintLabel = snoozeMenuOpen ? null : props.jumpLabel;
`,
    `  const rubatoRow = useRubatoThreadRow(thread, props.navigationParent === "shelf:working");
  const hasStatusSlotControls = canTriageThread && props.settlementSupported && !!props.onWatchLater && !props.preview && !isRenaming;
  const jumpHintLabel = props.jumpLabel;
  const quickActions = hasStatusSlotControls ? (
    <RubatoQuickActions
      thread={thread}
      threadRef={threadRef}
      canOperateThread={canOperateThread}
      settled={variantAction === "unsettle"}
      onWatchLater={props.onWatchLater}
      onSettleClick={handleSettleClick}
      onUnsettleClick={handleUnsettleClick}
      onActionPointerDown={handleActionPointerDown}
    />
  ) : null;
`, 'replace'],
  [`      )}
      dir={textDirection(thread.title)}
    >
      {thread.title}
`,
    `      )}
      onDoubleClick={handleDoubleClick}
      dir={textDirection(thread.title)}
    >
      {thread.title}
`, 'replace'],
  [`    const hoverControlRenders =
      variantAction === "unsnooze"
        ? props.snoozeSupported
        : props.settlementSupported || (variantAction !== "unsettle" && showSnoozeButton);
`,
    '    const hoverControlRenders = hasStatusSlotControls;\n', 'replace'],
  [`              onPointerDown={intentPrefetch.onPointerDown}
              onDoubleClick={handleDoubleClick}
`,
    '              onPointerDown={intentPrefetch.onPointerDown}\n', 'replace'],
  ['                    snoozeMenuOpen && "pointer-events-none absolute right-0 opacity-0",\n',
    `                    hasStatusSlotControls &&
                      "group-any-hover/sidebar-row:pointer-events-none group-any-hover/sidebar-row:absolute group-any-hover/sidebar-row:right-0 group-any-hover/sidebar-row:opacity-0",
`, 'replace'],
  ['                {!hoverControlRenders ? null : variantAction === "unsnooze" ? (\n',
    `                {quickActions}
                {true || !hoverControlRenders ? null : variantAction === "unsnooze" ? (
`, 'replace'],
  [`            onPointerDown={intentPrefetch.onPointerDown}
            onDoubleClick={handleDoubleClick}
`,
    '            onPointerDown={intentPrefetch.onPointerDown}\n', 'replace'],
  ['                    "flex items-center self-center justify-self-end tabular-nums text-secondary-label",\n',
    '                    "flex items-center self-center justify-self-end tabular-nums text-secondary-label transition-opacity",\n', 'replace'],
  [`                {hasStatusSlotControls ? (
                  <span
`,
    `                {quickActions}
                {false && hasStatusSlotControls ? (
                  <span
`, 'replace'],
  ['    props.pinningSupported && canOperateThread && !sortable?.isDragging ? (\n',
    '    false && props.pinningSupported && canOperateThread && !sortable?.isDragging ? (\n', 'replace'],
];
