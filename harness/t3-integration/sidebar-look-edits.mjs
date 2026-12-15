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
