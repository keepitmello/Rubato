// The sidebar as it looks on T3 v0.1.0 (intent t3-v0-1-11-bump: the sidebar stays as it is).
// T3 v0.1.11 restyled the new sidebar; every change that shows with Rubato's settings goes
// back here, and upstream additions that stay hidden until turned on are left alone.
//
// - Card titles: a read or background thread's title is the foreground at 80% (T3 v0.1.11:
//   75%, full on hover), a read active one 90%, an unread one full.
// - Cards keep three lines and one height: the branch line stays, empty, so the model logo
//   sits under the title (T3 v0.1.11 drops an empty third line and moves the logo up). The
//   branch and scratch machine there are the faint 40% gray.
// - The pin sits right of the project name, beside the time (T3 v0.1.11: left of the name).
// - The project name is medium weight on rows that do not recede.
// - Settled rows fade their text to 70% gray at rest; the open and selected rows have no
//   light-theme rim.
// - Shelf headers read "Settled (4)" while folded and "Settled" open, with the rule running to
//   a chevron that points up while folded; Snoozed is blue (T3 v0.1.11: a trailing count, no
//   rule, a sideways chevron, all muted). The header component's tones are v0.1.0's.
// - The undo notice is a card above the footer (RubatoThreadUndoNotice.tsx), and the footer
//   pads 4px below as above.
// - The narrow-window project picker lists projects in Rubato's order (T3 v0.1.11 lifts pinned
//   projects first); archived projects stay out, as upstream. It opens under the search field,
//   left-aligned and as wide as its names (up to 18rem), and each project keeps its settings
//   gear in view (T3 v0.1.11: 18rem under the button, gear and pin on the highlighted row).
// - The narrow-window drawer is as wide as its content, at most the window (T3 v0.1.11: the
//   window less 12px). v0.1.0 set an invalid width there, which the browser drops to auto.
// - Thread cards hide the execution environment badge by default (both desktop and mobile);
//   users who want it can still enable Environment in Settings -> Appearance -> Thread cards.
export const sidebarLookOverlays = [
  'apps/web/src/components/sidebar/RubatoThreadUndoNotice.tsx',
];

