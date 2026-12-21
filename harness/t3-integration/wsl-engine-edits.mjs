// The mounted Windows server lacks the Linux Rubato runtime. Only dev builds use it.
export const wslEngineEdits = {
  'apps/desktop/src/backend/DesktopBackendConfiguration.ts': [
    ['import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";',
      'import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";\nimport { ensureWslRuntimeArchive } from "../rubato/RubatoWslArchive.ts";', 'replace'],
    ["  let stagedFailure: { readonly reason: string } | undefined;",
      "", 'replace'],
    ["      stagedFailure = { reason: runtime.reason };\n      yield* Effect.logWarning(\n        \"Could not stage the WSL runtime; launching from the mounted server tree instead.\",\n        { reason: runtime.reason },\n      );\n    } else {\n      yield* Effect.logWarning(\n        \"The staged WSL runtime probe failed; retrying from the mounted server tree.\",\n        { reason: stagedProbe.reason },\n      );\n      stagedFailure = { reason: stagedProbe.reason };\n    }",
      "      return failedStaged(runtime);\n    }\n    return failedStaged(stagedProbe);\n  }\n  if (environment.isPackaged) {\n    return failedStaged({ reason: \"The Rubato WSL runtime or its SHA-256 is missing or invalid.\" });", 'replace'],
    ["    return stagedFailure && mounted.fatal\n      ? failedStaged(stagedFailure)\n      : ({ _tag: \"Failed\", reason: mounted.reason, fatal: mounted.fatal } as const);",
      "    return { _tag: \"Failed\", reason: mounted.reason, fatal: mounted.fatal } as const;", 'replace'],
    ["    // Only substitute a staged failure for a fatal mounted failure; transient /mnt failures must remain retryable.\n    return stagedFailure && nodePtyResult.fatal\n      ? failedStaged(stagedFailure)\n      : failedNodePty(nodePtyResult);",
      "    return failedNodePty(nodePtyResult);", 'replace'],
    ["  if (hasArchive && archiveHash === null) {\n    yield* Effect.logWarning(\n      \"Ignoring the WSL runtime archive because its SHA-256 identity is missing or invalid; launching from the mounted server tree instead.\",\n      { hashPath: archiveHashPath },\n    );\n  }",
      "", 'replace'],
    [
      `  const hasArchive = environment.isPackaged
    ? yield* fileSystem.exists(archivePath).pipe(Effect.orElseSucceed(() => false))
    : false;
  const archiveHash = hasArchive
    ? yield* fileSystem.readFileString(archiveHashPath).pipe(
        Effect.map(parseWslRuntimeArchiveHash),
        Effect.orElseSucceed(() => null),
      )
    : null;`,
      `  const hasArchive = environment.isPackaged
    ? yield* fileSystem.exists(archivePath).pipe(Effect.orElseSucceed(() => false))
    : false;
  const archiveHash = environment.isPackaged
    ? yield* fileSystem.readFileString(archiveHashPath).pipe(
        Effect.map(parseWslRuntimeArchiveHash),
        Effect.orElseSucceed(() => null),
      )
    : null;
  let resolvedArchivePath = archivePath;
  let archiveDownloadError: string | null = null;
  if (environment.isPackaged && !hasArchive && archiveHash !== null) {
    const ensured = yield* Effect.tryPromise({
      try: () =>
        ensureWslRuntimeArchive({
          resourcesPath: environment.resourcesPath,
          expectedSha256: archiveHash,
          version: serverPackageJson.version,
          env,
        }),
      catch: (error) => (error instanceof Error ? error.message : String(error)),
    }).pipe(Effect.result);
    if (ensured._tag === "Success") {
      resolvedArchivePath = ensured.success.path;
    } else {
      archiveDownloadError = ensured.failure;
    }
  }`,
      'replace',
    ],
    [
      `  const preflight = yield* runWslPreflight({
    distro: input.distro,
    runtimeArchive:
      archiveHash === null
        ? null
        : {
            windowsPath: archivePath,
            runtimeId: \`sha256-\${archiveHash}\`,
            sha256: archiveHash,
          },
    allowBuild: !environment.isPackaged,
  });`,
      `  const preflight =
    archiveDownloadError !== null
      ? ({
          _tag: "Failed",
          reason: \`Could not download the Rubato WSL runtime: \${archiveDownloadError}\`,
          fatal: false,
        } as const)
      : yield* runWslPreflight({
          distro: input.distro,
          runtimeArchive:
            archiveHash === null
              ? null
              : {
                  windowsPath: resolvedArchivePath,
                  runtimeId: \`sha256-\${archiveHash}\`,
                  sha256: archiveHash,
                },
          allowBuild: !environment.isPackaged,
        });`,
      'replace',
    ],
  ],
  'apps/desktop/src/backend/DesktopBackendConfiguration.test.ts': [
    ["              layerEnvironment(baseDir, {\n                appPath: baseDir,\n                platform: \"win32\",\n                resourcesPath: baseDir,",
      "              layerEnvironment(baseDir, {\n                appPath: baseDir,\n                platform: \"win32\",\n                resourcesPath: baseDir,\n                isPackaged: false,\n                dirname: path.join(baseDir, \"apps/desktop/src\"),", 'replace'],
    ["          assert.include(invalidIdentity.args, \"/usr/bin/node\");\n          assert.include(invalidIdentity.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);",
      "          assert.isTrue(Option.isSome(invalidIdentity.preflightFailure));\n          assert.notInclude(invalidIdentity.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);", 'replace'],
    ["  it.effect(\"resolveWsl falls back to the mounted runtime when archive staging fails\", () => {",
      "  it.effect(\"resolveWsl refuses a corrupt Rubato runtime without trying the mounted server\", () => {", 'replace'],
    ["          assert.deepEqual(observedNodePtyRoots, [mountedAppRoot]);\n          assert.equal(config.entryPath, mountedEntryPath);\n          assert.include(config.args, \"/usr/bin/node\");\n          assert.include(config.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);\n          assert.isUndefined(config.wslRuntimeId);\n          assert.isTrue(Option.isNone(config.preflightFailure));",
      "          assert.deepEqual(observedNodePtyRoots, []);\n          assert.notEqual(config.entryPath, mountedEntryPath);\n          assert.notInclude(config.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);\n          assert.isTrue(Option.isSome(config.preflightFailure));", 'replace'],
  ],
  'apps/server/src/serverSettings.ts': [
    ["import * as ManagedPolicy from \"./policy/ManagedPolicy.ts\";",
      "import * as ManagedPolicy from \"./policy/ManagedPolicy.ts\";\nimport { withWslEngine } from \"./provider/RubatoWslEngine.ts\";", 'replace'],
    ["managedProviders.applyLimits(managed.applyLocks(settings)),",
      "managedProviders.applyLimits(managed.applyLocks(withWslEngine(settings))),", 'replace'],
  ],
};
