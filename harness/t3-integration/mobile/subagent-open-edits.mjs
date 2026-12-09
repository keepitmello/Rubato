// A Rubato agent's card in a thread opens the agent screen (features/companions/
// AgentConversationScreen.tsx), the conversation the agent wrote, drawn like a thread. T3 would
// push the child thread it projects for the agent, which holds only what the engine pushed into it
// (an AGY child: its brief and "Thinking"). Other providers' subagents open as T3 opens them.
//
// The agent screen is drawn as a thread with T3's own feed and composer. Its composer has no
// thread to set, so ThreadComposer takes `onOpenSettings` in place of the thread settings sheet.
export const mobileSubagentOpenOverlays = [
  'apps/mobile/src/features/threads/rubatoSubagentOpen.ts',
  'apps/mobile/src/features/threads/rubatoSubagentTask.ts',
  'apps/mobile/src/features/threads/rubatoSubagentTask.test.ts',
];

export const mobileSubagentOpenEdits = {
  'apps/mobile/src/features/threads/ThreadComposer.tsx': [
    ['  readonly onEditorFocusChange?: (focused: boolean) => void;\n}\n',
      '  readonly onEditorFocusChange?: (focused: boolean) => void;\n'
        + '  /** Rubato: in place of the thread settings sheet, for a composer with no thread to set (subagent-open-edits.mjs). */\n'
        + '  readonly onOpenSettings?: () => void;\n}\n', 'replace'],
    ['    onOpenModelPicker: settingsSheetPresentation.open,\n',
      '    onOpenModelPicker: props.onOpenSettings ?? settingsSheetPresentation.open,\n', 'replace'],
    ['  const openSettings = () => {\n    settingsSheetPresentation.open();\n  };\n',
      '  const openSettings = () => {\n    if (props.onOpenSettings) props.onOpenSettings();\n    else settingsSheetPresentation.open();\n  };\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/thread-subagent-group.tsx': [
    ['import { useOpenThreadInspector } from "./thread-inspector-navigation";\n',
      'import { useOpenRubatoSubagent } from "./rubatoSubagentOpen";\n'],
    ['  const agents = members.map((item) => {\n',
      '  // Rubato: a Rubato agent opens on the agent screen (rubatoSubagentOpen.ts).\n'
        + '  const openRubatoAgent = useOpenRubatoSubagent(props.environmentId, members[0]!.threadId);\n'],
    ['                onPress={() => {\n                  if (target === null) return;\n',
      '                onPress={() => {\n'
        + '                  if (\n'
        + '                    openRubatoAgent({\n'
        + '                      nativeItemRef: agent.item.nativeItemRef,\n'
        + '                      title: agent.title,\n'
        + '                      status: agent.status,\n'
        + '                      model: agent.model ?? agent.modelSelection?.model ?? null,\n'
        + '                    })\n'
        + '                  )\n'
        + '                    return;\n'
        + '                  if (target === null) return;\n', 'replace'],
  ],
};
