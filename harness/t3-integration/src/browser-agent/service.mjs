// Settings > General > Browser agent: server half for choosing between Aside and ego (lite).
// Persists to ~/.rubato/browser-agent.json via media-tools/src/research/browser-agent-config.mjs
// so both Pi sessions and the desktop UI share the exact same config and platform rules.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  BrowserAgentSettingsError,
  VALID_BACKENDS,
  VALID_BROWSER_TIERS,
  VALID_THINKING_LEVELS,
  asideCliSearchDirs,
  readBrowserAgentSettings,
  writeBrowserAgentSettings,
} from '../../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs';

function hasExecutable(name, { platform = process.platform, env = process.env } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (platform !== 'win32') {
    const localBin = path.join(home, '.local', 'bin', name);
    if (existsSync(localBin)) return true;
  } else {
    if (name === 'aside') {
      for (const dir of asideCliSearchDirs({ platform, env })) {
        if (existsSync(path.join(dir, 'aside.exe'))) return true;
      }
    }
    const localBinExe = path.join(home, '.local', 'bin', `${name}.exe`);
    if (existsSync(localBinExe)) return true;
  }
  const checker = platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(checker, [name], { stdio: 'ignore', timeout: 3_000, env, windowsHide: true });
  return result.status === 0;
}

export function createBrowserAgentService({
  configPath,
  platform = process.platform,
  env = process.env,
  detectInstalled,
} = {}) {
  const probeInstalled = detectInstalled ?? (() => ({
    aside: hasExecutable('aside', { platform, env }),
    ego: hasExecutable('ego-browser', { platform, env }),
  }));

  function buildStatus(settings) {
    return {
      ...settings,
      platform,
      validBackends: [...VALID_BACKENDS],
      validTiers: [...VALID_BROWSER_TIERS],
      validThinkingLevels: [...VALID_THINKING_LEVELS],
      installed: probeInstalled(),
    };
  }

  return {
    async handle(action, input = {}) {
      if (action === 'status') {
        return buildStatus(readBrowserAgentSettings({ configPath, platform, env }));
      }
      if (action === 'update') {
        const updated = writeBrowserAgentSettings(input, { configPath, platform, env });
        return buildStatus(updated);
      }
      throw new BrowserAgentSettingsError('unknown-action', `Unknown browser-agent action: ${action}`, undefined, 404);
    },
  };
}

export async function handleBrowserAgentRequest(service, request) {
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
    const known = error instanceof BrowserAgentSettingsError;
    const status = known ? error.status : 500;
    const code = known ? error.code : 'failed';
    return Response.json(
      { error: { code, message: error instanceof Error ? error.message : String(error) } },
      { status },
    );
  }
}

let shared;
export function browserAgentService() {
  shared ??= createBrowserAgentService();
  return shared;
}
