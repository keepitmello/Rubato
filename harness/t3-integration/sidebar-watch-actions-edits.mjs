// Literal anchors against the pinned T3 sources. Imported only by sidebar-integration-edits.
export const sidebarActionEdits = [
    [`import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
`,
      "import { uiText } from \"../rubatoI18n\";\n", 'replace'],
    ["  canSnooze,\n",
      "", 'replace'],
    ["  getThreadKeysToDeselectAfterDelete,\n",
      "", 'replace'],
    ["  useAcknowledgeThreadWoke,\n",
      "", 'replace'],
    ["  canMarkLatestRunUnread,\n",
      "", 'replace'],
    [`  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
`,
      "", 'replace'],
    [`  pickSnoozePreset,
  resolveSnoozePresets,
`,
      "", 'replace'],
    ["import { titleRegenerationToast } from \"./threadTitleRegenerationToast\";\n",
      "", 'replace'],
    ["  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);\n",
      "", 'replace'],
    ["    markThreadUnread,\n",
      "", 'replace'],
    ["    deleteThread,\n",
      "", 'replace'],
    [`  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
`,
      "", 'replace'],
    ["  const acknowledgeWoke = useAcknowledgeThreadWoke();\n",
      "", 'replace'],
    [`  const snoozeThreads = async (
    selectedThreads: readonly EnvironmentThreadShell[],
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => {
    if (!checkThreadOperations(selectedThreads, true)) return;
    const coSnoozingKeys = new Set(selectedThreads.map(threadShellKey));
    clearSelection();
    const outcomes = await Promise.all(
      selectedThreads.map(async (thread) => {
        const threadRef = scopeThreadRef(thread.environmentId, thread.id);
        const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
        return { outcome, threadRef };
      }),
    );
    const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
      outcome.status === "success" ? [threadRef] : [],
    );
    const failures = outcomes.flatMap(({ outcome }) =>
      outcome.status === "failure" ? [outcome.error] : [],
    );

    if (failures.length > 0) {
      const firstError = failures[0];
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title:
            snoozedThreadRefs.length > 0
              ? gt\`\${plural(
                  { count: failures.length },
                  {
                    one: part\`Failed to snooze \${{ count: failures.length }} thread\`,
                    other: part\`Failed to snooze \${{ count: failures.length }} threads\`,
                  },
                )}\`
              : gt\`Failed to snooze threads\`,
          description: thrownErrorMessage(firstError, m) ?? gt\`An error occurred.\`,
        }),
      );
    }
  };

`,
      `  const setSidebarWatchLater = useStableCallback(async (ref: ScopedThreadRef, watchLater: boolean) => {
    if (!checkThreadOperations([ref])) return;
    const result = await updateThreadMetadata({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, watchLater },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(stackedThreadToast({
        type: "error",
        title: uiText("Failed to update Watch Later"),
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt\`An error occurred.\`,
      }));
    }
  });

`, 'replace'],
    ["      const selectionNow = new Date();\n",
      "", 'replace'],
    [`      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem({
        supportedCount: titleRegenerationThreads.length,
        actionableCount: regeneratableTitleThreads.length,
      });
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem({
        pinnedCount: pinnedSelectedThreads.length,
      });
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun) && threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
      );
      const groups = joinableGroups(selectedThreads);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          // Same groups as the single-thread menu: status, edit and organize, remove.
          joinMenuGroups([
            [
              ...(unpinMenuItem
                ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
                : []),
              ...(canSnoozeSelection
                ? [
                    {
                      id: "snooze",
                      label: gt\`Snooze (\${{ count }})\`,
                      disabled: !canOperateThreads(selectedThreads, true),
                      children: [
                        ...snoozePresets.map((preset) => ({
                          id: \`snooze:\${preset.id}\`,
                          label: preset.label,
                          detail: preset.whenLabel,
                          disabled: !canOperateThreads(selectedThreads, true),
                        })),
                        {
                          id: "snooze:custom",
                          label: gt\`Custom…\`,
                          separatorBefore: snoozePresets.length > 0,
                          disabled: !canOperateThreads(selectedThreads, true),
                        },
                      ],
                    },
                  ]
                : []),
              {
                id: "settle",
                label: gt\`Settle (\${{ count: settlingThreads.length }})\`,
                disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
              },
              ...(markUnreadThreads.length > 0
                ? [
                    {
                      id: "mark-unread",
                      label: gt\`Mark unread (\${{ count: markUnreadThreads.length }})\`,
                    },
                  ]
                : []),
            ],
            [
              ...(titleRegenerationMenuItem
                ? [
                    {
                      ...titleRegenerationMenuItem,
                      disabled:
                        titleRegenerationMenuItem.disabled ||
                        !canOperateThreads(regeneratableTitleThreads),
                    },
                  ]
                : []),
              ...(groups
                ? buildGroupMenuItems({
                    grouped: selectedThreads.some((thread) => thread.group),
                    groups,
                    disabled: !canOperateThreads(selectedThreads),
                  })
                : []),
            ],
            [
              {
                id: "delete",
                label: gt\`Delete (\${{ count }})\`,
                destructive: true,
                disabled: !canOperateThreads(selectedThreads),
              },
            ],
          ]),
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value))
      )
        return;
`,
      `      const allSettled = selectedThreads.every((thread) => settledThreadKeysRef.current.has(threadShellKey(thread)));
      const allWatching = selectedThreads.every((thread) => thread.watchLater);
      const allPinned = selectedThreads.every((thread) => thread.pinnedAt != null);
      const canChange = canOperateThreads(selectedThreads);
      const canArchive = (thread: EnvironmentThreadShell) => threadRuntimeCanArchive(thread.runtime);
      const label = (action: string) => \`\${uiText(action)} (\${count})\`;
      const groups = joinableGroups(selectedThreads);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          joinMenuGroups<string>([
            [
              { id: allSettled ? "unsettle" : "settle", label: label(allSettled ? "Un-settle" : "Settle"), disabled: !canOperateThreads(selectedThreads, true) },
              { id: "watch-later", label: label(allWatching ? "Remove from Watch Later" : "Watch Later"), disabled: !canChange },
              { id: allPinned ? "unpin" : "pin", label: label(allPinned ? "Unpin" : "Pin"), disabled: !canChange },
            ],
            groups ? buildGroupMenuItems({
              grouped: selectedThreads.some((thread) => thread.group), groups, disabled: !canChange,
            }) : [],
            [{ id: "archive", label: label("Archive"), disabled: !canChange || !selectedThreads.every(canArchive) }],
          ]),
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      if (!checkThreadOperations(selectedThreads, isThreadTriageAction(clicked.value))) return;
`, 'replace'],
    [`      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
              );
        if (preset) {
          await snoozeThreads(selectedThreads, preset);
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt\`\${plural(
                { count },
                {
                  one: part\`Delete \${{ count }} thread?\`,
                  other: part\`Delete \${{ count }} threads?\`,
                },
              )}\`,
              gt\`This permanently clears conversation history for these threads.\`,
            ].join("\\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt\`Failed to delete threads\`,
            description: thrownErrorMessage(firstError, m) ?? gt\`An error occurred.\`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
`,
      `      if (clicked.value === "archive") {
        if (confirmThreadArchive) {
          const confirmed = await settlePromise(() => api.dialogs.confirm(\`\${label("Archive")}?\`));
          if (confirmed._tag === "Failure" || !confirmed.value) return;
        }
        // A run can start while the menu or confirmation is open. Never fall back to delete.
        for (const key of threadKeys) {
          const thread = threadByKeyRef.current.get(key);
          if (!thread || !canArchive(thread) || !checkThreadOperations([thread])) continue;
          const result = await archiveThread(scopeThreadRef(thread.environmentId, thread.id), {
            onArchived: () => removeFromSelection([key]),
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            toastManager.add(stackedThreadToast({
              type: "error", title: gt\`Failed to archive threads\`,
              description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt\`An error occurred.\`,
            }));
          }
        }
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(threadKeys.filter((key) => !settledThreadKeysRef.current.has(key)));
      } else {
        for (const key of threadKeys) {
          const thread = threadByKeyRef.current.get(key);
          if (!thread) continue;
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          if (clicked.value === "unsettle") attemptUnsettle(ref);
          if (clicked.value === "pin" && !thread.pinnedAt) attemptPin(ref);
          if (clicked.value === "unpin") attemptUnpin(ref);
          if (clicked.value === "watch-later" && !!thread.watchLater === allWatching)
            void setSidebarWatchLater(ref, !allWatching);
        }
      }
      clearSelection();
`, 'replace'],
    [`          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
`,
      "", 'replace'],
    [`        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
        );
`,
      `        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some((ref) =>
            ref.environmentId === thread.environmentId && ref.projectId === thread.projectId),
        );
`, 'replace'],
    [`              isSnoozed,
              canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
              isRegeneratingTitle,
`,
      `              hasPath: !!threadWorkspacePath,
              hasProject: !!projectGroup,
`, 'replace'],
    ["              hasCompletedRun: canMarkLatestRunUnread(thread.latestRun),\n",
      "", 'replace'],
    [`                snooze: configLoaded,
                pinning: configLoaded,
                titleRegeneration: configLoaded,
              },
              snoozePresets,
              confirmsDelete: confirmThreadDelete,
`,
      `                pinning: configLoaded,
              },
`, 'replace'],
    [`        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
`,
      `        if (handleCompanionAction(thread, clicked.value, () => {
          toastManager.add({ type: "error", title: gt\`Could not update companion alerts\` });
        })) return;
`, 'replace'],
    [`          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
`,
      `          case "watch-later":
          case "remove-watch-later":
            return setSidebarWatchLater(threadRef, clicked.value === "watch-later");
          case "project-settings":
            if (projectGroup) openProjectSettings(projectGroup, {
              environmentId: thread.environmentId, projectId: thread.projectId,
            });
            return;
`, 'replace'],
    [`          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast([
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ]);
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
`,
      "", 'replace'],
    [`          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt\`Delete thread "\${{ title: thread.title }}"?\`,
                    gt\`This permanently clears conversation history for this thread.\`,
                  ].join("\\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt\`Failed to delete thread\`,
                  description: thrownErrorMessage(error, m) ?? gt\`An error occurred.\`,
                }),
              );
              return;
            }
            return;
          }
`,
      "", 'replace'],
    [`                            onSnooze={(choice) => void snoozeThreads(outline.members, choice)}
                            onWake={() => {
                              if (!checkThreadOperations(outline.members, true)) return;
                              for (const member of outline.members)
                                attemptUnsnooze(scopeThreadRef(member.environmentId, member.id));
                            }}
`,
      `                            onWatchLater={(watchLater) => {
                              if (!checkThreadOperations(outline.members)) return;
                              for (const member of outline.members)
                                void setSidebarWatchLater(scopeThreadRef(member.environmentId, member.id), watchLater);
                            }}
`, 'replace'],
    [`                          onSnooze={attemptSnooze}
                          onUnsnooze={attemptUnsnooze}
                          onUnpin={attemptUnpin}
                          onAcknowledgeWoke={acknowledgeWoke}
`,
      "                          onWatchLater={setSidebarWatchLater}\n", 'replace'],
];

