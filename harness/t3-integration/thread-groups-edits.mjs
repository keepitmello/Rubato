// Thread groups UX (replaces the old Rubato-only thread folders with T3's native ThreadGroup):
//
// - Server default on (packages/contracts/src/settings.ts): threadGroupsEnabled defaults to true
//   so groups work out of the box on desktop and phone without hunting through Labs.
// - Desktop single-entry focus (sidebar/rubatoThreadGroupScope.tsx): choosing a thread group
//   from the rail's Projects window or from a home group's Focus button narrows the sidebar to
//   that group's threads (replacing any project scope), hides redundant nested group headings
//   while focused, and starts new threads directly in that group.
// - Phone: hides the Environment filter when only one Mac is paired (mobile already has T3's
//   native thread groups).
//
// Sidebar and row integration lives in sidebar-integration-edits.mjs.
export const threadGroupsOverlays = [
  'apps/web/src/components/sidebar/rubatoThreadGroupScope.tsx',
  'apps/web/src/components/sidebar/rubatoThreadGroupScope.test.ts',
];

export const threadGroupsEdits = {
  'packages/contracts/src/settings.ts': [
    [
      '  threadGroupsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),\n',
      '  // Rubato: Thread groups on by default; users can still turn them off in Labs (thread-groups-edits.mjs).\n'
        + '  threadGroupsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),\n',
      'replace',
    ],
  ],
  // Focus-group button on home thread group headers, beside the ⋯ menu and at the top of its menu.
  'apps/web/src/components/sidebar/SidebarThreadGroup.tsx': [
    ['  EllipsisIcon,\n',
      '  EllipsisIcon,\n  Maximize2Icon,\n',
      'replace'],
    ['import { Button } from "../ui/button";\n',
      'import { Button } from "../ui/button";\nimport { SharedTooltipTrigger } from "../ui/shared-tooltip";\n',
      'replace'],
    ['  tint: ProjectIconColor | undefined;\n})',
      '  tint: ProjectIconColor | undefined;\n  /** Rubato: enter single-group focus directly from this header (thread-groups-edits.mjs). */\n  onFocusGroup?: (() => void) | undefined;\n})',
      'replace'],
    ['        <span\n          className={cn(\n            "absolute top-1 right-0.5 bottom-0 flex items-center opacity-0 group-any-hover/thread-group:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:right-1",\n            menuOpen && "opacity-100",\n          )}\n        >\n          <MenuTrigger\n',
      [
        '        <span',
        '          className={cn(',
        '            "absolute top-1 right-0.5 bottom-0 flex items-center gap-0.5 opacity-0 group-any-hover/thread-group:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:right-1",',
        '            menuOpen && "opacity-100",',
        '          )}',
        '        >',
        '          {props.onFocusGroup ? (',
        '            <SharedTooltipTrigger',
        '              render={',
        '                <Button',
        '                  data-sidebar-action-for={id}',
        '                  data-rubato-group-focus-button=""',
        '                  size="icon-xs"',
        '                  variant="ghost-muted"',
        '                  aria-label="Focus group"',
        '                  onPointerDown={(event) => event.stopPropagation()}',
        '                  onClick={(event) => {',
        '                    event.stopPropagation();',
        '                    props.onFocusGroup?.();',
        '                  }}',
        '                />',
        '              }',
        '              label="Focus group"',
        '            >',
        '              <Maximize2Icon className="size-3" />',
        '            </SharedTooltipTrigger>',
        '          ) : null}',
        '          <MenuTrigger',
        '',
      ].join('\n'),
      'replace'],
    ['          {destinations.length > 1 ? (\n',
      [
        '          {props.onFocusGroup ? (',
        '            <>',
        '              <MenuItem onClick={() => props.onFocusGroup?.()}>',
        '                <Maximize2Icon />',
        '                <span>Focus group</span>',
        '              </MenuItem>',
        '              <MenuSeparator />',
        '            </>',
        '          ) : null}',
        '          {destinations.length > 1 ? (',
        '',
      ].join('\n'),
      'replace'],
    ["import { canSnooze } from \"@t3tools/client-runtime/state/thread-settled\";\n",
      "import { uiText } from \"../../rubatoI18n\";\n", 'replace'],
    [`import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "../Sidebar.snooze";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
`,
      "import { snoozeWakeLabel } from \"../Sidebar.snooze\";\n", 'replace'],
    ["  AlarmClockOffIcon,\n",
      "  BookmarkIcon,\n", 'replace'],
    [`  onSnooze: (choice: Pick<SnoozePreset, "snoozedUntil">) => void;
  onWake: () => void;
`,
      "  onWatchLater: (watchLater: boolean) => void;\n", 'replace'],
    ["  const [presets, setPresets] = useState<readonly SnoozePreset[]>([]);\n",
      "  const allWatching = members.every((thread) => thread.watchLater);\n", 'replace'],
    ["  const { environmentId } = members[0]!;\n",
      "", 'replace'],
    [`    if (!snoozed)
      setPresets(resolveSnoozePresets(new Date(), props.timestampFormat, environmentId, m));
`,
      "", 'replace'],
    [`          {snoozed ? (
            <MenuItem disabled={!props.canSettle} onClick={props.onWake}>
              <AlarmClockOffIcon />
              <T>Wake group</T>
            </MenuItem>
          ) : (
            <MenuSub>
              <MenuSubTrigger
                disabled={
                  !props.canSettle || !members.every((t) => canSnooze(t, { now: props.snoozeNow }))
                }
              >
                <ClockIcon />
                <T>Snooze group</T>
              </MenuSubTrigger>
              <MenuSubPopup>
                {presets.map((preset) => (
                  <MenuItem
                    key={preset.id}
                    onClick={() => {
                      const choice = pickSnoozePreset(
                        presets,
                        preset.id,
                        props.timestampFormat,
                        environmentId,
                        m,
                      );
                      if (choice) props.onSnooze(choice);
                    }}
                  >
                    {preset.label}
                    <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
                  </MenuItem>
                ))}
                {presets.length ? <MenuSeparator /> : null}
                <MenuItem
                  onClick={async () => {
                    const choice = await requestCustomSnooze();
                    if (choice) props.onSnooze(choice);
                  }}
                >
                  <T>Custom…</T>
                </MenuItem>
              </MenuSubPopup>
            </MenuSub>
          )}
`,
      `          <MenuItem disabled={!props.canEdit} onClick={() => props.onWatchLater(!allWatching)}>
            <BookmarkIcon />
            {allWatching ? uiText("Remove from Watch Later") : uiText("Watch Later")}
          </MenuItem>
`, 'replace'],
  ],
};
