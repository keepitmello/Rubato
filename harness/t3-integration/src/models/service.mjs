// Settings > Models: server half for the agent allocation (~/.rubato/agent-allocation.json, owned by
// pi-runtime/features/session-link/agent-allocation.mjs) and Rubato Guide model selection (~/.rubato/guide.json).
// Browser agent, titles, dream, effort, and companion models keep their own canonical services
// and are composed together on the unified Settings > Models page.
import {
  readGuideSettings,
  writeGuideSettings,
} from '../../../pi-runtime/features/media-tools/src/guide/guide-config.mjs';
import {
  resolveDefaultGuideModel,
} from '../../../pi-runtime/features/media-tools/src/guide/rubato-guide-run.mjs';
import {
  readAllocation,
  writeAllocation,
} from '../../../pi-runtime/features/session-link/agent-allocation.mjs';

export function createModelsService({ configPath, allocationPath, connected, env = process.env } = {}) {
  function buildGuideStatus(settings) {
    return {
      ...settings,
      effectiveModel: settings.model ?? resolveDefaultGuideModel(env),
      defaultModel: resolveDefaultGuideModel(env),
    };
  }

  return {
    async handle(action, input = {}) {
      if (action === 'allocation-status') {
        return readAllocation({ env, configPath: allocationPath, connected });
      }
      if (action === 'allocation-update') {
        return writeAllocation(input, { env, configPath: allocationPath, connected });
      }
      if (action === 'guide-status') {
        return buildGuideStatus(readGuideSettings({ configPath, env }));
      }
      if (action === 'guide-update') {
        const updated = writeGuideSettings(input, { configPath, env });
        return buildGuideStatus(updated);
      }
      const err = new Error(`Unknown models action: ${action}`);
      err.status = 404;
      err.code = 'unknown-action';
      throw err;
    },
  };
}

export async function handleModelsRequest(service, request) {
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input = {};
  if (request.method === 'POST') {
    try { input = await request.json(); } catch {
      return Response.json({ error: { code: 'bad-request', message: 'Request body must be JSON.' } }, { status: 400 });
    }
  } else if (request.method === 'GET') {
    input = Object.fromEntries(new URL(request.url).searchParams);
  } else {
    return Response.json({ error: { code: 'method', message: 'Use GET or POST.' } }, { status: 405 });
  }
  try {
    return Response.json(await service.handle(action, input));
  } catch (error) {
    const status = typeof error?.status === 'number' ? error.status : 400;
    const code = typeof error?.code === 'string' ? error.code : 'failed';
    return Response.json(
      { error: { code, message: error instanceof Error ? error.message : String(error) } },
      { status },
    );
  }
}

let shared;
export function modelsService() {
  shared ??= createModelsService();
  return shared;
}
