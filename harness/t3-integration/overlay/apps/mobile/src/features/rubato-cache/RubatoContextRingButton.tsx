// Header context ring button for mobile threads and companion rooms.
// Draws the actual context-window usage arc (matching the Mac composer ring)
// and turns red when the thread's prompt cache is cold.
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { AgentContextUsage } from "@t3tools/shared/rubatoAgentTranscript";
import { useMemo } from "react";
import { Pressable } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useQuietThreadStructure, useQuietVisibleTurnItems } from "../../state/use-thread-detail";
import { rubatoCacheIsCold, type RubatoCacheSnapshot } from "./coldCacheGuard";
import {
  formatActiveCount,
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

interface ContextRingInput {
  readonly environmentId: string | null | undefined;
  readonly threadId: string | null | undefined;
  /** null is an agent with no reading yet. Only undefined means to read the thread. */
  readonly usage?: AgentContextUsage | null;
  readonly cold?: boolean;
  readonly cache?: RubatoCacheSnapshot | null;
  readonly activeCount?: number;
  readonly accessibilityLabel: string;
}

function useContextRingAppearance(input: ContextRingInput) {
  const readThread = input.usage === undefined;
  const ref = useMemo(
    () =>
      readThread && input.environmentId && input.threadId
        ? {
            environmentId: input.environmentId as EnvironmentId,
            threadId: input.threadId as ThreadId,
          }
        : null,
    [readThread, input.environmentId, input.threadId],
  );
  const projection = useQuietThreadStructure(ref)?.projection;
  const visibleTurnItems = useQuietVisibleTurnItems(ref);
  const provider = projection?.providerThreads.find(
    ({ id }) => id === projection.thread.activeProviderThreadId,
  );
  const usage = readThread ? deriveLatestContextWindowSnapshot(
    visibleTurnItems,
    latestProviderTurnTokenUsage(projection?.providerTurns ?? [], projection, provider),
    provider,
  ) : null;
  const rawPercent = readThread
    ? usage?.usedPercentage ?? (usage?.maxTokens && usage.usedTokens !== null
        ? (usage.usedTokens / usage.maxTokens) * 100 : 0)
    : input.usage?.percent ?? 0;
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

  const countColor = cold ? ringColor : theme["--color-primary"];
  return { displayPercent, ringColor, trackColor, countColor, accessibilityLabel };
}

/**
 * Returns a native Toolbar.Button image icon + label for iOS so the header context ring
 * uses a real UIBarButtonItem(primaryAction:) instead of a Toolbar.Custom Pressable.
 */
export function useRubatoContextRingIcon(input: ContextRingInput): {
  readonly icon: ContextRingNativeIcon;
  readonly accessibilityLabel: string;
} {
  const { displayPercent, ringColor, trackColor, countColor, accessibilityLabel } =
    useContextRingAppearance(input);
  const icon = useMemo<ContextRingNativeIcon>(
    () => ({
      type: "image",
      source: getContextRingImageSource(displayPercent, ringColor, trackColor, input.activeCount, countColor),
      tinted: false,
    }),
    [displayPercent, ringColor, trackColor, input.activeCount, countColor],
  );
  return { icon, accessibilityLabel };
}

export function RubatoContextRingButton(props: ContextRingInput & {
  readonly size?: number;
  readonly environmentId: string;
  readonly threadId: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const { displayPercent, ringColor, trackColor, accessibilityLabel } =
    useContextRingAppearance(props);
  const dashOffset = CIRCUMFERENCE * (1 - displayPercent / 100);
  const count = formatActiveCount(props.activeCount);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={props.disabled}
      onPress={props.onPress}
      style={props.size ? { width: props.size, height: props.size } : undefined}
      className="h-9 min-w-9 flex-row items-center justify-center gap-1 px-1.5 active:opacity-60"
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
      {count ? <Text className="text-xs font-semibold text-primary tabular-nums">{count}</Text> : null}
    </Pressable>
  );
}
