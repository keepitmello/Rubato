// Stage on Linux: the Windows desktop's Electron, Pi and PTY binaries cannot
// execute in WSL. Match DesktopWslEnvironment's single-root tar + SHA contract.
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CALL_VENDOR, callAssets, prepareCallRuntime } from './call-runtime.mjs';
import { DEFAULT_REPO_ROOT, stageRubatoBundle } from './stage-rubato-bundle.mjs';
import { applyRubatoBrandIcons, applyRubatoBuiltClientIcons, assertIsolatedT3Dir, stageWslServer, stampReleasePackageJsons } from './build-desktop-release.mjs';

const [t3, out, version] = process.argv.slice(2);
if (process.platform !== 'linux' || process.arch !== 'x64' || !version || !path.isAbsolute(t3) || !path.isAbsolute(out)) {
  throw new Error('Build WSL on Linux x64: build-wsl-runtime.mjs ABSOLUTE_T3_BUILD ABSOLUTE_OUT VERSION');
}
assertIsolatedT3Dir(t3);
const scratch = await mkdtemp(path.join(tmpdir(), 'rubato-wsl-'));
const runtime = path.join(scratch, 'runtime');
const bundle = path.join(runtime, 'rubato');
const run = (cmd, args, cwd = scratch, env = process.env) => execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });
await applyRubatoBrandIcons(DEFAULT_REPO_ROOT, t3);
await stampReleasePackageJsons(t3, version);
run('pnpm', ['run', 'build:desktop'], t3);
await applyRubatoBuiltClientIcons(DEFAULT_REPO_ROOT, t3);
await stageWslServer(t3, runtime, version);
const target = 'wsl-x64';
const callRuntimeDir = process.env.RUBATO_CALL_RUNTIME_DIR || await prepareCallRuntime(target, scratch);
await stageRubatoBundle({ outputDir: bundle, target, version, callRuntimeDir });
run(path.join(bundle, CALL_VENDOR, callAssets[target][0].binary), ['--version']);
await mkdir(path.join(runtime, 'bin'));
await copyFile(process.execPath, path.join(runtime, 'bin/node'));
await chmod(path.join(runtime, 'bin/node'), 0o755);
await copyFile(path.resolve(path.dirname(process.execPath), '../LICENSE'), path.join(runtime, 'NODE-LICENSE'));
for (const name of ['wsl-engine.mjs', 'wsl-preload.mjs']) {
  await copyFile(path.join(import.meta.dirname, name), path.join(runtime, name));
}
await copyFile(path.join(import.meta.dirname, 'wsl-entry.sh'), path.join(runtime, 't3'));
await chmod(path.join(runtime, 't3'), 0o755);
const home = await mkdtemp('/tmp/rubato-smoke-');
const env = { HOME: home, RUBATO_SMOKE_HOME: home, PATH: `${runtime}/bin:/usr/bin:/bin` };
run(path.join(runtime, 't3'), ['--version'], home, env);
run(path.join(runtime, 'bin/node'), [path.resolve(import.meta.dirname, '../test/wsl-engine-smoke.mjs'), bundle, t3, path.join(runtime, 't3')], home, env);
await mkdir(out, { recursive: true });
const archive = path.join(out, 'wsl-runtime.tar.gz');
run('tar', ['-czf', archive, 'runtime']);
const digest = execFileSync('sha256sum', [archive], { encoding: 'utf8' }).split(' ')[0];
await writeFile(`${archive}.sha256`, `${digest}\n`);
