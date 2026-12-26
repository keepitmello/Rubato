// Keep both launcher entry points on the same actions, order and keyboard behavior.
export const surfaceMenuOverlays = [
  'apps/web/src/components/preview/RubatoSurfaceActions.tsx',
  'apps/web/src/components/rubatoSurfaceGroups.ts',
  'apps/web/src/components/rubatoSurfaceGroups.test.ts',
];

export const surfaceMenuEdits = {
  'apps/web/src/components/RightPanelTabs.tsx': [
    ['import { cn } from "~/lib/utils";\n',
      'import { orderSurfaceActions, surfaceGroupStartClass } from "./rubatoSurfaceGroups";\n'],
    ['import { isPreviewFileSurface, type RightPanelSurface } from "~/rightPanelStore";',
      'import { NewMarkdownNoteDialog, type MarkdownNoteTarget } from "./files/NewMarkdownNoteDialog";\n' +
      'import { focusLauncherAction, LiveAgentBadge, type RubatoSurfaceProps, useRubatoSurfaceActions } from "./preview/RubatoSurfaceActions";\n'],
    ['interface RightPanelTabsProps {',
      'interface RightPanelTabsProps extends RubatoSurfaceProps {\n  noteTarget?: MarkdownNoteTarget | undefined;\n  hideAddSurface?: boolean;', 'replace'],
    ['function RightPanelEmptyState(props: {',
      'function RightPanelEmptyState(props: RubatoSurfaceProps & {\n  onAddNote?: (() => void) | undefined;', 'replace'],
    ['  const [renamingDevice, setRenamingDevice] = useState<string | null>(null);',
      '  const [newNoteTarget, setNewNoteTarget] = useState<MarkdownNoteTarget | null>(null);\n' +
      '  const onAddNote = props.noteTarget ? () => setNewNoteTarget(props.noteTarget ?? null) : undefined;\n'],
    ['            onAddFiles={props.onAddFiles}',
      '            onAddAgents={props.onAddAgents}\n            agentsAvailable={props.agentsAvailable}\n' +
      '            liveAgentCount={props.liveAgentCount}\n            onAddNote={onAddNote}\n' +
      '            onAddBrowserMirror={props.onAddBrowserMirror}\n            browserMirrorAvailable={props.browserMirrorAvailable}\n'],
    ['    </PreviewPanelShell>', '      {newNoteTarget ? <NewMarkdownNoteDialog target={newNoteTarget} onClose={() => setNewNoteTarget(null)} /> : null}\n'],
    ['    case "device":\n      return surface.title ?? surface.target?.name ?? resolve(msg("Device"));\n',
      '    case "agents":\n      return resolve(msg("Agents"));\n'],
    ['    case "device":\n      return surface.target?.platform === "ios" ? (\n',
      '    case "agents":\n      return <Bot className="size-3 shrink-0" />;\n'],
    ['        <Icon className={iconClassName} />\n      </span>',
      '        <Icon className={iconClassName} />\n        <LiveAgentBadge count={"badgeCount" in action ? action.badgeCount : 0} />\n      </span>', 'replace'],
    ['  const addSurfaceActions = [\n',
      '  const addSurfaceActions = [\n    ...useRubatoSurfaceActions(props, onAddNote, false),\n', 'replace'],
    ['  const canAddSurface = addSurfaceActions.some((action) => action.available);',
      '  const canAddSurface = !props.hideAddSurface && addSurfaceActions.some((action) => action.available);', 'replace'],
    ['                  onClick={action.onClick}\n                  className={cn(',
      '                  data-surface-action=""\n'],
    ['      setHighlight((highlightIndex + 1) % availableActions.length);',
      '      setHighlight(focusLauncherAction(event, highlightIndex, 1));', 'replace'],
    ['      setHighlight(\n        highlightIndex === -1\n          ? availableActions.length - 1\n          : (highlightIndex - 1 + availableActions.length) % availableActions.length,\n      );',
      '      setHighlight(focusLauncherAction(event, highlightIndex, -1));', 'replace'],
    // Launcher: arrows walk availableActions, which derives from this ordered list.
    ['  const actions = [\n', '  const unorderedActions = [\n    ...useRubatoSurfaceActions(props, props.onAddNote, true),\n', 'replace'],
    ['  type SurfaceAction = (typeof actions)[number];\n',
      '  const actions = orderSurfaceActions(unorderedActions);\n\n'],
    ['          {actions.map((action) =>\n', '          {actions.map((action, index) =>\n', 'replace'],
    ['                className="group relative"\n',
      '                className={cn("group relative", surfaceGroupStartClass(actions, index))}\n',
      'replace'],
    ['                    className="flex h-8 w-full cursor-default items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm opacity-50"\n',
      '                    className={cn(\n                      "flex h-10 w-full cursor-default items-center gap-3 rounded-(--control-radius) px-3 text-left text-[0.9375rem] opacity-50",\n                      surfaceGroupStartClass(actions, index),\n                    )}\n',
      'replace'],
    // "+" menu
    ['                    {addSurfaceActions.map((action) => {\n                      const Icon = action.icon;\n',
      '                    {orderSurfaceActions(addSurfaceActions).map((action, index, ordered) => {\n                      const Icon = action.icon;\n                      const groupStart = surfaceGroupStartClass(ordered, index);\n',
      'replace'],
    ['                              className="[&>svg:last-child]:ms-0"\n',
      '                              className={cn("[&>svg:last-child]:ms-0", groupStart)}\n',
      'replace'],
    ['                        <SurfaceMenuItem\n                          key={action.label}\n',
      '                        <SurfaceMenuItem\n                          key={action.label}\n                          className={groupStart}\n',
      'replace'],
    ['  shortcut: string;\n  onPreload?: () => void;\n  onClick: () => void;\n  children: ReactNode;\n}) {\n  const item = (\n    <MenuItem\n      className={!props.available ? "data-disabled:pointer-events-auto" : undefined}\n',
      '  shortcut: string;\n  onPreload?: () => void;\n  onClick: () => void;\n  children: ReactNode;\n  className?: string | undefined;\n}) {\n  const item = (\n    <MenuItem\n      className={cn(!props.available && "data-disabled:pointer-events-auto", props.className)}\n',
      'replace'],
    // The content card is drawn only around an opened surface. Marking the empty state
    // here keeps the CSS off :has(), which re-ran style on every streamed message.
    [
      '      <div className="relative flex min-h-0 flex-1 flex-col" data-right-panel-surface-content>\n',
      '      <div\n        className="relative flex min-h-0 flex-1 flex-col"\n        data-right-panel-surface-content\n        data-surface-empty={props.activeSurfaceId === null ? "" : undefined}\n      >\n',
      'replace',
    ],
    [
      [
        '      <div className="w-full max-w-xs py-6">',
        '        <h3 className="mb-3 text-center font-medium text-foreground text-sm">',
        '          <T>Open a surface</T>',
        '        </h3>',
        '        <div className="flex flex-col gap-0.5">',
        '',
      ].join('\n'),
      [
        '      <div className="w-full max-w-md py-6">',
        '        <h3 className="mb-4 text-center font-semibold text-[0.9375rem] text-foreground">',
        '          <T>Open a surface</T>',
        '        </h3>',
        '        <div className="flex flex-col gap-1">',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '"flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm transition-colors group-hover:bg-accent/60",\n                    isHighlighted(action) &&\n                      "bg-accent/60 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",\n                  )}\n                >\n                  {actionIcon(action, "size-4")}\n',
      '"flex h-10 w-full cursor-pointer items-center gap-3 rounded-(--control-radius) px-3 text-left text-[0.9375rem] transition-colors group-hover:bg-accent/60",\n                    isHighlighted(action) &&\n                      "bg-accent/60 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",\n                  )}\n                >\n                  {actionIcon(action, "size-[1.125rem]")}\n',
      'replace',
    ],
    ['                    {actionIcon(action, "size-4")}\n                    <span',
      '                    {actionIcon(action, "size-[1.125rem]")}\n                    <span', 'replace'],
  ],
};
