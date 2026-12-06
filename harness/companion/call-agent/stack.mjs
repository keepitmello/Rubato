// Everything a call needs, started together: the LiveKit server, the call worker and the control
// surface with its call log. The engine starts it as a resident service (service.mjs); `run.mjs`
// starts the same thing in a terminal.
import { accessSync, closeSync, constants as fsConstants, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createControl, listen } from './control.mjs';
import { createCallLog } from './calls.mjs';
import { forgetProcesses, recordProcesses, stopLeftovers } from './leftovers.mjs';
import { CALL_HOME, CONTROL_PORT, LIVEKIT_PORT, livekitConfig, livekitServerPath } from './livekit.mjs';
import { startTailnetExposure } from './remote.mjs';

/** How long a call child gets to end on SIGTERM before it is killed. */
const CHILD_EXIT_MS = 3000;

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * When pi-server runs on Electron (ELECTRON_RUN_AS_NODE=1), spawning agent.mjs with Electron
 * loads Electron Framework's Chromium WebRTC ObjC classes alongside @livekit/rtc-ffi-bindings,
 * causing duplicate-class conflicts and exits on macOS. Prefer a plain Node binary when present.
 */
function resolveCallAgentNode(env) {
  if (!process.versions.electron) return { command: process.execPath, stripElectronNode: false };
  const isExecutable = (p) => {
    if (!p || p === process.execPath) return false;
    try { accessSync(p, fsConstants.X_OK); return true; } catch { return false; }
  };
  const candidates = [
    env.RUBATO_NODE_BIN,
    ...(process.platform === "darwin" ? ["/opt/homebrew/bin/node", "/usr/local/bin/node"] : []),
    ...String(env.PATH || "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, process.platform === "win32" ? "node.exe" : "node")),
  ];
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return { command: candidate, stripElectronNode: true };
  }
  return { command: process.execPath, stripElectronNode: false };
}

/**
 * The person's phones ring through a VoIP push the push relay's Mac sender sends
 * (harness/push-relay/mac/sender.mjs). Without that module, or when it cannot start, calls still
 * ring every open app and push stays off.
 */
async function pushSender(say) {
  try {
    const { createPushSender } = await import('../../push-relay/mac/sender.mjs');
    return createPushSender();
  } catch (error) { say('call push off', { reason: error.message }); return null; }
}

/**
 * `spawn(command, args, { env, stdio })` resolves to a process handle with `kill()` and an 'exit'
 * event. `onExit(name, code)` hears about a process that ended while the stack was up. `say(text,
 * fields)` writes a line to the engine log. `tailnet` is false to keep LiveKit off the tailnet.
 */
export async function startCallStack({ spawn, onExit = () => {}, say = () => {}, env = process.env, home = CALL_HOME, port = CONTROL_PORT, tailnet = true }) {
  const server = livekitServerPath(env);
  if (!server) throw new Error('livekit-server is not installed (brew install livekit)');
  const livekit = livekitConfig(path.join(home, 'livekit.yaml'));
  mkdirSync(path.join(home, 'logs'), { recursive: true, mode: 0o700 });
  // What a stack before this one left running (its engine crashed or was killed) holds LiveKit's
  // ports; stop it before taking them.
  const processesFile = path.join(home, 'processes.json');
  const stopped = await stopLeftovers(processesFile);
  if (stopped.length) say('call stopped leftovers', { processes: stopped });
  const push = await pushSender(say);
  const log = createCallLog({ dir: path.join(home, 'calls'), onChange: call => {
    try { push?.callChanged(call); } catch (error) { say('call push failed', { reason: error.message }); }
  } });
  const exposure = tailnet ? startTailnetExposure({ localPort: LIVEKIT_PORT, env, log: say }) : null;
  const control = createControl({ livekit, log, remote: () => exposure?.state() ?? { url: null, reason: 'off' } });
  const http = await listen(control, { port });
  let closing = false;
  const children = [];
  const recorded = [];
  async function start(name, command, args, extraEnv = {}, match = args[0]) {
    const fd = openSync(path.join(home, 'logs', `${name}.log`), 'a', 0o600);
    try {
      const child = await spawn(command, args, { env: { ...env, ...extraEnv }, stdio: ['ignore', fd, fd] });
      child.on('exit', code => { if (!closing) onExit(name, code); });
      children.push(child);
      recorded.push({ name, pid: child.pid, match });
      recordProcesses(processesFile, recorded);
    } finally { closeSync(fd); }
  }
  await start('livekit', server, ['--config', livekit.file], {}, server);
  const agentNode = resolveCallAgentNode(env);
  await start('agent', agentNode.command, [path.join(here, 'agent.mjs'), 'start'], {
    ...(agentNode.stripElectronNode ? { ELECTRON_RUN_AS_NODE: undefined } : {}),
    LIVEKIT_URL: livekit.url, LIVEKIT_API_KEY: livekit.key, LIVEKIT_API_SECRET: livekit.secret,
    RUBATO_CALL_CONTROL: `http://127.0.0.1:${port}`,
  });
  return {
    livekit, log, control, port, exposure,
    async close() {
      closing = true;
      exposure?.close();
      // The record goes only once the children are gone: one still running at the next start is
      // what stopLeftovers finds by it.
      let left = children.filter(child => child.exitCode == null && child.signalCode == null).length;
      const allExited = new Promise(resolve => {
        if (!left) resolve(true);
        for (const child of children) if (child.exitCode == null && child.signalCode == null)
          child.on('exit', () => { if (--left === 0) resolve(true); });
      });
      for (const child of children) try { child.kill('SIGTERM'); } catch {}
      const late = setTimeout(() => { for (const child of children) try { child.kill('SIGKILL'); } catch {} }, CHILD_EXIT_MS);
      let gaveUp;
      const ended = await Promise.race([allExited, new Promise(resolve => { gaveUp = setTimeout(resolve, CHILD_EXIT_MS + 1000, false); })]);
      clearTimeout(late);
      clearTimeout(gaveUp);
      if (ended) forgetProcesses(processesFile);
      log.close();
      await new Promise(resolve => { http.close(resolve); http.closeAllConnections?.(); });
    },
  };
}
