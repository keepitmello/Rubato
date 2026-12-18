// Loaded by the Linux server entry only. SSH clients attach to this server; they
// must never start (or own) an engine. No host profile is copied across the VM.
import { spawn } from 'node:child_process';
import { mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';

export async function startWslEngine(bundle) {
  const load = (relative) => import(pathToFileURL(path.join(bundle, 'harness', relative)));
  const { resolveRuntimePaths, packagedRuntimeEnv, syncBundledAssets } = await load('rubato-pi/src/runtime-paths.mjs');
  const { findAgy } = await load('t3-integration/agy-lead.mjs');
  const paths = resolveRuntimePaths({ env: { ...process.env, RUBATO_BUNDLE_DIR: bundle } });
  if (paths.mode !== 'packaged' || paths.manifest.platform !== process.platform || paths.manifest.arch !== process.arch) {
    throw new Error('No matching Rubato engine in the WSL runtime');
  }
  await syncBundledAssets(paths);
  const t3Home = process.env.T3CODE_HOME || path.join(paths.home, '.t3');
  const env = { ...process.env, ...packagedRuntimeEnv(paths), T3CODE_HOME: t3Home,
    RUBATO_T3_HOME: t3Home, RUBATO_T3_STATE_DIR: path.join(t3Home, 'userdata') };
  const agy = await findAgy({ ...env, RUBATO_GUI_T3_HOME: t3Home });
  const runtimeRoot = await realpath(paths.engine.piRoot);
  const logs = path.join(paths.agentDir, 'logs');
  await mkdir(logs, { recursive: true, mode: 0o700 });
  const descriptor = path.join(await realpath(paths.agentDir), 'server', 'connection.json');
  const sink = await open(path.join(logs, 'pi-server.log'), 'a', 0o600);
  // Keep T3's bootstrap stdin untouched. The existing --supervised contract
  // drains the engine on IPC disconnect, even if wsl.exe loses its parent.
  // The supervised CLI recognises a draining owner by its explicit profile
  // argument. The environment alone makes a live lock look abandoned.
  const child = spawn(process.execPath, [paths.piServerCli, '--agent-dir', paths.agentDir, '--supervised'], {
    cwd: paths.stateDir, env, stdio: ['ignore', 'pipe', sink.fd, 'ipc'],
  });
  const lines = createInterface({ input: child.stdout });
  const exited = new Promise(resolve => {
    child.once('error', resolve);
    child.once('exit', (code, signal) => resolve(new Error(`WSL engine exited: ${signal ?? code}`)));
  });
  const ready = new Promise(resolve => {
    lines.on('line', line => {
      void sink.appendFile(`${line}\n`).catch(() => {});
      if (!line.startsWith('{')) return;
      let status;
      try { status = JSON.parse(line); } catch { return; }
      if (status.descriptorPath === descriptor && status.runtimeRoot === runtimeRoot && status.terminalSocketPath) resolve();
    });
  });
  void exited.then(() => sink.close()).catch(() => {});
  const stop = () => { if (child.connected) child.disconnect(); };
  let timer;
  const failure = await Promise.race([ready, exited, new Promise(resolve => {
    timer = setTimeout(() => resolve(new Error('WSL engine did not acquire its own profile')), 60_000);
  })]);
  clearTimeout(timer);
  if (failure) { stop(); throw failure; }
  Object.assign(process.env, packagedRuntimeEnv(paths), {
    RUBATO_T3_HOME: t3Home, RUBATO_T3_STATE_DIR: env.RUBATO_T3_STATE_DIR,
    RUBATO_WSL_DESCRIPTOR: descriptor, RUBATO_WSL_CATALOGUE: paths.home,
    RUBATO_WSL_AGY: agy ?? '',
  });
  return { child, exited, stop };
}
