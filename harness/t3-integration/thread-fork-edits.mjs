// Forking a whole thread from the sidebar. T3 forks at one reply ("Fork from this
// response") and only from a completed run; Rubato's engine copies the whole conversation,
// a last failed or stopped turn included, and threads brought over from before T3's V2
// orchestrator. This adds:
//
// - the thread's right-click menu offers Fork thread for a thread that runs on Rubato,
//   in the thread action menu (threadActionMenu.logic.ts, the sidebar's);
// - /rubato/thread-fork on the server (RubatoThreadFork.ts) hands the thread to
//   forkWholeThread (RubatoPiSessions.ts): the engine copies the Pi session and the server
//   writes "<title> (fork)" the way an imported native thread is written, so it carries the
//   conversation's messages and its next message continues the copy;
// - the sidebar opens the new thread once it reaches the app.
export const threadForkOverlays = [
  'apps/server/src/RubatoThreadFork.ts',
  'apps/web/src/components/sidebar/rubatoThreadFork.ts',
  'apps/web/src/components/sidebar/rubatoThreadFork.test.ts',
];

export const threadForkEdits = {
  'apps/web/src/contextMenuFallback.ts': [
    ["const ICON_PATHS: Record<string, ReadonlyArray<{ tag: string; attrs: Record<string, string> }>> = {\n",
      "const bookmarkOutline = { tag: \"path\", attrs: { d: \"M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4Z\" } };\n"],
    ["  archive: [\n",
      `  bookmark: [bookmarkOutline],
  "bookmark-minus": [bookmarkOutline, { tag: "path", attrs: { d: "M9 9h6" } }],
  ellipsis: [
    { tag: "circle", attrs: { cx: "5", cy: "12", r: "1" } },
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "1" } },
    { tag: "circle", attrs: { cx: "19", cy: "12", r: "1" } },
  ],
  "undo-2": [
    { tag: "path", attrs: { d: "m9 14-5-5 5-5" } },
    { tag: "path", attrs: { d: "M4 9h11a5 5 0 0 1 0 10h-4" } },
  ],
`],
    ["function createIconElement(name: string, tone: \"neutral\" | \"destructive\"): SVGSVGElement | null {\n",
      `// ElectronMenu consumes 32px PNGs, not icon names. Paint the same geometry as the DOM
// menu synchronously so the native menu opens under the original pointer gesture.
export function withThreadMenuIcons(items: readonly ContextMenuItem[]): readonly ContextMenuItem[] {
  if (typeof window === "undefined" || !window.desktopBridge || typeof Path2D === "undefined") return items;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext("2d");
  if (!ctx) return items;
  ctx.scale(canvas.width / 24, canvas.height / 24);
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--muted-foreground").trim();
  ctx.lineWidth = 2;
  ctx.lineJoin = ctx.lineCap = "round";
  const render = (item: ContextMenuItem): ContextMenuItem => {
    const next = item.children ? { ...item, children: item.children.map(render) } : item;
    const shapes = item.icon && ICON_PATHS[item.icon];
    if (!shapes || item.iconImage) return next;
    ctx.clearRect(0, 0, 24, 24);
    for (const { tag, attrs: a } of shapes) {
      const path = new Path2D(a.d);
      if (tag === "circle") path.arc(Number(a.cx), Number(a.cy), Number(a.r), 0, 2 * Math.PI);
      if (tag === "rect") path.roundRect(Number(a.x), Number(a.y), Number(a.width), Number(a.height), Number(a.rx ?? 0));
      if (tag === "line") {
        path.moveTo(Number(a.x1), Number(a.y1));
        path.lineTo(Number(a.x2), Number(a.y2));
      }
      ctx.stroke(path);
    }
    return { ...next, iconImage: canvas.toDataURL("image/png") };
  };
  return items.map(render);
}

`],
  ],
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";',
      'import { rubatoThreadForkRouteLayer } from "./RubatoThreadFork.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoThreadForkRouteLayer,\n'],
  ],
  'apps/web/src/components/threadActionMenu.logic.ts': [
    // The sidebar also passes companion actions with dynamic ids. Like other
    // non-navigation actions, these require operate permission by default.
    ['export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {',
      'export function threadActionRequiresOperate(action: string): boolean {', 'replace'],
    // The desktop shows this menu natively, out of the page translation's reach.
    ['import { m, type MessageResolver } from "../i18n/messages";\n',
      'import { uiText } from "../rubatoI18n";\n'],
    ['  | "rename"\n', '  | "fork"\n  | "watch-later"\n  | "remove-watch-later"\n  | "more"\n'],
    ['    readonly titleRegeneration: boolean;\n  };\n',
      '    readonly titleRegeneration: boolean;\n    /** The thread runs on Rubato, which can copy its conversation (rubatoThreadFork.ts). */\n    readonly fork?: boolean;\n  };\n',
      'replace'],
    ['    ...(state.hasCompletedRun && !state.isRunning\n      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")), icon: "mail-open" }]\n      : []),\n',
      '    ...(state.supports.fork\n      ? [{ id: "fork" as const, label: uiText("Fork thread"), icon: "git-branch" }]\n      : []),\n'],
    [`  | "project-settings"
  | "discard";
`,
      "  | \"project-settings\";\n", 'replace'],
    [`    {
      id: "discard",
      label: resolve(msg("Discard draft")),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
`,
      "", 'replace'],
    ["  \"canFind\" | \"autoSettleEnabled\" | \"groups\" | \"supports\"\n",
      "  \"canFind\" | \"autoSettleEnabled\" | \"groups\" | \"supports\" | \"isSnoozed\" | \"canSnoozeNow\" | \"snoozePresets\" | \"isRegeneratingTitle\" | \"hasCompletedRun\"\n", 'replace'],
    [`  readonly supports: Omit<ThreadActionMenuState["supports"], "autoSettleOptOut">;
  /** Delete asks first only while the confirm setting is on, so only then does it read Delete…. */
  readonly confirmsDelete: boolean;
`,
      `  readonly supports: Pick<ThreadActionMenuState["supports"], "settlement" | "pinning" | "fork">;
  readonly watchLater?: boolean;
  readonly hasProject?: boolean;
  readonly hasPath?: boolean;
`, 'replace'],
    ["    \"organize\",\n",
      "    \"more\",\n"],
    [`function snoozeChildren(
  presets: ReadonlyArray<SnoozePreset>,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return [
    ...presets.map((preset) => ({
      id: \`snooze:\${preset.id}\` as const,
      label: preset.label,
      detail: preset.whenLabel,
    })),
    {
      id: "snooze:custom" as const,
      label: resolve(msg("Custom…")),
      separatorBefore: presets.length > 0,
    },
  ];
}

`,
      "", 'replace'],
    [`/** A submenu, or its only entry shown directly so a single choice needs no extra step. */
function submenuOrSingle(
  item: ContextMenuItem<ThreadActionMenuId>,
  children: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  if (children.length <= 1) return children;
  return [{ ...item, children }];
}

`,
      "", 'replace'],
    [`/**
 * The sidebar row menu: text only, in four groups (status, edit and organize, transfer and copy,
 * remove). Header-only actions such as New thread on branch and Auto-settle stay in the thread
 * header and command palette, and project settings and filters stay in the project controls.
 */
`,
      "/** The sidebar keeps workspace tools one level below the common thread actions. */\n", 'replace'],
    [`  const status: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? {
                id: "unpin" as const,
                label: resolve(msg({ context: "verb, unpin the thread" })\`Unpin\`),
              }
            : { id: "pin" as const, label: resolve(msg({ context: "verb, pin the thread" })\`Pin\`) },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? {
                id: "unsnooze" as const,
                label: resolve(msg({ context: "verb, wake a snoozed thread" })\`Wake\`),
              }
            : {
                id: "snooze" as const,
                label: resolve(msg({ context: "verb, snooze the thread" })\`Snooze\`),
                disabled: !state.canSnoozeNow,
                children: snoozeChildren(state.snoozePresets, resolve),
              },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? {
                id: "unsettle" as const,
                label: resolve(msg({ context: "verb, un-settle the thread" })\`Un-settle\`),
              }
            : {
                id: "settle" as const,
                label: resolve(msg({ context: "verb, settle the thread" })\`Settle\`),
              },
        ]
      : []),
    ...(state.hasCompletedRun && !state.isRunning
      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")) }]
      : []),
  ];
`,
      `  const status: ContextMenuItem<ThreadActionMenuId>[] = [];
  if (state.supports.settlement) {
    status.push(
      state.isSettled
        ? { id: "unsettle", label: uiText("Un-settle"), icon: "undo-2" }
        : { id: "settle", label: uiText("Settle"), icon: "check" },
      state.watchLater
        ? { id: "remove-watch-later", label: uiText("Remove from Watch Later"), icon: "bookmark-minus" }
        : { id: "watch-later", label: uiText("Watch Later"), icon: "bookmark" },
    );
  }
  if (state.supports.pinning) {
    status.push(state.isPinned
      ? { id: "unpin", label: uiText("Unpin"), icon: "pin-off" }
      : { id: "pin", label: uiText("Pin"), icon: "pin" });
  }
`, 'replace'],
    [`    ...(state.canMoveWorkspace
      ? [
          {
            id: "move-workspace" as const,
            label: resolve(msg("Move to project…")),
            disabled: state.isRunning,
          },
        ]
`,
      `    ...(state.canMoveWorkspace
      ? [
          {
            id: "move-workspace" as const,
            label: uiText("Move to project…"),
            disabled: state.isRunning,
          },
        ]
`, 'replace'],
    [`  const handOff: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere" as const,
            label: resolve(msg("Continue on another machine…")),
`,
      `  const handOff: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere" as const,
            label: uiText("Continue on another machine…"),
`, 'replace'],
    [`  const groupedItems = joinMenuGroups([
    status,
    [
      {
        id: "rename",
        label: resolve(msg("Rename…")),
        disabled: state.canRename === false,
      },
      ...(state.supports.titleRegeneration
        ? [
            {
              id: "regenerate-title" as const,
              label: state.isRegeneratingTitle
                ? resolve(msg("Regenerating…"))
                : resolve(msg("Regenerate title")),
              disabled: state.isRegeneratingTitle,
            },
          ]
        : []),
      ...submenuOrSingle(
        {
          id: "organize",
          label: resolve(msg({ context: "submenu, organize the thread" })\`Organize\`),
        },
        organize,
      ),
    ],
    [
      ...(state.canPopout
        ? [
            {
              id: "popout" as const,
              label: state.isPoppedOut
                ? resolve(msg("Return to main window"))
                : resolve(msg("Pop out into window")),
            },
          ]
        : []),
      ...submenuOrSingle(
        {
          id: "hand-off",
          label: resolve(msg({ context: "submenu, move or share the thread" })\`Hand off\`),
        },
        handOff,
      ),
      { id: "copy-thread", label: resolve(msg("Copy link")) },
      {
        id: "copy",
        label: resolve(msg({ context: "submenu of other things to copy" })\`Copy other\`),
        children: copyChildren(state.branch, resolve).map(({ icon: _icon, ...child }) => child),
      },
    ],
    [
      {
        id: "archive",
        label: resolve(msg({ context: "verb, archive the thread" })\`Archive\`),
        disabled: state.isRunning,
      },
      {
        id: "delete",
        label: state.confirmsDelete
          ? resolve(msg({ context: "verb, delete the thread" })\`Delete…\`)
          : resolve(msg({ context: "verb, delete the thread" })\`Delete\`),
        destructive: true,
      },
    ],
  ]);
`,
      `  const copy: ContextMenuItem<ThreadActionMenuId>[] = [
    { id: "copy-path", label: uiText("Copy path"), icon: "folder", disabled: state.hasPath === false },
    ...(state.branch ? [{ id: "copy-branch" as const, label: uiText("Copy branch"), icon: "git-branch" }] : []),
    { id: "copy-thread", label: uiText("Copy link"), icon: "message-square" },
    { id: "copy-thread-id", label: uiText("Copy thread ID"), icon: "hash" },
  ];
  const tools = joinMenuGroups<ThreadActionMenuId>([
    copy, organize, handOff,
    [
      ...(state.canPopout ? [{
        id: "popout" as const,
        label: state.isPoppedOut ? resolve(msg("Return to main window")) : resolve(msg("Pop out into window")),
      }] : []),
      { id: "project-settings", label: uiText("Project settings"), icon: "settings", disabled: state.hasProject === false },
    ],
  ]);
  const groupedItems = joinMenuGroups<ThreadActionMenuId>([
    status,
    [
      { id: "rename", label: uiText("Rename"), icon: "pencil", disabled: state.canRename === false },
      ...(state.supports.fork ? [{ id: "fork" as const, label: uiText("Fork thread"), icon: "git-branch" }] : []),
      { id: "more", label: uiText("More"), icon: "ellipsis", children: tools },
    ],
    [{ id: "archive", label: uiText("Archive"), icon: "archive", disabled: state.isRunning }],
  ]);
`, 'replace'],
    [`    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: resolve(msg("Wake thread")), icon: "clock" }
            : {
                id: "snooze" as const,
                label: resolve(msg({ context: "verb, snooze the thread" })\`Snooze\`),
                icon: "clock",
                disabled: !state.canSnoozeNow,
                children: snoozeChildren(state.snoozePresets, resolve),
              },
        ]
      : []),
`,
      "", 'replace'],
    [`    {
      id: "delete",
      label: resolve(msg({ context: "verb, delete the thread" })\`Delete\`),
      destructive: true,
      icon: "trash",
    },
`,
      "", 'replace'],
  ],
  'apps/web/src/components/threadActionMenu.logic.test.ts': [
    [`      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
`,
      `      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
          ]
        : [
            "pin",
            "settle",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
    },
`, 'replace'],
    ["      confirmsDelete: true,\n",
      "", 'replace'],
    [`      "regenerate-title",
      "organize",
`,
      "", 'replace'],
    [`      "archive",
      "delete",
`,
      "      \"archive\",\n", 'replace'],
    [`    expect(disabled(items)).toEqual([
      "pin",
`,
      `    expect(disabled(items)).toEqual([
      "watch-later",
      "pin",
`, 'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarDraftBlock.tsx': [
    ["import { discardComposerDraft } from \"../../lib/discardComposerDraft\";\n",
      "", 'replace'],
    [`import { T, useGT, useMessages, plural, part } from "gt-react";
import { SquarePenIcon, XIcon } from "lucide-react";
`,
      `import { useGT, useMessages, plural, part } from "gt-react";
import { SquarePenIcon } from "lucide-react";
`, 'replace'],
    ["import { SharedTooltipTrigger } from \"../ui/shared-tooltip\";\n",
      "", 'replace'],
    ["  onDiscard: (draftId: DraftId) => void;\n",
      "", 'replace'],
    ["  const { draftId, onContextMenu, onDiscard, onNavigate } = props;\n",
      "  const { draftId, onContextMenu, onNavigate } = props;\n", 'replace'],
    [`    // Keys targeting the nested discard button belong to the button:
    // preventDefault here would swallow Space's synthesized click and
    // navigate instead of discarding.
    if ((event.target as HTMLElement).closest("button")) return;
`,
      "", 'replace'],
    [`  const handleDiscard = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onDiscard(draftId);
  };
`,
      "", 'replace'],
    [`              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt\`Discard draft\`}
                    onClick={handleDiscard}
                    className="pointer-events-none inline-flex cursor-pointer items-center rounded-md bg-transparent px-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/sidebar-row:pointer-events-auto group-hover/sidebar-row:opacity-100"
                  >
                    <XIcon className="size-3" />
                  </button>
                }
                label={
                  <>
                    <T>Discard draft</T>
                  </>
                }
              />
`,
      "", 'replace'],
    ["            onDiscard={discardComposerDraft}\n",
      "", 'replace'],
  ],
};
