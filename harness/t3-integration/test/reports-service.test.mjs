import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createReportsService, handleReportsRequest, MAX_LOGS_BYTES, MAX_REPORT_BODY_BYTES, redact, RESEND_AFTER_MS, tail } from '../src/reports/service.mjs';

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

test('an error goes out once a day with the version, the OS, a kept install id and redacted logs', async (t) => {
  const { home, service, posted, engineLog, tick } = await setup(t);
  await writeFile(engineLog, 'boot ok\nauth with sk-ant-api03-abcdefghijklmnopqrstuvwxyz\npath C:\\Users\\uri4r\\AppData\\Local\\Rubato\\rt\\x\n');
  assert.deepEqual(await service.error({ source: 'rubato', message: 'catalogue: EPERM' }), { sent: true, reportId: 'R1AAAAAA' });
  assert.deepEqual(await service.error({ source: 'rubato', message: 'catalogue: EPERM' }), { sent: false });
  await service.error({ source: 'rubato', message: 'catalogue: ENOENT' });
  tick(RESEND_AFTER_MS);
  await service.error({ source: 'rubato', message: 'catalogue: EPERM' });
  assert.equal(posted.length, 3);
  assert.equal(posted[0].url, 'https://relay.test/v1/reports');
  const installId = (await readFile(path.join(home, '.rubato', 'reports', 'install-id'), 'utf8')).trim();
  const { logs, ...rest } = posted[0].body;
  assert.deepEqual(rest, { installId, appVersion: '0.1.33', platform: 'win32', arch: process.arch, kind: 'error', source: 'rubato', message: 'catalogue: EPERM' });
  assert.match(logs, /===== engine: ~[\\/]engine\.log\n/);
  assert.match(logs, /auth with sk-ant-api0…\[redacted\]\n/);
  assert.doesNotMatch(logs, /efghijklmnop/);
  assert.match(logs, /path ~\\AppData\\Local\\Rubato\\rt\\x/);
  assert.doesNotMatch(logs, /uri4r/);
  assert.match(logs, /===== server: ~[\\/]none\.log\n\(missing\)/);
  assert.ok(posted.every((item) => item.body.installId === installId && typeof item.body.logs === 'string'));
});

test('an error still sends cleanly when all log files are missing', async (t) => {
  const { service, posted } = await setup(t);
  assert.deepEqual(await service.error({ source: 'rubato', message: 'boot failed' }), { sent: true, reportId: 'R1AAAAAA' });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.kind, 'error');
  assert.match(posted[0].body.logs, /===== engine: ~[\\/]engine\.log\n\(missing\)/);
  assert.match(posted[0].body.logs, /===== server: ~[\\/]none\.log\n\(missing\)/);
});

test('manual Send logs bypasses the 24-hour error dedupe', async (t) => {
  const { service, posted, engineLog } = await setup(t);
  await writeFile(engineLog, 'hello log\n');
  assert.deepEqual(await service.error({ source: 'rubato', message: 'same error' }), { sent: true, reportId: 'R1AAAAAA' });
  assert.deepEqual(await service.error({ source: 'rubato', message: 'same error' }), { sent: false });
  assert.deepEqual(await service.logs({ source: 'rubato', message: 'same error' }), { reportId: 'R2AAAAAA' });
  assert.equal(posted.length, 2);
  assert.equal(posted[0].body.kind, 'error');
  assert.equal(posted[1].body.kind, 'logs');
  assert.match(posted[1].body.logs, /hello log/);
});

