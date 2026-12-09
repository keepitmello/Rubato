// Settings > General > About, server half. The T3 server loads this module from
// the Rubato checkout (next to bridge.mjs): the checkout that runs the sessions
// is the one whose version the page shows and whose `rubato restart` it runs.
//
//   version   the checkout's commit, the pinned stock Pi, T3's upstream pin
//   check     rubato update --check (via gui-update.mjs) and what the update brings
//   restart   `rubato restart` through the one-shot updater (gui-update.mjs), detached:
//             it restarts the engine and reloads the app when its code changed
//   restart-app  a paired phone explicitly asks the desktop app to quit and reopen (in a packaged
//             app, on macOS or Windows, through RubatoRemoteRestart.ts)
//   update-app  a paired phone asks a packaged app (macOS or Windows) to install the newest
//             release: the app's own updater checks, downloads, drains and reopens into it
//             (RubatoReleaseUpdater.ts updateNow), through the same request file as restart-app
//   restart-status  that job's result, so the page can tell a failed restart, and what a
//             running job waits on (its build, or running work finishing); in a packaged app also
//             the app updater's live state (updater.json). update-status answers the same
//   restart-now     the running update or restart stops waiting for running work and
//             restarts the engine at once (gui-update.mjs requestNow)
//   android   the newest Android app this desktop can hand a paired phone: the one this machine
//             built last (mobile/build-android.sh: Rubato.apk and Rubato.json), or the one the
//             matching Rubato release carries (android-release.mjs), whichever has the higher
//             versionCode. A phone running an older one offers to install it
//   android-apk  that APK itself (GET), for the phone to download and open in Android's installer
//
// Updating is not here: the desktop updater owns it (token, ready handshake, the
// in-app confirm), and the page asks it over IPC.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync, openSync, closeSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { androidReleaseSource, readAndroidBuild } from './android-release.mjs';
import { getMobileApkInfo, getMobileSetupStatus, installTailscale, openTailscaleApp } from './mobile-setup.mjs';
import { findBundleDir, readBundleManifest } from '../../../rubato-pi/src/runtime-paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');
const integration = path.resolve(here, '..', '..');
const CHANGES_SHOWN = 20;
/** Where a phone's restart of a packaged app meets the app; RubatoRemoteRestart.ts reads the same place. */
export function remoteRestartDirectory(env = process.env) {
  return path.join(env.HOME || env.USERPROFILE || homedir(), '.rubato-pi', 'app-restart');
}
/** RubatoRemoteRestart.ts drops a request older than this; so does the status here. */
const REMOTE_RESTART_REQUEST_MAX_AGE_MS = 60_000;
function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; }
}
function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 2) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}
/** How long the phone's `android` check waits for the release before it answers with what is verified. */
export const ANDROID_RELEASE_WAIT_MS = 10_000;

export class AppRequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * runner: the updater's entry, given `restart TOKEN APP_PID`. appPid: the desktop app
 * this server runs under, 0 when there is none.
 * @param {{ env?: NodeJS.ProcessEnv, root?: string, runner?: readonly string[], appPid?: number,
 *   checkForUpdate?: (options: { root: string, env: NodeJS.ProcessEnv }) => Promise<{ available: boolean, revision?: string, commits?: number }> }} [options]
 */
