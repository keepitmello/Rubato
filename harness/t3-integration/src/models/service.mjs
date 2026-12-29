// Settings > Models: server half for the agent allocation (~/.rubato/agent-allocation.json, owned by
// pi-runtime/features/session-link/agent-allocation.mjs).
// Dream settings keep their own config file. Only the defaults notice/actions are shared.
import {
  readAllocation,
  writeAllocation,
} from '../../../pi-runtime/features/session-link/agent-allocation.mjs';
import {
  imageGenSettingsStatus,
  updateImageGenSettings,
} from '../../../pi-runtime/features/media-tools/src/imagegen/credentials.js';
import { clearDreamDefaults, dreamDefaultsPlan, readUserDreamConfig } from '../memory/dream-config.mjs';

export function createModelsService({ allocationPath, connected, env = process.env } = {}) {
  const options = { env, configPath: allocationPath, connected };
  function inspect() {
    const status = readAllocation(options);
    let dreamDocument, dreamEdits = [];
    try {
      dreamDocument = readUserDreamConfig(env);
      dreamEdits = dreamDefaultsPlan(dreamDocument, status.defaultsUpdate);
    } catch { /* An unreadable/invalid config is not a safe Dream adoption target. */ }
    const targets = { allocation: status.defaultsUpdate.available, dream: dreamEdits.length > 0 };
    return {
      status: {
        ...status,
        defaultsUpdate: { ...status.defaultsUpdate, available: targets.allocation || targets.dream, targets },
      },
      dreamDocument,
      dreamEdits,
    };
  }
  return {
    async handle(action, input = {}) {
      if (action === 'allocation-status') {
        return inspect().status;
      }
      if (action === 'allocation-update') {
        const { status, dreamDocument, dreamEdits } = inspect();
        const { available, targets } = status.defaultsUpdate;
        const adopting = input?.adoptDefaults === true && input.reset !== true;
        const defaultsAction = adopting || input?.dismissDefaultsUpdate === true || input?.acknowledgeDefaultsVersion !== undefined;
        if (defaultsAction && status.configError) {
          throw new Error(`Agent allocation file is ${status.configError} (${status.configPath}).`);
        }
        // The page also exposes a manual allocation-only reset when no update is pending.
        const defaultsTargets = { ...targets, allocation: targets.allocation || (!available && status.hasCustomSeats) };
        if (adopting && !available && !defaultsTargets.allocation) return status;
        if (adopting && targets.dream) clearDreamDefaults(dreamDocument, dreamEdits);
        writeAllocation(input, { ...options, defaultsTargets });
        return inspect().status;
      }
      if (action === 'images-status') {
        return imageGenSettingsStatus({ env });
      }
      if (action === 'images-save') {
        return updateImageGenSettings(input, { env });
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
