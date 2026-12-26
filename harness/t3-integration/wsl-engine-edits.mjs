// The mounted Windows server lacks the Linux Rubato runtime. Only dev builds use it.
export const wslEngineEdits = {
  'apps/desktop/src/backend/DesktopBackendConfiguration.ts': [
    ['import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";',
      'import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";\nimport { resolveRubatoWslArchive } from "../rubato/RubatoWslArchive.ts";', 'replace'],
    ['      stagedFailure = runtime;\n',
      '      if (true as boolean) return failedStaged(runtime);\n'],
    ['    } else {\n      yield* Effect.logWarning(\n        "The staged WSL runtime probe failed; retrying from the mounted server tree.",\n',
      '    } else {\n      if (true as boolean) return failedStaged(stagedProbe);\n      yield* Effect.logWarning(\n        "The staged WSL runtime probe failed; retrying from the mounted server tree.",\n',
      'replace'],
    ['      stagedFailure = stagedProbe;\n    }\n  }\n',
      '      stagedFailure = stagedProbe;\n    }\n  }\n  if (environment.isPackaged) {\n    return failedStaged({ ok: false, reason: "The Rubato WSL runtime or its SHA-256 is missing or invalid.", timedOut: false });\n  }\n',
      'replace'],
    ['  const archiveHash = hasArchive\n    ? yield* fileSystem.readFileString(archiveHashPath).pipe(\n',
      '  const archiveHash = environment.isPackaged\n    ? yield* fileSystem.readFileString(archiveHashPath).pipe(\n',
      'replace'],
    ['  // Rechecked on every start: each step below runs wsl.exe, which prompts to install a missing WSL.\n',
      `  const rubatoArchive = yield* Effect.promise(() =>
    resolveRubatoWslArchive({
      isPackaged: environment.isPackaged,
      hasArchive,
      archivePath,
      archiveHash,
      resourcesPath: environment.resourcesPath,
      version: serverPackageJson.version,
      env,
    }),
  );
`],
    ['  const preflight = wslAvailable\n',
      `  const preflight = wslAvailable && rubatoArchive.error !== null
    ? ({
        _tag: "Failed",
        reason: \`Could not download the Rubato WSL runtime: \${rubatoArchive.error}\`,
        fatal: false,
      } as const)
    : wslAvailable
`, 'replace'],
    ['                windowsPath: archivePath,\n',
      '                windowsPath: rubatoArchive.path,\n',
      'replace'],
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
