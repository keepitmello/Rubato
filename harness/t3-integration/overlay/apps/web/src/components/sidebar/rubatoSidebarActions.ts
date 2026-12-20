import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ContextMenuItem, ScopedThreadRef } from "@t3tools/contracts";
import {
  buildExternalCompanionFollowMenuItems,
  handleExternalCompanionFollowAction,
  EXTERNAL_FOLLOW_MENU_PREFIX,
} from "../../state/rubatoExternalCompanion";
import {
  buildCompanionMoveMenuItems,
  getCompanionWorkThreadInfo,
  moveThreadToCompanion,
} from "../../state/rubatoSidebarCompanionWork";
import { withThreadMenuIcons } from "../../contextMenuFallback";
import { buildSidebarThreadMenuItems } from "../threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { forkThread, threadCanFork } from "./rubatoThreadFork";

export function sidebarThreadMenu(
  thread: EnvironmentThreadShell,
  state: Parameters<typeof buildSidebarThreadMenuItems>[0],
) {
  const items = buildSidebarThreadMenuItems({
    ...state,
    watchLater: thread.watchLater === true,
    supports: { ...state.supports, fork: threadCanFork(thread) },
  });
  if (!state.canOperate) return withThreadMenuIcons(items);
  const companionTools: readonly ContextMenuItem[] = [
    ...buildCompanionMoveMenuItems(thread.environmentId, thread.id),
    ...buildExternalCompanionFollowMenuItems(thread.id, thread.environmentId),
  ];
  if (!companionTools.length) return withThreadMenuIcons(items);
  // The native menu needs one level of children, even for multiple companions.
  const tools = companionTools.flatMap((item) => item.children
    ? item.children.map((child) => ({ ...child, label: `${item.label}: ${child.label}` }))
    : [item]);
  return withThreadMenuIcons(items.map((item): ContextMenuItem => item.id === "more"
    ? { ...item, children: [...(item.children ?? []), ...tools] }
    : item));
}

export function handleCompanionAction(
  thread: EnvironmentThreadShell,
  action: string,
  onFollowError: () => void,
) {
  if (action.startsWith(EXTERNAL_FOLLOW_MENU_PREFIX)) {
    void handleExternalCompanionFollowAction(thread.environmentId, thread.id, action).catch(
      onFollowError,
    );
    return true;
  }
  const prefix = "rubato-move-companion:";
  if (!action.startsWith(prefix)) return false;
  const { sessionId } = getCompanionWorkThreadInfo(thread.environmentId, thread.id);
  const targetId = action.slice(prefix.length);
  if (sessionId && targetId) void moveThreadToCompanion(thread.environmentId, sessionId, targetId);
  return true;
}

export async function forkAndNavigate(
  threadRef: ScopedThreadRef,
  navigateToThread: (ref: ScopedThreadRef) => Promise<void>,
) {
  const progress = toastManager.add({ type: "loading", title: "Forking thread…" });
  try {
    await navigateToThread(await forkThread(threadRef));
    toastManager.close(progress);
  } catch (error) {
    toastManager.update(
      progress,
      stackedThreadToast({
        type: "error",
        title: "Failed to fork thread",
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  }
}
