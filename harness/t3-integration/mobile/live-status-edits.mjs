// The pinned feed derives both a work group and a lone tool stand-in in client-runtime.
// Carry the activity kind through instead of reverse-engineering translated labels on the phone.
export const mobileLiveStatusOverlays = [
  'apps/mobile/src/components/LiveStatus.tsx',
  'apps/mobile/src/components/RubatoThreadThinkingRow.tsx',
  'apps/mobile/src/features/threads/liveStatusFeed.ts',
  'apps/mobile/src/features/threads/liveStatusFeed.test.ts',
  'apps/mobile/src/features/companions/RoomMotion.test.tsx',
];

export const mobileLiveStatusEdits = {
  'packages/client-runtime/src/work-log/threadFeed.ts': [
    ['  readonly groupStandIn?: { readonly groupId: string; readonly label: string };\n',
      '  readonly liveThinking?: boolean;\n'],
    ['      readonly thought?: string;\n', '      readonly liveThinking?: boolean;\n'],
    [`  const latestActiveActivity = latestRunningWork(activities, (activity) =>
    isWorking && activity.lifecycleStatus === "inProgress" && activity.runId === activeRunId
      ? activity.workEntry
      : null,
  );\n`,
      `  const latestActiveActivity =
    latestRunningWork(activities, (activity) =>
      isWorking &&
      activity.workEntry.itemType !== "reasoning" &&
      activity.lifecycleStatus === "inProgress" &&
      activity.runId === activeRunId
        ? activity.workEntry
        : null,
    ) ??
    latestRunningWork(activities, (activity) =>
      isWorking && activity.lifecycleStatus === "inProgress" && activity.runId === activeRunId
        ? activity.workEntry
        : null,
    );\n`, 'replace'],
    ['  const singleActivity = activities.length === 1 ? latestActivity : null;\n',
      '  const liveThinking = shimmer && latestActivity.workEntry.itemType === "reasoning";\n'],
    ['      activities: [{ ...singleActivity, live: shimmer, groupStandIn: { groupId, label: summary } }],\n',
      '      activities: [{ ...singleActivity, ...(liveThinking ? { liveThinking } : {}), live: shimmer, groupStandIn: { groupId, label: summary } }],\n', 'replace'],
    ['    ...(thought ? { thought } : {}),\n', '    ...(liveThinking ? { liveThinking } : {}),\n'],
    // Zen's preview is prose, unlike a waiting-on-subagents label.
    ['      /** Shown instead of "Thinking" while the provider has not started a turn. */\n',
      '      readonly zenPreview?: string;\n'],
    ['          providerStartingLabel,\n          latestRun?.providerStarting?.driver,\n',
      '          zen && !waitingOn,\n'],
    ['  waitingOnSubagents: boolean,\n  providerStartingLabel: string | undefined,\n',
      '  waitingOnSubagents: boolean,\n  zenPreview: boolean,\n  providerStartingLabel: string | undefined,\n', 'replace'],
    ['    (cachedThinkingRow.label ?? null) !== label ||\n', '    (cachedThinkingRow.zenPreview ?? null) !== (zenPreview ? label : null) ||\n'],
    ['      ...(label === null ? {} : { label }),\n', '      ...(zenPreview && label ? { zenPreview: label } : {}),\n'],
  ],
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    ['import { useUniwindTheme } from "../../lib/useUniwindTheme";\n',
      'import { liveStatusFeed } from "./liveStatusFeed";\nimport { copyFor } from "../companions/copy";\n'],
    ['    deriveThreadFeedPresentation(\n', '    liveStatusFeed(deriveThreadFeedPresentation(\n', 'replace'],
    ['      messages,\n      locale,\n    ),\n    props.feed,\n',
      '      messages,\n      locale,\n    ), copyFor(locale).stepThink, Boolean(props.worktreeSetup)),\n    props.feed,\n', 'replace'],
    ['        thought={entry.thought}\n', '        live={entry.live}\n        liveThinking={entry.liveThinking}\n', 'replace'],
    ['        return entry.thought || entry.streamingThoughtItemId ? undefined : WORK_GROUP_TOGGLE_HEIGHT;\n      case "thinking":\n        return WORK_GROUP_TOGGLE_HEIGHT;\n',
      '        return WORK_GROUP_TOGGLE_HEIGHT;\n      case "thinking":\n        return entry.zenPreview ? undefined : WORK_GROUP_TOGGLE_HEIGHT;\n', 'replace'],
    ['        providerStartingDriver={entry.providerStartingDriver}\n', '        zenPreview={entry.zenPreview}\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-work-log.tsx': [
    ['import { ProviderIcon } from "../../components/ProviderIcon";\n',
      'import { LiveStatus } from "../../components/LiveStatus";\nimport { RubatoThreadThinkingRow } from "../../components/RubatoThreadThinkingRow";\nimport { useUniwindTheme } from "../../lib/useUniwindTheme";\n'],
    ['  const serverIcon = useMcpServerIcon(row.workEntry.toolSource?.key);\n',
      '  const danger = useUniwindTheme()["--color-danger-foreground"];\n'],
    ['          {failed && toolIcon !== undefined ? (\n', '          {failed ? (\n', 'replace'],
    ['                tintColorClassName="accent-danger-foreground/40"\n', '                tintColor={danger}\n', 'replace'],
    [`          <ShimmeringWorkContent
            environmentId={props.environmentId}
            icon={icon}
            iconSubtleColor={props.iconSubtleColor}
            label={displayText}
            showIcon
            themeAppearance={props.themeAppearance}
            toolIcon={toolIcon}
          />`,
      `          <LiveStatus
            icon={
              row.liveThinking ? undefined : (
                <WorkLogIconSlot>
                  {toolIcon ? (
                    <ToolActivityIconView
                      environmentId={props.environmentId}
                      icon={toolIcon}
                      fallback={icon}
                      fallbackColor={props.iconSubtleColor}
                      themeAppearance={props.themeAppearance}
                    />
                  ) : (
                    <WorkLogIcon icon={icon} color={props.iconSubtleColor} />
                  )}
                </WorkLogIconSlot>
              )
            }
            gap={row.liveThinking ? 9 : 6}
            label={row.liveThinking ? row.groupStandIn?.label ?? displayText : displayText}
            failed={failed}
          />`, 'replace'],
    ['  readonly thought?: string | undefined;\n', '  readonly live: boolean;\n  readonly liveThinking?: boolean | undefined;\n'],
    [`  const thought =
    liveReasoningText !== null
      ? formatLiveThoughtPreview(liveReasoningText) || props.thought
      : props.thought;\n`,
      `  void liveReasoningText;
  const thought: string | undefined = undefined;
  const danger = useUniwindTheme()["--color-danger-foreground"];\n`, 'replace'],
    [`            {props.shimmer ? (
              <ShimmeringWorkContent
                environmentId={props.environmentId}
                icon={icon}
                iconSubtleColor={props.iconSubtleColor}
                label={props.summary}
                showIcon
                themeAppearance={props.themeAppearance}
                toolIcon={toolIcon}
              />`,
      `            {props.shimmer || (props.live && !props.hasFailure) ? (
              <LiveStatus
                icon={
                  props.liveThinking ? undefined : (
                    <WorkLogIconSlot>
                      <ToolActivityIconView
                        environmentId={props.environmentId}
                        icon={toolIcon}
                        fallback={icon}
                        fallbackColor={props.iconSubtleColor}
                        themeAppearance={props.themeAppearance}
                      />
                    </WorkLogIconSlot>
                  )
                }
                gap={props.liveThinking ? 9 : 6}
                label={statusLabel}
                failed={props.hasFailure}
              />`, 'replace'],
    ['                <WorkLogLabel>{props.summary}</WorkLogLabel>\n',
      '                <WorkLogLabel>{props.hasFailure ? <Text style={{ color: danger }}>{statusLabel}</Text> : props.summary}</WorkLogLabel>\n', 'replace'],
    ['export function ThreadThinkingRow(props: {\n',
      'export const ThreadThinkingRow = RubatoThreadThinkingRow;\nfunction _UpstreamThreadThinkingRow(props: {\n', 'replace'],
  ],
};
