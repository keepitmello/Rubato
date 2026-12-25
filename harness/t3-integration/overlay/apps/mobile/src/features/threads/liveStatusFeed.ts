import { LIVE_ACTIVITY_ROW_ID, type ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";

/** The elapsed-time fold doubles the live row. Keep it when it hosts controls. */
export function liveStatusFeed(rows: ReadonlyArray<ThreadFeedEntry>, thinking: string, setup: boolean) {
  const liveIndex = rows.findLastIndex((row) => row.id === LIVE_ACTIVITY_ROW_ID);
  if (liveIndex < 0) return rows;
  const result = rows.slice();
  const row = rows[liveIndex]!;
  if (row.type === "work-toggle") {
    // The group already contains the complete thought, accessible via onToggle.
    const { thought: _preview, ...header } = row;
    result[liveIndex] = row.liveThinking ? { ...header, summary: thinking } : header;
  } else if (row.type === "activity-group") {
    const single = row.activities[0];
    if (single?.liveThinking && single.groupStandIn && row.activities.length === 1) {
      result[liveIndex] = {
        ...row,
        activities: [{ ...single, groupStandIn: { ...single.groupStandIn, label: thinking } }],
      };
    }
  } else if (row.type === "thinking" && !row.providerStartingLabel && (!row.label || row.zenPreview)) {
    result[liveIndex] = { ...row, label: thinking };
  }
  if (!setup) {
    const fold = rows.findLastIndex((entry) => entry.type === "run-fold" && entry.workingSince !== undefined && !entry.agents);
    if (fold >= 0) result.splice(fold, 1);
  }
  return result;
}
