import { useEffect, useRef, useState, type ComponentType } from "react";
import { ActivityIndicator, FlatList, Image, Modal, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import IconX from "@tabler/icons-react-native/IconX";

type Photo = { readonly uri?: string };
type Options = {
  visible: boolean; images: Photo[]; imageIndex: number;
  keyExtractor: (item: Photo, index: number) => string;
  presentationStyle?: "fullScreen"; HeaderComponent?: ComponentType<{ imageIndex: number }>;
  onRequestClose: () => void; swipeToCloseEnabled?: boolean; doubleTapToZoomEnabled?: boolean;
};

function clampAxis(value: number, size: number, scale: number) {
  "worklet";
  const bound = size * (scale - 1) / 2;
  return Math.max(-bound, Math.min(bound, value));
}

function Page({ photo, width, height, close, swipe, zoom, lock, current }: {
  photo: Photo; width: number; height: number; close: () => void;
  current: boolean; swipe: boolean; zoom: boolean; lock: (value: boolean) => void;
}) {
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const start = useSharedValue({ x: 0, y: 0, scale: 1, fx: 0, fy: 0 });
  const pinching = useSharedValue(false);
  const origin = useSharedValue({x: 0, y: 0});
  useEffect(() => {
    if (!current) {
      x.set(0);
      y.set(0);
      scale.set(1);
    }
  }, [current, x, y, scale]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  const pinch = Gesture.Pinch().onStart(e => {
    pinching.value = true;
    start.value = { x: x.value, y: y.value, scale: scale.value, fx: e.focalX - width / 2, fy: e.focalY - height / 2 };
    scheduleOnRN(lock, true);
  }).onUpdate(e => {
    const s = start.value;
    const next = Math.max(1, Math.min(5, s.scale * e.scale));
    x.value = clampAxis(e.focalX - width / 2 - (s.fx - s.x) * next / s.scale, width, next);
    y.value = clampAxis(e.focalY - height / 2 - (s.fy - s.y) * next / s.scale, height, next);
    scale.value = next;
  }).onFinalize(() => {
    pinching.value = false;
    scheduleOnRN(lock, scale.value > 1);
  });
  const pan = Gesture.Pan().manualActivation(true).onTouchesDown(event => {
    const touch = event.allTouches[0];
    if (touch) origin.value = {x: touch.x, y: touch.y};
  }).onTouchesMove((event, state) => {
    const touch = event.allTouches[0];
    if (!touch || event.numberOfTouches > 1 || (scale.value === 1 && !swipe)) return state.fail();
    if (scale.value > 1) return state.activate();
    const dx = Math.abs(touch.x - origin.value.x);
    const dy = Math.abs(touch.y - origin.value.y);
    if (dx > 5 && dx >= dy) state.fail();
    else if (dy > 5) state.activate();
  }).onChange(e => {
    if (pinching.value) return;
    x.value = clampAxis(x.value + e.changeX, width, scale.value);
    y.value = scale.value > 1 ? clampAxis(y.value + e.changeY, height, scale.value) : e.translationY;
  }).onFinalize(() => {
    if (scale.value !== 1 || pinching.value) return;
    if (swipe && Math.abs(y.value) > height * 0.18) scheduleOnRN(close);
    y.value = withTiming(0);
  });
  const tap = Gesture.Tap().enabled(zoom).numberOfTaps(2).onEnd((e, ok) => {
    if (!ok) return;
    const next = scale.value > 1 ? 1 : 2.5;
    x.value = withTiming((width / 2 - e.x) * (next - 1));
    y.value = withTiming((height / 2 - e.y) * (next - 1));
    scale.value = withTiming(next);
    scheduleOnRN(lock, next > 1);
  });
  return <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, tap)}>
    <View collapsable={false} style={{ width, height, justifyContent: "center", overflow: "hidden" }}>
      {photo.uri ? <Animated.View style={[StyleSheet.absoluteFill, style]}>
        <Image source={photo} resizeMode="contain" style={StyleSheet.absoluteFill} />
      </Animated.View> : <ActivityIndicator />}
    </View>
  </GestureDetector>;
}

export default function RubatoImageViewer(props: Options) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [index, setIndex] = useState(Math.max(0, props.imageIndex));
  const [locked, setLocked] = useState(false);
  const ref = useRef<FlatList<Photo>>(null);
  useEffect(() => setLocked(false), [width, index]);
  const Header = props.HeaderComponent;
  return <Modal visible={props.visible} animationType="fade" presentationStyle={props.presentationStyle} onRequestClose={props.onRequestClose}>
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: "black" }}>
      <FlatList key={width} ref={ref} horizontal pagingEnabled scrollEnabled={!locked} showsHorizontalScrollIndicator={false}
        data={props.images} windowSize={3} initialNumToRender={1} initialScrollIndex={index}
        keyExtractor={(item, i) => `${i}:${props.keyExtractor(item, i)}`}
        getItemLayout={(_, i) => ({ index: i, length: width, offset: i * width })}
        onMomentumScrollEnd={e => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
        accessible accessibilityRole="adjustable" accessibilityLabel={gt`Image`}
        accessibilityValue={{ min: 1, now: index + 1, max: props.images.length }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({nativeEvent}) => {
          const page = index + (nativeEvent.actionName === "increment" ? 1 : -1);
          if (page < 0 || page >= props.images.length) return;
          setLocked(false);
          setIndex(page);
          ref.current?.scrollToIndex({ index: page, animated: false });
        }}
        renderItem={({item, index: i}) => <Page current={i === index} photo={item} width={width} height={height}
          close={props.onRequestClose} swipe={props.swipeToCloseEnabled !== false} zoom={props.doubleTapToZoomEnabled !== false} lock={setLocked} />}
      />
      <View style={{position: "absolute", top: 0, left: 0, right: 0}}>
        {Header ? <Header imageIndex={index} /> : <Pressable accessibilityRole="button" accessibilityLabel={gt`Close image`}
          onPress={props.onRequestClose} style={{alignSelf: "flex-end", marginTop: insets.top, padding: 14}}><IconX size={24} color="white" /></Pressable>}
      </View>
    </GestureHandlerRootView>
  </Modal>;
}
