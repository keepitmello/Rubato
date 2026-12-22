import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { writeSettings, writeState } from '../companion.mjs';
import { DREAM_AT } from '../dream/dream.mjs';
import { startDreamLoop } from '../dream/service.mjs';

function sandbox(t) {
  const HOME = mkdtempSync(path.join(tmpdir(), 'companion-timeline-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  return { HOME, RUBATO_COMPANION_HOME: path.join(HOME, 'second'), RUBATO_T3_BRIDGE_PATH: path.join(HOME, 'bridge.json') };
}

async function bridge(t, env, reply) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
    reply(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  writeFileSync(env.RUBATO_T3_BRIDGE_PATH, JSON.stringify({ url, token: 'fixture' }));
  return requests;
}

const cli = (env, ...args) => promisify(execFile)(process.execPath,
  [path.resolve(import.meta.dirname, '../timeline.mjs'), ...args], { env, timeout: 5_000 });
const expected = (action, body) => ({ method: 'POST', auth: 'Bearer fixture', url: `/rubato/companion/${action}`, body });

test('CLI reads and searches by thread or session; only explicit force reclassifies', async t => {
  const env = sandbox(t);
  const dayKey = '2026-12-21';
  const timeline = { days: [dayKey], dayKey, ticks: [], matches: ['earlier'] };
  const requests = await bridge(t, env, res => res.end(JSON.stringify(res.req.url.endsWith('backfill') ? { queued: true } : timeline)));
  const read = await cli(env, 'inspect', '--thread', 'room', '--day', dayKey);
  assert.deepEqual(JSON.parse(read.stdout), timeline);
  await cli(env, 'inspect', '--session', 'second', '--query', '점심 회의');
  const queued = await cli(env, 'backfill', '--session', 'second');
  assert.deepEqual(JSON.parse(queued.stdout), { queued: true });
  await cli(env, 'backfill', '--thread', 'room', '--day', dayKey, '--force');
  await assert.rejects(cli(env, 'backfill', '--thread', 'room', '--session', 'second'), /--thread ID/);
  await assert.rejects(cli(env, 'inspect', '--thread', 'room', '--force'), /--thread ID/);
  assert.deepEqual(requests, [
    expected('timeline', { threadId: 'room', dayKey }),
    expected('timeline', { sessionId: 'second', query: '점심 회의' }),
    expected('timeline-backfill', { sessionId: 'second' }),
    expected('timeline-backfill', { threadId: 'room', dayKey, force: true }),
  ]);
});

test('CLI reports rejected requests without printing the response or token', async t => {
  const env = sandbox(t);
  await bridge(t, env, res => res.writeHead(403).end(JSON.stringify({ error: 'Bearer fixture' })));
  await assert.rejects(cli(env, 'inspect', '--thread', 'ordinary'), error => {
    assert.match(error.stderr, /HTTP 403/);
    assert.doesNotMatch(error.stderr, /fixture/);
    return true;
  });
});

const due = new Date(2026, 11, 22, DREAM_AT.hour, DREAM_AT.minute).getTime();

test('only a due idle Dream queues its own companion, without awaiting the desktop', { timeout: 5_000 }, async t => {
  const env = { ...sandbox(t), RUBATO_SESSION_ID: 'ordinary' };
  const received = Promise.withResolvers();
  const requests = await bridge(t, env, res => received.resolve(res));
  let busy = true;
  let clock = due;
  const loop = startDreamLoop({ env, now: () => clock, isBusy: async id => {
    assert.equal(id, 'second-session');
    return busy;
  }, run: async () => ({ status: 'done' }) });
  t.after(() => loop.close());
  writeSettings({ enabled: true }, env);
  assert.equal((await loop.check()).due, false);
  writeState({ sessionId: 'second-session' }, env);
  writeSettings({ enabled: false }, env);
  assert.equal((await loop.check()).due, false);
  writeSettings({ enabled: true }, env);
  clock = due - 60_000;
  assert.equal((await loop.check()).due, false);
  clock = due;
  assert.equal((await loop.check()).due, false);
  busy = false;
  assert.equal((await loop.check()).record.status, 'done');
  const response = await received.promise;
  assert.equal(response.destroyed, false);
  response.writeHead(503).end('{}');
  assert.deepEqual(requests, [expected('timeline-backfill', { sessionId: 'second-session', overnight: true })]);
});

test('missing desktop descriptor does not change Dream result', async t => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  writeState({ sessionId: 'second-session' }, env);
  const loop = startDreamLoop({ env, now: () => due, isBusy: async () => false, run: async () => ({ status: 'done' }) });
  t.after(() => loop.close());
  assert.deepEqual(await loop.check(), { due: true, record: { status: 'done' } });
});
