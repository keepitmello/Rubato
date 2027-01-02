// "대화에 온 사진에서 고르기": the pictures in a companion's room, newest first, as a grid in a
// sheet (pictureModel.ts roomPictures). The one the person taps is fetched from the Mac and opens in
// the circle (AvatarCropScreen), which closes this sheet with itself when done.
import { CommonActions, useFocusEffect, useNavigation, useRoute, type RouteProp, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Image } from "expo-image";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, View } from "react-native";
import { columnStyle, pictureGrid } from "../../lib/rubatoResponsive";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { buildThreadFeed, createThreadFeedCache } from "@t3tools/client-runtime/work-log/thread-feed";
import { useAssetUrl } from "../../state/assets";
import { fetchRoomPicture } from "./avatarPicture";
import { copy } from "./copy";
import { roomPictures, type PictureMessage, type RoomPicture } from "./pictureModel";
import { useRoomTurnItems } from "./roomThread";

export type CompanionPicturesParams = {
  readonly companionId: string;
  readonly environmentId: string;
  readonly threadId: string;
};

const GAP = 4;

function Tile(props: {
  readonly environmentId: EnvironmentId;
  readonly picture: RoomPicture;
  readonly size: number;
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  const uri = useAssetUrl(props.environmentId, props.picture.resource);
  return (
    <Pressable accessibilityRole="imagebutton" onPress={props.onPress} className="active:opacity-70">
      <View className="overflow-hidden rounded-[6px] bg-grouped-card" style={{ width: props.size, height: props.size }}>
        {uri ? (
          <Image source={{ uri }} contentFit="cover" style={{ width: props.size, height: props.size }} accessibilityIgnoresInvertColors />
        ) : null}
        {props.busy ? (
          <View className="absolute inset-0 items-center justify-center" style={{ backgroundColor: "rgba(0,0,0,0.35)" }}>
            <ActivityIndicator color="#fff" />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

export function RoomPicturesScreen(_props: StaticScreenProps<CompanionPicturesParams>) {
  const route = useRoute<RouteProp<Record<string, CompanionPicturesParams>>>();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [width, setWidth] = useState(0);
  const environmentId = route.params.environmentId as EnvironmentId;
  const threadId = route.params.threadId as ThreadId;
  const target = { environmentId, threadId };
  const items = useRoomTurnItems(target);
  const [cache] = useState(createThreadFeedCache);
  const pictures = useMemo(
    () =>
      roomPictures(
        buildThreadFeed(items, {cache}).flatMap((entry): PictureMessage[] =>
          entry.type === "message"
            ? [entry.message]
            : [],
        ),
        threadId,
      ),
    [items, threadId, cache],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const pending = useRef<symbol | null>(null);
  useFocusEffect(useCallback(() => {
    setBusy(null);
    return () => { pending.current = null; };
  }, [environmentId, threadId, route.params.companionId]));
  const { size, columns } = pictureGrid(width, GAP);
  const choose = async (picture: RoomPicture) => {
    if (pending.current) return;
    const request = Symbol();
    pending.current = request;
    setBusy(picture.key);
    await fetchRoomPicture(environmentId, picture.resource).then(
      (prepared) => {
        if (pending.current !== request) return;
        navigation.dispatch(
          CommonActions.navigate("CompanionAvatarCrop", {
            companionId: route.params.companionId,
            environmentId,
            uri: prepared.uri,
            width: String(prepared.width),
            height: String(prepared.height),
            depth: "2",
          }),
        );
      },
      (error: unknown) => {
        if (pending.current !== request) return;
        console.warn("[RoomPicturesScreen] fetchRoomPicture failed:", error);
        Alert.alert(copy.pictureFailed, copy.retryHint);
      },
    );
    if (pending.current !== request) return;
    pending.current = null;
    setBusy(null);
  };
  return (
    <View className="flex-1 bg-screen" style={columnStyle("browse")}
      onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <Text className="px-4 pb-3 pt-5 font-t3-bold text-[17px] text-foreground">{copy.roomPictures}</Text>
      {size > 0 ? <FlatList
        key={columns}
        data={pictures}
        numColumns={columns}
        keyExtractor={(item) => item.key}
        columnWrapperStyle={{ gap: GAP }}
        contentContainerStyle={{ paddingHorizontal: 16, gap: GAP, paddingBottom: insets.bottom + 24, flexGrow: 1 }}
        renderItem={({ item }) => (
          <Tile environmentId={environmentId} picture={item} size={size} busy={busy === item.key} onPress={() => void choose(item)} />
        )}
        ListEmptyComponent={
          <View className="flex-1 items-center justify-center pb-16">
            <Text className="text-[15px] text-foreground-muted">{copy.noRoomPictures}</Text>
          </View>
        }
      /> : null}
    </View>
  );
}