export function createAppService(options = {}) {
  const env = options.env ?? process.env;
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const root = options.root ?? repoRoot;
  const usesDefaultRunner = !options.runner;
  const runner = options.runner ?? ['/bin/bash', path.join(integration, 'gui-update.sh')];
  // The desktop app starts this server as Electron in Node mode. That is the app
  // the restart replaces; anywhere else (a remote server) there is none.
  const appPid = options.appPid ?? (env.ELECTRON_RUN_AS_NODE === '1' ? process.ppid : 0);
  // The app is often launched from the Dock/Start menu with a minimal PATH.
  const childEnv = { ...env };
  if (process.platform === 'win32') {
    const pathKey = Object.keys(childEnv).find((key) => key.toUpperCase() === 'PATH') ?? 'Path';
    const parts = String(childEnv[pathKey] ?? '').split(path.delimiter).filter(Boolean);
    const seen = new Set(parts.map((entry) => entry.toLowerCase()));
    for (const dir of [path.join(home, '.bun', 'bin'), path.join(home, '.rubato', 'bin'), path.join(home, '.local', 'bin')]) {
      if (!seen.has(dir.toLowerCase())) parts.push(dir);
    }
    childEnv[pathKey] = parts.join(path.delimiter);
  } else {
    childEnv.PATH = [
      path.join(home, '.bun', 'bin'), path.join(home, '.local', 'share', 'vite-plus', 'bin'), path.join(home, '.local', 'bin'),
      '/opt/homebrew/bin', '/usr/local/bin', env.PATH ?? '/usr/bin:/bin',
    ].join(path.delimiter);
  }

  function git(args, timeout = 5000) {
    return new Promise((resolve) => {
      execFile('git', ['-C', root, ...args], { env: childEnv, timeout, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) => {
        resolve(error ? null : String(stdout).trim());
      });
    });
  }

  function readText(file) {
    try { return readFileSync(file, 'utf8'); } catch { return null; }
  }

  async function piVersion() {
    try {
      const module = await import(pathToFileURL(path.join(root, 'harness', 'pi-runtime', 'pi-version.mjs')).href);
      return typeof module.PI_VERSION === 'string' ? module.PI_VERSION : null;
    } catch { return null; }
  }

  // A packaged app has no checkout: its build is what bundle.json says (rubato-pi runtime-paths.mjs).
  const bundleDir = options.bundleDir !== undefined ? options.bundleDir : findBundleDir({ env });
  let manifest = null;
  if (bundleDir) { try { manifest = readBundleManifest(bundleDir); } catch { manifest = null; } }

  async function version() {
    if (manifest) {
      return {
        revision: manifest.commit, short: manifest.commit.slice(0, 9), subject: null, committedAt: manifest.builtAt,
        branch: null, localChanges: 0, pi: await piVersion(), t3: manifest.t3Commit ? manifest.t3Commit.slice(0, 9) : null,
        release: manifest.version,
      };
    }
    const [head, branch, status, pi] = await Promise.all([
      git(['log', '-1', '--format=%H%x00%h%x00%s%x00%cI']),
      git(['rev-parse', '--abbrev-ref', 'HEAD']),
      git(['status', '--porcelain', '--untracked-files=no']),
      piVersion(),
    ]);
    const [revision, short, subject, committedAt] = (head ?? '').split('\0');
    let t3 = null;
    try { t3 = JSON.parse(readText(path.join(integration, 'upstream.json')) ?? 'null')?.upstreamCommit ?? null; } catch {}
    return {
      revision: revision || null,
      short: short || null,
      subject: subject || null,
      committedAt: committedAt || null,
      branch: branch || null,
      localChanges: status === null ? null : status.split('\n').filter(Boolean).length,
      pi,
      t3: typeof t3 === 'string' ? t3.slice(0, 9) : null,
    };
  }

  async function check() {
    const checkForUpdate = options.checkForUpdate
      ?? (await updater()).checkForUpdate;
    let result;
    try { result = await checkForUpdate({ root, env: childEnv }); }
    catch (error) { throw new AppRequestError(502, 'check-failed', error instanceof Error ? error.message : String(error)); }
    if (!result.available) return { available: false, commits: 0, changes: [] };
    const log = await git(['log', `--max-count=${CHANGES_SHOWN}`, '--format=%h%x00%s%x00%cI', 'HEAD..origin/rubato/base']);
    const changes = (log ?? '').split('\n').filter(Boolean).map((line) => {
      const [short, subject, committedAt] = line.split('\0');
      return { short, subject, committedAt };
    });
    return { available: true, commits: result.commits ?? changes.length, changes };
  }

  const updater = () => import(pathToFileURL(path.join(integration, 'gui-update.mjs')).href);

  // The restart quits this app (and this server) before it reopens it, and must
  // outlive both. Detaching is not enough on macOS: the updater hands itself to
  // launchd (gui-update.mjs handOffToLaunchd). The updater's lock is the one
  // guard against a second restart or an update at the same time; checking it
  // here only turns the common case into an answer instead of a silent no-op.
  async function restart(reopenApp = false) {
    if (usesDefaultRunner && process.platform !== 'darwin')
      throw new AppRequestError(501, 'unsupported-platform', 'In-place source restart is only available on macOS.');
    if (reopenApp && (process.platform !== 'darwin' || appPid < 2))
      throw new AppRequestError(409, 'no-desktop-app', 'This connection is not managed by Rubato on a Mac.');
    const { stateDirectory, readJson, alive } = await updater();
    const directory = stateDirectory(env);
    const owner = await readJson(path.join(directory, 'lock.json'));
    if (owner && alive(owner.pid))
      throw new AppRequestError(409, 'restarting', 'An update or restart is already running.');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const log = path.join(directory, 'update.log');
    const token = randomUUID();
    // ELECTRON_RUN_AS_NODE belongs to this server alone. Handed down, it would
    // reach the bundle rebuild and anything else that runs the Electron binary.
    const { ELECTRON_RUN_AS_NODE: _serverOnly, ...restartEnv } = childEnv;
    if (reopenApp) restartEnv.RUBATO_GUI_RESTART_APP = '1';
    const fd = openSync(log, 'a', 0o600);
    try {
      const child = spawn(runner[0], [...runner.slice(1), 'restart', token, String(appPid)], {
        cwd: root, env: restartEnv, detached: true, stdio: ['ignore', fd, fd], windowsHide: true,
      });
      child.once('error', () => {});
      child.unref();
    } finally { closeSync(fd); }
    return { token, startedAt: new Date().toISOString(), log };
  }

  // The updater's last result and whether a job holds its lock. The page matches
  // the token it got from restart; a result for another token is not its answer.
  async function restartStatus() {
    const { stateDirectory, readJson, alive, jobStage, nowRequested } = await updater();
    const directory = stateDirectory(env);
    const owner = await readJson(path.join(directory, 'lock.json'));
    const result = await readJson(path.join(directory, 'result.json'));
    const busy = Boolean(owner && alive(owner.pid));
    return {
      busy,
      // The running job: what it waits on, and whether "now" was already asked.
      job: busy ? { token: owner.token ?? null, stage: (await jobStage(directory, owner.token)) ?? 'building',
        now: await nowRequested(directory, owner.token) } : null,
      result: result ? { token: result.token ?? null, kind: result.kind ?? 'update', status: result.status ?? null,
        message: result.message ?? null } : null,
      log: path.join(directory, 'update.log'),
    };
  }

  // A second press: the running job stops waiting for running work. Without a job there is
  // nothing to hurry, and the page starts one instead.
  async function restartNow() {
    const { stateDirectory, readJson, alive, requestNow } = await updater();
    const directory = stateDirectory(env);
    const owner = await readJson(path.join(directory, 'lock.json'));
    if (!owner || !alive(owner.pid) || typeof owner.token !== 'string')
      throw new AppRequestError(409, 'not-running', 'No update or restart is running.');
    await requestNow(directory, owner.token);
    return { token: owner.token };
  }

  // The last Android build on this machine, when its APK is still the one its Rubato.json describes,
  // and the release's, fetched and checked into release/ beside it (android-release.mjs).
  const androidDir = env.RUBATO_ANDROID_BUILD_DIR ?? path.join(home, '.rubato', 't3-mobile-build');
  const release = androidReleaseSource({
    cacheDir: path.join(androidDir, 'release'),
    baseUrl: options.releaseBaseUrl ?? env.RUBATO_RELEASE_BASE_URL,
    tag: options.releaseTag ?? env.RUBATO_ANDROID_RELEASE_TAG ?? (manifest ? `v${manifest.version}` : null),
    fetch: options.fetch,
  });
  // The phone's check gives up after 15 s (rubatoHttp.ts postRubato), so it waits for the release
  // this long at most; a download still running then lands for the phone's next check.
  const releaseWaitMs = options.releaseWaitMs ?? ANDROID_RELEASE_WAIT_MS;
  /** The newer of the local build and the checked release copy, after asking the release when it may be newer. */
  async function androidBuild({ waitMs = 0 } = {}) {
    const local = readAndroidBuild(androidDir);
    const refresh = release.refresh({ newerThan: local?.info.versionCode ?? -1 });
    if (waitMs > 0) {
      let timer;
      await Promise.race([refresh, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
      clearTimeout(timer);
    }
    const cached = await release.cached();
    if (cached && (!local || cached.info.versionCode > local.info.versionCode)) return cached;
    return local;
  }

  // The packaged app has no checkout for gui-update.sh to pull and rebuild: its updates belong to
  // the app's own release updater (RubatoReleaseUpdater.ts), and so does its restart. This server
  // runs as the app's child and cannot quit it, so a phone's restart or update is a request file
  // the app takes (RubatoRemoteRestart.ts), its answer a result file, and the updater's progress
  // updater.json.
  const packagedRefusal = () => {
    throw new AppRequestError(409, 'packaged-app', 'This Rubato app updates through the app itself.');
  };
  const restartDirectory = remoteRestartDirectory(env);
  const readRestart = () => [
    readJsonFile(path.join(restartDirectory, 'request.json')),
    readJsonFile(path.join(restartDirectory, 'result.json')),
  ];
  const freshRequest = (request) => typeof request?.token === 'string'
    && Date.now() - Date.parse(request.requestedAt) <= REMOTE_RESTART_REQUEST_MAX_AGE_MS;
  const runningResult = (result) => result?.status === 'running' && pidAlive(result.pid);
  /** The app updater's last state, while the app that wrote it runs. */
  const readUpdater = () => {
    const written = readJsonFile(path.join(restartDirectory, 'updater.json'));
    return written?.state && typeof written.state === 'object' && pidAlive(written.pid) ? written.state : null;
  };
  function packagedRequest(kind) {
    const [request, result] = readRestart();
    if (freshRequest(request) || runningResult(result)) {
      const running = (freshRequest(request) ? request.kind : result?.kind) === 'update' ? 'An update' : 'A restart';
      throw new AppRequestError(409, 'restarting', `${running} is already running.`);
    }
    if (kind === 'update' && readUpdater()?.phase === 'installing')
      throw new AppRequestError(409, 'restarting', 'An update is already installing.');
    mkdirSync(restartDirectory, { recursive: true, mode: 0o700 });
    const token = randomUUID();
    const startedAt = new Date().toISOString();
    const file = path.join(restartDirectory, 'request.json');
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ token, requestedAt: startedAt, kind }), { mode: 0o600 });
    renameSync(temporary, file);
    return { token, startedAt, kind, log: null };
  }
  async function packagedRestartStatus() {
    const [request, result] = readRestart();
    return {
      busy: freshRequest(request) || runningResult(result),
      job: null,
      result: result ? { token: result.token ?? null, kind: result.kind === 'update' ? 'update' : 'restart',
        status: result.status ?? null, message: result.message ?? null } : null,
      log: null,
      release: manifest.version ?? null,
      updater: readUpdater(),
    };
  }
  const sourceUpdateRefusal = () => {
    throw new AppRequestError(409, 'source-checkout', 'Run rubato update on this computer to update it.');
  };
  const actions = manifest ? {
    version, check: packagedRefusal, restart: () => packagedRequest('restart'),
    'restart-app': () => packagedRequest('restart'), 'update-app': () => packagedRequest('update'),
    'restart-status': packagedRestartStatus, 'update-status': packagedRestartStatus, 'restart-now': () => {
      throw new AppRequestError(409, 'not-running', 'No update or restart is running.');
    },
  } : {
    version, check, restart, 'restart-app': () => restart(true), 'update-app': sourceUpdateRefusal,
    'restart-status': restartStatus, 'update-status': restartStatus, 'restart-now': restartNow,
  };
  Object.assign(actions, {
    android: async () => ({ android: (await androidBuild({ waitMs: releaseWaitMs }))?.info ?? null }),
    'mobile-apk': async () => {
      const local = readAndroidBuild(androidDir) ?? (await release.cached());
      return getMobileApkInfo({
        releaseVersion: manifest?.version ?? null,
        androidInfo: local?.info ?? null,
      });
    },
    'mobile-setup': async () => {
      const local = readAndroidBuild(androidDir) ?? (await release.cached());
      return getMobileSetupStatus({
        env: childEnv,
        releaseVersion: manifest?.version ?? null,
        androidInfo: local?.info ?? null,
      });
    },
    'tailscale-install': () => installTailscale({ env: childEnv }),
    'tailscale-open': () => openTailscaleApp({ env: childEnv }),
  });
  return {
    /** The APK to send for `android-apk`, or an error the phone can show. */
    async androidApk() {
      const build = await androidBuild();
      if (!build) throw new AppRequestError(404, 'no-android-build', 'No Android build on this machine.');
      return build;
    },
    async handle(action) {
      const handler = Object.hasOwn(actions, action) ? actions[action] : undefined;
      if (!handler) throw new AppRequestError(404, 'unknown-action', `Unknown action: ${action}`);
      return handler();
    },
  };
}

