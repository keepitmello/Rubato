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
    ['  | "rename"\n', '  | "fork"\n'],
    ['    readonly titleRegeneration: boolean;\n  };\n',
      '    readonly titleRegeneration: boolean;\n    /** The thread runs on Rubato, which can copy its conversation (rubatoThreadFork.ts). */\n    readonly fork?: boolean;\n  };\n',
      'replace'],
    // T3 has distinct sidebar and header menu builders. Keep the sidebar text-only.
    ['      ...submenuOrSingle(\n        {\n          id: "organize",\n',
      '      ...(state.supports.fork ? [{ id: "fork" as const, label: uiText("Fork thread") }] : []),\n'],
    ['    ...(state.hasCompletedRun && !state.isRunning\n      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")), icon: "mail-open" }]\n      : []),\n',
      '    ...(state.supports.fork\n      ? [{ id: "fork" as const, label: uiText("Fork thread"), icon: "git-branch" }]\n      : []),\n'],
  ],
};
