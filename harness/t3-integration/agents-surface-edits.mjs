// The right panel's Agents surface. T3 v0.1.0 removed it ("lineage lives in the thread title
// bar"); Rubato keeps it, because its panel (RubatoAgentsPanel.tsx) carries what the title bar
// does not: taskforce cards with their members and shared board, and each agent's whole
// conversation on click (agent-session-edits.mjs). This puts back what the surface needs:
//
// - the "agents" surface kind in the right panel store, kept by the stored-state migration
//   that would otherwise drop it;
// - Agents in the surface launcher and the "+" menu (shortcut A), its tab title and icon,
//   and the live-agent badge on the launcher row;
// - ChatView renders the panel from rubatoAgentPanelModel.ts, over the roster the server folds
//   from the engine (state/rubatoSessionState.ts): T3's V2 rows see a Rubato spawn as a plain
//   tool call. The same poll gives the composer its Speed label.
//
// - in the conversation, an Agent, task or team_create call is drawn as the agent or
//   taskforce it started, with the panel's row grammar (chat/RubatoSpawnRow.tsx), joined on
//   the call id the roster records.
//
// v0.1.11 draws a surface inside chat/RightPanelSurfaceContent.tsx and a work entry inside
// chat/TimelineWorkEntryRow.tsx, so the panel and the spawn row hook in there, and ChatView
// hands the surface content the model it already computes for the launcher badge.
export const agentsSurfaceOverlays = [
  'apps/web/src/components/rubatoAgentPanelModel.ts',
  'apps/web/src/components/RubatoAgentsPanel.tsx',
  'apps/web/src/components/rubatoAgentStatus.tsx',
  'apps/web/src/components/rubatoAgentStatus.test.tsx',
  'apps/web/src/components/rubatoAgentModelMark.tsx',
  'apps/web/src/components/rubatoAgentModelMark.test.tsx',
  'apps/web/src/components/RubatoAgentsPanel.test.tsx',
  'apps/web/src/components/rubatoAgentPanelModel.test.ts',
  'apps/web/src/state/rubatoSessionState.ts',
  'apps/web/src/state/rubatoSessionState.test.ts',
  'apps/web/src/components/chat/RubatoSpawnRow.tsx',
  'apps/web/src/components/chat/RubatoSpawnRow.test.tsx',
  'apps/web/src/rubatoPanelViews.ts',
  'apps/web/src/rubatoPanelViews.test.ts',
];

const lines = (...parts) => parts.join('\n');

