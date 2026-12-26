import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { msg } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import { uiText } from "../rubatoI18n";
import {
  joinMenuGroups,
  type SidebarThreadMenuState,
  type ThreadActionMenuId,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

/** The sidebar keeps workspace tools one level below the common thread actions. */
export function buildRubatoSidebarThreadMenuItems(
  state: SidebarThreadMenuState,
  resolve: MessageResolver,
  withShortcutDetails: (
    items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
    shortcutLabel: ThreadActionMenuState["shortcutLabel"],
  ) => ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  lockForReadOnly: (
    items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
    canTriage: boolean,
  ) => ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const status: ContextMenuItem<ThreadActionMenuId>[] = [];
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
    status.push(
      state.isPinned
        ? { id: "unpin", label: uiText("Unpin"), icon: "pin-off" }
        : { id: "pin", label: uiText("Pin"), icon: "pin" },
    );
  }
  const organize: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.grouped !== undefined
      ? [
          {
            id: "group" as const,
            label: state.grouped ? resolve(msg("Move to group…")) : resolve(msg("Add to group…")),
          },
          ...(state.grouped
            ? [{ id: "ungroup" as const, label: resolve(msg("Remove from group")) }]
            : []),
        ]
      : []),
    ...(state.canMoveWorkspace
      ? [
          {
            id: "move-workspace" as const,
            label: uiText("Move to project…"),
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: resolve(msg("Turn into project")),
            disabled: state.isRunning,
          },
        ]
      : []),
  ];
  const handOff: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere" as const,
            label: uiText("Continue on another machine…"),
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canShareWithGuest
      ? [{ id: "share-guest" as const, label: resolve(msg("Share with guest")) }]
      : []),
  ];
  const copy: ContextMenuItem<ThreadActionMenuId>[] = [
    { id: "copy-path", label: uiText("Copy path"), icon: "folder", disabled: state.hasPath === false },
    ...(state.branch ? [{ id: "copy-branch" as const, label: uiText("Copy branch"), icon: "git-branch" }] : []),
    { id: "copy-thread", label: uiText("Copy link"), icon: "message-square" },
    { id: "copy-thread-id", label: uiText("Copy thread ID"), icon: "hash" },
  ];
  const tools = joinMenuGroups<ThreadActionMenuId>([
    copy,
    organize,
    handOff,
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
      {
        id: "project-settings",
        label: uiText("Project settings"),
        icon: "settings",
        disabled: state.hasProject === false,
      },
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
  const items = withShortcutDetails(groupedItems, state.shortcutLabel);
  return state.canOperate ? items : lockForReadOnly(items, state.canTriage === true);
}
