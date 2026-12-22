import path from 'node:path';
import { parseArgs } from 'node:util';
import { callLocalT3Bridge, defaultBridgePath } from '../t3-integration/src/device-client.mjs';

const usage = `node harness/companion/timeline.mjs (inspect|backfill) (--thread ID | --session ID) [--day YYYY-MM-DD]
  inspect  [--query TEXT]  Read the timeline and optionally search all days.
  backfill [--force]       Queue missing days or reclassify with --force.`;

async function request(env, action, body, timeoutMs) {
  const bridgePath = env.RUBATO_T3_BRIDGE_PATH ||
    (env.RUBATO_HOME ? path.join(env.RUBATO_HOME, 't3-local-bridge.json') : defaultBridgePath(env));
  const result = await callLocalT3Bridge(`/rubato/companion/${action}`, body, {
    bridgePath, signal: AbortSignal.timeout(timeoutMs),
    fetchImpl(url, init) {
      // Like rubato-control, keep conversation queries and the bearer on loopback.
      if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/rubato\//.test(url)) throw new Error('Invalid local bridge address.');
      return fetch(url, { ...init, redirect: 'error' });
    },
  });
  if (!result.ok) throw new Error(result.status ? `Timeline request failed (HTTP ${result.status}).` : result.error);
  return result.data;
}

export function queueOvernightTimeline(env, sessionId) {
  return request(env, 'timeline-backfill', { sessionId, overnight: true }, 2_000).catch(() => {});
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    thread: { type: 'string' }, session: { type: 'string' }, day: { type: 'string' },
    query: { type: 'string' }, force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return console.log(usage);
  const [command] = positionals;
  const backfill = command === 'backfill';
  if (positionals.length !== 1 || (!backfill && command !== 'inspect') ||
      (values.thread === undefined) === (values.session === undefined) ||
      !(values.thread ?? values.session)?.trim() ||
      (values.day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(values.day)) ||
      (backfill ? values.query !== undefined : values.force)) throw new Error(usage);
  const body = { threadId: values.thread, sessionId: values.session, dayKey: values.day, query: values.query, force: values.force };
  const data = await request(process.env, backfill ? 'timeline-backfill' : 'timeline', body, 30_000);
  console.log(JSON.stringify(data));
}

if (import.meta.main) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
