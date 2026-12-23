// Segno's dream as a resident service of the engine (pi-server resident-services.mjs): its own
// thread, so a fault here ends this thread only and the engine starts it again, and the companion's
// control tower and conversation keep going. On the resident Gardener's tick it checks the clock (dream.mjs
// dreamDue) and, when it is, starts the dream as its own engine process (ctx.spawn, so the engine
// owns and reaps it and stops it if this thread ends).
//
// The service reads the engine's conversation list to see whether Segno is in a turn, and nothing
// more: it never attaches to Segno's conversation and never calls the engine's wake or notice, so
// the dream starts, runs and ends without a word in Segno's context (intent companion-segno, user
// item bfe3d27d).
//
// A night's dream is two jobs in turn: the memory dream (dream.mjs), then, when its cadence has come
// and the companion has roots to tend, document upkeep (docs.mjs). Both run on one ladder: the
// companion's own dream.models, else the user's memory.dream.models, else connected providers.
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import path from 'node:path';
import { readSettings, readState } from '../companion.mjs';
import { accountHome, companionHomeFor } from '../home.mjs';
import { listCompanions, registryPath, usesGardener } from '../registry.mjs';
import { defaultDreamModels } from '../providers.mjs';
import { queueOvernightTimeline } from '../timeline.mjs';
import { companionDreamModels, dreamDue, readDreamState, recoverCrashedDreams, reindexSegnoMemory, runCompanionDream, searchSegnoJson } from './dream.mjs';
import { runDocsDream } from './docs.mjs';
import { runAgyAcpTurn } from '../../../packages/model-core/src/agy-acp-run.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
const BUSY = new Set(['starting', 'running', 'waiting']);

/** How to start an engine child: the staged runtime's CLI with Rubato's providers (the coding dream's launch). */
async function resolveLaunch(env) {
  const { resolvePiEngineDir } = await import(pathToFileURL(path.join(repoRoot, 'harness', 'rubato-pi', 'src', 'engine-paths.mjs')).href);
  const { resolvePiMemoryChildLaunch } = await import(pathToFileURL(path.join(repoRoot, 'harness', 'pi-runtime', 'features', 'child-runtime', 'stock-rpc-runtime.mjs')).href);
  const { resolveStandaloneNodeForChild } = await import(pathToFileURL(path.join(repoRoot, 'harness', 'rubato-pi', 'src', 'select-node.mjs')).href);
  const execPath = await resolveStandaloneNodeForChild(env);
  return resolvePiMemoryChildLaunch({ root: resolvePiEngineDir(env), execPath });
}

/**
 * The dream ladder for this companion, first found of: its own `dream.models` (companion settings,
 * set by talking to it or on Settings › Companion), the user's `memory.dream.models` in
 * ~/.rubato/rubato.jsonc (else rubato.json), read the way Settings › Memory reads it
 * (t3-integration memory/service.mjs), and the connected defaults. The global file is only read; the
 * user-memory and project dreams read it themselves. A global file that cannot be read or parsed is
 * reported and falls back to connected defaults.
 */
const FALLBACK_REASONING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
function fallbackDreamLadder(models) {
  const rungs = [];
  for (const entry of models) {
    const { model, reasoning } = typeof entry === 'string' ? { model: entry, reasoning: undefined } : entry;
    if (typeof model !== 'string' || !model.includes('/')) continue;
    if (rungs.some((rung) => rung.model === model)) continue;
    rungs.push(reasoning === undefined ? { model } : { model, thinking: reasoning });
  }
  return rungs;
}

export async function resolveModels(env, onError = () => {}) {
  try {
    const [ladderMod, vocabMod] = await Promise.all([
      import(pathToFileURL(path.join(repoRoot, 'packages', 'rubato-runtime', 'src', 'dream', 'ladder.ts')).href).catch(() => null),
      import(pathToFileURL(path.join(repoRoot, 'packages', 'rubato-config-core', 'src', 'schema', 'reasoning-vocabulary.ts')).href).catch(() => null),
    ]);
    const dreamLadder = ladderMod?.dreamLadder ?? fallbackDreamLadder;
    const REASONING_LEVELS = vocabMod?.REASONING_LEVELS ?? FALLBACK_REASONING_LEVELS;
    const own = readSettings(env).dream.models;
    if (own.length) {
      const rungs = companionDreamModels({ memory: { dream: { models: own } } }, dreamLadder, REASONING_LEVELS);
      if (rungs.length) return rungs;
    }
    const home = accountHome(env);
    const jsonc = path.join(home, '.rubato', 'rubato.jsonc');
    const json = path.join(home, '.rubato', 'rubato.json');
    const file = !existsSync(jsonc) && existsSync(json) ? json : jsonc;
    if (!existsSync(file)) return defaultDreamModels(env);
    const { parse } = createRequire(path.join(repoRoot, 'packages', 'rubato-config-core', 'package.json'))('jsonc-parser');
    const errors = [];
    const config = parse(await readFile(file, 'utf8'), errors, { allowTrailingComma: true });
    // A file that does not parse is not the user's ladder; half of one could name the wrong model.
    if (errors.length) throw new Error(`${file} does not parse (${errors.length} error${errors.length > 1 ? 's' : ''}); the dream keeps its own models`);
    const configured = companionDreamModels(config, dreamLadder, REASONING_LEVELS);
    if (configured.length) return configured;
  } catch (error) {
    onError(error);
  }
  return defaultDreamModels(env);
}

