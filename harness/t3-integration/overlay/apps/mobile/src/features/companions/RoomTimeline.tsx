import { scheduleOnRN } from "react-native-worklets";
import { INDEX_FADE_MS, INDEX_LINGER_MS, companionDayLabel, companionIndexLabel, companionRailNeighbor, companionRailTicks } from "@t3tools/shared/rubatoCompanionTimelineUi";
import IconSearch from "@tabler/icons-react-native/IconSearch";
import IconChevronDown from "@tabler/icons-react-native/IconChevronDown";
import IconChevronUp from "@tabler/icons-react-native/IconChevronUp";
import IconX from "@tabler/icons-react-native/IconX";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeInDown, FadeInUp, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { DEFAULT_MOBILE_THEME_ID, getMobileThemeColors, themeColorToNativeColor } from "../../lib/mobileTheme";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { copy, dateFormat, phoneLocale } from "./copy";
import { RAIL_WIDTH, ROOM_SIDE } from "./roomLayout";
import { DAY_HEIGHT, FLIP_HEIGHT, INDEX_HEIGHT, railLayout, tickAt } from "./roomTimelineModel";
import type { RoomTimeline } from "./useRoomTimeline";

const language = phoneLocale();
const time = dateFormat({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const centered = { alignItems: "center", justifyContent: "center" } as const;

/** The CSS subset exposed through Uniwind omits the four search roles. Read them from
 * the same active palette as the desktop and convert only those colors to native sRGB. */
export function useRoomFindColors() {
  const { themeId, themeAppearance } = useAppearancePreferences();
  return useMemo(() => {
    const colors = getMobileThemeColors(themeId === "material-you" ? DEFAULT_MOBILE_THEME_ID : themeId, themeAppearance);
    return {
      fill: themeColorToNativeColor(colors.searchMatchBackground),
      ink: themeColorToNativeColor(colors.searchMatchForeground),
      selected: themeColorToNativeColor(colors.searchMatchActiveBackground),
      selectedInk: themeColorToNativeColor(colors.searchMatchActiveForeground),
    };
  }, [themeId, themeAppearance]);
}

export function RoomFind({ timeline, top, close }: { timeline: RoomTimeline; top: number; close: () => void }) {
  const theme = useUniwindTheme();
  const { width, fontScale } = useWindowDimensions();
  const ink = theme["--color-foreground"];
  const { changeText, active, step, failed, matches } = timeline;
  const [text, setText] = useState(timeline.text);
  const editing = text !== timeline.text;
  useEffect(() => {
    if (!editing) return;
    const timer = setTimeout(() => changeText(text), text.trim() ? 160 : 0);
    return () => clearTimeout(timer);
  }, [editing, text, changeText]);
  const pending = editing || timeline.pending;
  const enabled = !editing && matches.length > 0;
  const stackControls = fontScale >= 1.35 || width < 360;
  const counter = timeline.query ? (
    <Text
      className="text-foreground-muted tabular-nums"
      accessibilityLiveRegion="polite"
      numberOfLines={1}
      style={stackControls ? { fontSize: 13, flex: 1, minWidth: 0 } : { fontSize: 13, maxWidth: "24%" }}
    >
      {failed ? copy.searchFailed : pending ? "…" : `${active + 1} / ${matches.length}`}
    </Text>
  ) : null;
  const stepButtons = ([-1, 1] as const).map(delta => {
    const Icon = delta < 0 ? IconChevronUp : IconChevronDown;
    return (
      <Pressable
        key={delta}
        accessibilityRole="button"
        accessibilityLabel={delta < 0 ? copy.previousHit : copy.nextHit}
        disabled={!enabled}
        onPress={() => step(delta)}
        style={{ ...centered, width: 44, minHeight: 44, opacity: enabled ? 1 : 0.3 }}
      >
        <Icon color={ink} size={16} />
      </Pressable>
    );
  });
  return (
    <View style={{ position: "absolute", zIndex: 2, left: ROOM_SIDE, right: ROOM_SIDE, top: top + 10 }}>
      <GlassSurface chrome="none" style={{ minHeight: 44, borderRadius: 22 }}>
        <View style={{ minHeight: 44, paddingLeft: 12, paddingRight: 2, flexDirection: "row", alignItems: "center" }}>
          <IconSearch size={18} color={ink} />
          <TextInput autoFocus accessibilityLabel={copy.searchRoom} placeholder={copy.searchRoom}
            placeholderTextColor={theme["--color-placeholder"]} value={text} onChangeText={setText}
            autoCorrect={false} autoCapitalize="none" returnKeyType="search" onSubmitEditing={() => editing ? changeText(text) : step(1)}
            style={{ flex: 1, minWidth: 0, paddingHorizontal: 6, paddingVertical: 8, fontSize: 16, color: ink, textAlignVertical: "center" }} />
          {stackControls ? null : counter}
          {stackControls ? null : stepButtons}
          <Pressable accessibilityRole="button" accessibilityLabel={copy.closeSearch} onPress={() => { changeText(""); close(); }}
            style={{ ...centered, width: 44, minHeight: 44 }}><IconX size={17} color={ink} /></Pressable>
        </View>
        {stackControls ? (
          <View style={{ minHeight: 44, paddingLeft: 14, paddingRight: 2, flexDirection: "row", alignItems: "center", justifyContent: "space-between",
            borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme["--color-border"] }}>
            <View style={{ flex: 1, minWidth: 0, paddingRight: 4 }}>{counter}</View>
            <View style={{ flexDirection: "row", alignItems: "center" }}>{stepButtons}</View>
          </View>
        ) : null}
      </GlassSurface>
    </View>
  );
}

type Scrub = {
  dayKey: string;
  ticks: ReturnType<typeof companionRailTicks>;
  pitch: number;
  slot: number;
};

/** A sibling overlay, never a container for list rows. Freeze the scale under the finger even
 * when a poll resamples the day. Gesture finalization and the fade share one lifetime. */
export function RoomRail({ timeline, top, bottom, reveal, ref }: {
  timeline: RoomTimeline; top: number; bottom: number; reveal: SharedValue<number>; ref?: Ref<() => void>;
}) {
  const [available, setAvailable] = useState(0);
  const measured = useRef(0);
  const [direction, setDirection] = useState(1);
  const [peekHeight, setPeekHeight] = useState(INDEX_HEIGHT);
  const { index, matches, selection, query, pending, flip, jump } = timeline;
  const key = index.dayKey;
  const live = useMemo(() => companionRailTicks(index.ticks, matches, selection), [index.ticks, matches, selection]);
  const active = useRef<Scrub | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reading, setReading] = useState<Scrub | null>(null);
  const held = reading?.dayKey === key ? reading : null;
  const ticks = held?.ticks ?? live;
  useLayoutEffect(() => {
    if (railLayout(ticks.length, available).pitch !== railLayout(ticks.length, measured.current).pitch) setAvailable(measured.current);
  }, [ticks.length, available]);
  const { pitch, height, strip } = railLayout(ticks.length, available);
  const opacity = useSharedValue(1);
  const slot = useSharedValue(-1);
  const tickCount = ticks.length;
  const position = useAnimatedStyle(() => ({transform: [{translateY: (slot.value + 0.5) * pitch}]}));
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const reset = useCallback(() => {
    active.current = null;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    opacity.set(1);
  }, [opacity]);
  const dismiss = useCallback(() => { reset(); setReading(null); }, [reset]);
  useImperativeHandle(ref, () => dismiss, [dismiss]);
  useLayoutEffect(() => {
    dismiss();
    return reset;
  }, [key, query, dismiss, reset]);
  const theme = useUniwindTheme();
  const muted = theme["--color-foreground-muted"];
  const ink = theme["--color-foreground"];
  const personal = theme["--color-primary-text"];
  const companion = theme["--color-update-foreground"];
  const find = useRoomFindColors();
  const slide = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - reveal.value / 6) }));
  const scale = useRef({ key, live, available, jump });
  useLayoutEffect(() => { scale.current = { key, live, available, jump }; }, [key, live, available, jump]);
  const gestures = useMemo(() => {
    const begin = ({ y }: { y: number }) => {
      reset();
      const { key: dayKey, live: ticks, available } = scale.current;
      const { pitch } = railLayout(ticks.length, available);
      if (!dayKey || !ticks.length || !pitch) return dismiss();
      active.current = { dayKey, ticks, pitch, slot: tickAt(y, ticks.length, pitch) };
      setReading(active.current);
    };
    const move = ({ y }: { y: number }) => {
      const scrub = active.current;
      if (!scrub) return;
      const slot = tickAt(y, scrub.ticks.length, scrub.pitch);
      if (slot === scrub.slot) return;
      active.current = { ...scrub, slot };
      setReading(active.current);
    };
    const release = (event: { y: number }) => {
      move(event);
      const scrub = active.current;
      if (!scrub) return;
      active.current = null;
      const { tick, match } = scrub.ticks[scrub.slot]!;
      scale.current.jump({ dayKey: scrub.dayKey, entryId: tick.entryId, messageId: tick.messageId }, !!match);
      timer.current = setTimeout(() => {
        opacity.set(withTiming(0, { duration: INDEX_FADE_MS }));
        timer.current = setTimeout(dismiss, INDEX_FADE_MS);
      }, INDEX_LINGER_MS);
    };
    const scrub = Gesture.Pan().activeOffsetY([-5, 5]).failOffsetX([-2, 5])
      .onStart(({y}) => {
        slot.value = tickAt(y, tickCount, pitch);
        scheduleOnRN(begin, {y});
      })
      .onUpdate(({y}) => {
        const next = tickAt(y, tickCount, pitch);
        if (slot.value === next) return;
        slot.value = next;
        scheduleOnRN(move, {y});
      })
      .onEnd(({y}, success) => {
        if (!success) return;
        slot.value = tickAt(y, tickCount, pitch);
        scheduleOnRN(release, {y});
      })
      .onFinalize((_, success) => { if (!success) scheduleOnRN(dismiss); });
    const tap = Gesture.Tap().runOnJS(true).maxDeltaX(2).maxDeltaY(5)
      .onEnd((event, success) => {
        if (success) { slot.set(tickAt(event.y, tickCount, pitch)); begin(event); release(event); }
      });
    return Gesture.Race(scrub, tap);
  }, [dismiss, opacity, reset, pitch, tickCount, slot]);
  const arrow = (delta: -1 | 1) => {
    const { adjacent, badge } = companionRailNeighbor(index.days, key!, delta);
    const Icon = delta < 0 ? IconChevronUp : IconChevronDown;
    const marked = !pending && query && badge;
    return <View style={{ flexDirection: "row-reverse", height: FLIP_HEIGHT }}>
      <Pressable accessibilityRole="button" accessibilityLabel={delta < 0 ? copy.previousDay : copy.nextDay}
        disabled={!adjacent} onPress={() => { if (adjacent) { dismiss(); setDirection(delta); flip(adjacent.dayKey, false); } }}
        style={{ ...centered, flex: 1, opacity: adjacent ? 1 : 0.25 }}>
        <Icon size={14} color={ink} strokeWidth={1.5} />
      </Pressable>
      {marked ? <Pressable accessibilityRole="button" accessibilityLabel={`${companionDayLabel(marked.dayKey, language)} · ${marked.matchCount}`}
        onPress={() => { dismiss(); setDirection(delta); flip(marked.dayKey, true); }} style={{ ...centered, width: 16 }}>
        <Text adjustsFontSizeToFit numberOfLines={1} maxFontSizeMultiplier={1} style={{ overflow: "hidden", textAlign: "center", width: 16,
          backgroundColor: find.fill, color: find.ink, borderRadius: 8, lineHeight: 16, fontWeight: "600", fontSize: 10 }}>
          {marked.matchCount > 99 ? "99+" : marked.matchCount}
        </Text>
      </Pressable> : null}
    </View>;
  };
  const peek = held?.ticks[held.slot]?.tick;
  const resolvedPeekHeight = Math.max(INDEX_HEIGHT, peekHeight);
  return (
    <Animated.View pointerEvents="box-none" onLayout={e => {
      // Keep the exact viewport in a ref. Above the maximum pitch no keyboard frame changes the rail.
      const next = e.nativeEvent.layout.height;
      const previous = measured.current;
      measured.current = next;
      if ((next >= 100) !== (previous >= 100) || (next >= 100 &&
          railLayout(tickCount, next).pitch !== railLayout(tickCount, previous).pitch)) setAvailable(next);
    }}
      style={[{ position: "absolute", left: 0, right: 0, top, bottom, justifyContent: "center" }, slide]}>
      {key && ticks.length && available >= 100 ? <View pointerEvents="box-none" style={{ height }}>
        <View style={{ width: RAIL_WIDTH, alignSelf: "flex-end" }}>
          {arrow(-1)}
          <Animated.View key={key} entering={(direction < 0 ? FadeInDown : FadeInUp).duration(155)}>
            <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1} style={{ fontSize: 9, height: DAY_HEIGHT, lineHeight: DAY_HEIGHT,
              textAlign: "center", color: muted, includeFontPadding: false }}>{companionDayLabel(key, language)}</Text>
            <GestureDetector gesture={gestures}>
              <View collapsable={false} style={{ height: strip }}>
                {ticks.map(({ tick, match, active, accent }, i) => {
                  const landmark = !query && accent && tick.event;
                  const dot = landmark && landmark.kind === "companion";
                  const selected = i === held?.slot;
                  const color = selected ? personal : match ? find.selected : dot ? companion : landmark ? personal : muted;
                  return <View key={tick.entryId} style={{ height: pitch, paddingRight: 8, flexDirection: "row-reverse", alignItems: "center", gap: 2 }}>
                    <View style={{ width: selected ? 26 : active ? 18 : match || landmark ? dot ? 12 : 16 : 8, height: selected || active ? 2.8 : 1.8,
                      borderRadius: 2, backgroundColor: color, opacity: match || landmark || selected ? 1 : 0.47 }} />
                    {dot && !selected ? <View style={{ width: 3, height: 3, borderRadius: 2, backgroundColor: color }} /> : null}
                  </View>;
                })}
              </View>
            </GestureDetector>
          </Animated.View>
          {arrow(1)}
        </View>
        {held && peek ? <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 14, right: RAIL_WIDTH + 6,
          alignItems: "flex-end", top: FLIP_HEIGHT + DAY_HEIGHT - resolvedPeekHeight / 2 }, fade, position]}>
          <View
            onLayout={e => {
              const next = Math.ceil(e.nativeEvent.layout.height);
              if (next > 0 && next !== peekHeight) setPeekHeight(next);
            }}
            style={{ maxWidth: "100%", borderRadius: resolvedPeekHeight / 2, shadowColor: theme["--color-primary-shadow"],
            shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.14, shadowRadius: 7, elevation: 4 }}>
            <GlassSurface chrome="none" fallbackColor={theme["--color-glass-fallback"]}
              style={{ minHeight: INDEX_HEIGHT, borderRadius: resolvedPeekHeight / 2, borderWidth: StyleSheet.hairlineWidth, borderColor: theme["--color-border"],
                backgroundColor: theme["--color-glass-surface"], paddingHorizontal: 16, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Text className="tabular-nums" numberOfLines={1} style={{ color: personal, fontSize: 14, fontWeight: "600", flexShrink: 0 }}>
                {time.format(Date.parse(peek.createdAt))}
              </Text>
              <View style={{ width: StyleSheet.hairlineWidth, minHeight: 15, alignSelf: "stretch", marginVertical: 4, backgroundColor: ink, opacity: 0.26 }} />
              <Text numberOfLines={1} style={{ color: ink, fontWeight: "600", fontSize: 15, flexShrink: 1, minWidth: 0 }}>
                {companionIndexLabel(peek, language)}
              </Text>
            </GlassSurface>
          </View>
        </Animated.View> : null}
      </View> : null}
    </Animated.View>
  );
}
