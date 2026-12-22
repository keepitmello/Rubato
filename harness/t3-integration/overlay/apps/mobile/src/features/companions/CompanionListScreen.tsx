// The companions, like a messenger's chat list (user 3ec923c9, in the style of Pickle): each row is
// a companion's room with its face, name, the latest message and when it came. A new companion is
// made from the small "+" in the header (useCreateCompanion.ts).
import { CommonActions, useNavigation, useNavigationState } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMemo } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { useAppForeground } from "../../lib/appState";
import { columnStyle } from "../../lib/rubatoResponsive";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import type { CompanionRoomParams } from "./CompanionRoomScreen";
import { useHomeRouteVisible } from "../home/home-route-visibility";
import { CompanionAvatar } from "./CompanionAvatar";
import { useCompanions, type CompanionEntry } from "./companionsStore";
import { copy, dateFormat } from "./copy";
import { listPreview } from "./listPreview";
import { useRoomTurnItems } from "./roomThread";


/** When the latest message came, as a chat list says it: a time today, a date before. */
export function listTime(at: number, now = Date.now()): string {
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? dateFormat({ hour: "numeric", minute: "2-digit" }).format(at)
    : dateFormat({ month: "short", day: "numeric" }).format(at);
}

function CompanionRow(props: { readonly companion: CompanionEntry; readonly active: boolean; readonly selected: boolean; readonly onOpen: () => void }) {
  const { companion } = props;
  const target = {
    environmentId: props.active ? companion.environmentId : null,
    threadId: (companion.threadId ?? null) as ThreadId | null,
  };
  const visible = useRoomTurnItems(target);
  const preview = useMemo(() => listPreview(visible), [visible]);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onOpen}
      accessibilityState={{ selected: props.selected }}
      className={`flex-row items-center gap-3.5 px-5 py-3 active:bg-grouped-card ${props.selected ? "bg-grouped-card" : ""}`}
    >
      <CompanionAvatar companionId={companion.id} art={companion.art} title={companion.macTitle === null ? "?" : companion.title} size={56} />
      <View className="min-w-0 flex-1">
        <View className="flex-row items-baseline justify-between gap-2">
          <Text numberOfLines={1} className="flex-shrink font-t3-bold text-[17px] text-foreground">
            {companion.title}
          </Text>
          {preview ? <Text className="text-[13px] text-foreground-muted tabular-nums">{listTime(preview.at)}</Text> : null}
        </View>
        <Text numberOfLines={2} className="mt-0.5 text-[15px] leading-[20px] text-foreground-muted">
          {preview ? (preview.callKey ? `📞 ${copy[preview.callKey]}` : preview.text) : companion.threadId ? "" : copy.roomMissing}
        </Text>
      </View>
    </Pressable>
  );
}

export function CompanionListScreen(props: { readonly sidebarActive?: boolean }) {
  const homeVisible = useHomeRouteVisible();
  const visible = props.sidebarActive ?? homeVisible;
  const { layout } = useAdaptiveWorkspaceLayout();
  const selectDetail = useSelectWorkspaceDetail();
  const selected = useNavigationState(state => layout.usesSplitView
    ? state.routes.slice(0, state.index + 1).findLast(route => route.name === "CompanionRoom")?.params as CompanionRoomParams | undefined
    : undefined);
  const foreground = useAppForeground();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { companions, loaded, error, paired, refresh } = useCompanions(visible);
  const open = (companion: CompanionEntry) => {
    const params = {
      companionId: companion.id,
      environmentId: companion.environmentId as EnvironmentId,
      ...(companion.threadId ? { threadId: companion.threadId } : {}),
    };
    if (layout.usesSplitView) selectDetail({ name: "CompanionRoom", params });
    else navigation.dispatch(CommonActions.navigate("CompanionRoom", params));
  };
  return (
    <View className="flex-1 bg-screen">
      <FlatList
        style={columnStyle("browse")}
        data={companions}
        keyExtractor={(item) => `${item.environmentId}:${item.id}`}
        // Below the shared bar: the safe-area top here already includes the bar's height.
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 96, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={false} onRefresh={() => void refresh()} />}
        renderItem={({ item }) => <CompanionRow companion={item} active={visible && foreground}
          selected={selected?.environmentId === item.environmentId && selected?.companionId === item.id}
          onOpen={() => open(item)} />}
        ItemSeparatorComponent={() => <View className="bg-border" style={{ height: StyleSheet.hairlineWidth, marginLeft: 90 }} />}
        ListEmptyComponent={
          <View className="flex-1 justify-center pb-24">
            {!paired ? (
              <EmptyState variant="plain" title={copy.notConnected} detail={copy.notConnectedDetail} />
            ) : loaded ? (
              <EmptyState variant="plain" title={copy.noCompanions} detail={copy.noCompanionsDetail} />
            ) : error ? (
              <EmptyState variant="plain" title={copy.notConnected} detail={error} />
            ) : null}
          </View>
        }
      />
    </View>
  );
}
