import { EnvironmentId, MessageId } from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { type ComponentProps, useRef } from "react";
import { MessagesTimeline } from "./MessagesTimeline";
import { ScrollToEndButton } from "./TimelineOverlays";
import { useTimelineFollow } from "./useTimelineFollow";

const environmentId = EnvironmentId.make("local");

export type Entry = ComponentProps<typeof MessagesTimeline>["timelineEntries"][number];
export function entries(count: number): Entry[] {
  return Array.from({ length: count }, (_, i) => {
    const createdAt = new Date(2026, 1, 1, 0, i).toISOString();
    return {
      id: `row-${i}`,
      kind: "message",
      createdAt,
      message: {
        id: MessageId.make(`question-${i}`),
        role: "user",
        text: `Question ${i}`,
        runId: null,
        createdAt,
        updatedAt: createdAt,
        streaming: false,
      },
    };
  });
}
export function Thread({ rows, streaming = false }: { rows: Entry[]; streaming?: boolean }) {
  const listRef = useRef<LegendListRef | null>(null);
  const routeThreadKey = "local:timeline-smoke";
  const follow = useTimelineFollow({
    legendListRef: listRef,
    composerTimelineInset: 0,
    routeThreadKey,
    activeThreadKey: routeThreadKey,
    isServerThread: false,
    detailLoaded: false,
    conversationRows: [],
    workRows: [],
    threadStatus: "live",
    activeActivityRun: null,
    activeRunningTurnId: null,
    timelineEntries: rows,
    timelineAnchorMessageId: null,
    setTimelineAnchor: () => {},
  });
  return (
    <div className="relative flex h-80 min-w-0 flex-1 flex-col">
      <MessagesTimeline
        listRef={listRef}
        routeThreadKey={routeThreadKey}
        displayThreadKey={routeThreadKey}
        timelineEntries={rows}
        isWorking={streaming}
        latestRun={null}
        turnDiffSummaries={[]}
        runs={[]}
        onOpenThread={() => {}}
        onForkFromRun={async () => {}}
        supportsConversationRollback={false}
        onRevertToTurnCount={() => {}}
        isRevertingCheckpoint={false}
        onImageExpand={() => {}}
        activeThreadEnvironmentId={environmentId}
        markdownCwd={undefined}
        resolvedTheme="light"
        timestampFormat="locale"
        workspaceRoot={undefined}
        anchorMessageId={null}
        onAnchorReady={() => {}}
        onAnchorSizeChanged={() => {}}
        contentInsetEndAdjustment={0}
        emptyPlaceholderInset={0}
        liveFollowEnabled={follow.timelineLiveFollowEnabled}
        onIsAtEndChange={follow.onIsAtEndChangeStable}
        onViewportAttach={follow.attachTimelineViewport}
      />
      {follow.showScrollToBottom ? (
        <ScrollToEndButton
          summary={null}
          bottom={4}
          onScrollToEnd={() => follow.scrollToEnd(true)}
        />
      ) : null}
    </div>
  );
}
