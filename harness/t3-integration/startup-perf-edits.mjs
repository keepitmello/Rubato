// Structural desktop & server startup optimizations (cross-platform macOS & Windows):
// 1. Desktop proxy guard: aborts hung OS PAC fetches (30s Chromium splash stall) before the
//    main window opens and automatically restores system proxy when a slow corporate PAC warms up.
// 2. Desktop local trace sampling: enables sampleRoutineSpans and marks 1-3s polling IPC
//    channels routine so desktop.trace.ndjson stops churning 100MB/day of polling noise.
// 3. Server boot storm control: parks initial UsageLimitSources refresh and ProjectService folder
//    discovery behind ServerActivation, and bounds slow workspace folder scans with a 20s timeout
//    and completion-time cooldown (upstream e305ce735b covers unread-steers indexing, scanningRoots
//    dedup, and folderScans semaphore).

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
      'import * as Scope from "effect/Scope";\nimport { forkParked } from "../serverActivation.ts";\n',
    ],
    [
      `    const discovered = yield* discoverFolders(row.workspaceRoot).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      folderScans.withPermits(1),
      Effect.ensuring(Effect.sync(() => scanningRoots.delete(row.workspaceRoot))),
    );`,
      `    // Rubato: bound slow/hung shares at 20s and start the cooldown on completion.
    const discoveredOpt = yield* discoverFolders(row.workspaceRoot).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.timeoutOption("20 seconds"),
      folderScans.withPermits(1),
      Effect.ensuring(
        Clock.currentTimeMillis.pipe(
          Effect.tap((completedAt) =>
            Effect.sync(() => {
              scanningRoots.delete(row.workspaceRoot);
              folderSyncDue.set(row.projectId, completedAt + FOLDER_SYNC_INTERVAL_MS);
            }),
          ),
          Effect.asVoid,
        ),
      ),
    );
    if (Option.isNone(discoveredOpt)) return;
    const discovered = discoveredOpt.value;`,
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
