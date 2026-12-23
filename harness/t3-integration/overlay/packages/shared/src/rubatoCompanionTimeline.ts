/** POST /rubato/companion/timeline. Days and matches span the room; only the selected day carries ticks. */
export interface CompanionTimelineRequest {
  readonly threadId: string;
  readonly dayKey?: string;
  readonly query?: string;
}

export interface CompanionTimelineDay {
  readonly dayKey: string;
  readonly turnCount: number;
  readonly eventCount: number;
  readonly firstAt: string;
  /** Day jumps can target an unloaded day without fetching that day's tick list first. */
  readonly firstEntryId?: string;
  readonly lastAt: string;
  readonly matchCount: number;
  /** In particular, distinguish a completed quiet day from a day awaiting backfill. */
  readonly indexStatus?: "missing" | "pending" | "indexed" | "fallback";
}

export interface CompanionTimelineEvent {
  readonly id: string;
  readonly kind: "user" | "companion";
  readonly title: string;
  readonly summary: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  /** Only the first tick reserves a landmark in the sampled rail. */
  readonly startEntryId?: string;
  readonly endEntryId?: string;
  readonly source?: "model" | "fallback" | "manual";
}

export interface CompanionTimelineMatch {
  readonly dayKey: string;
  /** Pass directly to getThreadHistoryPage as throughEntryId. */
  readonly entryId: string;
  readonly messageId: string;
  readonly createdAt: string;
  readonly preview: string;
}

export interface CompanionTimelineTick extends Omit<CompanionTimelineMatch, "dayKey"> {
  readonly role: "user" | "assistant";
  readonly event?: CompanionTimelineEvent;
}

export interface CompanionTimeline {
  readonly days: readonly CompanionTimelineDay[];
  readonly dayKey: string | null;
  readonly ticks: readonly CompanionTimelineTick[];
  readonly matches: readonly CompanionTimelineMatch[];
}
