import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Server } from '@earendil-works/pi-server';
import { startSessionServer, surfaceErrorReasons } from '../src/host.mjs';
import { SessionClient } from '../src/client.mjs';

// A Windows install showed only "catalogue: Internal server error": pi-server replaces every
// error it does not know with that text, so neither the person nor a screenshot said why.
test('an engine failure reaches the app with its reason and is still logged', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-reason-'));
  const errors = [];
  const service = await startSessionServer({ socketPath: path.join(root, 'pi.sock'), sessionsDir: path.join(root, 'sessions'),
    idleMs: 70, pollMs: 50, onError: (error) => errors.push(error),
    workerFactory: () => ({ start: async () => { throw new Error("EPERM: operation not permitted, scandir 'C:\\Users\\a\\.agents\\skills\\x'"); },
      stop: async () => {}, request: async () => ({}) }) });
  const client = await new SessionClient({ socketPath: path.join(root, 'pi.sock'), serverId: service.serverId }).connect();
  t.after(async () => { await client.close(); await service.close(); await rm(root, { force: true, recursive: true }); });
  await assert.rejects(client.catalogue(root), (error) => {
    assert.match(error.message, /EPERM: operation not permitted, scandir/);
    assert.equal(error.code, 'internal_error');
    return true;
  });
  assert.ok(errors.some((error) => /EPERM/.test(error?.message)), 'the engine log lost the failure');
});

test('an error without a message keeps the generic text', () => {
  class Fake { reportError() {} toProtocolError() { return { code: 'internal_error', message: 'Internal server error' }; } }
  surfaceErrorReasons(Fake);
  assert.deepEqual(new Fake().toProtocolError(new Error('')), { code: 'internal_error', message: 'Internal server error' });
  assert.deepEqual(new Fake().toProtocolError(new Error('boom')), { code: 'internal_error', message: 'boom' });
  assert.equal(surfaceErrorReasons(Fake), false, 'patched twice');
  assert.equal(typeof Server.prototype.toProtocolError, 'function', 'pi-server no longer has toProtocolError');
});
