import { columnStyle } from "../../lib/rubatoResponsive";
import { useAtomValue } from "@effect/atom-react";
import { MenuView, type MenuAction } from "@react-native-menu/menu";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { importedWorkSessionId } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { useGT } from "gt-react-native";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { environmentThreadShells } from "../../state/threads";
import { ThreadUndoNotice } from "../home/ThreadUndoNotice";
import { useThreadListActions } from "../home/useThreadListActions";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-list";
import {
  moveThreadToCompanion,
  promoteCompanionThread,
  useCompanionThreadPlacements,
} from "../rubato-shell/threadListVisibility";
import { AgentModelMark } from "./AgentModelMark";
import { useCompanions } from "./companionsStore";
import { roomLeadEndStatus, roomWorkThreads } from "./roomLeadsModel";
import { BUBBLE_PADDING_X, BUBBLE_RADIUS, ROOM_SIDE } from "./roomLayout";
import type { RoomLaunch } from "./roomModel";
import { sessionSelectionLabel } from "./sessionModelLabel";

function priority(thread: EnvironmentThreadShell): number {
  const status = resolveThreadListStatus(thread);
  if (status === "approval" || status === "input" || status === "request") return 0;
  return status === "working" || thread.blockedOnThreadWait ? 1 : 2;
}

function isUnderWay(thread: EnvironmentThreadShell) {
  return priority(thread) < 2 || thread.runtime?.status === "starting";
}

