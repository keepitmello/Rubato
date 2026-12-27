// The tab root's horizontal swipe (tabSwipe.ts). It lives only on the root screen, so a pushed
// screen (a room, a thread) keeps the iOS back swipe to itself.
import { use, useCallback, type ReactNode } from "react";
import { Keyboard } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import type { WorkspaceTab } from "../layout/workspace/workspace-tabs-state";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { TAB_SWIPE, tabSwipeFollow, tabSwipeNeighbors, tabSwipeStep } from "./tabSwipe";

const SETTLE = { duration: 180 };

export function WorkspaceTabSwipe(props: {
  readonly tab: WorkspaceTab;
  /** Off where the tab bar is not the phone's (iPad sidebar) and while a list is searching. */
  readonly enabled: boolean;
  readonly onSelect: (tab: WorkspaceTab) => void;
  readonly children: ReactNode;
}) {
  const { tab, enabled, onSelect } = props;
  const activity = use(NativeWorkspaceTabActivityContext);
  const { previous, next } = tabSwipeNeighbors(tab);
  const canPrevious = previous !== null;
  const canNext = next !== null;
  const lean = useSharedValue(0);
  const select = useCallback(
    (step: number) => {
      const target = step > 0 ? next : previous;
      // A native tab switch can finish before the UI thread's swipe reaches JS.
      if (target === null || (activity && !activity.isActive())) return;
      Keyboard.dismiss();
      onSelect(target);
    },
    [activity, next, previous, onSelect],
  );
  const gesture = usePanGesture({
    enabled: enabled && (activity?.active ?? true) && (canPrevious || canNext),
    failOffsetY: [-TAB_SWIPE.failVertical, TAB_SWIPE.failVertical],
    activeOffsetX: canPrevious && canNext
      ? [-TAB_SWIPE.activate, TAB_SWIPE.activate]
      : canNext ? -TAB_SWIPE.activate : TAB_SWIPE.activate,
    failOffsetX: canPrevious && canNext
      ? undefined
      : canNext ? TAB_SWIPE.failAgainst : -TAB_SWIPE.failAgainst,
    onUpdate: (event) => {
      "worklet";
      lean.set(tabSwipeFollow(event.translationX, canPrevious, canNext));
    },
    onDeactivate: (event) => {
      "worklet";
      if (event.canceled) return;
      const step = tabSwipeStep(event.translationX, event.velocityX, canPrevious, canNext);
      if (step !== 0) runOnJS(select)(step);
    },
    onFinalize: () => {
      "worklet";
      lean.set(withTiming(0, SETTLE));
    },
  });
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: lean.get() }] }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[{ flex: 1 }, style]}>{props.children}</Animated.View>
    </GestureDetector>
  );
}
