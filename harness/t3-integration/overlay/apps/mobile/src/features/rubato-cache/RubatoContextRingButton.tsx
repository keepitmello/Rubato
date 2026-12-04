// Header context ring button for mobile threads and companion rooms.
// Draws the actual context-window usage arc (matching the Mac composer ring)
// and turns red when the thread's prompt cache is cold.
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useMemo } from "react";
import { Pressable, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useEnvironmentThread } from "../../state/threads";
import { rubatoCacheIsCold, type RubatoCacheSnapshot } from "./coldCacheGuard";
import {
  getContextRingImageSource,
  normalizeRingDisplayPercent,
  type ContextRingImageSource,
} from "./contextRingImage";

const RADIUS = 9.25;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export interface ContextRingNativeIcon {
  readonly type: "image";
  readonly source: ContextRingImageSource;
  readonly tinted: false;
}

function useContextRingAppearance(input: {
  readonly environmentId: string | null | undefined;
  readonly threadId: string | null | undefined;
  readonly cold?: boolean;
  readonly cache?: RubatoCacheSnapshot | null;
  readonly accessibilityLabel: string;
}) {
  const projection = Option.getOrNull(
    useEnvironmentThread(
      (input.environmentId || null) as EnvironmentId | null,
      (input.threadId || null) as ThreadId | null,
    ).data,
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
  const displayPercent = normalizeRingDisplayPercent(clampedPercent);

  const cold = input.cold ?? rubatoCacheIsCold(input.cache, Date.now());
  const theme = useUniwindTheme();
  // A cold cache is the theme's danger colour, as the desktop's ring is (var(--color-error)).
  const ringColor = cold ? theme["--color-danger-foreground"] : theme["--color-foreground"];
  const trackColor = cold ? themeColorWithAlpha(theme["--color-danger-foreground"], 0.35) : theme["--color-border"];
  const accessibilityLabel =
    clampedPercent > 0
      ? `${input.accessibilityLabel}, ${Math.round(clampedPercent)}%`
      : input.accessibilityLabel;

  return { displayPercent, ringColor, trackColor, accessibilityLabel };
}

/**
 * Returns a native Toolbar.Button image icon + label for iOS so the header context ring
 * uses a real UIBarButtonItem(primaryAction:) instead of a Toolbar.Custom Pressable.
 */
export function useRubatoContextRingIcon(input: {
  readonly environmentId: string | null | undefined;
  readonly threadId: string | null | undefined;
  readonly cold?: boolean;
  readonly cache?: RubatoCacheSnapshot | null;
  readonly accessibilityLabel: string;
}): { readonly icon: ContextRingNativeIcon; readonly accessibilityLabel: string } {
  const { displayPercent, ringColor, trackColor, accessibilityLabel } =
    useContextRingAppearance(input);
  const icon = useMemo<ContextRingNativeIcon>(
    () => ({
      type: "image",
      source: getContextRingImageSource(displayPercent, ringColor, trackColor),
      tinted: false,
    }),
    [displayPercent, ringColor, trackColor],
  );
  return { icon, accessibilityLabel };
}

export function RubatoContextRingButton(props: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly cold?: boolean;
  readonly cache?: RubatoCacheSnapshot | null;
  readonly accessibilityLabel: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const { displayPercent, ringColor, trackColor, accessibilityLabel } =
    useContextRingAppearance(props);
  const dashOffset = CIRCUMFERENCE * (1 - displayPercent / 100);

  const button = (
    <View className="size-9 items-center justify-center">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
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
    </View>
  );

  return button;
}
