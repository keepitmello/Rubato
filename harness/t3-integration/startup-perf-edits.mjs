// Structural desktop & server startup optimizations (cross-platform macOS & Windows):
// 1. Desktop proxy guard: aborts hung OS PAC fetches (30s Chromium splash stall) before the
//    main window opens and automatically restores system proxy when a slow corporate PAC warms up.
// 2. Desktop local trace sampling: enables sampleRoutineSpans and marks 1-3s polling IPC
//    channels routine so desktop.trace.ndjson stops churning 100MB/day of polling noise.
// 3. Server boot storm control: parks initial UsageLimitSources refresh and ProjectService folder
//    discovery behind ServerActivation, and bounds slow workspace folder scans with a 20s timeout
//    and completion-time cooldown (upstream e305ce735b covers unread-steers indexing, scanningRoots
//    dedup, and folderScans semaphore).
// 4. Replay marker pruning: lowers REPLAY_MARKER_MAX_AGE from 1d to 1h and bounds Effect.partition
//    concurrency to 16 so 60k+ secrets/ markers do not cause a 17s / +2GB hourly heap spike.
// 5. Git VCS status polling: counts tracked changes from `git status --porcelain=2 -z` and skips
//    `git diff-index -M --numstat` when > 500 tracked entries are dirty/deleted (avoids 1.09 GB RSS
//    blob inflation on large packfiles while preserving exact behavior on normal repos).

export const startupPerfOverlays = [
  'apps/desktop/src/app/RubatoProxyGuard.ts',
  'apps/desktop/src/app/RubatoProxyGuard.test.ts',
  'apps/desktop/src/app/RubatoDesktopTracing.ts',
  'apps/desktop/src/app/RubatoDesktopTracing.test.ts',
  'apps/web/src/state/rubatoCall.test.ts',
  'apps/server/src/vcs/RubatoGitNumstat.ts',
  'apps/server/src/vcs/RubatoGitNumstat.test.ts',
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
  'apps/server/src/auth/replayMarkers.ts': [
    [
      'export const REPLAY_MARKER_MAX_AGE = Duration.days(1);',
      'export const REPLAY_MARKER_MAX_AGE = Duration.hours(1);',
      'replace',
    ],
    [
      '      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),\n    );\n  });',
      '      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),\n    );\n  }, { concurrency: 16 });',
      'replace',
    ],
  ],
  'apps/server/src/vcs/GitVcsDriverCore.ts': [
    [
      'import * as NodeFS from "node:fs";\n',
      'import { countPorcelainV2TrackedChanges, shouldSkipDiffIndexNumstat } from "./RubatoGitNumstat.ts";\n',
    ],
    [
      `                  const [status, numstat] = yield* Effect.all(
                    [
                      readStatus(env, args),
                      (includeNumstat
                        ? readWorkingTree(pinnedHead ?? "HEAD", env, config.args)
                        : Effect.succeed([])
                      ).pipe(Effect.result),
                    ],
                    { concurrency: "unbounded" },
                  ).pipe(`,
      `                  // Rubato: read status before diff-index --numstat so repos with > 500 tracked changes skip blob inflation.
                  const [status, numstat] = yield* Effect.gen(function* () {
                    const statusOut = yield* readStatus(env, args);
                    const skipNumstat =
                      !includeNumstat ||
                      statusOut === null ||
                      statusOut.exitCode !== 0 ||
                      shouldSkipDiffIndexNumstat(countPorcelainV2TrackedChanges(statusOut.stdout));
                    const numstatOut = skipNumstat
                      ? Result.succeed([])
                      : yield* readWorkingTree(pinnedHead ?? "HEAD", env, config.args).pipe(Effect.result);
                    return [statusOut, numstatOut] as const;
                  }).pipe(`,
      'replace',
    ],
    [
      `    // A checkout or commit between rev-parse and status invalidates the pinned diff.
    const numstatEntries =
      pinnedHead !== undefined && pinnedHead !== headOid
        ? yield* withPrivateLfs((env) => readWorkingTree("HEAD", env))
        : yield* Effect.fromResult(numstatResult);`,
      `    // Rubato: skip diff-index --numstat when status already reports > 500 tracked changes.
    const trackedChanges = countPorcelainV2TrackedChanges(statusStdout);
    const numstatEntries =
      !includeNumstat || shouldSkipDiffIndexNumstat(trackedChanges)
        ? []
        : pinnedHead !== undefined && pinnedHead !== headOid
          ? yield* withPrivateLfs((env) => readWorkingTree("HEAD", env))
          : yield* Effect.fromResult(numstatResult);`,
      'replace',
    ],
    [
      `                untrackedRootsGeneration: rootsGeneration.generation,
                headOid,`,
      `                untrackedRootsGeneration: rootsGeneration.generation,
                headOid,
                trackedChanges,`,
      'replace',
    ],
    [
      `      readonly untrackedRootsGeneration: number;
      readonly headOid: string | null;`,
      `      readonly untrackedRootsGeneration: number;
      readonly headOid: string | null;
      readonly trackedChanges?: number;`,
      'replace',
    ],
    [
      `    const { baseRef, mergeBase } =
      branch === null || (yield* branchExists(cwd, branch))
        ? resolved
        : { baseRef: null, mergeBase: "HEAD" };`,
      `    const { baseRef, mergeBase } =
      branch === null || (yield* branchExists(cwd, branch))
        ? resolved
        : { baseRef: null, mergeBase: "HEAD" };
    // Rubato: avoid inflating thousands of blobs on huge dirty/deleted working trees.
    if (shouldSkipDiffIndexNumstat(options?.trackedChanges ?? 0)) {
      return { baseRef, insertions: 0, deletions: 0 };
    }`,
      'replace',
    ],
  ],
  'apps/server/src/vcs/GitVcsDriverCore.test.ts': [
    [
      '        const refreshing = yield* Deferred.make<void>();\n        const reading = yield* Deferred.make<void>();\n',
      '        const reading2 = yield* Deferred.make<void>();\n',
    ],
    [
      `          return (++readers === 2 ? Deferred.succeed(reading, undefined) : Effect.void).pipe(`,
      `          // Rubato runs status before diff-index so huge dirty trees can skip numstat; signal each sequentially.
          const step = ++readers;
          return (step === 1 ? Deferred.succeed(reading, undefined) : step === 2 ? Deferred.succeed(reading2, undefined) : Effect.void).pipe(`,
      'replace',
    ],
    [
      `        yield* Deferred.await(reading);
        yield* TestClock.adjust("20 seconds");`,
      `        yield* Deferred.await(reading);
        yield* TestClock.adjust("20 seconds");
        yield* Deferred.await(reading2);
        yield* TestClock.adjust("20 seconds");`,
      'replace',
    ],
  ],
};
