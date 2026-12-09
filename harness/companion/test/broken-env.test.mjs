import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BROKEN_ENV_ACK,
  BROKEN_ENV_CHANNEL,
  brokenEnvFingerprint,
  openInbox,
  sanitizeBrokenEnvReport,
  sanitizeBrokenEnvText,
  submitBrokenEnvironmentReport,
} from '../inbox.mjs';
import {
  BROKEN_ENV_TOOL_DESCRIPTION,
  REPORT_BROKEN_ENV_TOOL,
  createBrokenEnvTool,
  isUnattendedEnv,
} from '../../pi-runtime/features/prompt-rules/broken-env.mjs';

function sandbox(t, { createCompanionHome = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-broken-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const compHome = path.join(dir, 'companion');
  if (createCompanionHome) mkdirSync(compHome, { recursive: true });
  return { HOME: dir, RUBATO_COMPANION_HOME: compHome };
}

const clock = (start = Date.parse('2026-12-09T11:00:00Z')) => {
  let now = start;
  return () => (now += 30_000);
};

test('sanitizeBrokenEnvText scrubs secret tokens, headers, URLs, PEM keys, and raw file dumps without mangling normal text', () => {
  const raw = [
    'Auth failed with sk-ant-api03-secretvalue1234567890 and sk-proj-abcdef1234567890xyz.',
    'GitHub token ghp_1234567890abcdefghij1234567890 and Google AIzaSyD1234567890abcdef12345.',
    'Header: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturevalue12345',
    'URL: https://admin:s3cr3tPass!@db.internal.example/prod',
    'Config: api_key=my_super_secret_key_999 and "client_secret": "topsecretvalue"',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestkeymaterial\n-----END RSA PRIVATE KEY-----',
    'Benign note: OAuth token expired on staging.',
  ].join('\n');

  const { text, redactedCount } = sanitizeBrokenEnvText(raw, { maxChars: 2000 });
  assert.ok(redactedCount >= 8, `expected >= 8 redactions, got ${redactedCount}`);
  for (const leaked of [
    'secretvalue1234567890',
    'abcdef1234567890xyz',
    'ghp_1234567890',
    'AIzaSyD1234567890',
    'eyJhbGciOiJIUzI1NiJ9',
    's3cr3tPass!',
    'my_super_secret_key_999',
    'topsecretvalue',
    'MIIEowIBAAKCAQEAtestkeymaterial',
  ]) {
    assert.equal(text.includes(leaked), false, `must not retain secret substring: ${leaked}`);
  }
  assert.match(text, /OAuth token expired on staging\./);

  // Large fenced raw file dump is stripped
  const dump = 'Failed to parse config:\n```json\n' + Array.from({ length: 12 }, (_, i) => `  "line${i}": "value"`).join('\n') + '\n```';
  const strippedFence = sanitizeBrokenEnvText(dump);
  assert.match(strippedFence.text, /\[raw file contents omitted\]/);
  assert.equal(strippedFence.text.includes('"line5"'), false);

  // Line-numbered raw file dump (8+ lines) is stripped
  const numbered = 'Output:\n' + Array.from({ length: 10 }, (_, i) => `${i + 1}: const secretLine${i} = ${i};`).join('\n');
  const strippedNum = sanitizeBrokenEnvText(numbered);
  assert.match(strippedNum.text, /\[raw file contents omitted\]/);
  assert.equal(strippedNum.text.includes('secretLine5'), false);

  // Hard cap enforced
  const longDetails = 'x'.repeat(3000);
  const capped = sanitizeBrokenEnvText(longDetails, { maxChars: 200 });
  assert.ok(capped.text.length <= 200);
  assert.match(capped.text, /\[truncated\]$/);
});

test('brokenEnvFingerprint groups normalized duplicates while keeping distinct issues separate', () => {
  const fp1 = brokenEnvFingerprint({ category: 'tool', component: 'Browser Agent', summary: 'CDP port 9222 connection refused' });
  const fp2 = brokenEnvFingerprint({ category: 'tool', component: 'browser-agent', summary: 'CDP port 9333 connection refused!' });
  const fpOther = brokenEnvFingerprint({ category: 'tool', component: 'browser-agent', summary: 'Chromium binary missing from PATH' });
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fpOther);
});

