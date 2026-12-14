// Rubato polish on T3's surfaces. Most of it is CSS in one overlay file,
// overlay/apps/web/src/rubatoPolish.css, imported at the top of index.css: hairlines,
// a rim of light and layered shadows on the glass that floats above content, a
// toolbar capsule, a right panel that pairs with the left sidebar, a quieter
// timeline minimap. Colors come from the theme roles, so every Rubato theme in
// light and dark gets the same treatment (theme-edits.mjs).
//
// The edits below change behavior or markup that CSS cannot reach:
// - Thread details hang from their toolbar button as a popover with a caret. When
//   the canvas has no room beside the chat, T3 floated them over the chat; Rubato
//   leaves them hidden instead and the button says why. The open state is kept, so
//   the details come back when room returns. Commit & push and project scripts live
//   only in this panel, so they wait for a wider canvas too.
// - The details show their section headings (Workspace, Version Control).
// - A split row (Commit & push | ⌄, main | ⌄) carries one hover fill: T3 filled the row and
//   then the hovered half again, so the half under the pointer showed a second gray box.
//   Rows round at 6px like the other macOS controls, and the divider between blocks is a
//   0.5px line on the 16px axis that rubatoPolish.css draws from a variable T3's own
//   placement rule raises, so the CSS stays off :has().
// - The details read as one list: 30px rows, 12px quieter chevrons, and the Tasks block's
//   steps on the rows' 16px icon column at the rows' 13px. The running step's icon is a ring
//   that fills as the list gets done (T3 drew a 14px primary-colored dot), and a step written
//   "[phase] text" shows its phase as a quiet prefix; the header pairs the count with a meter.
//   An editor's app icon (a filled square) sits a size down beside the line icons.
// - "Open a surface" in the empty right panel fills the panel width with larger rows.
// - An unsent draft is a state, not a warning: its sidebar row keeps the normal
//   surface and the pen turns the sidebar's muted color instead of warning yellow.
// - Sidebar cards read over the see-through material. A read or background
//   thread's title was the muted gray and a working row faded to 70% on top, so
//   over a bright wallpaper the titles sank into it. The title now takes the
//   foreground one step below an unread one (80% against 90-100%), and a working
//   row keeps full opacity; its blue status already says it runs on its own.
// - The card's third line leaves the default branch unnamed (rubatoDefaultBranch.ts)
//   and keeps its height, so the model logo stays under the title.
// - The header's New thread button carries the sidebar's foreground and a firmer
//   stroke, and New project its muted color; both were the muted color mixed 40%
//   into the opaque sidebar color, which the material no longer paints.
export const polishOverlays = [
  'apps/web/src/rubatoPolish.css',
  'apps/web/src/components/chat/rubatoDetailsCaret.ts',
  'apps/web/src/components/settings/RubatoSettingsPatterns.tsx',
  'apps/web/src/components/sidebar/rubatoDefaultBranch.ts',
  'apps/web/src/components/sidebar/rubatoDefaultBranch.test.ts',
];

const lines = (...parts) => `${parts.join('\n')}\n`;

