// A Rubato agent's card in a thread opens the agent screen (features/companions/
// AgentConversationScreen.tsx), the conversation the agent wrote, drawn like a thread. T3 would
// push the child thread it projects for the agent, which holds only what the engine pushed into it
// (an AGY child: its brief and "Thinking"). Other providers' subagents open as T3 opens them.
//
// The agent screen is drawn as a thread with T3's own feed and composer. Its composer has no
// thread to set, so ThreadComposer takes `onOpenSettings` in place of the thread settings sheet.
export const mobileSubagentOpenOverlays = [
  'apps/mobile/src/features/threads/rubatoSubagentOpen.ts',
  'apps/mobile/src/features/threads/rubatoSubagentTask.test.ts',
  'apps/mobile/src/features/threads/rubatoThreadAgentsModel.ts',
  'apps/mobile/src/features/threads/rubatoThreadAgentsModel.test.ts',
  'apps/mobile/src/features/threads/rubatoThreadAgents.ts',
  'apps/mobile/src/features/threads/rubatoThreadAgents.test.ts',
  'apps/mobile/src/features/threads/RubatoThreadAgentsSheetBody.tsx',
  'apps/mobile/src/features/threads/rubatoMobileSpawnModel.ts',
  'apps/mobile/src/features/threads/rubatoMobileSpawnModel.test.ts',
  'apps/mobile/src/features/threads/RubatoMobileSpawnCard.tsx',
];

