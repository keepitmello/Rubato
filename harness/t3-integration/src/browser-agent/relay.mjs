// This entry point is imported only by the peer-authenticated worker route, never
// by the generic browser-agent settings handler. No peer-supplied paths or commands.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectBrowsers, readBrowserAgentSettings, VALID_THINKING_LEVELS } from '../../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs';
import { BROWSER_AGENT, researchArtifacts, researchJobs } from '../../../pi-runtime/features/media-tools/src/research/jobs.mjs';

const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(value);
function validate(params) {
  if (!params || typeof params.prompt !== 'string' || !params.prompt.trim() || params.prompt.length > 32_000 ||
      Object.entries(params).some(([key, value]) => !['prompt', 'account', 'profile', 'tier', 'effort', 'model', 'continue_id'].includes(key) ||
        typeof value !== 'string' || value.includes('\0') || (key !== 'prompt' && value.length > 2048)) ||
      (params.tier !== undefined && !['main', 'light'].includes(params.tier)) ||
      (params.effort !== undefined && ![...VALID_THINKING_LEVELS, 'ultrabrowse'].includes(params.effort)) ||
      (params.continue_id !== undefined && !uuid(params.continue_id))) {
    throw new Error('Invalid browser task. Remote workers do not accept host or path overrides.');
  }
}

export function createBrowserWorker({ detect = detectBrowsers, settings = readBrowserAgentSettings, createJobs = researchJobs } = {}) {
  const active = new Map();
  return async function handle(root, sessionId, input) {
    const { action, scope, id, params } = input;
    if (action === 'probe' || action === 'start') {
      const installed = detect();
      const preferred = settings().effectiveBackend;
      const backend = installed[preferred] ? preferred : installed.ego ? 'ego' : installed.aside ? 'aside' : null;
      if (action === 'probe') return { backend, installed };
      if (!backend || (input.backend !== backend && !(params?.continue_id && input.backend === 'ego' && installed.ego))) {
        throw new Error('Requested browser is unavailable on this peer. Check browser status.');
      }
      validate(params);
    }
    if (!['start', 'status', 'cancel'].includes(action) || !uuid(scope) || (action !== 'start' && !uuid(id))) throw new Error('Invalid browser worker reference.');
    const owner = createHash('sha256').update(`${sessionId}:${scope}`).digest('hex');
    const path = join(root, 'browser-relay', `${owner}.jsonl`);
    const dir = join(researchArtifacts(path), action === 'start' ? '' : id);
    const final = join(dir, 'final.json');
    if (action !== 'start' && !existsSync(join(dir, 'job.json'))) throw new Error('Browser job not found for this link.');
    if (action === 'status' && existsSync(final)) {
      const { ok, error, stopped, shutdownConfirmed, model, effortSetting, tier, sessionId: asideId } = JSON.parse(readFileSync(final, 'utf8'));
      return { status: 'finished', result: { ok, error, stopped, shutdownConfirmed, model, effortSetting, tier, sessionId: asideId,
        ...(ok && { answer: readFileSync(join(dir, 'response.md'), 'utf8') }) } };
    }
    let jobs = active.get(path);
    if (!jobs) {
      jobs = createJobs({ browserHost: true });
      active.set(path, jobs);
      jobs.open(path, () => { if (!jobs.active) active.delete(path); });
    }
    if (action === 'status') return { status: 'running' };
    if (action === 'cancel') {
      const { status, shutdownConfirmed } = await jobs.stop(id);
      return { status, shutdownConfirmed };
    }
    try {
      const job = await jobs.submit(path, BROWSER_AGENT, params, researchArtifacts(path), undefined, undefined, undefined, input.backend);
      return { id: job.id };
    } catch (error) {
      if (!jobs.active) active.delete(path);
      throw error;
    }
  };
}

export const runBrowserWorker = createBrowserWorker();
