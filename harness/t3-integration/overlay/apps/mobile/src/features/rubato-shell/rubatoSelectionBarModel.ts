import type { MenuAction } from "@react-native-menu/menu";
import type { BulkThreadActionsPlan } from "@t3tools/client-runtime/state/thread-selection";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { WatchLaterKey } from "./watchLaterCopy";

export interface RubatoSelectionBarModel {
  readonly primaryMeta: {
    readonly label: string;
    readonly icon: AppSymbolName;
    readonly disabled: boolean;
    readonly onPress: () => void;
  };
  readonly save: boolean;
  readonly canToggle: boolean;
  readonly secondaryIcon: "bookmark" | "bookmark.fill";
  readonly secondaryLabel: string;
  readonly secondaryAccessibilityLabel: string;
  readonly moreMenuActions: MenuAction[];
  readonly handleMoreAction: (event: { readonly nativeEvent: { readonly event: string } }) => void;
}

export function buildRubatoSelectionBarModel(input: {
  readonly plan: BulkThreadActionsPlan;
  readonly selectedCount: number;
  readonly busy: boolean;
  readonly watchLaterCount: number;
  readonly removeCount: number;
  readonly copy: (key: WatchLaterKey) => string;
  readonly onSettle: () => void;
  readonly onUnsettle: () => void;
  readonly onWatchLater: (save: boolean) => void;
  readonly onPin: () => void;
  readonly onUnpin: () => void;
  readonly onArchive: () => void;
}): RubatoSelectionBarModel {
  const { plan, selectedCount, busy, copy } = input;
  const isSubset = (targetCount: number) =>
    selectedCount > 0 && targetCount > 0 && targetCount < selectedCount;
  const label = (title: string, count: number) =>
    isSubset(count) ? `${title} (${count})` : title;

  const settleLabel = label(copy("Settle"), plan.settle.length);
  const unsettleLabel = label(copy("Unsettle"), plan.unsettle.length);
  const archiveLabel = label(copy("Archive"), plan.archive.length);
  const pinLabel = label(copy("Pin"), plan.pin.length);
  const unpinLabel = label(copy("Unpin"), plan.unpin.length);

  const primaryMeta: RubatoSelectionBarModel["primaryMeta"] =
    plan.primaryAction === "unsettle"
      ? {
          label: unsettleLabel,
          icon: "arrow.uturn.backward",
          disabled: busy || plan.unsettle.length === 0,
          onPress: input.onUnsettle,
        }
      : plan.primaryAction === "archive"
        ? {
            label: archiveLabel,
            icon: "archivebox",
            disabled: busy || plan.archive.length === 0,
            onPress: input.onArchive,
          }
        : {
            label: settleLabel,
            icon: "checkmark",
            disabled: busy || plan.settle.length === 0,
            onPress: input.onSettle,
          };

  const save = input.watchLaterCount > 0 || input.removeCount === 0;
  const canToggle = !busy && input.watchLaterCount + input.removeCount > 0;
  const secondaryLabel = save ? label(copy("Watch Later"), input.watchLaterCount) : copy("Unsave");
  const moreMenuActions: MenuAction[] = [
    ...(plan.primaryAction !== "unsettle" && plan.unsettle.length > 0
      ? [{ id: "unsettle", title: unsettleLabel, image: "arrow.uturn.backward" }]
      : []),
    ...(save && input.removeCount > 0
      ? [
          {
            id: "remove",
            title: label(copy("Remove from Watch Later"), input.removeCount),
            image: "bookmark.fill",
          },
        ]
      : []),
    ...(plan.pin.length > 0 ? [{ id: "pin", title: pinLabel, image: "pin" }] : []),
    ...(plan.unpin.length > 0 ? [{ id: "unpin", title: unpinLabel, image: "pin.slash" }] : []),
    ...(plan.primaryAction !== "archive" && plan.archive.length > 0
      ? [{ id: "archive", title: archiveLabel, image: "archivebox" }]
      : []),
  ];
  const handleMoreAction = ({
    nativeEvent: { event },
  }: {
    readonly nativeEvent: { readonly event: string };
  }) => {
    if (event === "unsettle") input.onUnsettle();
    else if (event === "remove") input.onWatchLater(false);
    else if (event === "pin") input.onPin();
    else if (event === "unpin") input.onUnpin();
    else if (event === "archive") input.onArchive();
  };

  return {
    primaryMeta,
    save,
    canToggle,
    secondaryIcon: save ? "bookmark" : "bookmark.fill",
    secondaryLabel,
    secondaryAccessibilityLabel: save ? secondaryLabel : copy("Remove from Watch Later"),
    moreMenuActions,
    handleMoreAction,
  };
}