export function RoomWorkList(props: {
  visible?: boolean;
  environmentId: EnvironmentId; sessions: ReadonlySet<string>;
  launches?: readonly RoomLaunch[];
  companionId?: string;
  roomThreadId?: string;
  header: ReactElement; onOpen: (target: { environmentId: string; threadId: string }) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const theme = useUniwindTheme();
  const { settleThread } = useThreadListActions();
  const visible = props.visible ?? true;
  const { companions } = useCompanions(visible);
  const placements = useCompanionThreadPlacements(visible ? props.environmentId : null);
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const rows = useMemo(() => roomWorkThreads(shells, props.environmentId, props.sessions, (thread) => isUnderWay(thread) ? Math.min(1, priority(thread)) : 2, props.roomThreadId),
    [shells, props.environmentId, props.sessions, props.roomThreadId]);
  const openedSwipe = useRef<SwipeableMethods | null>(null);
  const launchEffort = useMemo(() => new Map(props.launches?.flatMap(({ sessionId, effort, error }) =>
    sessionId && effort && !error ? [[sessionId, effort] as const] : [])), [props.launches]);
  const companionChoices = useMemo(
    () => companions.filter((c) => c.environmentId === props.environmentId),
    [companions, props.environmentId],
  );

  return (
      <GestureHandlerRootView className="flex-1 bg-sheet" collapsable={false}>
        <FlatList
          style={columnStyle("activity")}
          nestedScrollEnabled
          contentInsetAdjustmentBehavior="automatic"
          data={rows}
          keyExtractor={(thread) => JSON.stringify([thread.environmentId, thread.id])}
          initialNumToRender={10}
          ListHeaderComponent={props.header}
          contentContainerStyle={{ paddingHorizontal: ROOM_SIDE, paddingTop: 8, paddingBottom: Math.max(20, insets.bottom) }}
          ListEmptyComponent={
            <View className="items-center px-6 py-12">
              <View className="mb-3 size-12 items-center justify-center" style={{ borderRadius: BUBBLE_RADIUS, backgroundColor: theme["--color-grouped-card"] }}>
                <SymbolView name="checkmark.circle" size={21} tintColorClassName="text-foreground-muted" />
              </View>
              <Text className="font-semibold text-foreground">{gt`No work to pick up`}</Text>
              <Text className="mt-1 text-center text-sm text-foreground-muted">{gt`Past work stays in your chat.`}</Text>
            </View>
          }
          renderItem={({ item, index }) => {
            const active = isUnderWay(item);
            const previous = rows[index - 1];
            const next = rows[index + 1];
            const first = !previous || isUnderWay(previous) !== active;
            const last = !next || isUnderWay(next) !== active;
            const sessionId = item.environmentId === props.environmentId ? importedWorkSessionId(item.id) : null;
            const promoted = sessionId !== null && placements[sessionId]?.mode === "ordinary";
            return <>
            {first ? <Text accessibilityRole="header" className="mb-1 mt-2 text-sm font-semibold text-foreground-muted">
              {active ? gt`In progress` : gt`Recent`}
            </Text> : null}
            <WorkRow
              thread={item}
              model={sessionSelectionLabel(item.modelSelection, sessionId ? launchEffort.get(sessionId) : undefined)}
              first={first} last={last}
              canPlace={sessionId !== null}
              promoted={promoted}
              companions={companionChoices}
              onSwipeOpen={(swipe) => {
                if (openedSwipe.current !== swipe) openedSwipe.current?.close();
                openedSwipe.current = swipe;
              }}
              onSettle={() => void settleThread(item)}
              onPromote={() => {
                if (sessionId) void promoteCompanionThread(props.environmentId, sessionId, props.companionId ?? null);
              }}
              onMoveToCompanion={(targetId) => {
                if (sessionId) void moveThreadToCompanion(props.environmentId, sessionId, targetId);
              }}
              onOpen={() => props.onOpen({ environmentId: item.environmentId, threadId: item.id })}
            />
            </>;
          }}
        />
        <ThreadUndoNotice
          visible
          onOpenThread={props.onOpen}
          onClearanceChange={() => {}}
        />
      </GestureHandlerRootView>
  );
}

function WorkRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly model: string;
  readonly first: boolean;
  readonly last: boolean;
  readonly promoted: boolean;
  readonly canPlace: boolean;
  readonly companions: ReadonlyArray<{ readonly id: string; readonly title: string | null }>;
  readonly onOpen: () => void;
  readonly onSettle: () => void;
  readonly onPromote: () => void;
  readonly onMoveToCompanion: (companionId: string) => void;
  readonly onSwipeOpen: (swipe: SwipeableMethods) => void;
}) {
  const gt = useGT();
  const theme = useUniwindTheme();
  const { thread } = props;
  const swipeRef = useRef<SwipeableMethods>(null);
  const status = resolveThreadListStatus(thread);
  const ended = roomLeadEndStatus(thread.latestRun?.status);
  const label =
    status === "approval" ? gt`Needs approval` : status === "input" || status === "request" ? gt`Needs input` :
    thread.runtime?.status === "starting" ? gt`Starting…` : status === "working" ? gt`Working` :
    thread.blockedOnThreadWait ? gt`Waiting` :
    status === "failed" || status === "limited" || ended === "failed" ? gt`Failed` :
    ended === "stopped" ? gt`Stopped` : ended === "completed" ? gt`Completed` : gt`Idle work`;
  const accent = priority(thread) < 2;
  const ink = accent ? theme["--color-primary"] : theme["--color-foreground-muted"];
  const actionLabel = gt`Settle`;
  const promoteLabel = gt`Promote to ordinary threads`;
  const moveLabel = gt`Move to companion`;
  const ordinaryTag = gt`Ordinary thread`;
  const menuActions = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [];
    if (props.canPlace && !props.promoted) {
      items.push({ id: "promote", title: promoteLabel, image: "arrow.up.right" });
    } else if (props.canPlace && props.companions.length > 0) {
      items.push({
        id: "move",
        title: moveLabel,
        image: "arrow.uturn.backward",
        subactions: props.companions.map((c) => ({
          id: `move:${c.id}`,
          title: c.title ?? c.id,
        })),
      });
    }
    items.push({ id: "settle", title: actionLabel, image: "checkmark" });
    return items;
  }, [actionLabel, moveLabel, promoteLabel, props.companions, props.promoted, props.canPlace]);
  return (
    <View style={{
      overflow: "hidden",
      borderTopLeftRadius: props.first ? BUBBLE_RADIUS : 0, borderTopRightRadius: props.first ? BUBBLE_RADIUS : 0,
      borderBottomLeftRadius: props.last ? BUBBLE_RADIUS : 0, borderBottomRightRadius: props.last ? BUBBLE_RADIUS : 0,
    }}>
      <Swipeable
        ref={swipeRef}
        overshootRight={false}
        renderRightActions={(_progress, _drag, swipe) => (
          <Pressable className="min-w-24 justify-center bg-primary px-4" accessibilityRole="button"
            onPress={() => { swipe.close(); props.onSettle(); }}>
            <Text className="text-center font-semibold text-primary-foreground">{actionLabel}</Text>
          </Pressable>
        )}
        onSwipeableWillOpen={() => { if (swipeRef.current) props.onSwipeOpen(swipeRef.current); }}
      >
        <MenuView
          shouldOpenOnLongPress
          actions={menuActions}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "promote") props.onPromote();
            else if (nativeEvent.event === "settle") props.onSettle();
            else if (nativeEvent.event.startsWith("move:")) {
              props.onMoveToCompanion(nativeEvent.event.slice("move:".length));
            }
          }}
        >
          <Pressable
            style={({ pressed }) => ({ backgroundColor: pressed ? theme["--color-card-alt"] : theme["--color-grouped-card"], paddingHorizontal: BUBBLE_PADDING_X })}
            className="min-h-16 flex-row items-center gap-3 py-3"
            accessibilityRole="button" accessibilityLabel={`${thread.title}, ${label}`}
            accessibilityActions={[
              { name: "settle", label: actionLabel },
              ...(props.canPlace && !props.promoted ? [{ name: "promote", label: promoteLabel }] : []),
            ]}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "settle") props.onSettle();
              else if (event.nativeEvent.actionName === "promote") props.onPromote();
            }}
            onPress={props.onOpen}
          >
            <View className="size-7 items-center justify-center">
              <AgentModelMark
                model={thread.modelSelection?.model}
                dotColor={ink}
                surfaceColor={theme["--color-grouped-card"]}
              />
            </View>
            <View className="flex-1 gap-0.5">
              <View className="flex-row items-center gap-2">
                <Text numberOfLines={2} className="flex-1 font-semibold text-foreground">{thread.title}</Text>
                {props.promoted ? (
                  <View className="rounded-full bg-primary/15 px-2 py-0.5">
                    <Text className="text-[10px] font-semibold text-primary">{ordinaryTag}</Text>
                  </View>
                ) : null}
              </View>
              <Text numberOfLines={1} className="text-xs text-foreground-muted">{props.model}</Text>
              <Text className="text-sm" style={{ color: ink }}>{label}</Text>
            </View>
            <SymbolView name="chevron.right" size={12} tintColorClassName="text-foreground-muted" />
          </Pressable>
        </MenuView>
        {!props.last ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme["--color-grouped-card"] }}>
          <View style={{ marginLeft: BUBBLE_PADDING_X + 40, flex: 1, backgroundColor: theme["--color-border"] }} />
        </View> : null}
      </Swipeable>
    </View>
  );
}
