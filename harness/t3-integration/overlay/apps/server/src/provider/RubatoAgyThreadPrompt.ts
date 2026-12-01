import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { readAgentBody, readLeadPrompt, readPrompt, saveLeadPrompt } from "./agyPrompt.mjs";

export class AgyPromptFileError extends Schema.TaggedError<AgyPromptFileError>()("AgyPromptFileError", { cause: Schema.Defect() }) {}

// Native and portable forks both commit this app-thread lineage before opening
// the target session. A native agy session id and a Google login are not part of it.
export const agyThreadPrompt = Effect.fn("Rubato.agyThreadPrompt")(function* (
  sql: SqlClient.SqlClient, state: string, thread: string,
) {
  const seen = new Set<string>();
  let id: string | null = thread;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const current = id;
    const choice = yield* Effect.tryPromise({ try: () => readPrompt(state, current), catch: (cause) => new AgyPromptFileError({ cause }) });
    if (choice) return choice;
    const rows: ReadonlyArray<{ parent: string | null }> = yield* sql<{ parent: string | null }>`
      SELECT json_extract(payload_json, '$.lineage.parentThreadId') AS parent
      FROM orchestration_v2_projection_threads WHERE thread_id = ${current}
      AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'fork'`;
    id = rows[0]?.parent ?? null;
  }
  return null;
});

// Pins the rendered rubato-lead prompt to a new AGY thread so later edits to
// ~/.rubato/AGENTS.md or ~/.rubato/lead-system-prompt.md reach new sessions only
// and never invalidate an active thread's cached prefix across restarts.
export const agyLeadPrompt = Effect.fn("Rubato.agyLeadPrompt")(function* (
  sql: SqlClient.SqlClient, state: string, home: string, thread: string,
) {
  const seen = new Set<string>();
  let id: string | null = thread;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const current = id;
    const snapshot = yield* Effect.tryPromise({ try: () => readLeadPrompt(state, current), catch: (cause) => new AgyPromptFileError({ cause }) });
    if (snapshot) return snapshot;
    const rows: ReadonlyArray<{ parent: string | null }> = yield* sql<{ parent: string | null }>`
      SELECT json_extract(payload_json, '$.lineage.parentThreadId') AS parent
      FROM orchestration_v2_projection_threads WHERE thread_id = ${current}
      AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'fork'`;
    id = rows[0]?.parent ?? null;
  }
  // Pre-existing threads that already started without a lead snapshot keep using rubato-lead.
  const started = yield* sql`SELECT 1 FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${thread} LIMIT 1`;
  if (started.length > 0) return null;
  const body = yield* Effect.tryPromise({ try: () => readAgentBody(home, "rubato-lead"), catch: (cause) => new AgyPromptFileError({ cause }) });
  if (!body) return null;
  return yield* Effect.tryPromise({ try: () => saveLeadPrompt(state, thread, body), catch: (cause) => new AgyPromptFileError({ cause }) });
});
