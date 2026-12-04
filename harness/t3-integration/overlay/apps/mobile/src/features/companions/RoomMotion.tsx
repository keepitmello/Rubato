// The room's motion, the way Messages moves (user 76b939e4: "아이메시지처럼 거의 클론"). Springs are
// iOS's own feel, critically close: a sent bubble rises out of the composer, the companion's grows
// out of the typing bubble's corner, and the rows around them slide instead of jumping. The typing
// bubble is Messages' shape (two small circles for its tail) with an orbit in it: three dots circle
// while the companion thinks and gather into the kind of work while its tool runs, and a tap opens
// it to the turn's steps (user 975dcb0f chose the orbit; the split itself is the user's, decisions
// why-the-phone-room-splits-thinking-and-work).
import { useIsFocused } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { Animated as NativeAnimated, Easing as NativeEasing, Pressable, Text, useAnimatedValue, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  ZoomIn,
  type SharedValue,
} from "react-native-reanimated";

import Svg, { Circle, Path } from "react-native-svg";

import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { copy } from "./copy";
import { typingLines, type RoomLiveWork, type RoomStepAct, type RoomTool, type TypingLine } from "./roomModel";

/** iOS's default spring (response 0.4 s, damping 0.85): lands without a bounce you notice. */
export const ROOM_SPRING = { stiffness: 247, damping: 26.7, mass: 1 } as const;
/** The typing bubble's pop: response 0.35 s, damping 0.62, the small overshoot Messages gives it. */
const POP_SPRING = { stiffness: 322, damping: 22.2, mass: 1 } as const;

/** A bubble the person just sent: up out of the composer, from a little smaller, its corner first. */
export function sentEntering() {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 44 }, { scale: 0.94 }] },
    animations: {
      opacity: withTiming(1, { duration: 90 }),
      transform: [{ translateY: withSpring(0, ROOM_SPRING) }, { scale: withSpring(1, ROOM_SPRING) }],
    },
  };
}

/** A bubble the companion just sent: grown out of where the typing bubble stood. */
export function receivedEntering() {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.55 }] },
    animations: {
      opacity: withTiming(1, { duration: 140 }),
      transform: [{ scale: withSpring(1, ROOM_SPRING) }],
    },
  };
}

/** The typing bubble arriving: popped out of its tail. */
function typingEntering() {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.2 }] },
    animations: {
      opacity: withTiming(1, { duration: 120 }),
      transform: [{ scale: withSpring(1, POP_SPRING) }],
    },
  };
}

/** The typing bubble leaving: shrinks back into its tail. */
function typingExiting() {
  "worklet";
  return {
    initialValues: { opacity: 1, transform: [{ scale: 1 }] },
    animations: {
      opacity: withTiming(0, { duration: 150 }),
      transform: [{ scale: withTiming(0.4, { duration: 180, easing: Easing.in(Easing.quad) }) }],
    },
  };
}

export const hapticSend = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
export const hapticReceive = () => void Haptics.selectionAsync().catch(() => undefined);

const HEIGHT = 38;
const CLOSED_WIDTH = 52;
const OPEN_WIDTH = 264;
const LINE_HEIGHT = 26;
const OPEN_PAD = 8;
const CENTER_X = 26;
const CENTER_Y = 19;
/** The orbit the three dots ride while the companion thinks (user 975dcb0f: closer than the first draft). */
const ORBIT_RX = 7;
const ORBIT_RY = 2.6;
const ORBIT_MS = 3_000;
const DOT_SIZE = 6;
/** The small moon that circles the kind of work while a tool runs. */
const MOON_RX = 11.5;
const MOON_RY = 7;
const MOON_MS = 2_100;
const MOON_SIZE = 3.8;

