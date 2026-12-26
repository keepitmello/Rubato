import { useAtomValue } from "@effect/atom-react";
import {
  formatLiveThoughtPreview,
  type ThreadFeedStreamingTextSource,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { type ColorValue, Pressable, View } from "react-native";

import type { deriveThreadWorkLogSizing } from "../lib/layout";
import { environmentThreadDetails } from "../state/threads";
import { LiveStatus } from "./LiveStatus";
import { AppText as Text } from "./ui/AppText";

const NO_STREAMING_TEXT = Atom.make<string | null>(null);

export function RubatoThreadThinkingRow(props: {
  readonly detailRef?: ScopedThreadRef | null | undefined;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly iconSubtleColor: ColorValue;
  readonly label?: string;
  readonly waitingOnSubagents?: boolean | undefined;
  readonly providerStartingLabel?: string | undefined;
  readonly providerStartingDriver?: string | undefined;
  readonly zenPreview?: string | undefined;
  readonly streamingSource?: ThreadFeedStreamingTextSource | undefined;
}) {
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const liveText = useAtomValue(
    props.detailRef != null && props.streamingSource !== undefined
      ? props.streamingSource.type === "reasoning"
        ? environmentThreadDetails.reasoningTextAtom(props.detailRef, props.streamingSource.itemId)
        : environmentThreadDetails.assistantMessageTextAtom(
            props.detailRef,
            props.streamingSource.itemId,
          )
      : NO_STREAMING_TEXT,
  );
  const liveLabel = liveText !== null ? formatLiveThoughtPreview(liveText) || undefined : undefined;
  const label = props.providerStartingLabel ?? liveLabel ?? props.label ?? gt`Thinking`;
  return (
    <View>
      <Pressable
        accessible
        accessibilityLabel={label}
        accessibilityRole={props.zenPreview ? "button" : "text"}
        accessibilityState={props.zenPreview ? { expanded: open } : undefined}
        disabled={!props.zenPreview}
        onPress={() => setOpen((value) => !value)}
        className="-mx-1 min-h-8 flex-row items-center px-1.5 py-0"
        style={{ minHeight: props.rowSizing.estimatedRowHeight }}
      >
        <LiveStatus label={label} />
      </Pressable>
      {open && props.zenPreview ? (
        <Text className="text-sm text-foreground-muted">{props.zenPreview}</Text>
      ) : null}
    </View>
  );
}