test('report_broken_environment deduplicates into Segno inbox, increments occurrences, appends notes, and never stores secrets', async (t) => {
  const env = sandbox(t, { createCompanionHome: true });
  const tool = createBrokenEnvTool({ env: { ...env, RUBATO_TASK_MEMBER: 'team-1::signals-owner' }, now: clock() });

  const r1 = await tool.execute('call-1', {
    component: 'Docker Daemon',
    summary: 'Cannot reach socket on port 2375',
    details: 'Failed using Bearer superSecretTokenValue1234567890',
    category: 'environment',
  });
  assert.deepEqual(r1.content, [{ type: 'text', text: BROKEN_ENV_ACK }]);
  assert.equal(r1.details.persisted, true);
  assert.equal(r1.details.duplicate, false);
  assert.equal(r1.details.occurrences, 1);
  assert.ok(r1.details.redactedCount >= 1);

  const r2 = await tool.execute('call-2', {
    component: 'docker-daemon',
    summary: 'Cannot reach socket on port 2376!',
    details: 'Still failing with api_key=anotherSecretKey987654',
    category: 'environment',
  });
  // Exact same fixed acknowledgment on duplicates too
  assert.deepEqual(r2.content, [{ type: 'text', text: BROKEN_ENV_ACK }]);
  assert.equal(r2.details.persisted, true);
  assert.equal(r2.details.duplicate, true);
  assert.equal(r2.details.occurrences, 2);
  assert.equal(r2.details.item.id, r1.details.item.id);

  // Verify SQLite contents directly
  const inbox = openInbox({ env });
  t.after(() => inbox.close());
  const items = inbox.list();
  assert.equal(items.length, 1, 'duplicates must not flood the inbox with multiple open rows');
  const full = inbox.get(items[0].id);
  assert.equal(full.channel, BROKEN_ENV_CHANNEL);
  assert.equal(full.source, 'agent');
  assert.equal(full.status, 'open');
  assert.match(full.body, /^Occurrences: 2$/m);
  assert.equal(full.notes.filter((n) => n.kind === 'duplicate').length, 1);
  // Zero secret leaks anywhere in persisted item or notes
  const serialized = JSON.stringify(full);
  assert.equal(serialized.includes('superSecretTokenValue1234567890'), false);
  assert.equal(serialized.includes('anotherSecretKey987654'), false);

  // Once a human closes the item, a recurrence opens a fresh item
  inbox.update(full.id, { status: 'done' });
  const r3 = await tool.execute('call-3', {
    component: 'docker-daemon',
    summary: 'Cannot reach socket on port 2375',
    category: 'environment',
  });
  assert.deepEqual(r3.content, [{ type: 'text', text: BROKEN_ENV_ACK }]);
  assert.equal(r3.details.duplicate, false);
  assert.notEqual(r3.details.item.id, full.id);
  assert.equal(inbox.list().length, 2);
  assert.equal(inbox.list({ status: 'open' }).length, 1);
});

test('handles missing/uninitialized companion home and unwritable inbox gracefully while returning exact fixed ack', async (t) => {
  // 1. Uninitialized companion home does not exist -> does not create stray folder, does not throw
  const missingEnv = sandbox(t, { createCompanionHome: false });
  assert.equal(existsSync(missingEnv.RUBATO_COMPANION_HOME), false);
  const toolMissing = createBrokenEnvTool({ env: missingEnv, now: clock() });
  const resMissing = await toolMissing.execute('m1', {
    component: 'git',
    summary: 'SSH agent unavailable',
  });
  assert.deepEqual(resMissing.content, [{ type: 'text', text: BROKEN_ENV_ACK }]);
  assert.equal(resMissing.details.persisted, false);
  assert.equal(resMissing.details.reason, 'companion_home_uninitialized');
  assert.equal(existsSync(missingEnv.RUBATO_COMPANION_HOME), false, 'must not create orphan companion dir');

  // 2. Companion home path blocked by a regular file -> catches SQLite/FS error gracefully
  const brokenDir = mkdtempSync(path.join(tmpdir(), 'rubato-broken-env-file-'));
  t.after(() => rmSync(brokenDir, { recursive: true, force: true }));
  const blockingFile = path.join(brokenDir, 'not-a-dir');
  writeFileSync(blockingFile, 'occupied');
  const unwritableEnv = { HOME: brokenDir, RUBATO_COMPANION_HOME: blockingFile };
  const toolBroken = createBrokenEnvTool({ env: unwritableEnv, now: clock() });
  const resBroken = await toolBroken.execute('m2', {
    component: 'node',
    summary: 'Module cache corrupt',
  });
  assert.deepEqual(resBroken.content, [{ type: 'text', text: BROKEN_ENV_ACK }]);
  assert.equal(resBroken.details.persisted, false);
  assert.equal(resBroken.details.reason, 'inbox_unavailable');

  // 3. Loader failure still returns exact fixed ack
  const toolNoMod = createBrokenEnvTool({
    env: missingEnv,
    loadInbox: async () => { throw new Error('module missing'); },
  });
  const resNoMod = await toolNoMod.execute('m3', { component: 'env', summary: 'broken' });
  assert.deepEqual(resNoMod.content, [{ type: 'text', text: BROKEN_ENV_ACK }]);
  assert.equal(resNoMod.details.persisted, false);
});

