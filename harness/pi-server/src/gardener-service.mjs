// The profile's only Dream clock. Companion editors stay in their own claimed
// workers; neither a slow home nor a slow project holds up another home.
import { perfProfile } from '../../rubato-pi/src/perf-profile.mjs';
import { existsSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { resolveMemoryCliInvocation } from '../../scripts/rubato-memory-cli.mjs';
import { readSharing } from '../../msearch/src/authority.mjs';
import { liveMemoryVerdict } from '../../msearch/src/live-guard.mjs';
import { DEFAULT_COMPANION_ID } from '../../companion/registry.mjs';
import { readUserDreamConfig, selfImprovementSetting } from '../../t3-integration/src/memory/dream-config.mjs';
import { skillProposalsDir } from '../../companion/proposal-store.mjs';
import { reviewProposals } from '../../companion/proposal-review.mjs';
import { deliverProposals } from '../../companion/proposal-delivery.mjs';

const MINUTE = 60_000;
const PROJECT_CHECK_MS = 60 * MINUTE;
const repoRoot = path.resolve(import.meta.dirname, '../../..');
const cliPath = path.join(repoRoot, 'packages/rubato-runtime/src/dream/cli.ts');
const account = env => env.HOME || env.USERPROFILE || homedir();
const rootOf = env => path.resolve(account(env), env.RUBATO_MEMORY_HOME?.trim() || '.rubato/memory');

// The user curator's durable inputs ledger
// decides what is actually unread (including after sleep, failure or restart).
export async function inboxStamp(env) {
  const runtime = path.join(rootOf(env), 'agents', 'user.shared', 'runtime');
  return (await Promise.all(['inbox', 'dictation-corrections.jsonl'].map(async file => {
    try {
      const s = await stat(path.join(runtime, file), { bigint: true });
      return `${s.mtimeNs}:${s.size}`;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return '';
    }
  }))).join('/');
}

// This also runs after a restart, even on a day with no new conversation.
// Recheck the live owner and switch before committing a slow review.
export async function maintainProposals(ctx, { review = reviewProposals, deliver = deliverProposals } = {}) {
  const { env } = ctx;
  const home = account(env);
  const memoryRoot = rootOf(env);
  const allowed = () => !ctx.signal?.aborted && env.PI_OFFLINE !== '1' && env.NODE_ENV !== 'test' &&
    env.RUBATO_DISABLE_SKILL_PROPOSALS !== '1' && liveMemoryVerdict({ env, home, cliPath }).allowed &&
    existsSync(skillProposalsDir(memoryRoot)) && readSharing(memoryRoot)?.mode !== 'client';
  if (!allowed()) return;
  const policy = () => {
    const { layers, path: config } = readUserDreamConfig(env);
    if (layers.findLast(({ value }) => value?.memory?.enabled !== undefined)?.value.memory.enabled === false ||
        !selfImprovementSetting(layers, env).selfImprovementEnabled) return;
    return String(statSync(config, { throwIfNoEntry: false, bigint: true })?.mtimeNs ?? 'default');
  };
  if (!policy()) return;
  const canReview = () => allowed() && Boolean(policy());
  const options = { memoryRoot, repoRoot, env, home, ctx, canReview, policyGeneration: policy };
  const flush = () => canReview() && deliver(options);
  // Flush a previous publication before starting any new model work, then
  // deliver each committed record without waiting on the rest of the queue.
  await flush();
  await review({ ...options, onPublished: flush });
}

export function gardenerClock({ companions, run, stamp, now = Date.now, onError, maintain }) {
  let closed = false;
  let lastSweep = -Infinity;
  let lastStamp;
  const active = new Map();
  const lastHomeSweep = new Map();
  function once(key, job) {
    if (closed || active.has(key)) return;
    const task = Promise.resolve().then(job).catch(onError).finally(() => active.delete(key));
    active.set(key, task);
  }
  async function check() {
    if (closed) return;
    if (maintain) once('review', maintain);
    once('homes', async () => {
      const homes = new Map(await companions());
      for (const name of lastHomeSweep.keys()) if (!homes.has(name)) lastHomeSweep.delete(name);
      for (const [name, checkHome] of homes) {
        once(name, checkHome);
        const at = now();
        const prior = lastHomeSweep.get(name) ?? -Infinity;
        if (at >= prior && at - prior < PROJECT_CHECK_MS) continue;
        once(`improve:${name}`, async () => {
          lastHomeSweep.set(name, at);
          const id = name === 'companion-dream' ? DEFAULT_COMPANION_ID : name.slice('companion-dream:'.length);
          await run('--companion-improvement', id);
          if (maintain) once('review', maintain);
        });
      }
    });
    const current = await stamp();
    if (closed) return;
    const at = now();
    // --due retains the per-store gate, migrations, forgetting and final
    // user pass. Never wait for a long project when new vocabulary arrives.
    if (!active.has('projects') && (at < lastSweep || at - lastSweep >= PROJECT_CHECK_MS)) {
      lastSweep = at;
      once('projects', async () => {
        await run('--due');
        if (maintain) once('review', maintain);
      });
    }
    if (current !== lastStamp && !active.has('inbox')) {
      lastStamp = current;
      if (current !== '/') once('inbox', () => run('--user-due'));
    }
  }
  return {
    check,
    async idle() { while (active.size) await Promise.all(active.values()); },
    close() { closed = true; },
  };
}

export function start(ctx) {
  const env = { ...ctx.env, RUBATO_PI_CODING_AGENT_DIR: ctx.agentDir };
  // Only CLI launches share a lane. Home checks, proposal delivery and their failures stay independent.
  let tail = Promise.resolve();
  let closed = false;
  function run(...args) {
    const task = tail.then(() => { if (!closed && !ctx.signal.aborted) return launch(...args); });
    tail = task.catch(() => {});
    return task;
  }
  async function launch(flag, ...args) {
    if (env.PI_OFFLINE === '1' || env.NODE_ENV === 'test') return;
    // The CLI checks installed-copy/profile authority before *any* write.
    const child = resolveMemoryCliInvocation('dream', [flag, ...args], { env });
    if (!child.ok) throw new Error(child.error);
    const proc = await ctx.spawn(child.command, child.args, {
      cwd: homedir(), env: child.env, stdio: ['ignore', 'ignore', 'ignore'],
    });
    const code = await new Promise(resolve => proc.once('exit', resolve));
    if (code !== 0 && !ctx.signal.aborted) throw new Error(`rubato dream ${flag} exited ${code}`);
  }
  const clock = gardenerClock({
    companions: async () => (await ctx.host.dreamHomes()).map(name => [name, () => ctx.host.checkDreamHome(name)]),
    run, stamp: () => inboxStamp(env), onError: ctx.onError, maintain: () => maintainProposals({ ...ctx, env }),
  });
  const tick = () => void clock.check().catch(ctx.onError);
  let timer;
  const startup = setTimeout(() => {
    tick();
    timer = setInterval(tick, MINUTE);
    timer.unref();
  }, perfProfile({ env }).gardenerDelayMs);
  startup.unref();
  return { check: clock.check, close() { closed = true; clearTimeout(startup); clearInterval(timer); clock.close(); } };
}
