import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRelay } from '../src/relay.mjs';
import { MAX_LOGS, REPORT_RETENTION_MS } from '../src/reports.mjs';
import { fakeD1 } from './d1.mjs';

function setup({ limit } = {}) {
  const db = fakeD1();
  let clock = Date.UTC(2026, 11, 7, 12);
  const keys = [];
  const env = { DB: db, ...(limit ? { REPORT_LIMIT: { limit: async ({ key }) => { keys.push(key); return { success: keys.length <= limit }; } } } : {}) };
  const handle = createRelay(env, { now: () => clock });
  const post = async (body) => {
    const response = await handle(new Request('https://relay.test/v1/reports', { method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' }, body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  return { db, post, keys, tick: (ms) => { clock += ms; } };
}

const error = { kind: 'error', installId: '6f1c2a40-9d7e-4b1a-8c3e-2f5d7a9b0c11', appVersion: '0.1.33', platform: 'win32', arch: 'x64',
  source: 'rubato', message: "catalogue: EPERM: operation not permitted, scandir 'C:\\Users\\a\\.agents\\skills\\x'" };

test('an app error report is kept with a code the person can read out', async () => {
  const { db, post } = setup();
  const response = await post(error);
  assert.equal(response.status, 200);
  assert.match(response.body.reportId, /^[A-HJ-NP-Z2-9]{8}$/);
  const [row] = db.dump().reports;
  assert.deepEqual({ ...row, created_at: undefined }, { id: response.body.reportId, created_at: undefined, kind: 'error', install_id: error.installId,
    app_version: '0.1.33', platform: 'win32', arch: 'x64', source: 'rubato', message: error.message, logs: null });
});

test('error reports accept optional capped logs; logs reports require them', async () => {
  const { db, post } = setup();
  assert.equal((await post({ ...error, logs: 'redacted tail' })).status, 200);
  assert.equal(db.dump().reports[0].kind, 'error');
  assert.equal(db.dump().reports[0].logs, 'redacted tail');
  assert.equal((await post({ ...error, logs: 'e'.repeat(MAX_LOGS + 10) })).status, 200);
  assert.equal(db.dump().reports[1].logs.length, MAX_LOGS);
  assert.equal((await post({ ...error, logs: '' })).status, 200);
  assert.equal(db.dump().reports[2].logs, null);
  assert.equal((await post({ ...error, logs: null })).status, 200);
  assert.equal(db.dump().reports[3].logs, null);
  assert.equal((await post({ ...error, kind: 'logs' })).status, 400, 'a logs report needs logs');
  assert.equal((await post({ ...error, kind: 'logs', logs: 'x'.repeat(MAX_LOGS + 10) })).status, 200);
  assert.equal(db.dump().reports.find((row) => row.kind === 'logs').logs.length, MAX_LOGS);
  assert.equal((await post({ ...error, kind: 'logs', logs: 'x'.repeat(400 * 1024) })).status, 413);
});

test('a report without an install id, version or message, or of another kind, is refused', async () => {
  const { db, post } = setup();
  for (const body of [{ ...error, installId: 'x' }, { ...error, appVersion: '' }, { ...error, message: ' ' }, { ...error, kind: 'crash' }])
    assert.equal((await post(body)).status, 400, JSON.stringify(body).slice(0, 60));
  assert.equal(db.dump().reports.length, 0);
});

test('one address is rate limited, and reports older than 90 days are dropped', async () => {
  const { db, post, keys, tick } = setup({ limit: 2 });
  assert.equal((await post(error)).status, 200);
  tick(REPORT_RETENTION_MS + 1);
  assert.equal((await post(error)).status, 200);
  assert.equal(db.dump().reports.length, 1, 'the 90-day-old report stayed');
  assert.equal((await post(error)).status, 429);
  assert.deepEqual(keys, ['203.0.113.9', '203.0.113.9', '203.0.113.9']);
});
