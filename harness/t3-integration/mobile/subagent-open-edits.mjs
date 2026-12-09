// A Rubato agent's card in a thread opens the agent screen (features/companions/
// AgentConversationScreen.tsx), the conversation the agent wrote, drawn like a thread. T3 would
// push the child thread it projects for the agent, which holds only what the engine pushed into it
// (an AGY child: its brief and "Thinking"). Other providers' subagents open as T3 opens them.
export const mobileSubagentOpenOverlays = [
  'apps/mobile/src/features/threads/rubatoSubagentOpen.ts',
  'apps/mobile/src/features/threads/rubatoSubagentTask.ts',
  'apps/mobile/src/features/threads/rubatoSubagentTask.test.ts',
];

export const mobileSubagentOpenEdits = {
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
