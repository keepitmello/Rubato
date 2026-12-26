// Message entrances, live work and gestures in the companion conversation.
import { useIsFocused } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import Svg, { Circle, Path } from "react-native-svg";

import { LiveStatus } from "../../components/LiveStatus";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { copy } from "./copy";
import { typingLines, type RoomLiveWork, type RoomStepAct, type RoomTool, type TypingLine } from "./roomModel";

/** iOS's default spring (response 0.4 s, damping 0.85): lands without a bounce you notice. */
export const ROOM_SPRING = { stiffness: 247, damping: 26.7, mass: 1 } as const;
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

/** Dissolve the incoming reply into the space occupied by the live line. */
export const receivedEntering = FadeIn.duration(220);

export const hapticSend = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
export const hapticReceive = () => void Haptics.selectionAsync().catch(() => undefined);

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
  return LINE_TEXT[line.act][line.now ? 0 : 1].replace("{label}", () => line.label).replace(/\s+/g, " ").trim();
}

/** The collapsed status line: running tool first, else the latest finished tool of this turn, else pure thinking. */
export function companionLiveStatus(work: RoomLiveWork): {
  readonly label: string;
  readonly mark: RoomTool | null;
  readonly running: boolean;
} {
  if (work.tool !== null) {
    const step = work.steps.findLast((candidate) => candidate.running);
    if (!step) return { label: copy.stepWork, mark: work.tool, running: true };
    const label = step.label.trim()
      ? typingLineText({ key: "", mark: step.kind, act: step.act, label: step.label, now: true })
      : copy.stepWork;
    return { label, mark: step.kind, running: true };
  }
  const last = work.steps.at(-1);
  if (!last) return { label: copy.stepThink, mark: null, running: false };
  const label = last.label.trim()
    ? typingLineText({ key: "", mark: last.kind, act: last.act, label: last.label, now: false })
    : copy.stepThink;
  return { label, mark: last.label.trim() ? last.kind : null, running: false };
}

/** How long the person's turn has run: "12초", "3분". */
function elapsedText(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? copy.elapsedSeconds.replace("{n}", String(seconds)) : copy.elapsedMinutes.replace("{n}", String(Math.round(seconds / 60)));
}

// Keep clock ticks out of the animated status and its tool list.
function ElapsedLabel({ startedAt, color }: { startedAt: number; color: string }) {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the visible label in step with the wall clock
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <Text style={{ fontSize: 13, color, fontVariant: ["tabular-nums"] }}>{elapsedText(now - startedAt)}</Text>;
}

export function CompanionLiveStatus(props: {
  readonly work: RoomLiveWork;
  readonly startedAt: number | null;
  readonly children: ReactNode;
}) {
  const theme = useUniwindTheme();
  const reduced = useReduceMotionEnabled();
  const [open, setOpen] = useState(false);
  const lines = typingLines(props.work);
  const status = companionLiveStatus(props.work);
  const label = status.label;
  const focused = useIsFocused();
  const active = useAppActive();

  return (
    <Animated.View entering={reduced ? undefined : FadeIn.duration(190)} exiting={reduced ? undefined : FadeOut.duration(160)}
      style={{ marginLeft: 2, marginTop: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label}
        accessibilityHint={open ? copy.hideWork : copy.showWork} accessibilityState={{ expanded: open }}
        style={{ flexDirection: "row", alignItems: "center", minHeight: 44, gap: 8 }}
        onPress={() => {
          hapticReceive();
          setOpen((value) => !value);
        }}>
        <LiveStatus
          icon={
            status.mark ? (
              <WorkMark
                tool={status.mark}
                size={15}
                color={status.running ? theme["--color-primary"] : theme["--color-foreground-muted"]}
              />
            ) : undefined
          }
          label={label}
        />
        {open && focused && active && props.startedAt !== null ? (
          <ElapsedLabel startedAt={props.startedAt} color={theme["--color-foreground-muted"]} />
        ) : null}
      </Pressable>
      {open ? (
        <Animated.View entering={reduced ? undefined : FadeIn.duration(180)}
          style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: theme["--color-grouped-card"] }}>
          {lines.map((line) => {
            const color = line.now ? theme["--color-primary"] : theme["--color-foreground-muted"];
            return (
              <View key={line.key} style={{ minHeight: 28, flexDirection: "row", alignItems: "center", gap: 9 }}>
                {line.mark === "think" ? (
                  <Svg width={15} height={15} viewBox="-8 -8 16 16">
                    {[-4.5, 0, 4.5].map((x) => <Circle key={x} cx={x} cy={0} r={1.5} fill={color} />)}
                  </Svg>
                ) : <WorkMark tool={line.mark} size={15} color={color} />}
                <Text style={{ flex: 1, fontSize: 15, color: line.now ? theme["--color-foreground"] : color }}>
                  {typingLineText(line)}
                </Text>
              </View>
            );
          })}
          {props.children}
        </Animated.View>
      ) : null}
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
  const previous = useRef(pending);
  useEffect(() => {
    // History and recycled rows already start at their target opacity.
    if (pending === previous.current) return;
    previous.current = pending;
    shown.set(withTiming(pending ? 0.6 : 1, { duration: 320, easing: Easing.out(Easing.quad) }));
  }, [pending, shown]);
  return useAnimatedStyle(() => ({ opacity: shown.get() }));
}

/** A row's slide while the person drags the room left; its time stands just past its right edge. */
export function useRevealStyle(reveal: SharedValue<number>) {
  return useAnimatedStyle(() => ({ transform: [{ translateX: -reveal.get() }] }));
}
