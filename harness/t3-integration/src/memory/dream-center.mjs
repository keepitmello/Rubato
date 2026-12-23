import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSettings } from '../../../companion/companion.mjs';
import { readHealth } from '../../../companion/health.mjs';
import { companionEnv, listCompanions } from '../../../companion/registry.mjs';
import { dreamPaths, readDreamState } from '../../../companion/dream/dream.mjs';
import { resolveModels } from '../../../companion/dream/service.mjs';
import { readUserDreamConfig, selfImprovementSetting } from './dream-config.mjs';

const manual = fileURLToPath(new URL('./dream-manual.mjs', import.meta.url));
const iso = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const failed = status => ['failed', 'crashed', 'busy', 'not-due'].includes(status);

// The health ledger includes failed docs attempts; blocks.docs advances only on success.
// A GUI launch can fail before either engine writes a record (missing runtime, etc.).
function outcome(at, status, error, gui) {
  if (gui && (!iso(at) || Date.parse(gui.startedAt) > Date.parse(at))) {
    at = gui.startedAt;
    status = gui.status;
    error = failed(status) ? gui.reason : null;
  }
  return { lastAt: iso(at), lastStatus: status ?? null, error: error || (failed(status) ? status : null) };
}

export function createDreamCenter({ env, cacheDir, userPaths, readJson, alive, launch, guiState, userRunning, remote, client, bad, busy, rubato }) {
  async function localUser(layers = readUserDreamConfig(env).layers) {
    const enabled = layers.findLast(({ value }) => value?.memory?.enabled !== undefined)?.value.memory.enabled !== false;
    const ledger = await readJson(path.join(userPaths.dream, 'inputs.json'));
    const id = ledger?.lastRunId;
    const record = ledger?.lastStatus === 'failed' && typeof id === 'string' && /^user-dream-[a-z0-9.-]+$/i.test(id)
      ? await readJson(path.join(userPaths.runs, id, 'run.json')) : null;
    const gui = await guiState(userPaths.gui);
    return { enabled, running: Boolean(await userRunning()),
      ...outcome(ledger?.failedAt ?? ledger?.lastAt, ledger?.lastStatus, record?.reason, gui.last) };
  }

  async function userTarget(layers) {
    const base = { kind: 'user', title: 'Shared memory', enabled: true };
    if (!client()) return { ...base, ...await localUser(layers) };
    try { return { ...base, ...await remote({ op: 'user-dream-status' }) }; }
    catch { return { ...base, running: false, lastAt: null, lastStatus: null, error: 'Shared memory is unavailable. Reconnect the memory host.' }; }
  }

  async function companion(profile) {
    const scoped = companionEnv(profile.id, env);
    const settings = readSettings(scoped);
    const key = createHash('sha256').update(`${profile.id}\0${profile.home}`).digest('hex');
    const gui = path.join(cacheDir, 'dreams', key);
    const marker = await guiState(gui);
    const lock = await readJson(dreamPaths(scoped).lock);
    // The memory runner puts its runId on the lock. Docs uses the same lock without one.
    const active = alive(lock?.pid) ? (lock.runId ? 'companion' : 'docs') : marker.running ? marker.kind : null;
    return { scoped, settings, gui, active, marker };
  }

  async function companionTargets(profile) {
    const { scoped, settings, active, marker } = await companion(profile);
    const state = readDreamState(scoped);
    const health = readHealth(scoped).components;
    const models = await resolveModels(scoped);
    return ['companion', 'docs'].map(kind => {
      const docs = kind === 'docs';
      const entry = docs ? health.docs : health.dream;
      const at = docs ? state.blocks?.docs?.lastAt : state.lastRunAt;
      const status = docs ? (at ? 'done' : null) : state.lastStatus;
      const configured = settings.dream.docs;
      return { kind, companionId: profile.id, title: profile.title,
        enabled: settings.enabled && (!docs || (configured.cadence !== 'off' && configured.roots.length > 0)),
        running: active === kind, models, customModels: settings.dream.models.length > 0,
        ...outcome(entry?.lastRunAt ?? at, entry?.details?.status ?? status, entry?.lastError, marker.kind === kind ? marker.last : null) };
    });
  }

  async function center() {
    const { layers } = readUserDreamConfig(env);
    const { selfImprovementEnabled, selfImprovementDisabledByEnv } = selfImprovementSetting(layers, env);
    const targets = await Promise.all([userTarget(layers), ...listCompanions(env).map(companionTargets)]);
    return { selfImprovementEnabled, selfImprovementDisabledByEnv, targets: targets.flat() };
  }

  async function now({ kind, companionId }) {
    if (kind === 'user' && companionId === undefined) {
      if (client()) {
        const response = await remote({ op: 'dream-user', force: true });
        if (response?.status !== 'queued') throw bad('The memory host did not queue a dream.');
      } else {
        if (await userRunning()) throw busy();
        await launch(userPaths.gui, kind, [...rubato, 'dream', '--user', '--json']);
      }
    } else {
      if (!['companion', 'docs'].includes(kind)) throw bad('Choose a dream target.');
      const profile = listCompanions(env).find(item => item.id === companionId);
      if (!profile) throw bad('Choose a registered companion.');
      const { gui, active, settings } = await companion(profile);
      if (active) throw busy();
      if (kind === 'docs' && !settings.dream.docs.roots.length) throw bad('Choose document folders first.');
      await launch(gui, kind, [process.execPath, manual, kind, profile.id, profile.home]);
    }
    return { ok: true };
  }
  return { center, now, localUser };
}