export async function handleAppRequest(service, request) {
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  const postOnly = action === 'restart-app' || action === 'update-app' || action === 'tailscale-install' || action === 'tailscale-open';
  if (request.method !== 'POST' && (request.method !== 'GET' || postOnly))
    return Response.json({
      error: { code: 'method', message: postOnly ? 'Use POST.' : 'Use GET or POST.' },
    }, { status: 405 });
  try {
    if (action === 'android-apk') {
      if (request.method !== 'GET') return Response.json({ error: { code: 'method', message: 'Use GET.' } }, { status: 405 });
      const { apk, info } = await service.androidApk();
      return new Response(Readable.toWeb(createReadStream(apk)), { headers: {
        'content-type': 'application/vnd.android.package-archive', 'content-length': String(info.size),
        'content-disposition': `attachment; filename="Rubato-${info.versionCode}.apk"` } });
    }
    return Response.json(await service.handle(action));
  } catch (error) {
    const status = error instanceof AppRequestError ? error.status : 500;
    const code = error instanceof AppRequestError ? error.code : 'failed';
    return Response.json({ error: { code, message: error instanceof Error ? error.message : String(error) } }, { status });
  }
}

let shared;
/** The instance the T3 server uses. */
export function appService() {
  shared ??= createAppService();
  return shared;
}