/** One night: the memory dream, then document upkeep when it is due. The record is the memory dream's, with `docs` beside it. */
export async function dreamNight({ env, runMemory, runDocs }) {
  const record = await runMemory();
  let docs;
  try { docs = await runDocs(readSettings(env)); } catch (error) { docs = { status: 'failed', reason: String(error?.message ?? error) }; }
  return docs?.status === 'not-due' ? record : { ...record, docs };
}

/**
 * The loop, apart from the engine so tests can drive it: `isBusy(sessionId)` answers whether Segno is in a
 * turn, `run()` starts one dream. Returns `{ check, close }`; `check()` is one pass.
 */
export function startDreamLoop({ env = process.env, isBusy, run, now = Date.now, onError = () => {}, log = () => {} }) {
  let running;
  let closed = false;
  // Detect and recover any abandoned dream left by a crashed worker thread on startup.
  try {
    const recovered = recoverCrashedDreams({ env, now });
    if (recovered.length) log('dream recovered crashed runs', { runIds: recovered.map((r) => r.runId) });
  } catch (error) { onError(error); }
  async function check() {
    if (closed || running) return undefined;
    const at = now();
    try {
      const recovered = recoverCrashedDreams({ env, now });
      if (recovered.length) log('dream recovered crashed runs', { runIds: recovered.map((r) => r.runId) });
    } catch (error) { onError(error); }
    const sessionId = readSettings(env).enabled ? readState(env).sessionId : undefined;
    const enabled = Boolean(sessionId);
    // Cheap gates first; the engine is asked about Segno only when the clock says the dream is due.
    const first = dreamDue({ at, state: readDreamState(env), enabled, busy: false });
    if (!first.due) return first;
    const verdict = dreamDue({ at, state: readDreamState(env), enabled, busy: await isBusy(sessionId) });
    if (!verdict.due) return verdict;
    // The desktop owns the timeline. Never wait on its queue or wake the companion.
    void queueOvernightTimeline(env, sessionId);
    log('dream start');
    running = run().then((record) => { log('dream end', { status: record?.status, runId: record?.runId }); return record; })
      .catch((error) => { onError(error); return { status: 'failed', reason: String(error?.message ?? error) }; })
      .finally(() => { running = undefined; });
    return { due: true, record: await running };
  }
  let checking;
  return {
    check() {
      if (closed || checking) return;
      return checking = check().finally(() => { checking = undefined; });
    },
    async close() { closed = true; await checking; },
  };
}

// An isolated home must not refresh the account's index. A registered Gardener
// has its own channel (segnoSearchEnv); verify the account's registration, not
// just a copied environment or a sandbox's replacement HOME and registry.
export function liveDreamSearch(env, account = userInfo().homedir) {
  const home = companionHomeFor(env);
  const hooks = { reindex: reindexSegnoMemory, search: searchSegnoJson };
  if (home === path.join(account, '.rubato', 'companion')) return hooks;
  const owner = { HOME: account };
  if (!usesGardener(env) || accountHome(env) !== account || path.resolve(registryPath(env)) !== registryPath(owner)) return {};
  const registered = listCompanions(owner).find(profile => profile.id === env.RUBATO_COMPANION_ID);
  return registered?.dreamMode === 'gardener' && registered.home === home ? hooks : {};
}

export async function start(ctx) {
  const env = ctx.env;
  const [{ childEnv }, { launchProductModel }] = await Promise.all([
    import(pathToFileURL(path.join(repoRoot, 'packages', 'rubato-runtime', 'src', 'dream', 'child-env.ts')).href),
    import(pathToFileURL(path.join(repoRoot, 'packages', 'model-core', 'src', 'product-model-catalog.mjs')).href),
  ]);
  async function isBusy(sessionId) {
    const client = await ctx.connect();
    try {
      const row = (await client.list()).find((item) => item.sessionId === sessionId);
      return BUSY.has(row?.status);
    } finally { await client.close().catch(() => {}); }
  }
  // The engine's main thread starts the child (ctx.spawn), owns it and reaps it; its output goes to
  // the run's log through descriptors this thread holds until the spawn resolves.
  async function spawnChild({ command, args, cwd, env: childEnvironment, logPath, timeoutMs }) {
    const out = await open(logPath, 'a', 0o600);
    let child;
    try {
      child = await ctx.spawn(command, args, { cwd, env: childEnvironment, stdio: ['ignore', out.fd, out.fd] });
    } catch (error) {
      await out.appendFile(`spawn error: ${String(error?.message ?? error)}\n`).catch(() => {});
      return { code: null };
    } finally { await out.close().catch(() => {}); }
    return new Promise((resolve) => {
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
      child.once('exit', (code) => { clearTimeout(timer); resolve({ code }); });
    });
  }
  const run = async () => {
    const models = await resolveModels(env, ctx.onError);
    let launchPromise;
    // Resolve stock Pi launch lazily so AGY-only ladders never fail when standalone Node is absent.
    const launch = () => (launchPromise ??= resolveLaunch(env));
    const runAgyChild = (opts) => runAgyAcpTurn({ ...opts, onSpawn: (child) => ctx.own?.(child) });
    const { reindex, search } = liveDreamSearch(env);
    const common = { env, launch, models, childEnv, launchModel: launchProductModel, spawnChild, spawnWorker: spawnChild, runAgyChild, reindex };
    return dreamNight({ env,
      runMemory: () => runCompanionDream({ ...common, search }),
      runDocs: (settings) => runDocsDream({ ...common, settings }) });
  };
  const loop = startDreamLoop({ env, isBusy, run, onError: ctx.onError, log: ctx.log });
  // The gardener owns the separate improvement cursor. A home check never
  // passes a private record or its editor's read interval to another worker.
  return { async check() { await loop.check(); }, close: () => loop.close() };
}
