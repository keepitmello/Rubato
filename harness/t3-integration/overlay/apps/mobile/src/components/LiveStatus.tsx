import { MaskedView } from "@expo/ui/community/masked-view";
import { useIsFocused } from "@react-navigation/native";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Animated, Easing, StyleSheet, Text, useAnimatedValue, View } from "react-native";
import Motion, { FadeIn, FadeOut } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useAppActive, useReduceMotionEnabled } from "../lib/appState";
import { useUniwindTheme } from "../lib/useUniwindTheme";

// Native loops avoid per-frame shadow tree commits on the scrolling message list.
function usePhase(duration: number, active: boolean) {
  const phase = useAnimatedValue(0, { useNativeDriver: true });
  useEffect(() => {
    phase.setValue(0);
    if (!active) return;
    const loop = Animated.loop(Animated.timing(phase, {
      toValue: 1, duration, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [active, duration, phase]);
  return phase;
}

const steps = Array.from({ length: 25 }, (_, index) => index / 24);
const dots = [0, 1, 2].map((index) => {
  const pulse = steps.map((t) => Math.max(0, Math.sin((t - index * 0.14) * 2 * Math.PI)) ** 2);
  return { index, opacity: pulse.map((p) => 0.48 + p * 0.52), lift: pulse.map((p) => -2.6 * p) };
});

/** The clock and dots survive label changes. Only the ink dissolves in place. */
export function LiveStatus({
  label,
  icon,
  failed = false,
  gap = 9,
}: {
  label: string;
  icon?: ReactNode | undefined;
  failed?: boolean;
  gap?: number;
}) {
  const theme = useUniwindTheme();
  const focused = useIsFocused();
  const active = useAppActive();
  const reduced = useReduceMotionEnabled();
  const moving = focused && active && !reduced;
  const wave = usePhase(1_080, moving && !failed && !icon);
  const sweep = usePhase(1_720, moving && !failed);
  const [width, setWidth] = useState(0);
  const gradient = `status-${useId().replaceAll(":", "")}`;
  const band = Math.min(138, width * 0.95);
  const ink = failed ? theme["--color-danger-foreground"] : theme["--color-foreground-muted"];
  const text = (
    <Text numberOfLines={1} style={{ color: ink, fontSize: 15, lineHeight: 21 }}>
      {label.replace(/\s+/g, " ").trim()}
    </Text>
  );
  return (
    <View className="min-w-0 flex-1 flex-row items-center" style={{ gap }}>
      {icon ?? (
        <View style={{ flexDirection: "row", gap: 3 }}>
          {dots.map((dot) => (
            <Animated.View key={dot.index} style={{
              width: 5, height: 5, borderRadius: 2.5, backgroundColor: failed ? theme["--color-danger-foreground"] : theme["--color-primary"],
              opacity: moving && !failed ? wave.interpolate({ inputRange: steps, outputRange: dot.opacity }) : 1,
              transform: [{ translateY: wave.interpolate({ inputRange: steps, outputRange: dot.lift }) }],
            }} />
          ))}
        </View>
      )}
      <View style={{ flexShrink: 1, overflow: "hidden" }}>
        <Motion.View key={label} entering={moving ? FadeIn.duration(210) : undefined}
          exiting={moving ? FadeOut.duration(155) : undefined}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          {text}
          {moving && !failed && width > 0 ? (
            <MaskedView style={StyleSheet.absoluteFill} maskElement={text}>
              <Animated.View style={{ width: band, height: "100%", transform: [{ translateX: sweep.interpolate({
                inputRange: [0, 1], outputRange: [-band, width],
              }) }] }}>
                <Svg width="100%" height="100%">
                  <Defs>
                    <LinearGradient id={gradient} x1="0%" x2="100%" y1="0%" y2="0%">
                      {[0, 0.2, 0.5, 0.8, 1].map((offset) => (
                        <Stop key={offset} offset={offset} stopColor={theme["--color-foreground"]}
                          stopOpacity={Math.sin(offset * Math.PI) ** 2} />
                      ))}
                    </LinearGradient>
                  </Defs>
                  <Rect width="100%" height="100%" fill={`url(#${gradient})`} />
                </Svg>
              </Animated.View>
            </MaskedView>
          ) : null}
        </Motion.View>
      </View>
    </View>
  );
}
