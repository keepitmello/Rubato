// Settings > General > Browser agent: server half for choosing between Aside and ego (lite).
// Persists to ~/.rubato/browser-agent.json via media-tools/src/research/browser-agent-config.mjs
// so both Pi sessions and the desktop UI share the exact same config and platform rules.
import { callBrowserRelay, discoverBrowserPeer } from '../../../pi-runtime/features/media-tools/src/research/browser-relay.mjs';
import {
  BrowserAgentSettingsError,
  VALID_BACKENDS,
  detectBrowsers, needsBrowserPeer,
  readBrowserAgentSettings,
  writeBrowserAgentSettings,
} from '../../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs';

export function createBrowserAgentService({
  configPath,
  platform = process.platform,
  env = process.env,
  detectInstalled,
  relay = input => callBrowserRelay(input, undefined, env),
} = {}) {
  async function buildStatus(settings) {
    const installed = detectInstalled ? detectInstalled() : detectBrowsers({ platform, env });
    const status = { ...settings, platform, validBackends: [...VALID_BACKENDS], installed };
    if (settings.configError === 'invalid-peer') return { ...status, relayError: 'Invalid browser remotePeer. Set a linked environment ID or null.' };
    if (!needsBrowserPeer(settings, { platform, installed })) return status;
    try {
      const { peer, peers } = await discoverBrowserPeer(settings.remotePeer, relay);
      return { ...status, effectiveBackend: peer.backend, remote: peer, peers };
    } catch (error) {
      return { ...status, relayError: error.message };
    }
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
