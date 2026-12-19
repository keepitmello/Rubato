// Settings > Models > Computer use: server half for platform/installation status of the isolated
// Cua Driver worker. Model and effort selection live in Settings > Models > Agent allocation
// (workerMain / workerLight).
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  ComputerUseSettingsError,
  readComputerUseSettings,
} from '../../../pi-runtime/features/media-tools/src/research/computer-use-config.mjs';

export const CUA_APP = '/Applications/CuaDriver.app';
export const CUA_APP_BIN = `${CUA_APP}/Contents/MacOS/cua-driver`;

export function resolveCuaDriverBin({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (platform === 'darwin' && exists(CUA_APP_BIN)) return CUA_APP_BIN;
  const win = platform === 'win32';
  const dirs = [env.CUA_DRIVER_RS_INSTALL_DIR, env.CUA_DRIVER_BIN_DIR];
  if (win) {
    const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    dirs.push(
      path.join(localAppData, 'Programs', 'Cua', 'cua-driver', 'bin'),
      path.join(env.CUA_DRIVER_RS_HOME ?? path.join(home, '.cua-driver'), 'packages', 'current'),
      path.join(localAppData, 'cua-driver'),
    );
  }
  dirs.push(path.join(home, '.local', 'bin'), ...(env.PATH ?? env.Path ?? '').split(win ? ';' : ':'));
  return dirs.filter(Boolean).map(dir => path.join(dir, win ? 'cua-driver.exe' : 'cua-driver')).find(exists);
}

export function anonymousDiagnostics(input, usage, platform) {
  const count = (n, unit, max) => Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n / unit)) : null;
  const grant = value => ['granted', 'denied'].includes(value) ? value : 'unknown';
  const codes = ['app_not_running', 'driver_missing', 'daemon_unavailable', 'accessibility_required', 'screen_recording_required',
    'target_ambiguous', 'approval_rejected', 'approval_expired', 'target_changed', 'execution_timeout', 'provider_unavailable', 'delivery_uncertain'];
  return {
    schema: 1, platform: ['darwin', 'win32'].includes(platform) ? platform : 'other', nodeMajor: Number(process.versions.node.split('.')[0]),
    driver: typeof input?.version === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(input.version) ? input.version : null,
    accessibility: grant(input?.accessibility), screenRecording: grant(input?.screenRecording),
    duplicate: input?.diagnostics?.duplicate === true, bundleMismatch: input?.diagnostics?.bundleMismatch === true,
    turns: count(usage?.turns, 1, 25), seconds: count(usage?.elapsed, 1000, 3600),
    thousandsOfTokens: count(usage?.processed, 1000, 250), errorCode: codes.includes(usage?.code) ? usage.code : null,
  };
}

export function createComputerUseService({
  configPath,
  platform = process.platform,
  env = process.env,
  detectInstalled,
} = {}) {
  const probeInstalled = detectInstalled ?? (() => ({
    cuaDriver: Boolean(resolveCuaDriverBin({ platform, env })),
  }));

  function buildStatus(settings) {
    return {
      ...settings,
      platform,
      installed: probeInstalled(),
    };
  }

  return {
    async handle(action, input = {}) {
      if (action === 'diagnostics') {
        let usage;
        try { usage = JSON.parse(readFileSync(path.join(env.HOME ?? env.USERPROFILE ?? homedir(), '.rubato/desktop-usage.json'), 'utf8')); }
        catch { /* No previous job. */ }
        return anonymousDiagnostics(input, usage, platform);
      }
      if (action === 'status') {
        return buildStatus(readComputerUseSettings({ configPath, platform, env }));
      }
      throw new ComputerUseSettingsError('unknown-action', `Unknown computer-use action: ${action}`, undefined, 404);
    },
  };
}

export async function handleComputerUseRequest(service, request) {
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input = {};
  if (request.method === 'POST') {
    try {
      input = await request.json();
    } catch {
      return Response.json(
        { error: { code: 'bad-request', message: 'Request body must be JSON.' } },
        { status: 400 },
      );
    }
  } else if (request.method === 'GET') {
    input = Object.fromEntries(new URL(request.url).searchParams);
  } else {
    return Response.json(
      { error: { code: 'method', message: 'Use GET or POST.' } },
      { status: 405 },
    );
  }
  try {
    return Response.json(await service.handle(action, input));
  } catch (error) {
    const known = error instanceof ComputerUseSettingsError;
    const status = known ? error.status : 500;
    const code = known ? error.code : 'failed';
    return Response.json(
      { error: { code, message: error instanceof Error ? error.message : String(error) } },
      { status },
    );
  }
}

let shared;
export function computerUseService() {
  shared ??= createComputerUseService();
  return shared;
}
