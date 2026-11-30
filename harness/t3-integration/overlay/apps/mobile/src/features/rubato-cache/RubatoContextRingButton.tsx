// Header context ring button for mobile threads and companion rooms.
// Draws the actual context-window usage arc (matching the Mac composer ring)
// and turns red when the thread's prompt cache is cold.
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Platform, Pressable } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { Toolbar } from "../../components/ui/Toolbar";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useEnvironmentThread } from "../../state/threads";
import { rubatoCacheIsCold, type RubatoCacheSnapshot } from "./coldCacheGuard";

const RADIUS = 9.25;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const COLD_RING_COLOR = "#ef4444";
const COLD_TRACK_COLOR = "rgba(239, 68, 68, 0.35)";

export function RubatoContextRingButton(props: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly cache?: RubatoCacheSnapshot | null;
  readonly accessibilityLabel: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const projection = Option.getOrNull(
    useEnvironmentThread(props.environmentId as EnvironmentId, props.threadId as ThreadId).data,
  );
  const provider = projection?.providerThreads.find(
    ({ id }) => id === projection.thread.activeProviderThreadId,
  );
  const usage = deriveLatestContextWindowSnapshot(
    projection?.visibleTurnItems ?? [],
    latestProviderTurnTokenUsage(projection?.providerTurns ?? [], projection, provider),
    provider,
  );
  const rawPercent =
    usage?.usedPercentage ??
    (usage?.maxTokens && usage.usedTokens !== null
      ? (usage.usedTokens / usage.maxTokens) * 100
      : 0);
  const clampedPercent = Math.max(0, Math.min(100, Number.isFinite(rawPercent) ? rawPercent : 0));
  // Keep a small visible arc once tokens are non-zero so low-usage sessions do not look empty.
  const displayPercent =
    clampedPercent > 0 ? Math.max(3, clampedPercent) : 0;
  const dashOffset = CIRCUMFERENCE * (1 - displayPercent / 100);

  const cold = rubatoCacheIsCold(props.cache, Date.now());
  const theme = useUniwindTheme();
  const ringColor = cold ? COLD_RING_COLOR : theme["--color-foreground"];
  const trackColor = cold ? COLD_TRACK_COLOR : theme["--color-border"];

  const button = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        clampedPercent > 0
          ? `${props.accessibilityLabel}, ${Math.round(clampedPercent)}%`
          : props.accessibilityLabel
      }
      disabled={props.disabled}
      onPress={props.onPress}
      className="size-9 items-center justify-center active:opacity-60"
    >
      <Svg width={20} height={20} viewBox="0 0 24 24">
        <Circle
          cx={12}
          cy={12}
          r={RADIUS}
          fill="none"
          stroke={trackColor}
          strokeWidth={2.75}
        />
        {displayPercent > 0 ? (
          <Circle
            cx={12}
            cy={12}
            r={RADIUS}
            fill="none"
            stroke={ringColor}
            strokeWidth={2.75}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 12 12)"
          />
        ) : null}
      </Svg>
    </Pressable>
  );

  if (Platform.OS === "ios") {
    return <Toolbar.Custom>{button}</Toolbar.Custom>;
  }
  return button;
}