export const mobileSubagentOpenEdits = {
  'packages/client-runtime/src/work-log/threadFeed.ts': [
    ['import { claudeResumeCompactionAge } from "@t3tools/shared/claudeCompaction";\n',
      'import { claudeResumeCompactionAge } from "@t3tools/shared/claudeCompaction";\nimport { isRubatoSpawnTurnItem } from "./rubatoToolPresentation.ts";\n', 'replace'],
    ['function itemIsProminent(item: OrchestrationV2TurnItem): boolean {\n  return (\n    item.type === "fork" ||\n',
      'function itemIsProminent(item: OrchestrationV2TurnItem): boolean {\n  return (\n    isRubatoSpawnTurnItem(item) ||\n    item.type === "fork" ||\n', 'replace'],
    // Both the initial visibility pass and the post-fold pass filter successful tools.
    // A launch opens another conversation and is not ordinary work-log output.
    ['function zenKeepsActivity(activity: ThreadFeedActivity): boolean {\n',
      'function isRubatoCard(activity: ThreadFeedActivity): boolean {\n'
      + '  const { item } = activity.projectedItem;\n'
      + '  return isRubatoSpawnTurnItem(item) || isRubatoLaunchRow(item);\n'
      + '}\n\n'],
    ['    activity.prominent ||\n    activity.workEntry.questionAnswer !== undefined ||\n    item.type === "compaction" ||\n',
      '    isRubatoCard(activity) ||\n'],
    ['      : !workEntryHiddenByToolCallVisibility(activity.workEntry, visibility) ||\n',
      '      : isRubatoCard(activity) || !workEntryHiddenByToolCallVisibility(activity.workEntry, visibility) ||\n', 'replace'],
    ['          (activity) =>\n            !workEntryHiddenByToolCallVisibility(activity.workEntry, toolCallVisibility),\n',
      '          (activity) =>\n'
      + '            isRubatoCard(activity) ||\n'
      + '            !workEntryHiddenByToolCallVisibility(activity.workEntry, toolCallVisibility),\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadFeed.tsx': [
    ['import { ThreadSubagentGroup } from "./thread-subagent-group";\n',
      'import { ThreadSubagentGroup } from "./thread-subagent-group";\nimport { isRubatoMobileSpawnItem } from "./rubatoMobileSpawnModel";\nimport { RubatoMobileSpawnCard } from "./RubatoMobileSpawnCard";\n', 'replace'],
    ['  if (entry.activities[0]?.projectedItem.item.type === "subagent") {\n'
      + '    return (\n'
      + '      <ThreadSubagentGroup\n'
      + '        entry={entry}\n'
      + '        environmentId={props.environmentId}\n'
      + '        onToggle={props.onToggleWorkGroup}\n'
      + '      />\n'
      + '    );\n'
      + '  }\n',
      '  if (entry.activities[0]?.projectedItem.item.type === "subagent") {\n'
      + '    return (\n'
      + '      <ThreadSubagentGroup\n'
      + '        onOpenAgents={props.onOpenAgents}\n'
      + '        entry={entry}\n'
      + '        environmentId={props.environmentId}\n'
      + '        onToggle={props.onToggleWorkGroup}\n'
      + '      />\n'
      + '    );\n'
      + '  }\n'
      + '  if (isRubatoMobileSpawnItem(entry.activities[0]?.projectedItem.item)) {\n'
      + '    return (\n'
      + '      <RubatoMobileSpawnCard\n'
      + '        projectedItem={entry.activities[0]!.projectedItem}\n'
      + '        continuesWorkLog={entry.continuesWorkLog}\n'
      + '        environmentId={props.environmentId}\n'
      + '        threadId={props.threadId}\n'
      + '        onOpenAgents={props.onOpenAgents}\n'
      + '      />\n'
      + '    );\n'
      + '  }\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-work-log.tsx': [
    ['import { ProposedPlanCard } from "./ProposedPlanCard";\n',
      'import { ProposedPlanCard } from "./ProposedPlanCard";\nimport { isRubatoMobileSpawnItem } from "./rubatoMobileSpawnModel";\n', 'replace'],
    ['  if (activities[0]?.projectedItem.item.type === "subagent") {\n    return bottomMargin + WORK_ROW_HEIGHT;\n  }\n',
      '  if (\n    activities[0]?.projectedItem.item.type === "subagent" ||\n    isRubatoMobileSpawnItem(activities[0]?.projectedItem.item)\n  ) {\n    return bottomMargin + WORK_ROW_HEIGHT;\n  }\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadComposer.tsx': [
    ['  readonly onEditorFocusChange?: (focused: boolean) => void;\n}\n',
      '  readonly onEditorFocusChange?: (focused: boolean) => void;\n'
        + '  /** Rubato: in place of the thread settings sheet, for a composer with no thread to set (subagent-open-edits.mjs). */\n'
        + '  readonly onOpenSettings?: (() => void) | null;\n}\n', 'replace'],
    ['    onOpenModelPicker: settingsSheetPresentation.open,\n',
      '    onOpenModelPicker: openSettings,\n', 'replace'],
    ['  const openSettings = () => {\n    settingsSheetPresentation.open();\n  };\n',
      '  function openSettings() {\n    if (props.onOpenSettings === undefined) settingsSheetPresentation.open();\n    else props.onOpenSettings?.();\n  }\n', 'replace'],
    ['        iconOnly={!compactEditor.isExpanded}\n        onPress={openSettings}\n',
      '        iconOnly={!compactEditor.isExpanded}\n        disabled={props.onOpenSettings === null}\n        onPress={openSettings}\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-subagent-group.tsx': [
    ['import { useOpenThreadInspector } from "./thread-inspector-navigation";\n',
      'import { useContext } from "react";\nimport { NestedAgentCardContext, useOpenRubatoSubagent } from "./rubatoSubagentOpen";\n'
      + 'import { usePublishedThreadAgents } from "./rubatoThreadAgents";\n'
      + 'import { resolveNativeMobileTeam } from "./rubatoMobileSpawnModel";\n'
      + 'import { RubatoMobileSpawnRow } from "./RubatoMobileSpawnCard";\n'],
    ['export function ThreadSubagentGroup(props: {\n',
      'export function ThreadSubagentGroup(props: {\n  readonly onOpenAgents?: (() => void) | undefined;\n', 'replace'],
    ['  const agents = members.map((item) => {\n',
      '  // Rubato: a Rubato agent opens on the agent screen (rubatoSubagentOpen.ts).\n'
        + '  const roster = usePublishedThreadAgents({ environmentId: props.environmentId, threadId: members[0]!.threadId });\n'
        + '  const nestedCard = useContext(NestedAgentCardContext);\n  const openRubatoAgent = useOpenRubatoSubagent(props.environmentId, members[0]!.threadId);\n'],
    ['      {agents.map((agent) => {\n',
      '      {agents.map((agent) => {\n        const nested = nestedCard?.(agent.subagentId);\n        if (nested) return nested;\n'
      + '        const team = resolveNativeMobileTeam(roster, agent);\n'
      + '        if (team === "covered") return null;\n'
      + '        if (team) {\n'
      + '          // The Agents sheet only lists live teams. Completed cards still open the member.\n'
      + '          const open = team.working || team.status === "idle" ? props.onOpenAgents : undefined;\n'
      + '          return <RubatoMobileSpawnRow key={agent.id} spawn={team} onOpen={open ?? (() => openRubatoAgent(agent))} />;\n'
      + '        }\n', 'replace'],
    ['            onPress={() => {\n              if (target === null) return;\n',
      '            onPress={() => {\n'
        + '              if (\n'
        + '                openRubatoAgent({\n'
        + '                  nativeItemRef: agent.nativeItemRef,\n'
        + '                  title: agent.title,\n'
        + '                  status: agent.status,\n'
        + '                  model: agent.model ?? agent.modelSelection?.model ?? null,\n'
        + '                })\n'
        + '              )\n'
        + '                return;\n'
        + '              if (target === null) return;\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadDetailScreen.tsx': [
    ['import { useThreadHasSubagents, useThreadTurnSubagents } from "./ThreadAgentsSheet";\n',
      'import { useRubatoAgentsPillSegment } from "./rubatoThreadAgents";\n'],
    ['  const hasSubagents = useThreadHasSubagents(props.selectedThreadDetailRef);\n',
      '  const rubatoAgentsSegment = useRubatoAgentsPillSegment(props.selectedThreadDetailRef, null);\n'
        + '  const hasSubagents = useThreadHasSubagents(props.selectedThreadDetailRef) || rubatoAgentsSegment !== null;\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadAgentsSheet.tsx': [
    ['import { useOpenThreadInspector } from "./thread-inspector-navigation";\n',
      'import { RubatoThreadAgentsSheetBody, useRubatoThreadAgentsSheetView } from "./RubatoThreadAgentsSheetBody";\n'],
    ['  useMountThreadFamily(target, "sheet");\n',
      '  const rubatoAgentsView = useRubatoThreadAgentsSheetView(target);\n'],
    ['  const content = (\n    <LegendList\n',
      '  const content = rubatoAgentsView.handled ? (\n'
        + '    <NativeScrollView\n'
        + '      nestedScrollEnabled\n'
        + '      contentInsetAdjustmentBehavior="automatic"\n'
        + '      className="flex-1 px-5 pt-2"\n'
        + '      contentContainerStyle={{ ...columnStyle("activity"), paddingBottom: Math.max(insets.bottom, 16) + 8 }}\n'
        + '    >\n'
        + '      <RubatoThreadAgentsSheetBody\n'
        + '        environmentId={target.environmentId}\n'
        + '        threadId={target.threadId}\n'
        + '        derived={rubatoAgentsView.derived}\n'
        + '      />\n'
        + '    </NativeScrollView>\n'
        + '  ) : (\n'
        + '    <LegendList\n', 'replace'],
  ],
};
