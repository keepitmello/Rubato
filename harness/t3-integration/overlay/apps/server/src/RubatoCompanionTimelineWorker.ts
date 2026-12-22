// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { PiBridge } from "./provider/Drivers/RubatoPiDriver.ts";
import { decideEvent, eventLimit, eventPrompt, nextBurst, offlineGroups, parseDecision, type TimelineBubble } from "./RubatoCompanionEvents.ts";
import { readBubbles, readEvents } from "./RubatoCompanionTimeline.ts";

type Sql = SqlClient.SqlClient;
type TimelineBridge = Pick<PiBridge, "generateText" | "roomCallWindows">;
type Job = {
  threadId: string; dayKey: string; companionId: string; revision: number;
  processed: number; fingerprint: string | null; rebuild: number;
};

/** An overnight pass does not displace the live day's fixed window or redo completed days. */
export function queueBackfill(sql: Sql, threadId: string, options: {
  dayKey?: string | undefined; force?: boolean | undefined; overnight?: boolean | undefined;
}) {
  const force = options.force ? 1 : 0;
  return sql`
    INSERT INTO rubato_companion_progress(thread_id,day_key,due,rebuild)
    SELECT thread_id,day_key,unixepoch(),${force} FROM rubato_companion_ticks
    WHERE thread_id=${threadId}
      ${options.dayKey ? sql`AND day_key=${options.dayKey}` : sql``}
      ${options.overnight ? sql`AND day_key<date('now','localtime')` : sql``}
    GROUP BY day_key
    ON CONFLICT(thread_id,day_key) DO UPDATE SET due=unixepoch(),next_due=NULL,revision=revision+1,rebuild=MAX(rebuild,${force})
    WHERE ${force}=1 OR due>unixepoch() OR (retry=1 AND due IS NULL)
    RETURNING day_key`;
}

const fingerprint = (bubbles: readonly TimelineBubble[], count: number) =>
  createHash("sha256").update(JSON.stringify(bubbles.slice(0, count))).digest("hex");

/** One bounded window. No SQL transaction or room session stays open across a model call. */
export const runTimelineJob = Effect.fn("CompanionTimeline.classify")(function* (
  sql: Sql, bridge: TimelineBridge | null,
) {
  const [job] = yield* sql<Job>`
    SELECT p.thread_id AS threadId,p.day_key AS dayKey,r.companion_id AS companionId,
      p.processed,p.fingerprint,p.revision,p.rebuild
    FROM rubato_companion_progress p JOIN rubato_companion_rooms r ON p.thread_id=r.thread_id
    WHERE p.due <= unixepoch() ORDER BY p.day_key DESC,p.due LIMIT 1`;
  if (!job) return false;
  const { threadId, dayKey, companionId } = job;
  const room = () => ({ threadId, windows: bridge?.roomCallWindows?.(companionId) ?? [] });
  const bubbles = yield* readBubbles(sql, room(), dayKey);
  const rebuild = job.rebuild === 1 || job.processed > bubbles.length ||
    (job.processed > 0 && fingerprint(bubbles, job.processed) !== job.fingerprint);
  const events = rebuild ? [] : (yield* readEvents(sql, threadId, dayKey)).filter((event) => event.source !== "fallback");
  const cursor = rebuild ? 0 : job.processed;
  // A small day is all ordinary ticks. Retain its first burst until there's enough context.
  const eligible = eventLimit(bubbles.length) > 0;
  const burst = eligible ? nextBurst(bubbles, cursor) : [];
  const generate = bridge?.generateText?.bind(bridge);
  const reply = burst.length && generate
    ? yield* Effect.tryPromise(() => generate(eventPrompt(events, burst))).pipe(Effect.orElseSucceed(() => null))
    : null;
  const decision = reply ? parseDecision(reply, burst.length) : null;
  const failed = burst.length > 0 && !decision;
  // Only advance over successfully classified bubbles. Offline excerpts are provisional;
  // the next live window or Dream sees the entire failed window again.
  const processed = failed ? cursor : cursor + burst.length;
  let offset = cursor;
  for (const part of failed ? offlineGroups(bubbles, cursor) : [burst]) {
    const event = decideEvent({ threadId, dayKey, total: bubbles.length, events,
      previous: bubbles[offset - 1], burst: part, decision });
    if (event) {
      if (events.at(-1)?.eventId === event.eventId) events.pop();
      events.push(event);
    }
    offset += part.length;
  }
  const digest = fingerprint(bubbles, processed);
  const length = failed ? bubbles.length : processed;
  const expected = failed ? fingerprint(bubbles, length) : digest;
  const more = !failed && eligible && processed < bubbles.length;
  yield* sql.withTransaction(Effect.gen(function* () {
    // Edits and rewinds change revision. A late insert may instead sort into this prefix.
    const current = yield* readBubbles(sql, room(), dayKey);
    if (fingerprint(current, length) !== expected) {
      yield* sql`UPDATE rubato_companion_progress SET rebuild=1
        WHERE thread_id=${threadId} AND day_key=${dayKey} AND revision=${job.revision}`;
      return;
    }
    const appended = current.length > bubbles.length;
    const changed = yield* sql`UPDATE rubato_companion_progress
      SET processed=${processed},fingerprint=${digest},rebuild=0,revision=revision+1,
        due=${more ? sql`unixepoch()` : appended ? sql`COALESCE(next_due,unixepoch())` : null},
        next_due=NULL,retry=${failed ? 1 : 0}
      WHERE thread_id=${threadId} AND day_key=${dayKey} AND revision=${job.revision} RETURNING revision`;
    if (!changed.length) return;
    yield* sql`DELETE FROM rubato_companion_events WHERE thread_id=${threadId} AND day_key=${dayKey}
      AND (${rebuild ? 1 : 0}=1 OR source='fallback')`;
    for (const event of events) {
      yield* sql`INSERT INTO rubato_companion_events
        (thread_id,day_key,event_id,kind,title,summary,start_entry_id,end_entry_id,started_at,updated_at,source)
        VALUES (${threadId},${dayKey},${event.eventId},${event.kind},${event.title},${event.summary},
          ${event.startEntryId},${event.endEntryId},${event.startedAt},${event.updatedAt},${event.source})
        ON CONFLICT(thread_id,day_key,event_id) DO UPDATE SET title=excluded.title,summary=excluded.summary,
          end_entry_id=excluded.end_entry_id,updated_at=excluded.updated_at,source=excluded.source`;
    }
  }));
  return true;
});
