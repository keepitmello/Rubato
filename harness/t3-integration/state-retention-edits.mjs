// Retention for the GUI server's state DB on T3's V2 orchestrator (RubatoStateRetention.ts).
// Upstream compacts the event store only when asked (Settings' Reclaim at exit, `t3 doctor`)
// and otherwise keeps every event and receipt. The server's persistence layer gains a job that
// prunes after activation/initial UI loading and every 6 hours, and switches a file created
// before upstream's incremental auto-vacuum default to it the first time.
//
// Only the server takes the job: the CLI opens the same file through its own layers.
export const stateRetentionOverlays = [
  'apps/server/src/RubatoStateRetention.ts',
  'apps/server/src/RubatoStateRetention.test.ts',
];

export const stateRetentionEdits = {
  'apps/server/src/orchestration-v2/ProjectionStore.ts': [
    // Upstream's ProjectionMaintenance.purgeDeletedThread deletes projection_runs while leaving
    // projection_run_attempts and projection_checkpoints behind. If a thread is later restored or
    // its run ordinals restart, deterministic run_ids collide on UNIQUE(run_id, attempt_ordinal)
    // once attempt_ids are random. Clear any stale row occupying the same unique slot before upsert.
    [`            case "run-attempt.created":
            case "run-attempt.updated": {
              const payloadJson = yield* encodeRunAttemptPayload(event.payload);
              writes.push(sql\`
              INSERT INTO orchestration_v2_projection_run_attempts (`,
      `            case "run-attempt.created":
            case "run-attempt.updated": {
              const payloadJson = yield* encodeRunAttemptPayload(event.payload);
              writes.push(sql\`
              DELETE FROM orchestration_v2_projection_run_attempts
              WHERE run_id = \${event.payload.runId}
                AND attempt_ordinal = \${event.payload.attemptOrdinal}
                AND attempt_id <> \${event.payload.id}
            \`);
              writes.push(sql\`
              INSERT INTO orchestration_v2_projection_run_attempts (`,
      'replace'],
    [`            case "checkpoint.captured": {
              const payloadJson = yield* encodeCheckpointPayload(event.payload);
              const payload = parseEncodedPayload(payloadJson);
              writes.push(sql\`
              INSERT INTO orchestration_v2_projection_checkpoints (`,
      `            case "checkpoint.captured": {
              const payloadJson = yield* encodeCheckpointPayload(event.payload);
              const payload = parseEncodedPayload(payloadJson);
              writes.push(sql\`
              DELETE FROM orchestration_v2_projection_checkpoints
              WHERE scope_id = \${event.payload.scopeId}
                AND ordinal_within_scope = \${event.payload.ordinalWithinScope}
                AND checkpoint_id <> \${event.payload.id}
            \`);
              writes.push(sql\`
              INSERT INTO orchestration_v2_projection_checkpoints (`,
      'replace'],
  ],
  'apps/server/src/server.ts': [
    ['import * as SqlitePersistence from "./persistence/Sqlite.ts";\n',
      'import * as SqlitePersistence from "./persistence/Sqlite.ts";\nimport { rubatoStateRetentionLayer } from "./RubatoStateRetention.ts";\n',
      'replace'],
    ['const layerPersistence = Layer.empty.pipe(Layer.provideMerge(SqlitePersistence.layerConfig));',
      '// Rubato: the state DB stays bounded (state-retention-edits.mjs).\nconst layerPersistence = rubatoStateRetentionLayer.pipe(Layer.provideMerge(SqlitePersistence.layerConfig));',
      'replace'],
  ],
};
