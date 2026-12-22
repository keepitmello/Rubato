import { companionDayLabel, companionRailNeighbor, companionRailTicks } from "@t3tools/shared/rubatoCompanionTimelineUi";
import IconSearch from "@tabler/icons-react-native/IconSearch";
import IconSparkles from "@tabler/icons-react-native/IconSparkles";
import IconUser from "@tabler/icons-react-native/IconUser";
import IconChevronDown from "@tabler/icons-react-native/IconChevronDown";
import IconChevronUp from "@tabler/icons-react-native/IconChevronUp";
import IconX from "@tabler/icons-react-native/IconX";
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, TextInput, View, type ViewInstance } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeInDown, FadeInUp, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { DEFAULT_MOBILE_THEME_ID, getMobileThemeColors, themeColorToNativeColor } from "../../lib/mobileTheme";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { copy, dateFormat, phoneLocale } from "./copy";
import { RAIL_WIDTH, ROOM_LEFT } from "./roomLayout";
import { DAY_HEIGHT, FLIP_HEIGHT, PREVIEW_HEIGHT, previewOffsets, railLayout, tickAt, type RowFrame } from "./roomTimelineModel";
import type { RoomTimeline } from "./useRoomTimeline";

const language = phoneLocale();
const time = dateFormat({ hour: "2-digit", minute: "2-digit", hour12: false });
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
  const ink = theme["--color-foreground"];
  const { text, changeText, active, step, failed, pending, matches } = timeline;
  const enabled = matches.length > 0;
  return (
    <View style={{ position: "absolute", zIndex: 2, left: 24, right: 24, top: top + 10 }}>
      <GlassSurface chrome="none" style={{ height: 44, borderRadius: 22, paddingLeft: 14, paddingRight: 4, flexDirection: "row", alignItems: "center" }}>
        <IconSearch size={19} color={ink} />
        <TextInput autoFocus accessibilityLabel={copy.searchRoom} placeholder={copy.searchRoom}
          placeholderTextColor={theme["--color-placeholder"]} value={text} onChangeText={changeText}
          autoCorrect={false} autoCapitalize="none" returnKeyType="search" onSubmitEditing={() => step(1)}
          style={{ flex: 1, minWidth: 0, paddingHorizontal: 8, fontSize: 16, color: ink }} />
        {timeline.query ? <Text className="text-foreground-muted tabular-nums" accessibilityLiveRegion="polite" numberOfLines={1}
          style={{ fontSize: 13, maxWidth: "27%" }}>{failed ? copy.searchFailed : pending ? "…" : `${active + 1} / ${matches.length}`}</Text> : null}
        {([-1, 1] as const).map(delta => {
          const Icon = delta < 0 ? IconChevronUp : IconChevronDown;
          return <Pressable key={delta} accessibilityRole="button" accessibilityLabel={delta < 0 ? copy.previousHit : copy.nextHit}
            disabled={!enabled} onPress={() => step(delta)} style={{ ...centered, width: 36, height: 44, opacity: enabled ? 1 : 0.3 }}>
            <Icon color={ink} size={16} />
          </Pressable>;
        })}
        <Pressable accessibilityRole="button" accessibilityLabel={copy.closeSearch} onPress={() => { changeText(""); close(); }}
          style={{ ...centered, width: 36, height: 44 }}><IconX size={17} color={ink} /></Pressable>
      </GlassSurface>
    </View>
  );
}

const Gap = createContext<{ nodes: Map<string, ViewInstance>; offsets: Map<string, number> } | null>(null);

export function RailRow({ id, children }: { id: string; children: ReactNode }) {
  const { nodes, offsets } = useContext(Gap)!;
  return <View ref={node => { if (node) nodes.set(id, node); else nodes.delete(id); }} collapsable={false}
    style={{ transform: [{ translateY: offsets.get(id) ?? 0 }] }}>{children}</View>;
}

/** The list and preview share one coordinate system. Take a snapshot of mounted cells only
 * when a vertical scrub wins, before moving the rows. No measurements during ordinary scroll. */
