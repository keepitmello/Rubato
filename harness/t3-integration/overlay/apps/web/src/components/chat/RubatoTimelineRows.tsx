import { use } from "react";
import { rubatoSessionMessageOf } from "./RubatoSessionMessage";
import {
  RUBATO_STEP_DROPPED_CLASS,
  RubatoStepRewindButton,
  useRubatoStepRewindDropped,
} from "./RubatoStepRewind";
import { TimelineRowActivityCtx, TimelineRowCtx, type TimelineRow } from "./timelineRowContext";
import { RubatoSessionTimelineRow, UserMessageRow } from "./TimelineUserMessageRow";

// A wake starts a turn but draws no bubble. The frame marker lets rubatoPolish.css
// reclaim its space; a previewed rewind instead fades the entire dropped row.
export function useRubatoRowState(row: TimelineRow) {
  const message = row.kind === "message" ? row.message : undefined;
  const dropped = useRubatoStepRewindDropped(
    use(TimelineRowCtx).routeThreadKey,
    message ? { messageId: message.id } : undefined,
  );
  return {
    droppedClass: dropped ? RUBATO_STEP_DROPPED_CLASS : null,
    wake: message && rubatoSessionMessageOf(message)?.kind === "wake" ? "" : undefined,
  };
}

export function RubatoUserRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  return rubatoSessionMessageOf(row.message) ? (
    <RubatoSessionTimelineRow row={row} />
  ) : (
    <UserMessageRow row={row} />
  );
}

export function RubatoTurnRewind({ row }: { row: Extract<TimelineRow, { kind: "turn-fold" }> }) {
  const ctx = use(TimelineRowCtx);
  const activity = use(TimelineRowActivityCtx);
  return (
    <RubatoStepRewindButton
      threadKey={ctx.routeThreadKey}
      threadRef={ctx.threadRef}
      target={{ kind: "last-step", runId: row.runId }}
      label="this work"
      busy={activity.isWorking || activity.isRevertingCheckpoint}
    />
  );
}
