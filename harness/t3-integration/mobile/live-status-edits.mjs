// The pinned feed derives both a work group and a lone tool stand-in in client-runtime.
// Carry the activity kind through instead of reverse-engineering translated labels on the phone.
export const mobileLiveStatusOverlays = [
  'apps/mobile/src/components/LiveStatus.tsx',
  'apps/mobile/src/features/threads/liveStatusFeed.ts',
  'apps/mobile/src/features/threads/liveStatusFeed.test.ts',
  'apps/mobile/src/features/companions/RoomMotion.test.tsx',
];

export const mobileLiveStatusEdits = {
  'packages/client-runtime/src/work-log/threadFeed.ts': [
    ['  readonly groupStandIn?: { readonly groupId: string; readonly label: string };\n',
      '  readonly liveThinking?: boolean;\n'],
    ['      readonly thought?: string;\n', '      readonly liveThinking?: boolean;\n'],
    [`  const latestActiveActivity = activities.findLast(
    (activity) =>
      isWorking && activity.lifecycleStatus === "inProgress" && activity.runId === activeRunId,
  );\n`,
      `  const latestActiveActivity =
    activities.findLast(
      (activity) =>
        isWorking &&
        activity.workEntry.itemType !== "reasoning" &&
        activity.lifecycleStatus === "inProgress" &&
        activity.runId === activeRunId,
    ) ??
    activities.findLast(
      (activity) =>
        isWorking && activity.lifecycleStatus === "inProgress" && activity.runId === activeRunId,
    );\n`, 'replace'],
    ['  const singleActivity = activities.length === 1 ? latestActivity : null;\n',
      '  const liveThinking = shimmer && latestActivity.workEntry.itemType === "reasoning";\n'],
    ['      activities: [{ ...singleActivity, live: shimmer, groupStandIn: { groupId, label: summary } }],\n',
      '      activities: [{ ...singleActivity, ...(liveThinking ? { liveThinking } : {}), live: shimmer, groupStandIn: { groupId, label: summary } }],\n', 'replace'],
    [`  const primarySourceActivity = activities.find(
    (activity) => activity.workEntry.toolSource !== undefined,
  );`,
      `  const primarySourceActivity = live
    ? latestActivity.workEntry.toolSource !== undefined
      ? latestActivity
      : undefined
    : activities.find((activity) => activity.workEntry.toolSource !== undefined);`, 'replace'],
    [`  const groupToolSurface =
    primarySourceActivity?.workEntry.toolSurface ??
    latestActivity.workEntry.toolSurface ??
    activities.findLast((activity) => activity.workEntry.toolSurface !== undefined)?.workEntry
      .toolSurface;
  const groupToolIcon =
    primarySourceIcon ??
    latestActivity.workEntry.toolIcon ??
    activities.findLast((activity) => activity.workEntry.toolIcon !== undefined)?.workEntry
      .toolIcon;`,
      `  const groupToolSurface = live
    ? latestActivity.workEntry.toolSurface
    : (primarySourceActivity?.workEntry.toolSurface ??
      latestActivity.workEntry.toolSurface ??
      activities.findLast((activity) => activity.workEntry.toolSurface !== undefined)?.workEntry
        .toolSurface);
  const groupToolIcon = live
    ? (latestActivity.workEntry.toolIcon ?? latestActivity.workEntry.toolSource?.icon)
    : (primarySourceIcon ??
      latestActivity.workEntry.toolIcon ??
      activities.findLast((activity) => activity.workEntry.toolIcon !== undefined)?.workEntry
        .toolIcon);`, 'replace'],
    ['    ...(thought ? { thought } : {}),\n', '    ...(liveThinking ? { liveThinking } : {}),\n'],
    // Zen's preview is prose, unlike a waiting-on-subagents label.
    ['      /** Shown instead of "Thinking" while the provider has not started a turn. */\n',
      '      readonly zenPreview?: string;\n'],
    ['          providerStartingLabel,\n          latestRun?.providerStarting?.driver,\n',
      '          zen && !waitingOn,\n'],
    ['  label: string | null,\n  providerStartingLabel: string | undefined,\n',
      '  label: string | null,\n  zenPreview: boolean,\n  providerStartingLabel: string | undefined,\n', 'replace'],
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
    ['        return entry.thought ? undefined : WORK_GROUP_TOGGLE_HEIGHT;\n      case "thinking":\n        return WORK_GROUP_TOGGLE_HEIGHT;\n',
      '        return WORK_GROUP_TOGGLE_HEIGHT;\n      case "thinking":\n        return entry.zenPreview ? undefined : WORK_GROUP_TOGGLE_HEIGHT;\n', 'replace'],
    ['        providerStartingDriver={entry.providerStartingDriver}\n', '        zenPreview={entry.zenPreview}\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-work-log.tsx': [
    ['import { ProviderIcon } from "../../components/ProviderIcon";\n',
      'import { LiveStatus } from "../../components/LiveStatus";\nimport { useUniwindTheme } from "../../lib/useUniwindTheme";\n', 'replace'],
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
    ['  readonly thought?: string | undefined;\n', '  readonly live: boolean;\n  readonly liveThinking?: boolean | undefined;\n', 'replace'],
    ['  const accessibilityLabel = props.thought ? `${props.thought} ${statusLabel}` : statusLabel;\n',
      '  const danger = useUniwindTheme()["--color-danger-foreground"];\n  const accessibilityLabel = statusLabel;\n', 'replace'],
    [`      {props.thought ? (
        <Pressable
          accessible={false}
          onPress={props.onToggle}
          className="flex-row items-start gap-1.5 rounded-md px-0.5 active:bg-subtle"
        >
          <WorkLogIconSlot>
            <WorkLogIcon icon="brain" color={props.iconSubtleColor} />
          </WorkLogIconSlot>
          <Text
            selectable={false}
            numberOfLines={4}
            ellipsizeMode="tail"
            className="min-w-0 flex-1 py-0.5 text-sm text-foreground-muted"
          >
            {props.thought}
          </Text>
        </Pressable>
      ) : null}`, '      {/* Full reasoning is in the disclosed work group. */}', 'replace'],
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
    [`  /** The starting provider, whose logo replaces the thinking icon. */
  readonly providerStartingDriver?: string | undefined;
}) {
  const gt = useGT();
  const label = props.providerStartingLabel ?? props.label ?? gt\`Thinking\`;
  const driver = props.providerStartingDriver;
  return (
    <View
      accessible
      accessibilityLabel={label}
      className="-mx-1 min-h-8 flex-row items-center px-1.5 py-0"
      style={{ minHeight: props.rowSizing.estimatedRowHeight }}
    >
      <ShimmeringWorkContent
        icon="brain"
        iconNode={
          driver === undefined ? undefined : (
            <View style={{ opacity: 0.7 }}>
              <ProviderIcon provider={driver} size={14} />
            </View>
          )
        }
        iconSubtleColor={props.iconSubtleColor}
        label={label}
        showIcon
      />
    </View>`,
      `  readonly zenPreview?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const label = props.providerStartingLabel ?? props.label ?? gt\`Thinking\`;
  return (
    <View>
      <Pressable
        accessible
        accessibilityLabel={label}
        accessibilityRole={props.zenPreview ? "button" : "text"}
        accessibilityState={props.zenPreview ? { expanded: open } : undefined}
        disabled={!props.zenPreview}
        onPress={() => setOpen((value) => !value)}
        className="-mx-1 min-h-8 flex-row items-center px-1.5 py-0"
        style={{ minHeight: props.rowSizing.estimatedRowHeight }}
      >
        <LiveStatus label={label} />
      </Pressable>
      {open && props.zenPreview ? <Text className="text-sm text-foreground-muted">{props.zenPreview}</Text> : null}
    </View>`, 'replace'],
  ],
};