export function RoomRail({ timeline, title, top, bottom, reveal, children }: {
  timeline: RoomTimeline; title: string; top: number; bottom: number; reveal: SharedValue<number>; children: ReactNode;
}) {
  const nodes = useRef(new Map<string, ViewInstance>()).current;
  const frames = useRef<RowFrame[]>([]);
  const [offsets, setOffsets] = useState(new Map<string, number>());
  const [available, setAvailable] = useState(0);
  const [held, setHeld] = useState(-1);
  const [direction, setDirection] = useState(1);
  const { index, matches, selection, query, pending, flip, jump } = timeline;
  const key = index.dayKey;
  const ticks = useMemo(() => companionRailTicks(index.ticks, matches, selection), [index.ticks, matches, selection]);
  const { pitch, height, strip } = railLayout(ticks.length, available);
  const theme = useUniwindTheme();
  const muted = theme["--color-foreground-muted"];
  const ink = theme["--color-foreground"];
  const personal = theme["--color-primary-text"];
  const companion = theme["--color-update-foreground"];
  const find = useRoomFindColors();
  const slide = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - reveal.value / 6) }));
  const gap = useMemo(() => ({ nodes, offsets }), [nodes, offsets]);
  const gestures = useMemo(() => {
    let last = -1;
    const choose = (y: number) => {
      const slot = ticks[tickAt(y, ticks.length, pitch)];
      if (key && slot) jump({ dayKey: key, ...slot.tick }, !!slot.match);
    };
    const move = ({ y, absoluteY }: { y: number; absoluteY: number }) => {
      const i = tickAt(y, ticks.length, pitch);
      if (last === i) return;
      last = i;
      setHeld(i);
      setOffsets(previewOffsets(frames.current, absoluteY - y + (i + 0.5) * pitch));
    };
    const scrub = Gesture.Pan().runOnJS(true).activeOffsetY([-5, 5]).failOffsetX([-5, 2])
      .onStart(event => {
        frames.current = Array.from(nodes, ([id, node]) => {
          const { top, bottom } = node.getBoundingClientRect();
          return { id, top, bottom };
        });
        move(event);
      })
      .onUpdate(move)
      .onEnd((event, success) => { if (success) choose(event.y); })
      .onFinalize(() => {
        if (last === -1) return;
        last = -1;
        setHeld(-1);
        setOffsets(new Map());
      });
    const tap = Gesture.Tap().runOnJS(true).maxDeltaX(2).maxDeltaY(5)
      .onEnd((event, success) => { if (success) choose(event.y); });
    return Gesture.Race(scrub, tap);
  }, [nodes, ticks, pitch, key, jump]);
  const arrow = (delta: -1 | 1) => {
    const { adjacent, badge } = companionRailNeighbor(index.days, key!, delta);
    const Icon = delta < 0 ? IconChevronUp : IconChevronDown;
    const marked = !pending && query && badge;
    return <View style={{ flexDirection: "row", height: FLIP_HEIGHT }}>
      <Pressable accessibilityRole="button" accessibilityLabel={delta < 0 ? copy.previousDay : copy.nextDay}
        disabled={!adjacent} onPress={() => { if (adjacent) { setDirection(delta); flip(adjacent.dayKey, false); } }}
        style={{ ...centered, flex: 1, opacity: adjacent ? 1 : 0.25 }}>
        <Icon size={14} color={ink} strokeWidth={1.5} />
      </Pressable>
      {marked ? <Pressable accessibilityRole="button" accessibilityLabel={`${companionDayLabel(marked.dayKey, language)} · ${marked.matchCount}`}
        onPress={() => { setDirection(delta); flip(marked.dayKey, true); }} style={{ ...centered, width: 16 }}>
        <Text adjustsFontSizeToFit numberOfLines={1} maxFontSizeMultiplier={1} style={{ overflow: "hidden", textAlign: "center", width: 16,
          backgroundColor: find.fill, color: find.ink, borderRadius: 8, lineHeight: 16, fontWeight: "600", fontSize: 10 }}>
          {marked.matchCount > 99 ? "99+" : marked.matchCount}
        </Text>
      </Pressable> : null}
    </View>;
  };
  const peek = ticks[held]?.tick;
  const event = peek?.event;
  const role = event?.kind === "companion" ? companion : personal;
  const RoleIcon = event?.kind === "companion" ? IconSparkles : IconUser;
  return (
    <Gap value={gap}>
      {children}
      <Animated.View pointerEvents="box-none" onLayout={e => setAvailable(e.nativeEvent.layout.height)}
        style={[{ position: "absolute", left: 0, right: 0, top, bottom, justifyContent: "center" }, slide]}>
        {key && ticks.length && available >= 100 ? <View pointerEvents="box-none" style={{ height }}>
          <View style={{ width: RAIL_WIDTH }}>
            {arrow(-1)}
            <Animated.View key={key} entering={(direction < 0 ? FadeInDown : FadeInUp).duration(155)}>
              <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1} style={{ fontSize: 9, height: DAY_HEIGHT, lineHeight: DAY_HEIGHT,
                textAlign: "center", color: muted, includeFontPadding: false }}>{companionDayLabel(key, language)}</Text>
              <GestureDetector gesture={gestures}>
                <View collapsable={false} style={{ height: strip }}>
                  {ticks.map(({ tick, match, active, accent }, i) => {
                    const landmark = !query && accent && tick.event;
                    const dot = landmark && landmark.kind === "companion";
                    const color = match ? find.selected : dot ? companion : landmark ? personal : muted;
                    const selected = i === held || active;
                    return <View key={tick.entryId} style={{ height: pitch, paddingLeft: 8, flexDirection: "row", alignItems: "center", gap: 2 }}>
                      <View style={{ width: selected ? 18 : match || landmark ? dot ? 12 : 16 : 8, height: selected ? 2.8 : 1.8,
                        borderRadius: 2, backgroundColor: color, opacity: match || landmark || selected ? 1 : 0.47 }} />
                      {dot ? <View style={{ width: 3, height: 3, borderRadius: 2, backgroundColor: color }} /> : null}
                    </View>;
                  })}
                </View>
              </GestureDetector>
            </Animated.View>
            {arrow(1)}
          </View>
          {peek ? <View pointerEvents="none" style={{ position: "absolute", left: ROOM_LEFT - 6, right: 14, alignItems: "flex-start",
            top: FLIP_HEIGHT + DAY_HEIGHT + (held + 0.5) * pitch - PREVIEW_HEIGHT / 2 }}>
            <GlassSurface chrome="none" style={{ maxWidth: "100%", height: PREVIEW_HEIGHT, borderRadius: PREVIEW_HEIGHT / 2,
              paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 7 }}>
              {event ? <><RoleIcon size={14} color={role} /><Text numberOfLines={1} style={{ color: role, fontSize: 12, maxWidth: "35%" }}>
                {event.kind === "user" ? copy.myDay : title + copy.activitySuffix}</Text></> : null}
              <Text className="tabular-nums" style={{ color: muted, fontSize: 12 }}>{time.format(Date.parse(event?.startedAt ?? peek.createdAt))}</Text>
              <Text numberOfLines={1} style={{ color: ink, fontWeight: "600", fontSize: 14, flexShrink: 1 }}>{event?.title || peek.preview}</Text>
            </GlassSurface>
          </View> : null}
        </View> : null}
      </Animated.View>
    </Gap>
  );
}
