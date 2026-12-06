import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createReportsService, handleReportsRequest, redact, RESEND_AFTER_MS, tail } from '../src/reports/service.mjs';

async function setup(t, { status = 200 } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-reports-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const posted = [];
  let clock = Date.UTC(2026, 11, 7, 12);
  const fetch = async (url, init) => {
    posted.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(status === 200 ? { reportId: `R${posted.length}AAAAAA` } : { error: 'rate-limited' }), { status });
  };
  const engineLog = path.join(home, 'engine.log');
  const service = createReportsService({ home, fetch, now: () => clock, version: '0.1.33', relay: 'https://relay.test/',
    env: { RUBATO_REPORT_PLATFORM: 'win32' }, logs: [{ name: 'engine', file: engineLog, bytes: 120 }, { name: 'server', file: path.join(home, 'none.log'), bytes: 64 }] });
  return { home, service, posted, engineLog, tick: (ms) => { clock += ms; } };
}

test('an error goes out once a day with the version, the OS and a kept install id', async (t) => {
  const { home, service, posted, tick } = await setup(t);
  assert.deepEqual(await service.error({ source: 'rubato', message: 'catalogue: EPERM' }), { sent: true, reportId: 'R1AAAAAA' });
  assert.deepEqual(await service.error({ source: 'rubato', message: 'catalogue: EPERM' }), { sent: false });
  await service.error({ source: 'rubato', message: 'catalogue: ENOENT' });
  tick(RESEND_AFTER_MS);
  await service.error({ source: 'rubato', message: 'catalogue: EPERM' });
  assert.equal(posted.length, 3);
  assert.equal(posted[0].url, 'https://relay.test/v1/reports');
  const installId = (await readFile(path.join(home, '.rubato', 'reports', 'install-id'), 'utf8')).trim();
  assert.deepEqual(posted[0].body, { installId, appVersion: '0.1.33', platform: 'win32', arch: process.arch, kind: 'error', source: 'rubato', message: 'catalogue: EPERM' });
  assert.ok(posted.every((item) => item.body.installId === installId && item.body.logs === undefined));
});

test('a refused report is not marked sent, so the next one tries again', async (t) => {
  const { service, posted } = await setup(t, { status: 429 });
  await assert.rejects(service.error({ message: 'boom' }), /answered 429/);
  await assert.rejects(service.error({ message: 'boom' }), /answered 429/);
  assert.equal(posted.length, 2);
});

test('Send logs carries the end of each log, keys cut down, and says which log is missing', async (t) => {
  const { service, posted, engineLog } = await setup(t);
  await writeFile(engineLog, `${'old line\n'.repeat(20)}2026 auth with sk-ant-api03-abcdefghijklmnopqrstuvwxyz\nlast line\n`);
  assert.deepEqual(await service.logs({ source: 'rubato', message: 'catalogue: EPERM' }), { reportId: 'R1AAAAAA' });
  const { body } = posted[0];
  assert.equal(body.kind, 'logs');
  assert.match(body.logs, /===== engine: .*engine\.log\n/);
  assert.match(body.logs, /last line/);
  assert.doesNotMatch(body.logs, /old line\nold line\nold line\nold line\nold line\nold line\nold line/, 'not only the tail');
  assert.match(body.logs, /auth with sk-ant-api0…\[redacted\]\n/);
  assert.doesNotMatch(body.logs, /efghijklmnop/);
  assert.match(body.logs, /===== server: .*none\.log\n\(missing\)/);
});

test('redact keeps the start of a key or token and drops the rest', () => {
  assert.equal(redact('Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6'), 'Authorization: Bearer eyJh…[redacted]');
  assert.equal(redact('{"access_token":"ya29.a0AfH6SMBx","x":1}'), '{"access_token":"ya29…[redacted]","x":1}');
  assert.equal(redact('key AIzaSyA1234567890abcdefghijklmn'), 'key AIzaSyA1…[redacted]');
  assert.equal(redact('plain line'), 'plain line');
});

test('tail starts at a whole line', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-tail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'a.log'), 'first line\nsecond line\nthird\n');
  assert.equal(tail(path.join(dir, 'a.log'), 15), 'third\n');
  assert.equal(tail(path.join(dir, 'a.log'), 1000), 'first line\nsecond line\nthird\n');
  assert.equal(tail(path.join(dir, 'missing.log'), 10), null);
});

test('the route answers error and logs, and refuses anything else', async (t) => {
  const { service } = await setup(t);
  const call = (action, body) => handleReportsRequest(service, new Request(`http://x/rubato/reports/${action}`, { method: 'POST', body: JSON.stringify(body) }));
  assert.deepEqual(await (await call('error', { message: 'boom' })).json(), { sent: true, reportId: 'R1AAAAAA' });
  const missing = await call('error', {});
  assert.equal(missing.status, 400);
  assert.equal((await call('delete', {})).status, 404);
});
