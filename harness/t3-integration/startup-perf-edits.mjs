// Structural desktop & server startup optimizations (cross-platform macOS & Windows):
// 1. Desktop proxy guard: aborts hung OS PAC fetches (30s Chromium splash stall) before the
//    main window opens and automatically restores system proxy when a slow corporate PAC warms up.
// 2. Desktop local trace sampling: enables sampleRoutineSpans and marks 1-3s polling IPC
//    channels routine so desktop.trace.ndjson stops churning 100MB/day of polling noise.
// 3. Server boot query & storm control: matches unread-steers to the existing open-status partial
//    index (zero upgrade scan, 6.8s -> <1ms), parks initial UsageLimitSources refresh and
//    ProjectService folder discovery behind ServerActivation, deduplicates & bounds folder scans.

export const startupPerfOverlays = [
  'apps/desktop/src/app/RubatoProxyGuard.ts',
  'apps/desktop/src/app/RubatoProxyGuard.test.ts',
  'apps/desktop/src/app/RubatoDesktopTracing.ts',
  'apps/desktop/src/app/RubatoDesktopTracing.test.ts',
  'apps/web/src/state/rubatoCall.test.ts',
];

export const startupPerfEdits = {
  'apps/desktop/src/app/DesktopApp.ts': [
    [
      'import * as DesktopObservability from "./DesktopObservability.ts";\n',
      'import { guardDefaultSessionProxyEffect } from "./RubatoProxyGuard.ts";\n',
    ],
    [
      '  yield* logStartupInfo("app ready");\n',
      '  yield* logStartupInfo("app ready");\n' +
        '  // Rubato: finish the loopback PAC guard before backend/window startup so no window-opening path can race it.\n' +
        '  yield* guardDefaultSessionProxyEffect();\n',
      'replace',
    ],
  ],
  'apps/server/src/orchestration-v2/ProjectionStore.ts': [
    [
      `            case "unread-steers":
              return sql\`
                SELECT item.thread_id FROM orchestration_v2_projection_turn_items AS item
                JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
                WHERE item.type = 'user_message' AND item.status = 'pending'`,
      `            case "unread-steers":
              return sql\`
                SELECT item.thread_id FROM orchestration_v2_projection_turn_items AS item
                JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
                WHERE item.type = 'user_message'
                  AND item.status = 'pending'
                  AND item.status IN ('pending', 'running', 'waiting')`,
      'replace',
    ],
  ],
  'apps/desktop/src/app/DesktopObservability.ts': [
    [
      'import * as Context from "effect/Context";\n',
      'import { wrapDesktopTracerForRoutinePolling } from "./RubatoDesktopTracing.ts";\n',
    ],
    [
      `        const tracer = yield* makeLocalFileTracer({
          filePath: tracePath,
          maxBytes: DESKTOP_LOG_FILE_MAX_BYTES,
          maxFiles: DESKTOP_LOG_FILE_MAX_FILES,
          batchWindowMs: DESKTOP_TRACE_BATCH_WINDOW_MS,
          sink,
          ...(delegate ? { delegate } : {}),
        });

        return Layer.succeed(Tracer.Tracer, tracer);`,
      `        const tracer = yield* makeLocalFileTracer({
          filePath: tracePath,
          maxBytes: DESKTOP_LOG_FILE_MAX_BYTES,
          maxFiles: DESKTOP_LOG_FILE_MAX_FILES,
          batchWindowMs: DESKTOP_TRACE_BATCH_WINDOW_MS,
          sink,
          sampleRoutineSpans: true,
          ...(delegate ? { delegate } : {}),
        });

        return Layer.succeed(Tracer.Tracer, wrapDesktopTracerForRoutinePolling(tracer));`,
      'replace',
    ],
  ],
  'apps/server/src/project/ProjectService.ts': [
    [
      'import * as Schema from "effect/Schema";\n',
      'import * as Scope from "effect/Scope";\nimport * as Semaphore from "effect/Semaphore";\nimport { forkParked } from "../serverActivation.ts";\n',
    ],
    [
      `  const folderSyncDue = new Map<ProjectId, number>();
  const syncFolders = Effect.fn("ProjectService.syncFolders")(function* (
    row: ProjectStore.ProjectRow,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if ((folderSyncDue.get(row.projectId) ?? 0) > now) return;
    folderSyncDue.set(row.projectId, now + FOLDER_SYNC_INTERVAL_MS);
    const discovered = yield* discoverFolders(row.workspaceRoot).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );`,
      `  const folderSyncDue = new Map<ProjectId, number>();
  // Rubato: cap concurrent workspace folder scans, deduplicate per project, bound slow roots,
  // and start the cooldown on completion so two stalled shares cannot starve local projects.
  const folderSyncInFlight = new Set<ProjectId>();
  const folderSyncGate = Semaphore.makeUnsafe(2);
  const syncFolders = Effect.fn("ProjectService.syncFolders")(function* (
    row: ProjectStore.ProjectRow,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (folderSyncInFlight.has(row.projectId)) return;
    if ((folderSyncDue.get(row.projectId) ?? 0) > now) return;
    folderSyncInFlight.add(row.projectId);
    yield* Effect.gen(function* () {
      const discoveredOpt = yield* folderSyncGate.withPermits(1)(
        discoverFolders(row.workspaceRoot).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.timeoutOption("20 seconds"),
        ),
      );
      if (Option.isNone(discoveredOpt)) return;
      const discovered = discoveredOpt.value;
      if (sameProjectFolders(mergeProjectFolders(discovered, row.trackedFolders), row.trackedFolders))
        return;
      const command = {
        type: "project.meta.update",
        commandId: CommandId.make(\`project-folders:\${row.projectId}:\${now}\`),
        projectId: row.projectId,
      } as const;
      // \`row\` was read before the scan: an update since then may have added or removed a folder.
      yield* commit(command, (current) => {
        if (current?.deletedAt !== null || current.workspaceRoot !== row.workspaceRoot)
          return Effect.succeed(null);
        const trackedFolders = mergeProjectFolders(discovered, current.trackedFolders);
        return Effect.succeed(
          sameProjectFolders(trackedFolders, current.trackedFolders)
            ? null
            : { ...command, trackedFolders },
        );
      });
    }).pipe(
      Effect.ensuring(
        Clock.currentTimeMillis.pipe(
          Effect.tap((completedAt) =>
            Effect.sync(() => {
              folderSyncInFlight.delete(row.projectId);
              folderSyncDue.set(row.projectId, completedAt + FOLDER_SYNC_INTERVAL_MS);
            }),
          ),
          Effect.asVoid,
        ),
      ),
    );`,
      'replace',
    ],
    [
      `    if (sameProjectFolders(mergeProjectFolders(discovered, row.trackedFolders), row.trackedFolders))
      return;
    const command = {
      type: "project.meta.update",
      commandId: CommandId.make(\`project-folders:\${row.projectId}:\${now}\`),
      projectId: row.projectId,
    } as const;
    // \`row\` was read before the scan: an update since then may have added or removed a folder.
    yield* commit(command, (current) => {
      if (current?.deletedAt !== null || current.workspaceRoot !== row.workspaceRoot)
        return Effect.succeed(null);
      const trackedFolders = mergeProjectFolders(discovered, current.trackedFolders);
      return Effect.succeed(
        sameProjectFolders(trackedFolders, current.trackedFolders)
          ? null
          : { ...command, trackedFolders },
      );
    });
  });`,
      `  });`,
      'replace',
    ],
    [
      `  const hydrate = Effect.fn("ProjectService.hydrate")(function* (row: ProjectStore.ProjectRow) {
    if (row.deletedAt === null) {
      yield* syncFolders(row).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(scope));
    }`,
      `  const hydrate = Effect.fn("ProjectService.hydrate")(function* (row: ProjectStore.ProjectRow) {
    if (row.deletedAt === null) {
      yield* forkParked(syncFolders(row).pipe(Effect.ignoreCause({ log: true }))).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
    }`,
      'replace',
    ],
  ],
  'apps/server/src/usage/UsageLimitSources.ts': [
    [
      'import * as Settings from "../serverSettings.ts";\n',
      'import { forkParked } from "../serverActivation.ts";\n',
    ],
    [
      '  yield* refresh.pipe(Effect.forkScoped);\n',
      '  // Rubato: park initial usage-limit refresh behind ServerActivation so boot stays fast.\n  yield* forkParked(refresh);\n',
      'replace',
    ],
  ],
};
