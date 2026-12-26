// The Agents panel opens one agent's whole conversation (RubatoAgentSession.tsx), drawn by
// the thread's own timeline (rubatoAgentTimeline.ts), and can stop it or tell it something.
// The conversation is read from the agent's own session file under the thread's directory,
// so ChatView hands the panel that directory (agents-surface-edits.mjs); the server half is /rubato/agents
// (RubatoServiceRoute.ts → src/agents/service.mjs). Its composer, RubatoPanelComposer.tsx,
// is the one every conversation opened in the right panel uses (the side chat too).
export const agentSessionOverlays = [
  'apps/web/src/components/RubatoAgentSession.tsx',
  'apps/web/src/components/RubatoAgentSession.test.tsx',
  'apps/web/src/components/RubatoAgentSession.poll.test.tsx',
  'apps/web/src/components/RubatoPanelComposer.tsx',
  'apps/web/src/components/RubatoPanelComposer.test.tsx',
  'apps/web/src/components/rubatoAgentTimeline.ts',
  'apps/web/src/components/rubatoAgentTimeline.test.ts',
  'apps/web/src/state/rubatoAgents.ts',
  // The rows both the panel and the phone's agent screen draw (mobile/companion-edits.mjs).
  'packages/shared/src/rubatoAgentTranscript.ts',
  'packages/shared/src/rubatoSubagentTask.ts',
  'packages/shared/src/rubatoAgentTranscript.test.ts',
  // A Rubato agent's card in the conversation opens it here, not its projected child thread.
  'apps/web/src/components/chat/rubatoSubagentPanel.ts',
  'apps/web/src/components/chat/rubatoSubagentPanel.test.ts',
];

export const agentSessionEdits = {
  'packages/shared/package.json': [
    ['    "./textDirection": "./src/textDirection.ts",\n',
      '    "./rubatoSubagentTask": "./src/rubatoSubagentTask.ts",\n'
      + '    "./rubatoAgentTranscript": {\n      "types": "./src/rubatoAgentTranscript.ts",\n      "import": "./src/rubatoAgentTranscript.ts"\n    },\n'],
  ],
  'apps/web/src/components/chat/V2LifecycleRow.tsx': [
    ['import { TimelineRowCtx } from "./timelineRowContext";\n',
      'import { NestedAgentCardContext } from "./RubatoSpawnRow";\n'],
    ['  if (item.type === "subagent") {\n',
      '  if (item.type === "subagent") {\n    const nested = use(NestedAgentCardContext)?.(item.subagentId);\n    if (nested) return nested;\n', 'replace'],
  ],
  // A launch is a navigation target even after its turn settles, including in Zen.
  'apps/web/src/components/chat/MessagesTimeline.logic.ts': [
    ['import { type M, mSource, msg, plural, part } from "gt-react";\n',
      'import { isRubatoLaunchRow } from "@t3tools/shared/rubatoSubagentTask";\n'],
    ['  if (entry.kind === "event") return entry.projectedItem.item.type !== "subagent";\n',
      '  if (entry.kind === "event") return entry.projectedItem.item.type !== "subagent" || isRubatoLaunchRow(entry.projectedItem.item);\n', 'replace'],
    ['        item.status === "waiting" ||\n        (item.childThreadId && input.subagentRequests?.has(item.childThreadId))\n',
      '        isRubatoLaunchRow(item) ||\n'],
  ],
  'packages/client-runtime/src/work-log/threadFeed.ts': [
    ['import { claudeResumeCompactionAge } from "@t3tools/shared/claudeCompaction";\n',
      'import { isRubatoLaunchRow } from "@t3tools/shared/rubatoSubagentTask";\n'],
    ['          // A child still working outlives its settled launching run;\n',
      '          isRubatoLaunchRow(activity.projectedItem.item) ||\n'],
    ['      item.status === "waiting" ||\n      display.childThreadInputs?.some(\n',
      '      isRubatoLaunchRow(item) ||\n'],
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
