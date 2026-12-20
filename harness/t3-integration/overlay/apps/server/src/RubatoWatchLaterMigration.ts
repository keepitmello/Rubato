import { CommandId, LEGACY_WATCH_LATER_GROUP, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { OrchestratorV2Shape } from "./orchestration-v2/Orchestrator.ts";

// Each dispatch moves one membership atomically in the event log. A crash can
// leave remaining members to retry, never an ungrouped but unsaved thread.
// After the first successful pass a new group with this name is just a group.
export const migrateWatchLater = Effect.fn("Rubato.migrateWatchLater")(function* (
  orchestrator: Pick<OrchestratorV2Shape, "dispatch">,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS rubato_watch_later_migration (version INTEGER PRIMARY KEY)`;
  if ((yield* sql`SELECT 1 FROM rubato_watch_later_migration WHERE version = 1`).length) return;
  const members = yield* sql<{ thread_id: string; group_id: string }>`
    SELECT thread_id, json_extract(payload_json, '$.group.id') AS group_id
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND json_extract(payload_json, '$.group.name') = ${LEGACY_WATCH_LATER_GROUP}`;
  for (const { thread_id, group_id } of members) {
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`rubato-watch-later:v1:${thread_id}`),
      threadId: ThreadId.make(thread_id),
      watchLater: true,
      migrateWatchLaterGroupId: group_id,
    });
  }
  yield* sql`INSERT OR IGNORE INTO rubato_watch_later_migration (version) VALUES (1)`;
});
