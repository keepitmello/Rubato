// The floating thread details (the popover under the toolbar's details button):
// - The run-context row names the workspace (Current checkout, Worktree) with the
//   folder icon. Upstream printed the machine there ("WY@Mac") once a host list
//   existed, so the row read as a machine while it chooses a folder; the machine
//   now rides along as a small tag at the row's end. The toolbar keeps upstream's
//   machine label, where the row is the host picker's only face.
// - "Add project script" is gone while the project has no scripts, saved or in a
//   checked-in t3.json: an empty row that only opens an editor. A project with
//   scripts still shows its run button and the import entries.
// - Team and Agents sections sit between Workspace and Version Control and show
//   what runs for this thread now (chat/RubatoThreadDetailsAgents.tsx).
export const floatingMenuOverlays = [
  'apps/web/src/components/chat/RubatoThreadDetailsAgents.tsx',
  'apps/web/src/components/chat/RubatoThreadDetailsAgents.test.tsx',
];

const lines = (...parts) => `${parts.join('\n')}\n`;

export const floatingMenuEdits = {
  'apps/web/src/components/BranchToolbar.tsx': [
    ['  const icon = showEnvironmentIndicator ? environmentIcon : workspaceIcon;\n',
      lines(
        '  // Rubato: in the details panel the machine is a tag at the row end (floating-menu-edits.mjs).',
        '  const icon = showEnvironmentIndicator && !isPanel ? environmentIcon : workspaceIcon;'),
      'replace'],
    [lines(
      '  const triggerContent = (',
      '    <>',
      '      {icon}',
      '      <ComposerContextLabel displayMode={isPanel ? "panel" : "toolbar"}>',
      '        {showEnvironmentIndicator ? (',
      '          <span dir={textDirection(machineLabel)}>{machineLabel}</span>',
      '        ) : mode === "toolbar" ? (',
      '          (autoEnvironmentLabel ?? workspaceLabel)',
      '        ) : (',
      '          workspaceLabel',
      '        )}',
      '      </ComposerContextLabel>',
      '      {mode === "machine" && !offersWorkspaceModes ? workspaceIcon : null}',
      '    </>',
      '  );'),
      lines(
        '  const triggerContent = (',
        '    <>',
        '      {icon}',
        '      <ComposerContextLabel displayMode={isPanel ? "panel" : "toolbar"}>',
        '        {isPanel',
        '          ? workspaceLabel',
        '          : showEnvironmentIndicator ? (',
        '              <span dir={textDirection(machineLabel)}>{machineLabel}</span>',
        '            ) : mode === "toolbar" ? (',
        '              (autoEnvironmentLabel ?? workspaceLabel)',
        '            ) : (',
        '              workspaceLabel',
        '            )}',
        '      </ComposerContextLabel>',
        '      {isPanel && showEnvironmentIndicator ? (',
        '        <span',
        '          data-run-host',
        '          className="me-1.5 inline-flex min-w-0 max-w-[45%] shrink items-center gap-1 rounded-md bg-muted-foreground/10 px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground"',
        '        >',
        '          {autoEnvironmentLabel ? (',
        '            <ScaleIcon className="size-3 shrink-0" aria-hidden="true" />',
        '          ) : (',
        '            <EnvironmentMachineIcon kind={activeEnvironment?.machine ?? "server"} className="size-3 shrink-0" />',
        '          )}',
        '          <span className="min-w-0 truncate">{autoEnvironmentLabel ?? machineLabel}</span>',
        '        </span>',
        '      ) : null}',
        '    </>',
        '  );'),
      'replace'],
  ],
  'apps/web/src/components/chat/threadDetailsItems.ts': [
    ['  { id: "branch", group: "versionControl", label: msg("Branch and pull request") },\n',
      '  // Rubato: Team and Agents block between Workspace and Version Control (floating-menu-edits.mjs).\n  { id: "rubatoAgents", group: null, label: msg("Agents") },\n'],
  ],
  'apps/web/src/components/chat/threadDetailsItems.test.ts': [
    ['      "scripts",\n      "branch",\n',
      '      "scripts",\n      "rubatoAgents",\n      "branch",\n',
      'replace'],
  ],
  'apps/web/src/components/chat/ThreadDetailsPanel.tsx': [
    ['import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";\n',
      lines(
        'import { RubatoThreadDetailsAgents } from "./RubatoThreadDetailsAgents";',
        'import type { AgentPanelModel } from "../rubatoAgentPanelModel";')],
    ['  onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;\n  usage: ThreadDetailsUsageInput;\n  taskList: TaskListPlan | null;\n}\n',
      lines(
        '  /** Rubato: what runs for this thread, for the Agents section (floating-menu-edits.mjs). */',
        '  rubatoAgents?: AgentPanelModel | undefined;',
        '  /** Opens a T3 delegated child thread directly when clicked in RubatoThreadDetailsAgents. */',
        '  onOpenThread?: ((threadId: ThreadId) => void) | undefined;')],
    [lines(
      '          scripts:',
      '            show.scripts && props.activeProjectScripts ? ('),
      lines(
        '          scripts:',
        '            // Rubato: no empty "Add project script" row (floating-menu-edits.mjs).',
        '            show.scripts &&',
        '            props.activeProjectScripts &&',
        '            (props.activeProjectScripts.length > 0 || t3File.scripts.length > 0) ? ('),
      'replace'],
    ['          branch:\n            show.branch || show.pullRequests ? (\n',
      lines(
        '          rubatoAgents:',
        '            density !== "essential" && props.rubatoAgents ? (',
        '              <RubatoThreadDetailsAgents',
        '                model={props.rubatoAgents}',
        '                environmentId={props.environmentId}',
        '                threadId={props.threadId}',
        '                separated={density === "full"}',
        '                onOpenThread={props.onOpenThread}',
        '              />',
        '            ) : null,')],
    [lines(
      '          relationships:',
      '            density === "full" && !props.draftId && (visible.lineage || visible.sideChats) ? (',
      '              <ThreadRelationshipsPanel',
      '                environmentId={props.environmentId}',
      '                threadId={props.threadId}',
      '                showLineage={visible.lineage}',
      '                showSideChats={visible.sideChats}',
      '              />',
      '            ) : null,'),
      lines(
        '          // Rubato: child agents live in RubatoThreadDetailsAgents & RubatoAgentsPanel, so hide Lineage (floating-menu-edits.mjs).',
        '          relationships:',
        '            density === "full" && !props.draftId && visible.sideChats ? (',
        '              <ThreadRelationshipsPanel',
        '                environmentId={props.environmentId}',
        '                threadId={props.threadId}',
        '                showLineage={false}',
        '                showSideChats={visible.sideChats}',
        '              />',
        '            ) : null,'),
      'replace'],
  ],
  'apps/web/src/components/chat/ThreadDetailsItemsMenu.tsx': [
    ['        {THREAD_DETAILS_ITEMS.map((item) => (\n',
      '        {/* Rubato: Lineage is replaced by RubatoThreadDetailsAgents (floating-menu-edits.mjs). */}\n        {THREAD_DETAILS_ITEMS.filter((item) => item.id !== "lineage").map((item) => (\n',
      'replace'],
  ],
  'apps/web/src/components/ChatView.tsx': [
    ['                  onDeleteProjectScript={deleteProjectScriptStable}\n',
      '                  rubatoAgents={agentPanelModel}\n                  onOpenThread={onOpenRelatedThreadStable}\n'],
  ],
};
