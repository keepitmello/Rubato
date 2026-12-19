import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { SessionProcess } from '../src/session-process.mjs';
import { PiCommandRejected } from '../src/contracts.mjs';

async function start(t, id, link = {}) {
  const worker = new SessionProcess({ id }, { link, entry: new URL('./fixtures/session-process.mjs', import.meta.url) });
  t.after(() => worker.stop());
  assert.equal((await worker.start()).sessionId, id);
  return worker;
}

test('a failed app process rejects its own pending turn only; its neighbour retains event ordering and can reopen it', async t => {
  const a = await start(t, 'a');
  const b = await start(t, 'b', { list: async () => a.closed });
  const blocked = assert.rejects(a.request({ type: 'block' }), /exited/);
  await assert.rejects(a.request({ type: 'fail' }), /exited/);
  await blocked;
  assert.ok(await a.terminated);
  assert.equal(await b.request({ type: 'link' }), true);
  const events = [];
  b.on('event', event => events.push(event.type));
  const response = await b.request({ type: 'state' }, { withBoundary: true });
  assert.deepEqual(events, ['agent_start']);
  assert.equal(response.eventSequence, b.eventSequence);
  assert.equal(response.data, 'b');
  assert.notEqual((await start(t, 'a')).id, a.id);
});

test('session tools can reenter the router, cancel a wait and drain independently', { timeout: 10_000 }, async t => {
  const worker = await start(t, 'lead', {
    list: () => worker.request({ type: 'state' }),
    wait: async ({ signal }) => { await once(signal, 'abort'); return 'cancelled'; },
  });
  assert.equal(await worker.request({ type: 'link' }), 'lead');
  assert.equal(await worker.request({ type: 'wait' }), 'cancelled');
  await assert.rejects(worker.request({ type: 'deny' }), PiCommandRejected);
  worker.beginDrain();
  assert.equal(worker.quiet, false);
  await worker.request({ type: 'state' });
  assert.equal(worker.quiet, true);
  assert.equal(await worker.stop(), undefined);
});