test('oversized logs and JSON-escaped Windows backslashes stay within relay limits', async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-reports-big-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const rawBodies = [];
  const fetch = async (_url, init) => {
    rawBodies.push(init.body);
    return new Response(JSON.stringify({ reportId: 'RBIGAAAA' }), { status: 200 });
  };
  const engineLog = path.join(home, 'engine.log');
  const serverLog = path.join(home, 'server.log');
  await writeFile(engineLog, `${'a\\'.repeat(110 * 1024)}\nENGINE_END\n`);
  await writeFile(serverLog, `${'b\\'.repeat(60 * 1024)}\nSERVER_END\n`);
  const service = createReportsService({
    home,
    fetch,
    version: '0.1.33',
    relay: 'https://relay.test/',
    logs: [
      { name: 'engine', file: engineLog, bytes: 220 * 1024 },
      { name: 'server', file: serverLog, bytes: 120 * 1024 },
    ],
  });
  await service.error({ source: 'rubato', message: 'big log error' });
  assert.equal(rawBodies.length, 1);
  assert.ok(Buffer.byteLength(rawBodies[0], 'utf8') <= MAX_REPORT_BODY_BYTES, `body bytes ${Buffer.byteLength(rawBodies[0], 'utf8')}`);
  const parsed = JSON.parse(rawBodies[0]);
  assert.ok(Buffer.byteLength(parsed.logs, 'utf8') <= MAX_LOGS_BYTES, `logs bytes ${Buffer.byteLength(parsed.logs, 'utf8')}`);
  assert.match(parsed.logs, /SERVER_END/);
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

test('redact scrubs OS usernames from home paths without corrupting URLs or subpaths', () => {
  assert.equal(
    redact('scandir C:\\Users\\uri4r\\AppData\\Local\\Rubato\\rt\\node.exe'),
    'scandir ~\\AppData\\Local\\Rubato\\rt\\node.exe',
  );
  assert.equal(
    redact('case c:\\users\\URI4R\\.rubato-pi\\agent\\logs\\pi-server.log'),
    'case ~\\.rubato-pi\\agent\\logs\\pi-server.log',
  );
  assert.equal(
    redact('{"path":"C:\\\\Users\\\\uri4r\\\\AppData\\\\Local\\\\Rubato"}'),
    '{"path":"~\\\\AppData\\\\Local\\\\Rubato"}',
  );
  assert.equal(
    redact('at main (file:///C:/Users/uri4r/AppData/Local/Rubato/rt/index.mjs:12:4)'),
    'at main (file:///~/AppData/Local/Rubato/rt/index.mjs:12:4)',
  );
  assert.equal(
    redact('at main (file:///Users/alice/app/index.mjs:12:4)'),
    'at main (file:///~/app/index.mjs:12:4)',
  );
  assert.equal(
    redact("ENOENT: open '/Users/alice/.rubato-pi/agent/logs/pi-server.log'"),
    "ENOENT: open '~/.rubato-pi/agent/logs/pi-server.log'",
  );
  assert.equal(
    redact('HOME=/home/bob/work/app.js:9:1'),
    'HOME=~/work/app.js:9:1',
  );
  assert.equal(
    redact('custom /opt/profiles/wy/data/a.log', { home: '/opt/profiles/wy' }),
    'custom ~/data/a.log',
  );
  assert.equal(
    redact('https://api.example.com/Users/alice/profile https://example.com/home/about'),
    'https://api.example.com/Users/alice/profile https://example.com/home/about',
  );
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

test('default reports retain recent provider and desktop diagnostics without trace payloads or secrets', async t => {
  const { home } = await setup(t);
  const dir = path.join(home, 'logs');
  await mkdir(dir);
  const bridge = path.join(home, '.rubato-pi', 'logs');
  await mkdir(bridge, { recursive: true });
  await writeFile(path.join(bridge, 't3-bridge.log'), 'rpc request set_model failed: Model not found');
  await writeFile(path.join(dir, 'pi-server.log'), 'C:\\Users\\someone\\engine\n'.repeat(15000));
  const failure = JSON.stringify({ name: 'PiAdapter.startTurn', durationMs: 59,
    exit: { _tag: 'Failure', cause: 'read EPIPE C:\\Users\\someone\\path sk-ant-api03-abcdefghijklmnop' },
    attributes: { prompt: 'private-text' }, events: [{ name: 'ignored-private-event' }] });
  await writeFile(path.join(dir, 'server.trace.ndjson'), `${failure}\n${'{"name":"poll"}\n'.repeat(6000)}{`);
  await writeFile(path.join(dir, 'desktop.trace.ndjson'), JSON.stringify({ name: 'RubatoEngineLifecycle.start',
    events: [{ name: 'child closed', attributes: { 'effect.logLevel': 'Warning', token: 'private-token' } }] }));
  let body;
  const service = createReportsService({ home, agentDir: home, env: { RUBATO_T3_STATE_DIR: home },
    fetch: async (_, init) => { body = init.body; return Response.json({ reportId: 'RTRACE78' }); } });
  await service.logs({});
  const { logs } = JSON.parse(body);
  assert.match(logs, /PiAdapter.startTurn 59ms Failure read EPIPE/);
  assert.match(logs, /RubatoEngineLifecycle.start child closed/);
  assert.match(logs, /set_model failed/);
  assert.doesNotMatch(logs, /someone|efghijklmnop|private-|poll/);
  assert.ok(Buffer.byteLength(logs) <= MAX_LOGS_BYTES);
  assert.ok(Buffer.byteLength(body) <= MAX_REPORT_BODY_BYTES);
});
