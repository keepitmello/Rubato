import { mkdir, rename, rm, stat, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { mkdirSync, readFileSync, rmSync, statSync, watch } from 'node:fs';
import { defaultPaths } from '../../../scripts/remote-release/constants.mjs';
import { randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { startSessionServer } from './host.mjs';
import { RpcWorker } from './rpc-worker.mjs';
import { SessionWorker } from './session-worker.mjs';
import { readDescriptor } from './descriptor.mjs';
import { drainForRestart, resumeAfterRestart, resumeFilePath, takeResumeFile } from './drain.mjs';
import { ensureSessionDefaults, sessionDefaultsLookCurrent } from '../../rubato-pi/src/session-defaults.mjs';
import { perfProfile } from '../../rubato-pi/src/perf-profile.mjs';
import { listenerPid } from '../../scripts/profile-engine-pid.mjs';
import { REGISTRY_POLL_MS, companionReconciler, reconcileHub, residentServices, startResidentServices } from './resident-services.mjs';
import { followingStore } from '../../companion/companion.mjs';
import { externalFollowStore } from './external-follow.mjs';
import { companionEnv, companionServiceName, listCompanions, registryPath } from '../../companion/registry.mjs';
export { readDescriptor } from './descriptor.mjs';

export function ownerPidPath(agentDir) {
  return path.join(agentDir, 'server', 'owner.pid');
}

export function ownerLockPath(agentDir) {
  return path.join(agentDir, 'server', 'owner.lock');
}

const TRANSIENT_WIN_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const TAKEOVER_GUARD_STALE_MS = 10_000;

function lockIdentityFromStat(st) {
  return { ino: st.ino.toString(), birthNs: st.birthtimeNs.toString() };
}

function readLockIdentitySync(lockPath) {
  try {
    return lockIdentityFromStat(statSync(lockPath, { bigint: true }));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function parseOwnerPidRecord(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (
      parsed && typeof parsed === 'object' &&
      Number.isInteger(parsed.pid) && parsed.pid > 0 &&
      typeof parsed.lockIno === 'string' && parsed.lockIno.length > 0 &&
      typeof parsed.lockBirthNs === 'string' && parsed.lockBirthNs.length > 0
    ) {
      return parsed;
    }
  } catch { /* malformed owner.pid */ }
  return null;
}

async function writeOwnerPidAtomic(pidFile, record, { platform = process.platform } = {}) {
  const payload = JSON.stringify(record) + '\n';
  const tmp = `${pidFile}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, payload, { mode: 0o600, flag: 'wx' });
    const attempts = platform === 'win32' ? 6 : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(tmp, pidFile);
        return;
      } catch (error) {
        if (attempt >= attempts || !TRANSIENT_WIN_FS_CODES.has(error?.code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 50));
      }
    }
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

function isPidRunning(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code !== 'ESRCH'; }
}

/**
 * Classify the holder of `server/owner.lock` before a supervised launch decides whether to
 * remove a leftover lock. On Windows `listenerPid` relies on POSIX `pgrep`/`ps` and would
 * always return undefined, so never remove a Windows lock unless `owner.pid` proves its
 * owning process is gone (ESRCH) AND matches the current `owner.lock` identity.
 */
export function lockOwnerState(agentDir, {
  platform = process.platform,
  selfPid = process.pid,
  pidAlive = isPidRunning,
  listener = listenerPid,
} = {}) {
  let lockId;
  try {
    lockId = readLockIdentitySync(ownerLockPath(agentDir));
  } catch {
    return platform === 'win32' ? 'unknown' : (listener(agentDir) ? 'alive' : 'dead');
  }
  if (!lockId) return 'absent';
  try {
    const record = parseOwnerPidRecord(readFileSync(ownerPidPath(agentDir), 'utf8'));
    if (
      record &&
      record.pid !== selfPid &&
      record.lockIno === lockId.ino &&
      record.lockBirthNs === lockId.birthNs
    ) {
      return pidAlive(record.pid) ? 'alive' : 'dead';
    }
  } catch { /* missing or unreadable owner.pid */ }
  if (platform === 'win32') return 'unknown';
  return listener(agentDir) ? 'alive' : 'dead';
}

/**
 * Serialize dead-lock reaping across concurrent supervised launches so a second waiter
 * cannot delete a lock freshly acquired by the first waiter.
 */
export function reapDeadProfileLock(agentDir, options = {}) {
  const guardDir = path.join(agentDir, 'server', 'owner.takeover.lock');
  const now = options.now ?? Date.now;
  const staleMs = options.guardStaleMs ?? TAKEOVER_GUARD_STALE_MS;
  let acquired = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(guardDir);
      acquired = true;
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') return false;
      if (attempt === 0) {
        try {
          if (now() - statSync(guardDir).mtimeMs > staleMs) {
            rmSync(guardDir, { recursive: true, force: true });
            continue;
          }
        } catch { /* guard vanished or unreadable */ }
      }
      return false;
    }
  }
  if (!acquired) return false;
  try {
    if (lockOwnerState(agentDir, options) !== 'dead') return false;
    try {
      rmSync(ownerLockPath(agentDir), { recursive: true, force: true });
      rmSync(ownerPidPath(agentDir), { force: true });
      return true;
    } catch {
      return false;
    }
  } finally {
    try { rmSync(guardDir, { recursive: true, force: true }); } catch { /* transient Windows lock */ }
  }
}

// Watch parents so atomic replacements survive. If a home has not been created yet,
// follow its nearest existing ancestor until the actual settings directory appears.
export function watchResidentFiles(residents, onError, env = process.env, paths = defaultPaths()) {
  const watchers = new Map();
  let pending, timer, closed = false, again = false;
  function follow(profiles) {
    const files = [registryPath(env), paths.service, ...profiles.map(p => path.join(p.home, 'settings.json'))];
    if (process.platform === 'darwin') files.push(paths.legacyPlist);
    const wanted = new Set();
    for (const file of files) {
      let target = path.resolve(file);
      while (path.dirname(target) !== target) {
        const dir = path.dirname(target);
        if (!watchers.has(target)) {
          try {
            const name = path.basename(target);
            const key = target;
            const watcher = watch(dir, { persistent: false }, (_, changed) => {
              if (!changed || changed === name || changed === path.basename(dir)) schedule();
            });
            watcher.on('error', () => { watcher.close(); watchers.delete(key); schedule(); });
            watchers.set(key, watcher);
          } catch (error) {
            if (error.code !== 'ENOENT') break; // Slow safety pass covers unsupported filesystems.
            target = dir;
            continue;
          }
        }
        wanted.add(target);
        break;
      }
    }
    for (const [key, watcher] of watchers) if (!wanted.has(key)) { watcher.close(); watchers.delete(key); }
  }
  const reconcile = companionReconciler(residents, env, follow);
  function run() {
    if (closed) return;
    if (pending) { again = true; return; }
    pending = (async () => {
      do {
        again = false;
        await reconcileHub(residents, paths).catch(onError);
        await reconcile().catch(onError);
      } while (again && !closed);
    })().finally(() => { pending = undefined; });
  }
  function schedule() {
    if (closed || timer) return;
    timer = setTimeout(() => { timer = undefined; run(); }, 75);
    timer.unref();
  }
  follow([]);
  run();
  const safety = setInterval(run, REGISTRY_POLL_MS);
  safety.unref();
  return async () => {
    closed = true;
    clearTimeout(timer); clearInterval(safety);
    await pending;
    for (const watcher of watchers.values()) watcher.close();
  };
}

/**
 * `drainGate` and `drainTimeoutMs` are test seams: a hosted engine drains through the gate its
 * runtime build ships (drain.mjs); an engine without one closes at once, as before.
 * `resident` makes this the person's resident engine: it runs the resident services (the companion
 * control tower, the scheduler, ... — resident-services.mjs), each in its own thread. The CLI sets it for
 * the person's own profile only; a test passes its own list of services, and `residentTimings`.
 */
export async function serveProfile({ agentDir, socketPath, idleMs = 60000, runtimeRoot, workerFactory, onError = console.error,
  drainGate, drainTimeoutMs, resident = false, residentTimings, log = () => {} } = {}) {
  if (!path.isAbsolute(agentDir ?? '')) throw new TypeError('agentDir must be absolute');
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  agentDir = await realpath(agentDir);
  const serverDir = path.join(agentDir, 'server');
  await mkdir(serverDir, { recursive: true, mode: 0o700 });
  const descriptorPath = path.join(serverDir, 'connection.json');
  socketPath ??= process.platform === 'win32'
    ? ['', '', '.', 'pipe', `rubato-pi-${path.basename(agentDir)}`].join('\\')
    : path.join(serverDir, 'pi.sock');
  if (!path.isAbsolute(socketPath)) throw new TypeError('socketPath must be absolute');
  // UNIX paths are limited on macOS; fail explicitly instead of silently
  // changing to a different address or taking ownership of another socket.
  if (process.platform !== 'win32' && Buffer.byteLength(socketPath) > 100) throw new Error('Socket path is too long; pass --socket with a shorter absolute path');
  let service;
  let terminalServer;
  let compromised;
  let hosted;
  let residents;
  let stopRegistry;
  // Keep frequent heartbeats but allow slow cold starts to survive transient I/O
  // failures and competing lock attempts while importing and validating the runtime.
  const lockPath = ownerLockPath(agentDir);
  const pidFile = ownerPidPath(agentDir);
  let lockIdentity;
  const clearOwnerPid = async () => {
    try {
      const record = parseOwnerPidRecord(readFileSync(pidFile, 'utf8'));
      if (
        record &&
        record.pid === process.pid &&
        (!lockIdentity || (record.lockIno === lockIdentity.ino && record.lockBirthNs === lockIdentity.birthNs))
      ) {
        await rm(pidFile, { force: true });
      }
    } catch { /* already gone */ }
  };
  const release = await lockfile.lock(agentDir, { lockfilePath: lockPath,
    stale: perfProfile().ownerStaleMs, update: 5000, retries: 0,
    onCompromised(error) {
      compromised = error; onError(error);
      void (async () => { await stopRegistry?.(); await residents?.close(); hosted?.sessionLink.close(); await terminalServer?.close(); await service?.close(); })().catch(onError);
    } });
  try {
    lockIdentity = lockIdentityFromStat(await stat(lockPath, { bigint: true }));
    await writeOwnerPidAtomic(pidFile, { pid: process.pid, lockIno: lockIdentity.ino, lockBirthNs: lockIdentity.birthNs });
  } catch (error) {
    await release().catch(() => {});
    throw error;
  }
  try {
    let previous;
    try { previous = await readDescriptor(descriptorPath); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (compromised) throw compromised;
    if (runtimeRoot && workerFactory) throw new TypeError('Choose an engine build or an explicit worker factory, not both');
    hosted = runtimeRoot ? await (await import('./hosted-runtime.mjs')).loadHostedRuntime({ runtimeRoot, agentDir }) : undefined;
    // Only the engine holding the profile lock may bootstrap shared config.
    // Five simultaneous frontends must not truncate/read each other's JSON.
    if (hosted && !sessionDefaultsLookCurrent(agentDir)) ensureSessionDefaults(agentDir);
    const workerOptions = hosted ? await hosted.createWorkerOptions() : undefined;
    const sessionsDir = path.join(agentDir, 'sessions');
    service = await startSessionServer({ sessionsDir, socketPath,
      // Only the lock holder writes it, like the descriptor.
      sessionIndexPath: path.join(serverDir, 'session-index.json'),
      threadRequestsPath: path.join(serverDir, 'thread-requests.json'),
      serverId: previous?.serverId ?? randomUUID(), idleMs, onError, log, sessionLink: hosted?.sessionLink,
      SessionManager: hosted?.SessionManager, readCatalogue: hosted?.catalogue,
      onBeforeCatalogueProbe: () => {
        if (hosted && !sessionDefaultsLookCurrent(agentDir)) ensureSessionDefaults(agentDir);
      },
      onStopCompanionServices: async (companionId) => (residents ? await residents.removeCompanion(companionId) : []),
      workerFactory: workerFactory ?? (hosted ? ((metadata, creation) => new SessionWorker(metadata, workerOptions(metadata, creation))) : ((metadata) => new RpcWorker(metadata, {
        env: { RUBATO_PI_CODING_AGENT_DIR: agentDir },
      }))),
    });
    hosted?.bindHost(service.host);
    hosted?.sessionLink.bind({ hostedSearch: true, host: service.host, sessionsDir, socketPath, serverId: service.serverId, onError,
      externalFollowStore: externalFollowStore(path.join(serverDir, 'external-follow.json')),
      ...(resident ? { followStores: Object.fromEntries(listCompanions().map((profile) =>
        [profile.id, followingStore(companionEnv(profile.id))])),
        // A companion registered while the engine runs keeps its followed work across restarts too.
        followStoreFor: (id) => listCompanions().some((profile) => profile.id === id) ? followingStore(companionEnv(id)) : undefined } : {}) });
    if (compromised) throw compromised;
    const descriptor = { version: 1, serverId: service.serverId, socketPath };
    if (hosted) {
      const { startTerminalServer } = await import('./terminal-server.mjs');
      terminalServer = await startTerminalServer({ socketPath: socketPath + '.tty', host: service.host, descriptor,
        api: await hosted.loadTerminalApi(), onError });
      descriptor.terminalSocketPath = terminalServer.socketPath;
      descriptor.runtimeRoot = await realpath(runtimeRoot);
      descriptor.externalLeadTools = true;
    }
    const temporary = `${descriptorPath}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(descriptor, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, descriptorPath);
    // Claim what the previous engine left to resume BEFORE resident services (including the
    // scheduler) start, so every queued session reports `resuming: true` from the first directory
    // scan until resumeAfterRestart finishes with it.
    const resumeFile = resumeFilePath(serverDir);
    const pendingResume = await takeResumeFile(resumeFile).catch((error) => { onError(error); return []; });
    if (pendingResume.length > 0) service.host.setResuming(pendingResume.map((item) => item.sessionId));
    // The resident services run beside the conversations, each in its own thread: one failing is
    // started again and never stops the engine (resident-services.mjs).
    if (resident) {
      const sessionLink = hosted?.sessionLink;
      const host = sessionLink ? {
        notice: (args) => sessionLink.notice(args),
        wake: (args) => sessionLink.wake(args),
        channel: (args) => {
          if (typeof sessionLink.channel !== 'function') throw new Error('This engine build cannot deliver channel messages');
          return sessionLink.channel(args);
        },
      } : {};
      // Only invoke workers that already own their home. Registry reconciliation
      // handles disable/remove/replacement. No private record crosses the worker
      // boundary and a long run cannot delay the next tick for other profiles.
      host.dreamHomes = () => residents.status().filter(item => item.status === 'running' &&
        (item.name === 'companion-dream' || item.name.startsWith('companion-dream:'))).map(item => item.name);
      host.checkDreamHome = (name) => {
        if (!host.dreamHomes().includes(name)) return;
        return residents.call(name, 'check');
      };
      const services = Array.isArray(resident) ? resident : residentServices();
      const profile = perfProfile();
      const effectiveTimings = Array.isArray(resident)
        ? residentTimings
        : {
            heapMb: profile.residentHeapMb,
            initialDelayMs: profile.residentInitialDelayMs,
            staggerMs: profile.residentStaggerMs,
            ...residentTimings,
          };
      residents = startResidentServices({ services,
        context: { agentDir, socketPath, serverId: service.serverId }, host, onError, log, timings: effectiveTimings });
      // A companion made in the app while the engine runs: its services start here, no restart needed.
      // A companion removed from the registry stops its services here too, no restart needed.
      if (!Array.isArray(resident)) stopRegistry = watchResidentFiles(residents, onError);
      // The companion's telegram_send queues through the messenger service (harness/companion/messenger).
      if (sessionLink?.attachTelegram && services.some((entry) => entry.name === 'messenger' || entry.name.startsWith('messenger:'))) {
        sessionLink.attachTelegram((args) => {
          const profileId = service.host.directory.value.sessions.find((item) => item.sessionId === args.sessionId)?.companionId;
          return residents.call(companionServiceName('messenger', profileId), 'send', args);
        });
      }
    }
    // What the previous engine was running when a restart closed it (drain.mjs).
    const resumed = resumeAfterRestart({
      descriptor,
      sessions: pendingResume,
      onSessionDone: (sessionId) => service.host.clearResuming(sessionId),
      onError,
    }).catch((error) => { onError(error); return []; });
    const gate = drainGate ?? await hosted?.loadDrainGate();
    let closing;
    // Which close step is running, for the log when a stopped engine does not end (engine-stop.mjs).
    let closingStep;
    const drainStop = new AbortController();
    return { ...service, descriptorPath, descriptor, resumed, residents,
      get closingStep() { return closingStep === 'session server' ? service.closingStep ?? closingStep : closingStep; },
      close: ({ drain = false } = {}) => closing ??= (async () => {
      // The services stop first, so none starts new work while the engine drains.
      closingStep = 'resident services';
      await stopRegistry?.();
      await residents?.close().catch(onError);
      // A restart lets running work reach the gate first; a second stop signal ends the wait.
      if (drain && !compromised) {
        closingStep = 'resume of the previous restart';
        await Promise.race([resumed, new Promise((resolve) => setTimeout(resolve, 10_000).unref?.())]);
        closingStep = 'drain';
        await drainForRestart({ host: service.host, gate, resumeFile, signal: drainStop.signal, onError,
          ...(drainTimeoutMs === undefined ? {} : { timeoutMs: drainTimeoutMs }) }).catch(onError);
      }
      hosted?.sessionLink.close();
      try {
        closingStep = 'terminal server'; await terminalServer?.close();
        closingStep = 'session server'; await service.close();
      } finally { closingStep = 'profile lock'; if (!compromised) { await clearOwnerPid(); await release(); } }
      closingStep = 'closed';
    })(), stopDraining: () => drainStop.abort() };
  } catch (error) {
    await stopRegistry?.();
    await residents?.close().catch(() => {});
    hosted?.sessionLink.close();
    await terminalServer?.close().catch(() => {});
    await service?.close().catch(() => {});
    if (!compromised) { await clearOwnerPid(); await release().catch(() => {}); }
    throw error;
  }
}
