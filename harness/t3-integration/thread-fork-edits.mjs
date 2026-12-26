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
  'apps/web/src/components/rubatoThreadActionMenu.ts',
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
    ['import type { MessageResolver } from "../i18n/messages";\n',
      'import { uiText } from "../rubatoI18n";\nimport { buildRubatoSidebarThreadMenuItems } from "./rubatoThreadActionMenu";\n'],
    ['  | "rename"\n', '  | "fork"\n  | "watch-later"\n  | "remove-watch-later"\n  | "more"\n'],
    ['    readonly titleRegeneration: boolean;\n  };\n',
      '    readonly titleRegeneration: boolean;\n    /** The thread runs on Rubato, which can copy its conversation (rubatoThreadFork.ts). */\n    readonly fork?: boolean;\n  };\n',
      'replace'],
    ['    ...(state.hasCompletedRun && !state.isRunning\n      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")), icon: "mail-open" }]\n      : []),\n',
      '    ...(state.supports.fork\n      ? [{ id: "fork" as const, label: uiText("Fork thread"), icon: "git-branch" }]\n      : []),\n'],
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
      `  readonly supports: Pick<ThreadActionMenuState["supports"], "settlement" | "pinning" | "fork"> & {
    readonly snooze?: boolean;
    readonly titleRegeneration?: boolean;
  };
  readonly isSnoozed?: boolean;
  readonly canSnoozeNow?: boolean;
  readonly isRegeneratingTitle?: boolean;
  readonly hasCompletedRun?: boolean;
  readonly snoozePresets?: ReadonlyArray<SnoozePreset>;
  readonly confirmsDelete?: boolean;
  readonly watchLater?: boolean;
  readonly hasProject?: boolean;
  readonly hasPath?: boolean;
`, 'replace'],
    ["    \"organize\",\n",
      "    \"more\",\n"],
    ['function snoozeChildren(\n  presets: ReadonlyArray<SnoozePreset>,\n',
      'function snoozeChildren(\n  presets: ReadonlyArray<SnoozePreset> = [],\n', 'replace'],
    ['              disabled: state.isRegeneratingTitle,\n',
      '              disabled: Boolean(state.isRegeneratingTitle),\n', 'replace'],
    ['  const status: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [\n',
      '  return buildRubatoSidebarThreadMenuItems(state, resolve, withShortcutDetails, lockForReadOnly);\n'],
    ['  const items = withShortcutDetails(menuItems, state.shortcutLabel);\n',
      '  const items = withShortcutDetails(menuItems.filter((item) => item.id !== "snooze" && item.id !== "unsnooze" && item.id !== "delete"), state.shortcutLabel);\n', 'replace'],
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
    ['              <SharedTooltipTrigger\n                render={\n',
      '              {false && (\n              <SharedTooltipTrigger\n                render={\n', 'replace'],
    ['              />\n              {props.jumpLabel ? <JumpHintBadge label={props.jumpLabel} /> : null}\n',
      '              />\n              )}\n              {props.jumpLabel ? <JumpHintBadge label={props.jumpLabel} /> : null}\n', 'replace'],
  ],
};
