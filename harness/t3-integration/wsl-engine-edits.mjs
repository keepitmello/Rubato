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
    ['      fatal: !failure.timedOut,\n', '      fatal: !failure.timedOut && !failure.retryable,\n', 'replace'],
    ['                windowsPath: archivePath,\n',
      `                windowsPath: archivePath,
                ...(!hasArchive ? { resolveForInstall: () => resolveRubatoWslArchive({
                  isPackaged: environment.isPackaged, hasArchive, archivePath, archiveHash,
                  resourcesPath: environment.resourcesPath, version: serverPackageJson.version, env,
                }) } : {}),
`, 'replace'],
  ],
  'apps/desktop/src/wsl/DesktopWslEnvironment.ts': [
    [`export interface WslRuntimeArchive {
`, `export interface WslRuntimeArchive {
  /** Only remote archives need resolving, and only when this distro needs to install one. */
  readonly resolveForInstall?: () => Promise<{ readonly path: string; readonly error: string | null }>;
`, "replace"],
    [`export interface WslRuntimeFailure {
`, `export interface WslRuntimeFailure {
  readonly retryable?: boolean;
`, "replace"],
    [`  archiveSha256: string,
  t3Home: string | null,
): string => {`, `  archiveSha256: string,
  t3Home: string | null,
  mode: "install" | "check" = "install",
): string => {`, "replace"],
    [`  if (linuxArchivePath === null) {
`, `  // A check must not allocate a staging directory on a miss.
  if (mode === "check") return readyCheck.join("\\n");
`],
    [`  linuxArchivePath: string | null,
): Effect.fn.Return<WslRuntimeInstallOutcome`, `  linuxArchivePath: string | null,
  mode: "install" | "check" = "install",
): Effect.fn.Return<WslRuntimeInstallOutcome`, "replace"],
    ["    buildWslRuntimeInstallScript(linuxArchivePath, archive.runtimeId, archive.sha256, t3Home),", "    buildWslRuntimeInstallScript(linuxArchivePath, archive.runtimeId, archive.sha256, t3Home, mode),", "replace"],
    [`  const linuxArchivePath = yield* windowsToWslPath(distro, archive.windowsPath).pipe(
`, `  let windowsPath = archive.windowsPath;
  if (archive.resolveForInstall) {
    const ready = yield* runWslRuntimeInstall(distro, archive, t3Home, null, "check");
    if (!ready.ok || parseWslRuntimeRoot(ready.stdout) !== null) {
      return toPrepareWslRuntimeResult(ready);
    }
    const resolved = yield* Effect.promise(archive.resolveForInstall);
    if (resolved.error !== null) {
      return { ok: false, reason: \`Could not download the Rubato WSL runtime: \${resolved.error}\`, retryable: true };
    }
    windowsPath = resolved.path;
  }
  const linuxArchivePath = yield* windowsToWslPath(distro, windowsPath).pipe(
`, "replace"],
    [`      archive,
      t3Home,
      fileSystem.stream(archive.windowsPath),`, `      { ...archive, windowsPath },
      t3Home,
      fileSystem.stream(windowsPath),`, "replace"],
  ],
  'apps/desktop/src/wsl/DesktopWslEnvironment.test.ts': [
    [`  const probeFixture = (fixture: ReturnType<typeof createFixture>) =>
`, `  it("checks a distro before requesting the downloadable archive, without staging on a miss", () => {
    const fixture = createFixture();
    const check = () => runShell([
      \`export HOME=\${sh(\`\${fixture.work}/home\`)}\`,
      buildWslRuntimeInstallScript(null, fixture.runtimeId, fixture.archiveSha, null, "check"),
    ].join("\\n"));
    const missing = check();
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stdout).toBe("");
    expect(runShell(\`find \${sh(fixture.runtimeParent)} -maxdepth 1 -name '*.tmp.*'\`).stdout).toBe("");
    expect(fixture.install().status).toBe(0);
    expect(runShell(\`rm \${sh(fixture.archivePath)}\`).status).toBe(0);
    const ready = check();
    expect(ready.status, ready.stderr).toBe(0);
    expect(parseWslRuntimeRoot(ready.stdout)).toBe(fixture.runtimeRoot);
  });

`],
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
