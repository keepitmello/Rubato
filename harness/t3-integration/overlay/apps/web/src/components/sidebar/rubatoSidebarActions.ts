import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeCanArchive, type EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuItem, ContextMenuSource, ScopedThreadRef, ThreadGroup } from "@t3tools/contracts";
import type { M } from "gt-react";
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
import { uiText } from "../../rubatoI18n";
import { withThreadMenuIcons } from "../../contextMenuFallback";
import {
  buildGroupMenuItems,
  buildSidebarThreadMenuItems,
  isThreadTriageAction,
  joinMenuGroups,
} from "../threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { forkThread, threadCanFork } from "./rubatoThreadFork";

export function sidebarThreadMenu(
  thread: EnvironmentThreadShell,
  state: Parameters<typeof buildSidebarThreadMenuItems>[0],
  resolve?: Parameters<typeof buildSidebarThreadMenuItems>[1],
) {
  const items = buildSidebarThreadMenuItems(
    {
      ...state,
      watchLater: thread.watchLater === true,
      supports: { ...state.supports, fork: threadCanFork(thread) },
    },
    resolve,
  );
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

export interface RubatoMultiSelectMenuInput {
  readonly api: {
    readonly contextMenu: {
      readonly show: (
        items: readonly ContextMenuItem<string>[],
        position: { x: number; y: number },
        source: ContextMenuSource,
      ) => Promise<string | null>;
    };
    readonly dialogs: {
      readonly confirm: (message: string) => Promise<boolean>;
    };
  };
  readonly position: { x: number; y: number };
  readonly source: ContextMenuSource;
  readonly threadKeys: readonly string[];
  readonly selectedThreads: readonly EnvironmentThreadShell[];
  readonly count: number;
  readonly messages: M;
  readonly confirmThreadArchive: boolean;
  readonly archiveFailedTitle: string;
  readonly fallbackErrorDescription: string;
  readonly getThread: (key: string) => EnvironmentThreadShell | undefined;
  readonly isSettled: (key: string) => boolean;
  readonly canOperateThreads: (threads: readonly EnvironmentThreadShell[], triage?: boolean) => boolean;
  readonly checkThreadOperations: (
    threads: readonly EnvironmentThreadShell[],
    triage: boolean | undefined,
    messages: M,
  ) => boolean;
  readonly joinableGroups: (threads: readonly EnvironmentThreadShell[]) => readonly ThreadGroup[] | null;
  readonly setThreadGroups: (
    entries: ReadonlyArray<{ readonly thread: EnvironmentThreadShell; readonly group: ThreadGroup | null }>,
  ) => unknown;
  readonly openThreadGroupDialog: (input: { kind: "add"; threads: readonly EnvironmentThreadShell[] }) => void;
  readonly ungrouped: (
    threads: readonly EnvironmentThreadShell[],
  ) => ReadonlyArray<{ readonly thread: EnvironmentThreadShell; readonly group: ThreadGroup | null }>;
  readonly settleThreads: (keys: readonly string[]) => void;
  readonly attemptUnsettle: (ref: ScopedThreadRef) => void;
  readonly attemptPin: (ref: ScopedThreadRef) => void;
  readonly attemptUnpin: (ref: ScopedThreadRef) => void;
  readonly setSidebarWatchLater: (ref: ScopedThreadRef, watchLater: boolean) => Promise<void>;
  readonly archiveThread: (
    ref: ScopedThreadRef,
    opts: { onArchived: () => void },
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly removeFromSelection: (keys: readonly string[]) => void;
  readonly clearSelection: () => void;
}

export async function showRubatoMultiSelectMenu(input: RubatoMultiSelectMenuInput): Promise<void> {
  const {
    api,
    position,
    source,
    threadKeys,
    selectedThreads,
    count,
    messages,
  } = input;
  const keyOf = (thread: EnvironmentThreadShell) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const allSettled = selectedThreads.every((thread) => input.isSettled(keyOf(thread)));
  const allWatching = selectedThreads.every((thread) => thread.watchLater);
  const allPinned = selectedThreads.every((thread) => thread.pinnedAt != null);
  const canChange = input.canOperateThreads(selectedThreads);
  const canArchive = (thread: EnvironmentThreadShell) => threadRuntimeCanArchive(thread.runtime);
  const label = (action: string) => `${uiText(action)} (${count})`;
  const groups = input.joinableGroups(selectedThreads);
  const clicked = await settlePromise(() =>
    api.contextMenu.show(
      joinMenuGroups<string>([
        [
          {
            id: allSettled ? "unsettle" : "settle",
            label: label(allSettled ? "Un-settle" : "Settle"),
            disabled: !input.canOperateThreads(selectedThreads, true),
          },
          {
            id: "watch-later",
            label: label(allWatching ? "Remove from Watch Later" : "Watch Later"),
            disabled: !canChange,
          },
          {
            id: allPinned ? "unpin" : "pin",
            label: label(allPinned ? "Unpin" : "Pin"),
            disabled: !canChange,
          },
        ],
        groups
          ? buildGroupMenuItems(
              {
                grouped: selectedThreads.some((thread) => thread.group),
                groups,
                disabled: !canChange,
              },
              messages,
            )
          : [],
        [
          {
            id: "archive",
            label: label("Archive"),
            disabled: !canChange || !selectedThreads.every(canArchive),
          },
        ],
      ]),
      position,
      source,
    ),
  );
  if (clicked._tag === "Failure" || clicked.value === null) return;
  if (!input.checkThreadOperations(selectedThreads, isThreadTriageAction(clicked.value), messages)) return;
  const joined = input.joinableGroups(selectedThreads)?.find((g) => clicked.value === `group:${g.id}`);
  if (joined || clicked.value === "group" || clicked.value === "ungroup") {
    input.clearSelection();
    if (joined) void input.setThreadGroups(selectedThreads.map((thread) => ({ thread, group: joined })));
    else if (clicked.value === "group") input.openThreadGroupDialog({ kind: "add", threads: selectedThreads });
    else void input.setThreadGroups(input.ungrouped(selectedThreads));
    return;
  }
  if (clicked.value === "archive") {
    if (input.confirmThreadArchive) {
      const confirmed = await settlePromise(() => api.dialogs.confirm(`${label("Archive")}?`));
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    for (const key of threadKeys) {
      const thread = input.getThread(key);
      if (!thread || !canArchive(thread) || !input.checkThreadOperations([thread], undefined, messages)) continue;
      const result = await input.archiveThread(scopeThreadRef(thread.environmentId, thread.id), {
        onArchived: () => input.removeFromSelection([key]),
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: input.archiveFailedTitle,
            description:
              thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? input.fallbackErrorDescription,
          }),
        );
      }
    }
    return;
  }
  if (clicked.value === "settle") {
    input.settleThreads(threadKeys.filter((key) => !input.isSettled(key)));
  } else {
    for (const key of threadKeys) {
      const thread = input.getThread(key);
      if (!thread) continue;
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      if (clicked.value === "unsettle") input.attemptUnsettle(ref);
      if (clicked.value === "pin" && !thread.pinnedAt) input.attemptPin(ref);
      if (clicked.value === "unpin") input.attemptUnpin(ref);
      if (clicked.value === "watch-later" && !!thread.watchLater === allWatching) {
        void input.setSidebarWatchLater(ref, !allWatching);
      }
    }
  }
  input.clearSelection();
}