export const rowActionEdits = [
    ["import { discardComposerDraft } from \"../../lib/discardComposerDraft\";\n",
      "import { uiText } from \"../../rubatoI18n\";\n", 'replace'],
    ["import { requestCustomSnooze } from \"../customSnoozeDialogStore\";\n",
      "", 'replace'],
    ["import { useDeadlinePassed } from \"~/hooks/useDeadline\";\n",
      "", 'replace'],
    [`import {
  canSnooze,
  hasQueuedTurnStart,
  QUEUED_TURN_START_GRACE_MS,
} from "@t3tools/client-runtime/state/thread-settled";
`,
      "", 'replace'],
    ["  ClockIcon,\n",
      "  BookmarkIcon,\n", 'replace'],
    ["  XIcon,\n",
      "", 'replace'],
    ["import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from \"../Sidebar.snooze\";\n",
      "import type { SnoozePreset } from \"../Sidebar.snooze\";\n", 'replace'],
    ["import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from \"../ui/menu\";\n",
      "", 'replace'],
    [`function SnoozeMenuButton(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  timestampFormat: TimestampFormat;
  environmentId: EnvironmentId;
  /** Set while the thread shows Woke: the button turns into the Woke alarm and the menu leads with Dismiss. */
  onDismissWoke: (() => void) | null;
}) {
  const { open, onOpenChange, onSnooze, timestampFormat, environmentId, onDismissWoke } = props;
  const gt = useGT();
  const messages = useMessages();
  const presets = open
    ? // oxlint-disable-next-line react/purity -- Presets are resolved only while the menu is open, so each opening reads a fresh time.
      resolveSnoozePresets(new Date(), timestampFormat, environmentId, messages)
    : [];
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label={onDismissWoke ? gt\`Woke from snooze\` : gt\`Snooze thread\`}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                className={cn(
                  "inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs",
                  onDismissWoke
                    ? "text-info-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              />
            }
          />
        }
        label={onDismissWoke ? gt\`Woke from snooze\` : <T>Snooze thread</T>}
      >
        {onDismissWoke ? (
          <AlarmClockFilledIcon className="size-3" />
        ) : (
          <ClockIcon className="size-3" />
        )}
      </SharedTooltipTrigger>
      <MenuPopup side="bottom" align="end">
        {onDismissWoke ? (
          <>
            <MenuItem
              onClick={(event) => {
                event.stopPropagation();
                onDismissWoke();
              }}
            >
              <T>Dismiss Woke notification</T>
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={(event) => {
              event.stopPropagation();
              const picked = pickSnoozePreset(presets, preset.id, timestampFormat, environmentId);
              if (picked) onSnooze(picked);
            }}
          >
            {preset.label}
            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
          </MenuItem>
        ))}
        {presets.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async (event) => {
            event.stopPropagation();
            const choice = await requestCustomSnooze();
            if (choice) onSnooze(choice);
          }}
        >
          <T>Custom…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

`,
      "", 'replace'],
    ["  onSettle: (threadRef: ScopedThreadRef) => void;\n",
      "  onWatchLater?: (threadRef: ScopedThreadRef, watchLater: boolean) => void;\n"],
    ["    onSnooze,\n",
      "", 'replace'],
    ["    onUnsnooze,\n",
      "", 'replace'],
    ["    onAcknowledgeWoke,\n",
      "", 'replace'],
    [`  const handleDiscardDraftClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    discardComposerDraft(threadRef);
  };
`,
      "", 'replace'],
    [`  const wokeAt = isWoke ? props.wokeAt : null;
  const handleDismissWoke = wokeAt === null ? null : () => onAcknowledgeWoke(threadRef, wokeAt);
`,
      "", 'replace'],
    [`  const handleDoubleClick = (event: ReactMouseEvent) => {
    if (
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
`,
      `  const handleDoubleClick = (event: ReactMouseEvent) => {
    if (
      props.preview ||
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
`, 'replace'],
    ["    if ((event.target as HTMLElement).closest(\"button, a, input\")) return;\n",
      "    event.stopPropagation();\n", 'replace'],
    [`  const handleUnsnoozeClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnsnooze(threadRef);
  };
`,
      "", 'replace'],
    [`  const handleSnoozePreset = (preset: Pick<SnoozePreset, "snoozedUntil">) => {
    onSnooze(threadRef, preset);
  };
  const [snoozeMenuOpenRaw, setSnoozeMenuOpen] = useState(false);
  // If the turn isn't queued even at zero message age, no clock reading
  // could make it queued. Skip the clock reset and its extra render as the
  // thread streams. Otherwise keep the clock in state so the compiler can't freeze it.
  const snoozeGateKey = hasQueuedTurnStart(thread, { now: thread.latestUserMessageAt ?? "" })
    ? thread
    : null;
  const [snoozeGateClock, setSnoozeGateClock] = useState(() => ({
    key: snoozeGateKey,
    now: new Date().toISOString(),
  }));
  if (snoozeGateClock.key !== snoozeGateKey) {
    // oxlint-disable-next-line react/purity -- Reseeds the snooze gate clock only in the render-phase adjustment that runs when the thread changes.
    setSnoozeGateClock({ key: snoozeGateKey, now: new Date().toISOString() });
  }
  const snoozeGateNow = snoozeGateClock.now;
  const snoozeGateExpiryMs = hasQueuedTurnStart(thread, { now: snoozeGateNow })
    ? Date.parse(thread.latestUserMessageAt ?? "") + QUEUED_TURN_START_GRACE_MS
    : Number.NaN;
  // A gate still closed past its expiry is held by runtime status, not time,
  // so no clock tick can open it.
  const snoozeGateOpensAt =
    Number.isFinite(snoozeGateExpiryMs) && snoozeGateExpiryMs > Date.parse(snoozeGateNow)
      ? snoozeGateExpiryMs + 50
      : null;
  const snoozeGateOpened = useDeadlinePassed(snoozeGateOpensAt);
  if (snoozeGateOpened && snoozeGateOpensAt !== null) {
    setSnoozeGateClock({ key: snoozeGateKey, now: new Date(snoozeGateOpensAt).toISOString() });
  }
  const showSnoozeButton =
    canTriageThread && props.snoozeSupported && canSnooze(thread, { now: snoozeGateNow });
  // Closing here, not just masking, keeps the menu from reopening when the button returns.
  if (snoozeMenuOpenRaw && !showSnoozeButton) setSnoozeMenuOpen(false);
  const snoozeMenuOpen = snoozeMenuOpenRaw && showSnoozeButton;
  const hasStatusSlotControls = props.settlementSupported || showSnoozeButton || hasUnsentDraft;
  const jumpHintLabel = snoozeMenuOpen ? null : props.jumpLabel;
`,
      `  const rubatoRow = useRubatoThreadRow(thread, props.navigationParent === "shelf:working");
  const hasStatusSlotControls = canTriageThread && props.settlementSupported && !!props.onWatchLater && !props.preview && !isRenaming;
  const jumpHintLabel = props.jumpLabel;
  const watchLabel = thread.watchLater ? uiText("Remove from Watch Later") : uiText("Watch Later");
  const settled = variantAction === "unsettle";
  const settleLabel = settled ? uiText("Un-settle") : uiText("Settle");
  const quickActions = hasStatusSlotControls ? (
    <span
      data-rubato-thread-actions=""
      className="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100"
    >
      <SharedTooltipTrigger
        side="right"
        label={watchLabel}
        render={
          <button
            type="button"
            aria-label={watchLabel}
            aria-pressed={!!thread.watchLater}
            disabled={!canOperateThread}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              props.onWatchLater?.(threadRef, !thread.watchLater);
            }}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-primary hover:bg-primary/10"
          />
        }
      >
        <BookmarkIcon className={cn("size-3.5", thread.watchLater && "fill-current")} />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        side="right"
        label={settleLabel}
        render={
          <button
            type="button"
            aria-label={settleLabel}
            onClick={settled ? handleUnsettleClick : handleSettleClick}
            onPointerDown={handleActionPointerDown}
            className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
          />
        }
      >
        {settled ? <Undo2Icon className="size-3.5" /> : <CheckIcon className="size-3.5" />}
      </SharedTooltipTrigger>
    </span>
  ) : null;
`, 'replace'],
    ["      dir={textDirection(thread.title)}\n",
      "      onDoubleClick={handleDoubleClick}\n"],
    [`    // Outline rows show no time, so the hover controls take their own room instead of covering
    // the traits at the end of the line.
    const controlsTakeRoom = outline && "group-any-hover/sidebar-row:static";
    // The label only steps aside for a control that takes its place.
    const hoverControlRenders =
      variantAction === "unsnooze"
        ? props.snoozeSupported
        : props.settlementSupported || (variantAction !== "unsettle" && showSnoozeButton);
`,
      "", 'replace'],
    [`          card={detailsTooltip}
          disabled={isRenaming || snoozeMenuOpen || sortable?.isDragging || props.preview}
`,
      `          card={detailsTooltip}
          disabled={isRenaming || sortable?.isDragging || props.preview}
`, 'replace'],
    [`              onPointerDown={intentPrefetch.onPointerDown}
              onDoubleClick={handleDoubleClick}
`,
      "              onPointerDown={intentPrefetch.onPointerDown}\n", 'replace'],
    [`                    hoverControlRenders && "group-any-hover/sidebar-row:opacity-0",
                    // Snooze and Settle are wider than the time, so they take its place instead of
                    // covering the title. Hidden, it must not take their clicks.
                    hoverControlRenders &&
                      ((variantAction === "settle" && showSnoozeButton) || outline) &&
                      "group-any-hover/sidebar-row:pointer-events-none group-any-hover/sidebar-row:absolute group-any-hover/sidebar-row:right-0",
                    // The open menu takes the row's hover, so it holds the label where hover put it.
                    snoozeMenuOpen && "pointer-events-none absolute right-0 opacity-0",
`,
      `                    hasStatusSlotControls &&
                      "group-any-hover/sidebar-row:pointer-events-none group-any-hover/sidebar-row:absolute group-any-hover/sidebar-row:right-0 group-any-hover/sidebar-row:opacity-0",
`, 'replace'],
    [`                {!hoverControlRenders ? null : variantAction === "unsnooze" ? (
                  <button
                    type="button"
                    aria-label={gt\`Wake thread now\`}
                    onClick={handleUnsnoozeClick}
                    onPointerDown={handleActionPointerDown}
                    className={cn(
                      "pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
                      controlsTakeRoom,
                    )}
                  >
                    <AlarmClockOffIcon className="mb-px size-3" />
                  </button>
                ) : variantAction === "unsettle" ? (
                  <SharedTooltipTrigger
                    side="right"
                    render={
                      <button
                        type="button"
                        aria-label={gt\`Un-settle thread\`}
                        onClick={handleUnsettleClick}
                        onPointerDown={handleActionPointerDown}
                        className={cn(
                          "pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
                          controlsTakeRoom,
                        )}
                      />
                    }
                    label={
                      <>
                        <T>Un-settle thread</T>
                      </>
                    }
                  >
                    <Undo2Icon className="mb-px size-3.5" />
                  </SharedTooltipTrigger>
                ) : (
                  <span
                    className={cn(
                      "pointer-events-none absolute inset-y-0 right-0 -mr-2 flex items-stretch self-stretch opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
                      showSnoozeButton && "group-any-hover/sidebar-row:static",
                      controlsTakeRoom,
                      showSnoozeButton && "has-[:focus-visible]:static",
                      snoozeMenuOpen && "pointer-events-auto static opacity-100",
                    )}
                  >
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
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-2 text-xs text-muted-foreground hover:text-foreground"
                          />
                        }
                        label={
                          <>
                            <T>Settle thread</T>
                          </>
                        }
                      >
                        <CheckIcon className="size-3" />
                      </SharedTooltipTrigger>
                    ) : null}
                  </span>
                )}
`,
      "                {quickActions}\n", 'replace'],
    [`        card={detailsTooltip}
        disabled={isRenaming || snoozeMenuOpen || sortable?.isDragging || props.preview}
`,
      `        card={detailsTooltip}
        disabled={isRenaming || sortable?.isDragging || props.preview}
`, 'replace'],
    [`            onPointerDown={intentPrefetch.onPointerDown}
            onDoubleClick={handleDoubleClick}
`,
      "            onPointerDown={intentPrefetch.onPointerDown}\n", 'replace'],
    [`                          // The open menu takes the row's hover, so it holds the label where hover
                          // put it.
                          snoozeMenuOpen && "absolute right-0 opacity-0",
                        ),
                    "flex items-center self-center justify-self-end tabular-nums text-secondary-label",
`,
      `                        ),
                    "flex items-center self-center justify-self-end tabular-nums text-secondary-label transition-opacity",
`, 'replace'],
    [`                {hasStatusSlotControls ? (
                  <span
                    className={cn(
                      // Mouse clicks leave Settle focused; focus-within would pin controls over
                      // the status label after the pointer leaves. Use focus-visible instead.
                      "pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100",
                      snoozeMenuOpen && "pointer-events-auto static opacity-100",
                    )}
                  >
                    {hasUnsentDraft ? (
                      <SharedTooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={gt\`Discard draft\`}
                            onClick={handleDiscardDraftClick}
                            className="inline-flex cursor-pointer items-center rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                          />
                        }
                        label={
                          <>
                            <T>Discard draft</T>
                          </>
                        }
                      >
                        <XIcon className="size-3.5" />
                      </SharedTooltipTrigger>
                    ) : null}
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
                          />
                        }
                        label={
                          <>
                            <T>Settle thread</T>
                          </>
                        }
                      >
                        <CheckIcon className="size-3.5" />
                        <T>Settle</T>
                      </SharedTooltipTrigger>
                    ) : null}
                  </span>
                ) : null}
`,
      "                {quickActions}\n", 'replace'],
    ["    onUnpin,\n",
      "", 'replace'],
    [`  const handleUnpinClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onUnpin(threadRef);
  };
`,
      "", 'replace'],
    [`    props.pinningSupported && canOperateThread && !sortable?.isDragging ? (
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={gt\`Unpin thread\`}
            onClick={handleUnpinClick}
            className="group/unpin inline-flex cursor-pointer items-center rounded-sm text-muted-foreground/65 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={
          <>
            <T>Unpin thread</T>
          </>
        }
      >
        <PinIcon
          aria-hidden
          className="size-3 shrink-0 group-hover/unpin:hidden group-focus-visible/unpin:hidden"
        />
        <PinOffIcon
          aria-hidden
          className="hidden size-3 shrink-0 group-hover/unpin:block group-focus-visible/unpin:block"
        />
      </SharedTooltipTrigger>
    ) : (
      <PinIcon
        aria-label={gt\`Pinned\`}
        role="img"
        className="size-3 shrink-0 text-muted-foreground/65"
      />
    )
`,
      `      <PinIcon
        aria-label={gt\`Pinned\`}
        role="img"
        className="size-3 shrink-0 text-muted-foreground/65"
      />
`, 'replace'],
    [`  onSnooze: (threadRef: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  onUnsnooze: (threadRef: ScopedThreadRef) => void;
  onUnpin: (threadRef: ScopedThreadRef) => void;
  onAcknowledgeWoke: (threadRef: ScopedThreadRef, visitedAt: string) => void;
`,
      `  onSnooze?: (threadRef: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  onUnsnooze?: (threadRef: ScopedThreadRef) => void;
  onUnpin?: (threadRef: ScopedThreadRef) => void;
  onAcknowledgeWoke?: (threadRef: ScopedThreadRef, visitedAt: string) => void;
`, 'replace'],
];