export const polishEdits = {
  // The thread row moved out of Sidebar.tsx into this component; its surface, its
  // title tint and its third line are edited where they live now.
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    [
      'export const draftSurfaceClassName = "bg-warning/4 hover:bg-warning/8";\nexport const draftPenClassName = "size-3 shrink-0 text-warning-foreground";\n',
      [
        '// Rubato: an unsent draft is a state, not a warning (polish-edits.mjs).',
        'export const draftSurfaceClassName = "bg-transparent hover:bg-sidebar-row-hover";',
        'export const draftPenClassName = "size-3 shrink-0 text-sidebar-muted-foreground";',
        '',
      ].join('\n'),
      'replace',
    ],
    ['import { MiddleTruncate } from "../ui/middle-truncate";\n',
      'import { isDefaultBranchName } from "./rubatoDefaultBranch";\n'],
    [
      '    shouldRecede &&\n      (status === "preparing" || status === "working") &&\n      "opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",\n',
      '    // Rubato: a working row keeps full opacity; its status says it runs (polish-edits.mjs).\n',
      'replace',
    ],
    [
      '      case "branch":\n        if (!checkoutThread.branch) return null;\n',
      '      case "branch":\n        if (!checkoutThread.branch || isDefaultBranchName(checkoutThread.branch)) return null;\n',
      'replace',
    ],
  ],
  'apps/web/src/components/Sidebar.tsx': [
    ['          <SidebarGroup className="z-[1]">\n            <SidebarThreadHeader\n',
      '          <SidebarGroup className="z-[1]" data-rubato-thread-header>\n            <SidebarThreadHeader\n',
      'replace'],
  ],
  'apps/web/src/index.css': [
    ['@import "tailwindcss";\n', '@import "tailwindcss";\n@import "./rubatoPolish.css";\n', 'replace'],
  ],
  'apps/web/src/components/chat/ThreadDetailsCard.tsx': [
    [
      'import { Popover, PopoverPopup, PopoverCreateHandle } from "../ui/popover";\n',
      'import { Popover, PopoverPopup, PopoverCreateHandle } from "../ui/popover";\nimport { useDetailsCaretOffset } from "./rubatoDetailsCaret";\n',
      'replace',
    ],
    [
      '  const mode = placement ? "inline" : "popover";\n',
      [
        '  const mode = placement ? "inline" : "popover";',
        '  const [asideElement, setAsideElement] = useState<HTMLElement | null>(null);',
        '  const caretOffset = useDetailsCaretOffset(asideElement);',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      '          data-density={density}\n          data-thread-details-panel="inline"\n        >\n          {card}\n        </aside>\n',
      [
        '          data-density={density}',
        '          data-thread-details-panel="inline"',
        '          ref={setAsideElement}',
        '        >',
        '          {caretOffset !== null ? (',
        '            <span aria-hidden data-rubato-popover-caret style={{ left: caretOffset }} />',
        '          ) : null}',
        '          {card}',
        '        </aside>',
        '',
      ].join('\n'),
      'replace',
    ],
    // The popover is the card with no room beside it. Upstream now keeps it mounted
    // and opens it from the store, so closing the open state is what hides the card
    // where the old markup dropped the popup element outright.
    [
      '      open={mode === "popover" && popoverOpen}\n',
      [
        '      // Rubato: no room beside the chat, so the details stay hidden instead of',
        '      // covering it; the toolbar button says why (polish-edits.mjs).',
        '      open={false}',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  'apps/web/src/components/chat/PanelLayoutControls.tsx': [
    [
      'import { PopoverCreateHandle, PopoverTrigger } from "../ui/popover";\n',
      'import { PopoverCreateHandle } from "../ui/popover";\n',
      'replace',
    ],
    [
      [
        '  const threadPanelControl = (',
        '    <SharedTooltipTrigger',
        '      render={<span className="flex shrink-0" data-thread-panel-toggle />}',
        '      label={',
        '        threadPanelShortcutLabel',
        '          ? gt`Toggle thread details (${{ shortcut: threadPanelShortcutLabel }})`',
        '          : gt`Toggle thread details`',
        '      }',
        '      side="bottom"',
        '    >',
        '      {threadPanelPresentation === "popover" ? (',
        '        <PopoverTrigger handle={threadPanelPopoverHandle} render={threadPanelToggle} />',
        '      ) : (',
        '        threadPanelToggle',
        '      )}',
        '    </SharedTooltipTrigger>',
        '  );',
        '',
      ].join('\n'),
      [
        '  const threadPanelControl = (',
        '    <SharedTooltipTrigger',
        '      render={<span className="flex shrink-0" data-thread-panel-toggle />}',
        '      label={',
        '        threadPanelPresentation === "popover"',
        '          ? gt`Widen the window or close the right panel to show thread details`',
        '          : threadPanelShortcutLabel',
        '            ? gt`Toggle thread details (${{ shortcut: threadPanelShortcutLabel }})`',
        '            : gt`Toggle thread details`',
        '      }',
        '      side="bottom"',
        '    >',
        '      {threadPanelPresentation === "popover" ? (',
        '        // Rubato: no room beside the chat; the details stay hidden rather than',
        '        // cover it, and come back when the canvas widens (polish-edits.mjs).',
        '        <Toggle',
        '          className="relative shrink-0 [-webkit-app-region:no-drag]"',
        '          pressed={false}',
        '          disabled',
        '          aria-label="Toggle thread details panel"',
        '          variant="ghost"',
        '          size="sm"',
        '        >',
        '          <SquareMenuIcon className="size-4" />',
        '        </Toggle>',
        '      ) : (',
        '        threadPanelToggle',
        '      )}',
        '    </SharedTooltipTrigger>',
        '  );',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  'apps/web/src/components/chat/ThreadDetailsBlocks.tsx': [
    [
      '                    title={groupTitles[group]}\n                    showHeading={false}\n                    separated={false}\n',
      '                    title={groupTitles[group]}\n                    showHeading\n                    separated={false}\n',
      'replace',
    ],
    [
      '                    "border-border/65 [[data-thread-details-unit]:has([data-thread-details-block]:not(:empty))~&]:border-t",\n',
      '                    "[[data-thread-details-unit]:has([data-thread-details-block]:not(:empty))~&]:[--rb-divider:1]",\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/OpenInPicker.tsx': [
    ['            isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3.5",\n            getOpenInIconClass(primaryOption.kind),\n',
      lines(
        '            isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3.5",',
        '            getOpenInIconClass(primaryOption.kind),',
        "            // Rubato: an editor's app icon fills its box, so in the panel it sits a size down",
        '            // beside the line icons, centered in their 16px column (polish-edits.mjs).',
        '            isPanel && primaryOption.kind === "brand" && "mx-px size-3.5",'),
      'replace'],
  ],
  'apps/web/src/components/chat/ThreadDetailsTasks.tsx': [
    ['import { CheckIcon, ChevronDownIcon, CircleDotIcon, CircleIcon } from "lucide-react";\n',
      'import { CheckIcon, ChevronDownIcon, CircleIcon } from "lucide-react";\n', 'replace'],
    ["/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */\n",
      lines(
        '// Rubato: a step written "[phase] text" shows its phase as a quiet prefix (polish-edits.mjs).',
        'const RUBATO_PHASE_PREFIX = /^\\[([^\\]]+)\\]\\s*/;',
        '',
        'function RubatoStepText({ text }: { readonly text: string }) {',
        '  const match = RUBATO_PHASE_PREFIX.exec(text);',
        '  if (!match) return <>{text}</>;',
        '  return (',
        '    <>',
        '      <span className="me-1.5 text-muted-foreground">{match[1]}</span>',
        '      {text.slice(match[0].length)}',
        '    </>',
        '  );',
        '}',
        '',
        '// Rubato: the running step\'s icon fills as the list gets done.',
        'function RubatoProgressRing({ done, total }: { readonly done: number; readonly total: number }) {',
        '  const circumference = 2 * Math.PI * 6;',
        '  const filled = total > 0 ? (done / total) * circumference : 0;',
        '  return (',
        '    <svg viewBox="0 0 16 16" fill="none">',
        '      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity={0.22} strokeWidth={1.75} />',
        '      {filled > 0 ? (',
        '        <circle',
        '          cx="8"',
        '          cy="8"',
        '          r="6"',
        '          stroke="currentColor"',
        '          strokeWidth={1.75}',
        '          strokeLinecap="round"',
        '          strokeDasharray={`${filled} ${circumference}`}',
        '          transform="rotate(-90 8 8)"',
        '        />',
        '      ) : null}',
        '      <circle cx="8" cy="8" r="2" fill="currentColor" />',
        '    </svg>',
        '  );',
        '}',
        '',
        "/** The agent's latest task list; collapsed, or in a short card, it keeps only the current step. */"),
      'replace'],
    ['            {current?.text ?? gt`All done`}\n',
      '            {current ? <RubatoStepText text={current.text} /> : gt`All done`}\n', 'replace'],
    ['          {count}\n          <ChevronDownIcon\n',
      lines(
        '          <span aria-hidden className="h-[3px] w-7 shrink-0 overflow-hidden rounded-[2px] bg-muted-foreground/20">',
        '            <span',
        '              className="block h-full rounded-[2px] bg-info"',
        '              style={{ width: `${plan.steps.length > 0 ? Math.round((done / plan.steps.length) * 100) : 0}%` }}',
        '            />',
        '          </span>',
        '          {count}',
        '          <ChevronDownIcon'),
      'replace'],
    ['          <li key={step.id} className="flex min-w-0 items-start gap-2 px-2.5 py-1">\n',
      '          <li key={step.id} className="flex min-w-0 items-start gap-2.5 px-2.5 py-[5px]">\n', 'replace'],
    ['                "flex h-4 shrink-0 items-center [&>svg]:size-3.5",\n',
      '                "flex h-5 shrink-0 items-center [&>svg]:size-4",\n', 'replace'],
    ['                    ? "text-primary"\n                    : "text-muted-foreground/40",\n',
      '                    ? "text-info"\n                    : "text-muted-foreground/40",\n', 'replace'],
    ['                <CircleDotIcon />\n',
      '                <RubatoProgressRing done={done} total={plan.steps.length} />\n', 'replace'],
    ['              {step.text}\n', '              <RubatoStepText text={step.text} />\n', 'replace'],
  ],
  'apps/web/src/components/chat/threadDetailsPanelStyles.ts': [
    [
      'const THREAD_DETAILS_PANEL_HALF_HOVER_SURFACE_CLASS =\n  "hover:bg-black/[0.035] dark:hover:bg-white/[0.08]";\n',
      '// Rubato: the row\'s own fill is the only one; a half adds none (polish-edits.mjs).\nconst THREAD_DETAILS_PANEL_HALF_HOVER_SURFACE_CLASS = "";\n',
      'replace',
    ],
    [
      'const THREAD_DETAILS_PANEL_SPLIT_BUTTON_SURFACE_CLASS = `${THREAD_DETAILS_PANEL_ROW_SURFACE_CLASS} data-popup-open:!bg-black/[0.035] dark:data-popup-open:!bg-white/[0.08]`;\n',
      '// Rubato: the split group fills once on hover and while its menu is open; the halves stay clear.\nconst THREAD_DETAILS_PANEL_SPLIT_BUTTON_SURFACE_CLASS = `${THREAD_DETAILS_PANEL_RESTING_BUTTON_SURFACE_CLASS} hover:!bg-transparent data-pressed:!bg-transparent data-popup-open:!bg-transparent`;\n',
      'replace',
    ],
    ['// The row keeps its soft fill while each half stacks a second one, like the split controls nearby.\n', '', 'replace'],
    ['const THREAD_DETAILS_PANEL_CONTROL_CLASS = `h-8 min-w-0 rounded-lg ', 'const THREAD_DETAILS_PANEL_CONTROL_CLASS = `h-[30px] min-w-0 rounded-md ', 'replace'],
    ['items-center rounded-s-lg ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS}', 'items-center rounded-s-md ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS}', 'replace'],
    ['= `rounded-e-lg ${THREAD_DETAILS_PANEL_HALF_HOVER_SURFACE_CLASS}`;', '= `rounded-e-md ${THREAD_DETAILS_PANEL_HALF_HOVER_SURFACE_CLASS}`;', 'replace'],
    ['`h-8 w-full min-w-0 justify-start rounded-lg border border-transparent ', '`h-[30px] w-full min-w-0 justify-start rounded-md border border-transparent ', 'replace'],
    ['text-[13px] font-medium text-foreground/80 sm:h-8 sm:text-[13px]`;', 'text-[13px] font-medium text-foreground/80 sm:h-[30px] sm:text-[13px]`;', 'replace'],
    ['export const THREAD_DETAILS_PANEL_CHEVRON_CLASS = "size-4 shrink-0 text-muted-foreground";\n',
      'export const THREAD_DETAILS_PANEL_CHEVRON_CLASS = "size-3 shrink-0 text-muted-foreground/70";\n', 'replace'],
    ['[&_[data-slot=select-icon]>svg]:size-4', '[&_[data-slot=select-icon]>svg]:size-3', 'replace'],
    ['`group/details-split flex w-full items-center rounded-lg ', '`group/details-split flex w-full items-center rounded-md ', 'replace'],
  ],
  'apps/web/src/components/RightPanelTabs.tsx': [
    // The content card is drawn only around an opened surface. Marking the empty state
    // here keeps the CSS off :has(), which re-ran style on every streamed message.
    [
      '      <div className="flex min-h-0 flex-1 flex-col" data-right-panel-surface-content>\n',
      '      <div\n        className="flex min-h-0 flex-1 flex-col"\n        data-right-panel-surface-content\n        data-surface-empty={props.activeSurfaceId === null ? "" : undefined}\n      >\n',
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
    // Unavailable rows match the available ones (the group divider class comes from surface-menu-edits.mjs).
    [
      '"flex h-8 w-full cursor-default items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm opacity-50",\n                      surfaceGroupStartClass(actions, index),\n                    )}\n                  >\n                    {actionIcon(action, "size-4")}\n',
      '"flex h-10 w-full cursor-default items-center gap-3 rounded-(--control-radius) px-3 text-left text-[0.9375rem] opacity-50",\n                      surfaceGroupStartClass(actions, index),\n                    )}\n                  >\n                    {actionIcon(action, "size-[1.125rem]")}\n',
      'replace',
    ],
  ],
};
