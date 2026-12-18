import assert from 'node:assert/strict';
import test from 'node:test';
import { domains } from './desktop.mjs';

for (const [name, route, input] of [
  ['desktop', 'client', { language: 'ko' }],
  ['server', 'server', { defaultAutoPull: true }],
  ['keybindings', 'keybindings', { key: 'mod+b', command: 'sidebar.toggle' }],
]) {
  test(`${name}: forwards typed operations and live choices; rejects unsupported writes before sending`, async () => {
    const domain = domains[name];
    const calls = [];
    const response = { values: {}, choices: { dynamic: true } };
    const ctx = { request: async (...args) => { calls.push(args); return response; } };
    const path = `/rubato/desktop/${route}`;
    assert.equal(await domain.show(ctx), response);
    assert.deepEqual(calls.pop(), [path]);
    for (const operation of Object.keys(domain.operations)) {
      assert.equal(await domain.change(ctx, operation, input), response);
      assert.deepEqual(calls.pop(), [path, { method: 'POST', body: { operation, input } }]);
      await assert.rejects(domain.change(ctx, operation, {}));
    }
    await assert.rejects(domain.change(ctx, 'toString', input));
    assert.deepEqual(calls, []);
  });
}