export const agentsSurfaceEdits = {
  'apps/web/src/rightPanelStore.ts': [
    ['  "workflow-run",\n] as const;', '  "workflow-run",\n  "agents",\n] as const;', 'replace'],
    ['  | { id: "pull-requests"; kind: "pull-requests" }\n', lines(
      '  | { id: "pull-requests"; kind: "pull-requests" }',
      '  /** Rubato: the thread\'s agents and taskforces (RubatoAgentsPanel.tsx). */',
      '  | { id: "agents"; kind: "agents" }',
      ''), 'replace'],
    ['    case "device":\n      return { id: "device", kind };\n',
      '    case "agents":\n      return { id: "agents", kind };\n'],
  ],
  // Upstream's migration test drops a stored Agents tab; Rubato keeps it.
  'apps/web/src/rightPanelStore.test.ts': [
    ['  it("keeps side chat tabs saved before they became thread surfaces", () => {\n', lines(
      '  // Rubato: the Agents tab survives the stored-state migration (agents-surface-edits.mjs).',
      '  it("keeps a stored Agents tab", () => {',
      '    const panelState = {',
      '      isOpen: true,',
      '      activeSurfaceId: "agents",',
      '      surfaces: [{ id: "agents", kind: "agents" }, { id: "diff", kind: "diff" }],',
      '    };',
      '    expect(',
      '      migratePersistedRightPanelState({ byThreadKey: { "env-1:thread-A": panelState } }),',
      '    ).toEqual({',
      '      byThreadKey: { "env-1:thread-A": panelState },',
      '      threadPanelVisibilityByThreadKey: {},',
      '    });',
      '  });',
      '',
      '')],
  ],
  'apps/web/src/components/chat/TimelineWorkEntryRow.tsx': [
    ['import { WorkLogDetails, WorkLogRow } from "./WorkLog";\n',
      'import { RubatoSpawnRow, useRubatoSpawn } from "./RubatoSpawnRow";\n'],
    [lines(
      'export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {',
      '  const item = props.workEntry.projectedItem?.item;',
      '  const childThreadId =',
      '    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;',
      '  if (item?.type !== "notification" || childThreadId === undefined) {',
      '    return <WorkEntryLogRow {...props} />;',
      '  }',
      '  const ctx = use(TimelineRowCtx);',
      ''), lines(
      'export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {',
      '  const ctx = use(TimelineRowCtx);',
      '  const item = props.workEntry.projectedItem?.item;',
      '  // Rubato: a spawn call is drawn as the agent it started (RubatoSpawnRow.tsx).',
      '  const rubatoSpawn = useRubatoSpawn(ctx.routeThreadKey, item);',
      '  if (rubatoSpawn) return <RubatoSpawnRow spawn={rubatoSpawn} threadRef={ctx.threadRef} />;',
      '  const childThreadId =',
      '    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;',
      '  if (item?.type !== "notification" || childThreadId === undefined) {',
      '    return <WorkEntryLogRow {...props} />;',
      '  }',
      ''),
      'replace'],
  ],
  // Rubato: hide upstream duplicate "Show subagents" command-palette entry (agents-surface-edits.mjs).
  'apps/web/src/components/CommandPalette.tsx': [
    [lines(
      '    actionItems.push({',
      '      kind: "action",',
      '      value: "action:open-thread-subagents",',
      '      searchTerms: ["subagents", "agents", "lineage", "delegated", "children", "panel"],',
      '      title: gt`Show subagents`,',
      '      disabled: !hasSubagents,',
      '      icon: <BotIcon className={ITEM_ICON_CLASS} />,',
      '      run: async () => {',
      '        useRightPanelStore.getState().open(threadRef, "subagents");',
      '      },',
      '    });',
      ''), lines(
      '    // Rubato: hide upstream Subagents palette entry (agents-surface-edits.mjs).',
      '    void threadRef;',
      '    void hasSubagents;',
      ''), 'replace'],
  ],
  'apps/web/src/components/chat/RightPanelSurfaceContent.tsx': [
    ['import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";\n',
      'import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";\n', 'replace'],
    ['import SideThreadPane from "./SideThreadPane";\n', lines(
      'import { RubatoAgentsPanel } from "../RubatoAgentsPanel";',
      'import type { AgentPanelModel } from "../rubatoAgentPanelModel";',
      '')],
    ['  readonly sideChatParentPanel: SideChatParentPanel;\n', lines(
      '  /** Rubato: the thread\'s agents and taskforces (RubatoAgentsPanel.tsx). */',
      '  readonly agentPanelModel: AgentPanelModel;',
      '  /** The thread\'s session directory; an agent\'s conversation is read under it. */',
      '  readonly cwd: string | null;',
      '  /** Opens a T3 delegated child thread directly when clicked in RubatoAgentsPanel. */',
      '  readonly onOpenThread?: ((threadId: ThreadId) => void) | undefined;',
      '  readonly sideChatParentPanel: SideChatParentPanel;',
      ''), 'replace'],
    [lines(
      '    case "device":',
      '      return (',
      '        <Suspense fallback={null}>',
      '          <DevicePanel',
      ''), lines(
      '    case "agents":',
      '      return (',
      '        <RubatoAgentsPanel',
      '          model={props.agentPanelModel}',
      '          environmentId={props.environmentId}',
      '          threadId={threadRef.threadId}',
      '          cwd={props.cwd}',
      '          onOpenThread={props.onOpenThread}',
      '        />',
      '      );',
      '    case "device":',
      '      return (',
      '        <Suspense fallback={null}>',
      '          <DevicePanel',
      ''), 'replace'],
  ],
  // Rubato: route Thread Details' subagents panel toggle to Rubato's Agents surface
  // so upstream's duplicate "subagents" right-panel tab is never opened (frozen item d).
  'apps/web/src/components/chat/ThreadRelationshipsControl.tsx': [
    [
      '    return panel.isOpen && panel.activeSurfaceId === "subagents";\n',
      '    return panel.isOpen && panel.activeSurfaceId === "agents";\n',
      'replace',
    ],
    [
      '      panels.open(ref, "subagents");\n',
      '      panels.open(ref, "agents");\n',
      'replace',
    ],
  ],
};