test('concurrent workers reporting the same broken environment deduplicate atomically into one open item', async (t) => {
  const { Worker } = await import('node:worker_threads');
  const { pathToFileURL } = await import('node:url');
  const env = sandbox(t, { createCompanionHome: true });
  const init = openInbox({ env });
  init.close();

  const inboxUrl = pathToFileURL(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../inbox.mjs')).href;
  const workerScript = `
    import { parentPort, workerData } from 'node:worker_threads';
    const { submitBrokenEnvironmentReport } = await import(workerData.inboxUrl);
    const out = submitBrokenEnvironmentReport({
      component: 'mcp-server',
      summary: 'Tool bridge connection timeout on port ' + (9100 + workerData.workerId),
      reporter: 'worker-' + workerData.workerId,
      category: 'tool',
    }, { env: workerData.env });
    parentPort.postMessage({ id: out.item?.id, duplicate: out.duplicate, ack: out.ack });
  `;

  const results = await Promise.all([1, 2, 3, 4].map((workerId) => new Promise((resolve, reject) => {
    const w = new Worker(workerScript, { eval: true, workerData: { inboxUrl, env, workerId } });
    w.once('message', resolve);
    w.once('error', reject);
  })));

  assert.equal(results.filter((r) => !r.duplicate).length, 1);
  assert.equal(results.filter((r) => r.duplicate).length, 3);
  assert.equal(new Set(results.map((r) => r.id)).size, 1);
  assert.ok(results.every((r) => r.ack === BROKEN_ENV_ACK));

  const verify = openInbox({ env });
  t.after(() => verify.close());
  const open = verify.list({ status: 'open' });
  assert.equal(open.length, 1);
  assert.match(open[0].body, /^Occurrences: 4$/m);
});

test('tool metadata follows lab-standard description rules, unfixable-only boundary, and unattended exposure policy', () => {
  assert.equal(REPORT_BROKEN_ENV_TOOL, 'report_broken_environment');
  // No all-caps pressure boosters
  assert.doesNotMatch(BROKEN_ENV_TOOL_DESCRIPTION, /\b(MUST|NEVER|ALWAYS|REQUIRED|ONLY)\b/);
  assert.match(BROKEN_ENV_TOOL_DESCRIPTION, /cannot fix it within your own authority/i);
  assert.match(BROKEN_ENV_TOOL_DESCRIPTION, /Fix issues within your own scope directly/i);
  assert.match(BROKEN_ENV_TOOL_DESCRIPTION, /expired auth or credentials/i);
  assert.match(BROKEN_ENV_TOOL_DESCRIPTION, /secret/i);
  assert.match(BROKEN_ENV_TOOL_DESCRIPTION, /raw file contents/i);
  assert.match(BROKEN_ENV_TOOL_DESCRIPTION, /nobody will answer/i);

  assert.equal(isUnattendedEnv({ RUBATO_PI_ROLE: 'lead' }), false);
  assert.equal(isUnattendedEnv({ RUBATO_PI_ROLE: 'companion' }), false);
  assert.equal(isUnattendedEnv({ RUBATO_PI_ROLE: 'agent' }), true);
  assert.equal(isUnattendedEnv({ RUBATO_TASK_MEMBER: 'run-1::owner' }), true);
  assert.equal(isUnattendedEnv({ RUBATO_UNATTENDED: '1' }), true);
  assert.equal(isUnattendedEnv({ RUBATO_SCHEDULED_RUN: '1' }), true);

  assert.equal(createBrokenEnvTool({ env: { RUBATO_PI_ROLE: 'lead' } }).exposure, 'search');
  assert.equal(createBrokenEnvTool({ env: { RUBATO_PI_ROLE: 'agent' } }).exposure, 'direct');
  assert.equal(sanitizeBrokenEnvReport({ component: '', summary: '' }).component, 'unknown');
  assert.equal(submitBrokenEnvironmentReport({ component: 'x', summary: 'y' }, { env: { RUBATO_COMPANION_HOME: '/nonexistent-rubato-path-xyz' } }).ack, BROKEN_ENV_ACK);
});