const SAMPLES = 24;
const LOOP_INPUT = Array.from({ length: SAMPLES + 1 }, (_, index) => index / SAMPLES);
/** One dot's ride round the orbit, a third of a turn after the one before: nearer is bigger and brighter. */
function orbitOf(phase: number) {
  const angles = LOOP_INPUT.map((share) => share * 2 * Math.PI + phase);
  const near = angles.map((angle) => (Math.sin(angle) + 1) / 2);
  return {
    x: angles.map((angle) => ORBIT_RX * Math.cos(angle)),
    y: angles.map((angle) => ORBIT_RY * Math.sin(angle)),
    scale: near.map((depth) => (2.1 + 0.9 * depth) / (DOT_SIZE / 2)),
    opacity: near.map((depth) => 0.38 + 0.62 * depth),
  };
}
const ORBITS = ["first", "second", "third"].map((key, index) => ({ key, ...orbitOf((index * 2 * Math.PI) / 3) }));
const MOON_PATH = (() => {
  const angles = LOOP_INPUT.map((share) => share * 2 * Math.PI);
  return {
    x: angles.map((angle) => MOON_RX * Math.cos(angle)),
    y: angles.map((angle) => MOON_RY * Math.sin(angle)),
    opacity: angles.map((angle) => 0.5 + 0.25 * (Math.sin(angle) + 1)),
  };
})();

/** Each kind of work as a small mark, in a 16 pt box around (0, 0). */
const WORK_MARKS: Record<RoomTool, ReadonlyArray<string>> = {
  search: ["M -2.2 -6.8 a 4.6 4.6 0 1 0 0.01 0", "M 1.3 1.3 L 5.6 5.6"],
  file: ["M -4.8 -6.5 L 1.6 -6.5 L 4.8 -3.3 L 4.8 6.5 L -4.8 6.5 Z", "M -2.6 -0.6 L 2.6 -0.6", "M -2.6 2.6 L 2.6 2.6"],
  terminal: [
    "M -6.4 -5.2 L 6.4 -5.2 Q 7.4 -5.2 7.4 -4.2 L 7.4 4.6 Q 7.4 5.6 6.4 5.6 L -6.4 5.6 Q -7.4 5.6 -7.4 4.6 L -7.4 -4.2 Q -7.4 -5.2 -6.4 -5.2 Z",
    "M -4.2 -2 L -1.6 0.3 L -4.2 2.6",
    "M 0.4 2.8 L 3.8 2.8",
  ],
  other: ["M 0 -6.5 Q 0.9 -0.9 6.5 0 Q 0.9 0.9 0 6.5 Q -0.9 0.9 -6.5 0 Q -0.9 -0.9 0 -6.5 Z"],
};

