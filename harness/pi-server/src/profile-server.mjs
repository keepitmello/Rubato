import { mkdir, rename, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { startSessionServer } from './host.mjs';
import { RpcWorker } from './rpc-worker.mjs';
import { SessionWorker } from './session-worker.mjs';
import { readDescriptor } from './descriptor.mjs';
import { drainForRestart, resumeAfterRestart, resumeFilePath, takeResumeFile } from './drain.mjs';
import { ensureSessionDefaults, sessionDefaultsLookCurrent } from '../../rubato-pi/src/session-defaults.mjs';
import { REGISTRY_POLL_MS, companionReconciler, residentServices, startResidentServices } from './resident-services.mjs';
import { followingStore } from '../../companion/companion.mjs';
import { externalFollowStore } from './external-follow.mjs';
import { companionEnv, companionServiceName, listCompanions } from '../../companion/registry.mjs';
export { readDescriptor } from './descriptor.mjs';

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
  let registryWatch, reconciling;
  // 서버가 kill -9 로 죽으면 락은 stale 로 넘어갈 때까지 남고, 그 창이 그대로
  // 앱의 복구 지연이 된다. 실측 41초. 살아있는 서버는 update 마다 mtime 을 새로
  // 찍으므로 stale 은 update 의 세 배면 충분하다.
  const release = await lockfile.lock(agentDir, { lockfilePath: path.join(serverDir, 'owner.lock'),
    stale: 15000, update: 5000, retries: 0,
    onCompromised(error) {
      compromised = error; onError(error);
      void (async () => { await residents?.close(); hosted?.sessionLink.close(); await terminalServer?.close(); await service?.close(); })().catch(onError);
    } });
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
      residents = startResidentServices({ services,
        context: { agentDir, socketPath, serverId: service.serverId }, host, onError, log, timings: residentTimings });
      // A companion made in the app while the engine runs: its services start here, no restart needed.
      // A companion removed from the registry stops its services here too, no restart needed.
      if (!Array.isArray(resident)) {
        const reconcile = companionReconciler(residents);
        registryWatch = setInterval(() => {
          reconciling = reconcile().catch(onError);
        }, REGISTRY_POLL_MS);
        registryWatch.unref?.();
      }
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
      clearInterval(registryWatch);
      await reconciling;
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
      } finally { closingStep = 'profile lock'; if (!compromised) await release(); }
      closingStep = 'closed';
    })(), stopDraining: () => drainStop.abort() };
  } catch (error) {
    await residents?.close().catch(() => {});
    hosted?.sessionLink.close();
    await terminalServer?.close().catch(() => {});
    await service?.close().catch(() => {});
    if (!compromised) await release().catch(() => {});
    throw error;
  }
}
