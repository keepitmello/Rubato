// Settings > Models > Computer use: server half for choosing per-tier models and reasoning effort
// for the isolated macOS Cua Driver worker. Persists to ~/.rubato/computer-use.json via
// media-tools/src/research/computer-use-config.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  ComputerUseSettingsError,
  VALID_COMPUTER_USE_TIERS,
  VALID_THINKING_LEVELS,
  readComputerUseSettings,
  writeComputerUseSettings,
} from '../../../pi-runtime/features/media-tools/src/research/computer-use-config.mjs';

function hasExecutable(name, { platform = process.platform, env = process.env } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (platform !== 'win32') {
    const localBin = path.join(home, '.local', 'bin', name);
    if (existsSync(localBin)) return true;
  } else {
    const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    if (existsSync(path.join(localAppData, 'cua-driver', `${name}.exe`))) return true;
    if (existsSync(path.join(home, '.local', 'bin', `${name}.exe`))) return true;
  }
  const checker = platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(checker, [name], { stdio: 'ignore', timeout: 3_000, env, windowsHide: true });
  return result.status === 0;
}

export function createComputerUseService({
  configPath,
  platform = process.platform,
  env = process.env,
  detectInstalled,
} = {}) {
  const probeInstalled = detectInstalled ?? (() => ({
    cuaDriver: platform === 'darwin'
      ? (existsSync('/Applications/CuaDriver.app') || hasExecutable('cua-driver', { platform, env }))
      : hasExecutable('cua-driver', { platform, env }),
  }));

  function buildStatus(settings) {
    return {
      ...settings,
      platform,
      validTiers: [...VALID_COMPUTER_USE_TIERS],
      validThinkingLevels: [...VALID_THINKING_LEVELS],
      installed: probeInstalled(),
    };
  }

  return {
    async handle(action, input = {}) {
      if (action === 'status') {
        return buildStatus(readComputerUseSettings({ configPath, platform, env }));
      }
      if (action === 'update') {
        const updated = writeComputerUseSettings(input, { configPath, platform, env });
        return buildStatus(updated);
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