/** A value running 0 to 1 again and again on the native driver while `animate`; still at 0 otherwise. */
function useLoop(duration: number, animate: boolean) {
  const value = useAnimatedValue(0, { useNativeDriver: true });
  useEffect(() => {
    value.setValue(0);
    if (!animate) return;
    const loop = NativeAnimated.loop(
      NativeAnimated.timing(value, { toValue: 1, duration, easing: NativeEasing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [animate, duration, value]);
  return value;
}

const LINE_TEXT: Record<RoomStepAct, readonly [now: string, done: string]> = {
  search: [copy.stepSearchNow, copy.stepSearchDone],
  read: [copy.stepReadNow, copy.stepReadDone],
  write: [copy.stepWriteNow, copy.stepWriteDone],
  run: [copy.stepRunNow, copy.stepRunDone],
  other: [copy.stepOtherNow, copy.stepOtherDone],
};
/** One line in the person's language: the few words with what was done to them. */
export function typingLineText(line: TypingLine): string {
  if (line.act === "think") return copy.stepThink;
  return LINE_TEXT[line.act][line.now ? 0 : 1].replace("{label}", line.label).replace(/\s+/g, " ").trim();
}

/** How long the person's turn has run: "12초", "3분". */
function elapsedText(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? copy.elapsedSeconds.replace("{n}", String(seconds)) : copy.elapsedMinutes.replace("{n}", String(Math.round(seconds / 60)));
}

/**
 * Messages' typing bubble with an orbit in it (user 975dcb0f chose the orbit among three motions,
 * "궤도가 낫다", and asked it tighter). While the companion thinks, three dots circle slowly, the
 * near one bigger and brighter; when a tool runs they gather into the kind of work and a small moon
 * keeps circling it, so the wait never looks stalled. A tap opens the bubble in place to the latest
 * steps of the turn and how long it has run, a few plain lines (user: "누르면 펴져서 뭐하는지
 * 보이게(근데 좀 심플하게)"); another folds it. The split between thinking and work stays the
 * user's (decisions why-the-phone-room-splits-thinking-and-work).
 *
 * Uses React Native's native-driven Animated (never Reanimated withRepeat) for looping motion so
 * per-frame shadow tree commits cannot starve React under DISABLE_COMMIT_PAUSING_MECHANISM.
 */
export function CompanionTypingBubble(props: {
  readonly work: RoomLiveWork;
  /** When the person's turn began (Mac time), for how long it has run. */
  readonly startedAt: number | null;
  readonly bubbleColor: string;
  /** Muted ink: done lines and the time. */
  readonly dotColor: string;
  /** Full ink: the dots, the mark of the work and the line running now. */
  readonly penColor: string;
  /** The theme's accent, for the small moon that circles the work while a tool runs. */
  readonly moonColor: string;
}) {
  const appIsActive = useAppActive();
  const screenIsFocused = useIsFocused();
  const reducedMotion = useReduceMotionEnabled();
  const animate = appIsActive && screenIsFocused && !reducedMotion;
  const tool = props.work.tool;
  // The mark stays the last kind of work while it shrinks back into the dots.
  const shownTool = tool ?? props.work.steps.at(-1)?.kind ?? null;
  const [open, setOpen] = useState(false);
  const lines = typingLines(props.work);
  const openHeight = HEIGHT + lines.length * LINE_HEIGHT + OPEN_PAD;

  const working = useSharedValue(tool ? 1 : 0);
  useEffect(() => {
    working.set(withSpring(tool ? 1 : 0, ROOM_SPRING));
  }, [tool, working]);
  const width = useSharedValue(CLOSED_WIDTH);
  const height = useSharedValue(HEIGHT);
  useEffect(() => {
    width.set(withSpring(open ? OPEN_WIDTH : CLOSED_WIDTH, ROOM_SPRING));
    height.set(withSpring(open ? openHeight : HEIGHT, ROOM_SPRING));
  }, [open, openHeight, width, height]);
  const shell = useAnimatedStyle(() => ({ width: width.get(), height: height.get() }));
  const dots = useAnimatedStyle(() => ({ opacity: 1 - working.get(), transform: [{ scale: 1 - working.get() * 0.85 }] }));
  const mark = useAnimatedStyle(() => ({ opacity: working.get(), transform: [{ scale: 0.3 + working.get() * 0.7 }] }));
  const moonShown = useAnimatedStyle(() => ({ opacity: working.get() }));
  const spin = useLoop(ORBIT_MS, animate);
  const moon = useLoop(MOON_MS, animate && tool !== null);

  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock: the opened bubble's time moves each second
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [open]);

  return (
    <Animated.View
      entering={typingEntering}
      exiting={typingExiting}
      className="self-start"
      style={{ marginTop: 10, marginLeft: 2, transformOrigin: "left bottom" }}
    >
      {/* The tail: a small circle at the corner and a smaller one beyond it. */}
      <View style={{ position: "absolute", left: -3, bottom: -2, width: 13, height: 13, borderRadius: 6.5, backgroundColor: props.bubbleColor }} />
      <View style={{ position: "absolute", left: -8.5, bottom: -8.5, width: 6.5, height: 6.5, borderRadius: 3.25, backgroundColor: props.bubbleColor }} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy.writing}
        accessibilityHint={open ? copy.hideWork : copy.showWork}
        accessibilityState={{ expanded: open }}
        onPress={() => {
          hapticReceive();
          setNow(Date.now());
          setOpen((value) => !value);
        }}
      >
        <Animated.View style={[{ borderRadius: HEIGHT / 2, backgroundColor: props.bubbleColor, overflow: "hidden" }, shell]}>
          <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 0, top: 0, width: CLOSED_WIDTH, height: HEIGHT }, dots]}>
            {ORBITS.map((orbit) => (
              <NativeAnimated.View
                key={orbit.key}
                style={{
                  position: "absolute",
                  left: CENTER_X - DOT_SIZE / 2,
                  top: CENTER_Y - DOT_SIZE / 2,
                  width: DOT_SIZE,
                  height: DOT_SIZE,
                  borderRadius: DOT_SIZE / 2,
                  backgroundColor: props.penColor,
                  opacity: spin.interpolate({ inputRange: LOOP_INPUT, outputRange: orbit.opacity }),
                  transform: [
                    { translateX: spin.interpolate({ inputRange: LOOP_INPUT, outputRange: orbit.x }) },
                    { translateY: spin.interpolate({ inputRange: LOOP_INPUT, outputRange: orbit.y }) },
                    { scale: spin.interpolate({ inputRange: LOOP_INPUT, outputRange: orbit.scale }) },
                  ],
                }}
              />
            ))}
          </Animated.View>
          <Animated.View pointerEvents="none" style={[{ position: "absolute", left: CENTER_X - 9, top: CENTER_Y - 9, width: 18, height: 18 }, mark]}>
            {shownTool ? (
              <Animated.View key={shownTool} entering={ZoomIn.duration(220)}>
                <WorkMark tool={shownTool} size={18} color={props.penColor} />
              </Animated.View>
            ) : null}
          </Animated.View>
          <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 0, top: 0, width: CLOSED_WIDTH, height: HEIGHT }, moonShown]}>
            <NativeAnimated.View
              style={{
                position: "absolute",
                left: CENTER_X - MOON_SIZE / 2,
                top: CENTER_Y - MOON_SIZE / 2,
                width: MOON_SIZE,
                height: MOON_SIZE,
                borderRadius: MOON_SIZE / 2,
                backgroundColor: props.moonColor,
                opacity: moon.interpolate({ inputRange: LOOP_INPUT, outputRange: MOON_PATH.opacity }),
                transform: [
                  { translateX: moon.interpolate({ inputRange: LOOP_INPUT, outputRange: MOON_PATH.x }) },
                  { translateY: moon.interpolate({ inputRange: LOOP_INPUT, outputRange: MOON_PATH.y }) },
                ],
              }}
            />
          </Animated.View>
          {open ? (
            <Animated.View entering={FadeIn.delay(120).duration(180)} exiting={FadeOut.duration(100)} pointerEvents="none"
              style={{ position: "absolute", left: 14, top: 34, width: OPEN_WIDTH - 28 }}>
              {lines.map((line) => (
                <Animated.View key={line.key} entering={FadeIn.duration(220)}
                  style={{ height: LINE_HEIGHT, flexDirection: "row", alignItems: "center", gap: 9 }}>
                  {line.mark === "think" ? (
                    <Svg width={15} height={15} viewBox="-8 -8 16 16">
                      {[-4.5, 0, 4.5].map((x) => (
                        <Circle key={x} cx={x} cy={0} r={1.5} fill={props.penColor} />
                      ))}
                    </Svg>
                  ) : (
                    <WorkMark tool={line.mark} size={15} color={line.now ? props.penColor : props.dotColor} />
                  )}
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: line.now ? props.penColor : props.dotColor }}>
                    {typingLineText(line)}
                  </Text>
                </Animated.View>
              ))}
            </Animated.View>
          ) : null}
          {open && props.startedAt !== null ? (
            <Animated.Text entering={FadeIn.delay(120).duration(180)} pointerEvents="none"
              style={{ position: "absolute", right: 14, top: 11, fontSize: 12, color: props.dotColor, fontVariant: ["tabular-nums"] }}>
              {elapsedText(now - props.startedAt)}
            </Animated.Text>
          ) : null}
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

/** The kind of work as a small line drawing. */
function WorkMark(props: { readonly tool: RoomTool; readonly size: number; readonly color: string }) {
  return (
    <Svg width={props.size} height={props.size} viewBox="-8 -8 16 16">
      {WORK_MARKS[props.tool].map((d) => (
        <Path key={d} d={d} fill="none" stroke={props.color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </Svg>
  );
}

/** A bubble the person sent that the Mac has not taken yet stands dimmed, and clears when it is taken. */
export function usePendingFade(pending: boolean) {
  const shown = useSharedValue(pending ? 0.6 : 1);
  useEffect(() => {
    shown.set(withTiming(pending ? 0.6 : 1, { duration: 320, easing: Easing.out(Easing.quad) }));
  }, [pending, shown]);
  return useAnimatedStyle(() => ({ opacity: shown.get() }));
}

/** How far the room slides left to show each message's time (Messages' drag). */
export const TIME_REVEAL = 64;

/** A row's slide while the person drags the room left; its time stands just past its right edge. */
export function useRevealStyle(reveal: SharedValue<number>) {
  return useAnimatedStyle(() => ({ transform: [{ translateX: -reveal.get() }] }));
}
