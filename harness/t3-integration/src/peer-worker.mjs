// This entry point is imported only by the peer-authenticated worker route, never
// by the generic browser-agent settings handler. No peer-supplied paths or commands.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { workers, workerCapabilities } from '../../pi-runtime/features/media-tools/src/research/worker-capabilities.mjs';
import { researchArtifacts, researchJobs, workerMetadata } from '../../pi-runtime/features/media-tools/src/research/jobs.mjs';

const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(value);
export function createPeerWorker({ probe = workerCapabilities, createJobs = researchJobs } = {}) {
  const active = new Map();
  return async function handle(root, sessionId, input) {
    const { action, scope, id, name, params } = input;
    if (!sessionId) throw new Error('Missing worker owner.');
    if (action === 'probe') return { capabilities: probe() };
    if (!['start', 'status', 'cancel'].includes(action) || !uuid(scope) || (action !== 'start' && !uuid(id))) throw new Error('Invalid worker reference.');
    if (action === 'start') {
      const worker = workers.get(name);
      if (!worker || !input.backend || probe()[name] !== input.backend) throw new Error('Requested worker is unavailable.');
    }
    const owner = createHash('sha256').update(`${sessionId}:${scope}`).digest('hex');
    const path = join(root, 'peer-worker', `${owner}.jsonl`);
    const dir = join(researchArtifacts(path), action === 'start' ? '' : id);
    const final = join(dir, 'final.json');
    if (action !== 'start' && !existsSync(join(dir, 'job.json'))) throw new Error('Worker job not found for this link.');
    if (action === 'status' && existsSync(final)) {
      const saved = JSON.parse(readFileSync(final, 'utf8'));
      const result = workerMetadata(saved);
      if (saved.receipt && existsSync(join(dir, 'result.json'))) {
        const receipt = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
        const fields = ['id', 'quality', 'backend', 'conversationUrl', 'modelSlug', 'modelOk', 'ok', 'status', 'completedAt'];
        result.receipt = Object.fromEntries(fields.map(key => [key, receipt[key]]));
      }
      if (result.ok) result.answer = readFileSync(join(dir, 'response.md'), 'utf8');
      return { status: 'finished', result };
    }
    let jobs = active.get(path);
    if (!jobs) {
      jobs = createJobs({ workerHost: true, notifyMirror: null });
      active.set(path, jobs);
      jobs.open(path, () => { if (!jobs.active) active.delete(path); });
    }
    if (action === 'status') return { status: 'running' };
    if (action === 'cancel') {
      const { status, shutdownConfirmed } = await jobs.stop(id);
      return { status, shutdownConfirmed };
    }
    try {
      const job = await jobs.submit(path, name, params, researchArtifacts(path), undefined, undefined, undefined, input.backend);
      return { id: job.id };
    } catch (error) {
      if (!jobs.active) active.delete(path);
      throw error;
    }
  };
}

export const runPeerWorker = createPeerWorker();
