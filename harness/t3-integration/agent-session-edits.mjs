// The Agents panel opens one agent's whole conversation (RubatoAgentSession.tsx), drawn by
// the thread's own timeline (rubatoAgentTimeline.ts), and can stop it or tell it something.
// The conversation is read from the agent's own session file under the thread's directory,
// so ChatView hands the panel that directory (agents-surface-edits.mjs); the server half is /rubato/agents
// (RubatoServiceRoute.ts → src/agents/service.mjs). Its composer, RubatoPanelComposer.tsx,
// is the one every conversation opened in the right panel uses (the side chat too).
export const agentSessionOverlays = [
  'apps/web/src/components/RubatoAgentSession.tsx',
  'apps/web/src/components/RubatoAgentSession.test.tsx',
  'apps/web/src/components/RubatoPanelComposer.tsx',
  'apps/web/src/components/RubatoPanelComposer.test.tsx',
  'apps/web/src/components/rubatoAgentTimeline.ts',
  'apps/web/src/components/rubatoAgentTimeline.test.ts',
  'apps/web/src/state/rubatoAgents.ts',
  // The rows both the panel and the phone's agent screen draw (mobile/companion-edits.mjs).
  'packages/shared/src/rubatoAgentTranscript.ts',
  'packages/shared/src/rubatoAgentTranscript.test.ts',
  // A Rubato agent's card in the conversation opens it here, not its projected child thread.
  'apps/web/src/components/chat/rubatoSubagentPanel.ts',
  'apps/web/src/components/chat/rubatoSubagentPanel.test.ts',
];

export const agentSessionEdits = {
  'packages/shared/package.json': [
    ['    "./textDirection": {\n',
      '    "./rubatoAgentTranscript": {\n      "types": "./src/rubatoAgentTranscript.ts",\n      "import": "./src/rubatoAgentTranscript.ts"\n    },\n'],
  ],
  'apps/web/src/components/chat/V2LifecycleRow.tsx': [
    ['import { TimelineRowCtx } from "./timelineRowContext";\n',
      'import { NestedAgentCardContext } from "./RubatoSpawnRow";\n'],
    ['  if (item.type === "subagent") {\n',
      '  if (item.type === "subagent") {\n    const nested = use(NestedAgentCardContext)?.(item.subagentId);\n    if (nested) return nested;\n', 'replace'],
  ],
  // A launch inside a member transcript is a navigation target, even after its turn settles.
  'apps/web/src/components/chat/MessagesTimeline.logic.ts': [
    ['        item.status === "waiting" ||\n        (item.childThreadId && input.subagentRequests?.has(item.childThreadId))\n',
      '        item.id.startsWith("agent-launch:") ||\n'],
  ],
  'packages/client-runtime/src/work-log/threadFeed.ts': [
    ['          // A child still working outlives its settled launching run;\n',
      '          activity.projectedItem.item.id.startsWith("agent-launch:") ||\n'],
  ],
  'apps/web/src/components/chat/useThreadLifecycle.tsx': [
    ['import type { useLocalDispatchState } from "./useLocalDispatchState";\n',
      'import { openRubatoSubagentInPanel } from "./rubatoSubagentPanel";\n'],
    ['    const generation = ++openRelatedThreadGenerationRef.current;\n    const threadRef = scopeThreadRef(threadEnvironmentId, threadId);\n',
      '    // Rubato: a Rubato agent\'s card opens its conversation in the Agents panel (rubatoSubagentPanel.ts).\n'
        + '    if (activeThreadRef !== null && openRubatoSubagentInPanel(activeThreadRef, threadId)) return;\n'],
  ],
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoAgentsRouteLayer } from "./RubatoServiceRoute.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoAgentsRouteLayer,\n'],
  ],
};
