import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadCanArchive } from "../home/threadArchive";

import type { WatchLaterKey } from "./watchLaterCopy";

export interface RubatoThreadSwipeAction {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly icon: "arrow.uturn.backward" | "checkmark" | "bookmark" | "bookmark.fill";
  readonly onPress: () => void;
}

export interface RubatoThreadRowActions {
  readonly saved: boolean;
  readonly savedChild: boolean;
  readonly drawerGap: string | undefined;
  readonly canUseMenu: boolean;
  readonly menuActions: MenuAction[];
  readonly handleMenuAction: (event: { readonly nativeEvent: { readonly event: string } }) => void;
  readonly primaryAction: RubatoThreadSwipeAction | null;
  readonly secondaryAction: RubatoThreadSwipeAction | null;
  readonly resetKey: string;
}

export function buildRubatoThreadRowActions(input: {
  readonly thread: EnvironmentThreadShell;
  readonly variant: "card" | "folder" | "slim";
  readonly inFolder: boolean;
  readonly groupEnd: boolean;
  readonly snoozedRow: boolean;
  readonly canOperateThread: boolean;
  readonly triageOnly: boolean;
  readonly settlementSupported: boolean;
  readonly pinningSupported: boolean;
  readonly copy: (key: WatchLaterKey) => string;
  readonly onWatchLater?: (
    threads: readonly EnvironmentThreadShell[],
    watchLater: boolean,
  ) => Promise<void>;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => unknown;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => void;
  readonly onStartMultiSelect?: (thread: EnvironmentThreadShell) => void;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
}): RubatoThreadRowActions {
  const { thread, copy } = input;
  const saved = Boolean(thread.watchLater);
  const savedChild = saved && input.inFolder;
  const drawerGap = savedChild && input.groupEnd ? "mb-2" : undefined;
  const settled = input.variant === "slim";
  const watchLabel = saved ? copy("Remove from Watch Later") : copy("Watch Later");
  const settleLabel = settled ? copy("Unsettle") : copy("Settle");
  const settleIcon = settled ? ("arrow.uturn.backward" as const) : ("checkmark" as const);
  const canUseMenu = input.canOperateThread || (input.triageOnly && input.settlementSupported);
  const canSave = input.canOperateThread && input.onWatchLater !== undefined;

  const handleWatchLater = () => {
    if (canSave) void input.onWatchLater?.([thread], !saved);
  };
  const handleSettle = () => {
    if (!input.settlementSupported) return;
    if (settled) input.onUnsettleThread(thread);
    else void input.onSettleThread(thread);
  };
  const handleArchive = () => {
    if (input.canOperateThread && threadCanArchive(thread.runtime)) input.onArchiveThread(thread);
  };

  const menuActions: MenuAction[] = [
    {
      id: "settle",
      title: settleLabel,
      image: settleIcon,
      attributes: { disabled: !input.settlementSupported },
    },
    {
      id: "watch-later",
      title: watchLabel,
      image: saved ? "bookmark.fill" : "bookmark",
      attributes: { disabled: !canSave },
    },
    {
      id: "pin",
      title: thread.pinnedAt != null ? copy("Unpin") : copy("Pin"),
      image: thread.pinnedAt != null ? "pin.slash" : "pin",
      attributes: { disabled: !input.pinningSupported },
    },
    { id: "select", title: copy("Select"), image: "checkmark.circle" },
    { id: "rename", title: copy("Rename"), image: "square.and.pencil" },
    {
      id: "archive",
      title: copy("Archive"),
      image: "archivebox",
      attributes: { disabled: !threadCanArchive(thread.runtime) },
    },
  ];

  const handleMenuAction = ({ nativeEvent: { event } }: { readonly nativeEvent: { readonly event: string } }) => {
    if (event === "select") input.onStartMultiSelect?.(thread);
    if (event === "settle") handleSettle();
    if (!input.canOperateThread) return;
    if (event === "watch-later") handleWatchLater();
    if (event === "pin" && input.pinningSupported) {
      (thread.pinnedAt != null ? input.onUnpinThread : input.onPinThread)(thread);
    }
    if (event === "rename") input.onRenameThread(thread);
    if (event === "archive") handleArchive();
  };

  const laterAction: RubatoThreadSwipeAction = {
    label: saved ? copy("Unsave") : copy("Later"),
    accessibilityLabel: `${watchLabel}, ${thread.title}`,
    icon: saved ? "bookmark.fill" : "bookmark",
    onPress: handleWatchLater,
  };
  const settleAction: RubatoThreadSwipeAction | null = input.settlementSupported
    ? {
        label: settleLabel,
        accessibilityLabel: `${settleLabel}, ${thread.title}`,
        icon: settleIcon,
        onPress: handleSettle,
      }
    : null;

  const primaryAction = settleAction ?? (canSave ? laterAction : null);
  const secondaryAction = settleAction && canSave ? laterAction : null;
  const resetKey = `${thread.environmentId}:${thread.id}:${input.variant}:${saved}:${thread.pinnedAt}:${canSave}:${input.settlementSupported}`;

  return {
    saved,
    savedChild,
    drawerGap,
    canUseMenu,
    menuActions,
    handleMenuAction,
    primaryAction,
    secondaryAction,
    resetKey,
  };
}
