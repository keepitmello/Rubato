// A project row that slides left to remove the project (useRemoveProject). The row keeps its own
// look; the swipe is the one T3 gives threads and Settings gives a saved microphone.
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { useWindowDimensions } from "react-native";

import { ThreadSwipeable } from "../home/thread-swipe-actions";

export function ProjectSwipeRow(props: {
  readonly projectKey: string;
  readonly title: string;
  readonly enabled?: boolean;
  readonly onRemove: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { width } = useWindowDimensions();
  return (
    <ThreadSwipeable
      backgroundColor="transparent"
      enabled={props.enabled}
      fullSwipeAction="primary"
      fullSwipeWidth={width - 40}
      onDelete={props.onRemove}
      primaryAction={{
        accessibilityLabel: `${gt`Remove project`}: ${props.title}`,
        destructive: true,
        icon: "trash",
        label: gt`Remove`,
        onPress: props.onRemove,
      }}
      secondaryAction={null}
      threadKey={`project:${props.projectKey}`}
      threadTitle={props.title}
    >
      {() => props.children}
    </ThreadSwipeable>
  );
}