export const sidebarLookEdits = {
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    [
      [
        '                  ? "text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-visible/sidebar-row:text-sidebar-foreground"',
        '                  : status === "failed" && !isUnread && !isWoke',
        '                    ? "text-sidebar-foreground/95"',
        '                    : "text-sidebar-foreground",',
        '',
      ].join('\n'),
      [
        '                  ? "text-sidebar-foreground/80"',
        '                  : isUnread || isWoke || status === "input" || status === "request"',
        '                    ? "text-sidebar-foreground"',
        '                    : status === "failed"',
        '                      ? "text-sidebar-foreground/95"',
        '                      : "text-sidebar-foreground/90",',
        '',
      ].join('\n'),
      'replace',
    ],
    ['                shouldRecede\n                  ? "text-secondary-label"\n                  : props.isActive ||\n                      isWoke ||',
      '                shouldRecede\n                  ? "text-secondary-label/70"\n                  : props.isActive ||\n                      isWoke ||',
      'replace'],
    [
      [
        '      case "projectName":',
        '        return props.projectDisplayName ? (',
        '          <span',
        '            className={cn(',
        '              "truncate font-normal text-secondary-label text-xs",',
        '              sidebarRowItemFlexClassName(token, titleStretches),',
        '            )}',
        '            dir={textDirection(props.projectDisplayName)}',
        '          >',
        '            {props.projectDisplayName}',
        '          </span>',
        '        ) : null;',
        '',
      ].join('\n'),
      [
        '      case "projectName":',
        '        return props.projectDisplayName ? (',
        '          <span',
        '            className={cn(',
        '              "truncate text-secondary-label text-xs",',
        '              shouldRecede ? "font-normal" : "font-medium",',
        '              sidebarRowItemFlexClassName(token, titleStretches),',
        '            )}',
        '            dir={textDirection(props.projectDisplayName)}',
        '          >',
        '            {props.projectDisplayName}',
        '          </span>',
        '        ) : null;',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      [
        '              {/* Left of the status slot, the pin would slide when hover swaps the',
        '                  label for the wider row controls. */}',
        '              {pinIndicator}',
        '              {hostPressureIcon}',
        '              {renderLine("top", topTokens.slice(leadingTopTokens))}',
        '',
      ].join('\n'),
      [
        '              {hostPressureIcon}',
        '              {renderLine("top", topTokens.slice(leadingTopTokens))}',
        '              {/* Rubato: the pin beside the time, as on v0.1.0 (sidebar-look-edits.mjs). */}',
        '              {pinIndicator}',
        '',
      ].join('\n'),
      'replace',
    ],
    // Rubato: a card keeps its third line and same height so the model logo stays under the title.
    [
      [
        '      : {',
        '          lines: props.layout,',
        '          titleLine,',
        '          keepLines: props.layout.keepLines,',
        '          hasContent: (token) => nodeFor(token) !== null,',
        '        },',
        '',
      ].join('\n'),
      [
        '      : {',
        '          lines: props.layout,',
        '          titleLine,',
        '          keepLines: props.layout.keepLines.length > 0 ? props.layout.keepLines : ["bottom"],',
        '          hasContent: (token) => nodeFor(token) !== null,',
        '        },',
        '',
      ].join('\n'),
      'replace',
    ],
    ['            {worktreeIndicator}\n            <span className="flex min-w-0">{branchName}</span>\n',
      '            {worktreeIndicator}\n            <span className="flex min-w-0 text-muted-foreground/40">{branchName}</span>\n',
      'replace'],
    ['            {environmentIcon}\n            <span className="min-w-0 truncate" dir={textDirection(props.environmentLabel)}>\n              {props.environmentLabel}\n            </span>\n',
      '            {environmentIcon}\n            <span className="min-w-0 truncate text-muted-foreground/40" dir={textDirection(props.environmentLabel)}>\n              {props.environmentLabel}\n            </span>\n',
      'replace'],
    ['      "[&:not(:hover):not(:focus-within)_*:not(.live-activity-focus_*)]:text-secondary-label",\n',
      '      "[&:not(:hover):not(:focus-within)_*:not(.live-activity-focus_*)]:text-secondary-label/70",\n',
      'replace'],
    ['      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"\n',
      '      ? // Rubato: no light-theme rim on the open row (sidebar-look-edits.mjs).\n        "bg-sidebar-row-active text-sidebar-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"\n',
      'replace'],
    ['        ? "bg-sidebar-row-selected text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"\n',
      '        ? "bg-sidebar-row-selected text-sidebar-foreground"\n',
      'replace'],
    ['"flex items-center self-center justify-self-end tabular-nums text-secondary-label",\n',
      '"flex items-center self-center justify-self-end tabular-nums text-secondary-label transition-opacity",\n',
      'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarListMarkers.tsx': [
    ['        tone={props.isDropTarget ? "accent" : props.dragging ? "emphasized" : "muted"}\n',
      [
        '        tone={',
        '          props.isDropTarget',
        '            ? "accent"',
        '            : props.dragging',
        '              ? "emphasized"',
        '              : shelf === "snoozed"',
        '                ? "info"',
        '                : "muted"',
        '        }',
        '',
      ].join('\n'),
      'replace'],
    ['        accessory={<span className="font-normal tabular-nums">{props.count}</span>}\n      >\n        {props.label}\n',
      '      >\n        {props.toggle.expanded ? props.label : `${props.label} (${props.count})`}\n',
      'replace'],
  ],
  'apps/web/src/components/ui/collapsible-section-header.tsx': [
    ['  muted: { label: "text-sidebar-muted-foreground", line: "bg-sidebar-border/50" },\n',
      '  muted: { label: "text-sidebar-muted-foreground/60", line: "bg-sidebar-border/60" },\n  info: { label: "text-blue-600 dark:text-blue-400", line: "bg-blue-500/20 dark:bg-blue-400/15" },\n',
      'replace'],
    ['!expanded && "-rotate-90")}', '!expanded && "rotate-180")}', 'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarChrome.tsx': [
    ['      <SidebarThreadUndoNotice />\n',
      '      {/* Rubato: the undo notice is a card above the footer (sidebar-look-edits.mjs). */}\n', 'replace'],
    ['    <SidebarFooter className="@container">\n', '    <SidebarFooter className="@container">\n      <RubatoThreadUndoNotice />\n', 'replace'],
    ['import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";\n',
      'import { RubatoThreadUndoNotice } from "./RubatoThreadUndoNotice";\n',
      'replace'],
  ],
  'apps/web/src/components/ui/sidebar.tsx': [
    ['const SIDEBAR_WIDTH_MOBILE = "calc(100vw - var(--spacing) * 3)";\n',
      'const SIDEBAR_WIDTH_MOBILE = "auto"; // Rubato: v0.1.0 drawer width (sidebar-look-edits.mjs)\n',
      'replace'],
    ['        "flex flex-col gap-2 px-[var(--sidebar-content-inset)] pt-1 pb-[var(--sidebar-content-inset)]",\n',
      '        "flex flex-col gap-2 px-[var(--sidebar-content-inset)] py-1", // Rubato: v0.1.0 footer (sidebar-look-edits.mjs)\n',
      'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarThreadHeader.tsx': [
    ['  searchInputRef: RefObject<HTMLInputElement | null>;\n',
      '  searchInputRef: RefObject<HTMLInputElement | null>;\n  /** Rubato: the field the narrow-window project picker opens under (sidebar-look-edits.mjs). */\n  searchFieldRef?: RefObject<HTMLDivElement | null>;\n',
      'replace'],
    ['  searchInputRef,\n  searchQuery,\n', '  searchInputRef,\n  searchFieldRef,\n  searchQuery,\n', 'replace'],
    ['      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5',
      '      <div ref={searchFieldRef} className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5',
      'replace'],
  ],
  'apps/web/src/components/Sidebar.tsx': [
    ['  const threadSearchInputRef = useRef<HTMLInputElement>(null);\n',
      '  const threadSearchInputRef = useRef<HTMLInputElement>(null);\n  // Rubato: the narrow-window project picker opens under the search field (sidebar-look-edits.mjs).\n  const rubatoSearchFieldRef = useRef<HTMLDivElement>(null);\n',
      'replace'],
    ['              searchInputRef={threadSearchInputRef}\n',
      '              searchInputRef={threadSearchInputRef}\n              searchFieldRef={rubatoSearchFieldRef}\n',
      'replace'],
    ['                  onOpenAddProject={openAddProjectCommandPalette}\n                />\n',
      '                  anchorRef={rubatoSearchFieldRef}\n                  onOpenAddProject={openAddProjectCommandPalette}\n                />\n',
      'replace'],
    ['  const scopeGroups = pickableProjectGroups(projectGroups);\n',
      '  // Rubato: the projects in Rubato\'s order, pinned ones not lifted (sidebar-look-edits.mjs).\n  void pickableProjectGroups;\n  const scopeGroups = projectGroups.filter((group) => !group.archived);\n',
      'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarProjectScopeMenu.tsx': [
    ['import { ProjectRowActions } from "../ProjectComboboxRow";\n',
      '// Rubato: the narrow-window picker draws its own settings gear (sidebar-look-edits.mjs).\n', 'replace'],
    ['import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";\n',
      'import { isProjectPinShortcut } from "../ProjectPinButton"; // Rubato: no pin button in the picker\n', 'replace'],
    ['  type ReactNode,\n', '  type ReactNode,\n  type RefObject,\n', 'replace'],
    ['  readonly onOpenAddProject: () => void;\n',
      '  readonly onOpenAddProject: () => void;\n  /** Rubato: anchor under the search field (sidebar-look-edits.mjs). */\n  readonly anchorRef?: RefObject<HTMLDivElement | null>;\n',
      'replace'],
    ['  onOpenAddProject,\n}: SidebarProjectScopeMenuProps) {\n',
      '  onOpenAddProject,\n  anchorRef,\n}: SidebarProjectScopeMenuProps) {\n',
      'replace'],
    [
      [
        '        align="start"',
        '        collisionAvoidance={{ side: "flip", align: "shift" }}',
        '        className="w-[min(18rem,var(--available-width))] overflow-hidden"',
        '',
      ].join('\n'),
      [
        '        align="start"',
        '        anchor={anchorRef}',
        '        collisionAvoidance={{ side: "flip", align: "shift" }}',
        '        className="max-w-[min(18rem,var(--available-width))] overflow-hidden"',
        '',
      ].join('\n'),
      'replace',
    ],
    [
      [
        '                  <ProjectRowActions',
        '                    pin={',
        '                      canPinProjectGroup(project) ? (',
        '                        <ProjectPinButton',
        '                          name={project.displayName}',
        '                          pinned={project.pinned}',
        '                          shortcutLabel={pinShortcutLabel}',
        '                          onToggle={() => toggleProjectGroupPin(project)}',
        '                        />',
        '                      ) : null',
        '                    }',
        '                    settings={',
        '                      <Button',
        '',
      ].join('\n'),
      [
        '                  // Rubato: the settings gear stays in view, no pin (sidebar-look-edits.mjs).',
        '                      <Button',
        '                        className="ml-auto"',
        '',
      ].join('\n'),
      'replace',
    ],
    ['                      </Button>\n                    }\n                  />\n                ) : (\n                  // Keeps "All projects" as tall as the project rows.\n',
      '                      </Button>\n                ) : (\n                  // Keeps "All projects" as tall as the project rows (Rubato: no pin column).\n',
      'replace'],
  ],
  'packages/shared/src/sidebarRowLayout.ts': [
    [
      [
        '  bottom: [',
        '    "environment:wide",',
        '    "spacer",',
        '    "terminals",',
        '    "subagents",',
        '    "pullRequest",',
        '    "issues",',
        '    "agents",',
        '  ],',
        '  hidden: ["branch:wide"],',
        '',
      ].join('\n'),
      [
        '  // Rubato: hide the execution environment badge on thread cards by default (sidebar-look-edits.mjs).',
        '  bottom: [',
        '    "spacer",',
        '    "terminals",',
        '    "subagents",',
        '    "pullRequest",',
        '    "issues",',
        '    "agents",',
        '  ],',
        '  hidden: ["environment:wide", "branch:wide"],',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
  'packages/client-runtime/src/threadRowLayout.ts': [
    [
      [
        '  bottom: ["environment:wide", "spacer", "pullRequest", "agents"],',
        '  hidden: ["projectName", "branch:wide", "terminals", "subagents", "issues"],',
        '',
      ].join('\n'),
      [
        '  // Rubato: hide the execution environment badge on mobile thread cards by default (sidebar-look-edits.mjs).',
        '  bottom: ["spacer", "pullRequest", "agents"],',
        '  hidden: ["environment:wide", "projectName", "branch:wide", "terminals", "subagents", "issues"],',
        '',
      ].join('\n'),
      'replace',
    ],
  ],
};
