import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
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
import { buildSidebarThreadMenuItems } from "../threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { forkThread, threadCanFork } from "./rubatoThreadFork";

export function sidebarThreadMenu(
  thread: EnvironmentThreadShell,
  state: Parameters<typeof buildSidebarThreadMenuItems>[0],
) {
  return [
    ...buildSidebarThreadMenuItems({
      ...state,
      supports: { ...state.supports, fork: threadCanFork(thread) },
    }),
    ...buildCompanionMoveMenuItems(thread.environmentId, thread.id),
    ...buildExternalCompanionFollowMenuItems(thread.id, thread.environmentId),
  ];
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
