import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SAID_KIND } from '../../t3-integration/src/said-echo.mjs';
import { launchApp } from '../apps/launch.mjs';
import { writeState } from '../companion.mjs';

test('the launch card targets the active room with exactly one standalone assistant marker', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-app-launch-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { HOME: home, RUBATO_COMPANION_HOME: path.join(home, 'garden'), RUBATO_COMPANION_ID: 'garden' };
  writeState({ sessionId: 'garden-session' }, env);
  let release;
  const written = new Promise(resolve => { release = resolve; });
  const calls = [];
  let finished = false;
  const launch = launchApp(env, { id: 'map', name: 'This does not enter the message' }, call => {
    calls.push(call);
    return written;
  }).then(result => { finished = true; return result; });
  assert.equal(calls.length, 1);
  const [{ companionId, sessionId, item }] = calls;
  assert.equal(companionId, 'garden');
  assert.equal(sessionId, 'garden-session');
  assert.equal(item.ownRun, true);
  assert.equal(item.context.records[0].kind, SAID_KIND);
  assert.equal(item.text, '[[rubato-app:map]]');
  assert.equal(finished, false, 'the receipt waits for the room write');
  release();
  assert.deepEqual(await launch, { messageId: item.id });
  const second = await launchApp(env, { id: 'map' }, async () => {});
  assert.notEqual(second.messageId, item.id, 'sending the same card again creates a new message');
});

test('only valid app IDs and active rooms are publishable, and write failures propagate', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-app-launch-errors-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { HOME: home };
  const neverWrite = () => assert.fail('published an invalid launch card');
  await assert.rejects(launchApp(env, { id: 'map]]\n[[rubato-app:other' }, neverWrite), { status: 400 });
  await assert.rejects(launchApp(env, { id: 'map' }, neverWrite), { status: 404 });
  writeState({ sessionId: 'active' }, env);
  await assert.rejects(launchApp(env, { id: 'map' }), { status: 503 });
  const failure = new Error('projection failure');
  await assert.rejects(launchApp(env, { id: 'map' }, async () => { throw failure; }), error => error === failure);
});
