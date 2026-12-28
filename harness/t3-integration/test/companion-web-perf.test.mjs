import test from 'node:test';
import assert from 'node:assert/strict';
import { roomFormat, roomList, retainEqual } from '../overlay/apps/web/src/state/rubatoRoomCache.ts';
import { wheelZoom } from '../overlay/apps/web/src/components/chat/rubatoWheelZoom.ts';

test('room clocks share instances only for the same locale and style', () => {
  assert.equal(roomFormat('ko'), roomFormat('ko', 'clock'));
  assert.notEqual(roomFormat('en'), roomFormat('ko'));
  assert.notEqual(roomFormat('en', 'rail'), roomFormat('en', 'title'));
});

for (const key of ['proposals', 'items', 'calls']) {
  test(`${key} keeps history on unchanged polls and supports legacy envelopes and arrays`, () => {
    const cursor = roomList(key);
    const rows = [{ id: 'one' }];
    assert.equal(cursor.revision, undefined);
    assert.equal(cursor.accept({ [key]: rows, revision: 'first' }), rows);
    assert.equal(cursor.revision, 'first');
    assert.equal(cursor.accept({ unchanged: true, revision: 'first', waking: true }), rows);
    assert.equal(cursor.accept({ [key]: structuredClone(rows) }), rows);
    assert.equal(cursor.revision, undefined);
    assert.equal(cursor.accept(structuredClone(rows)), rows);
    assert.deepEqual(cursor.accept({ [key]: [], revision: 'second' }), []);
    assert.equal(cursor.revision, 'second');
  });
}

test('timeline equality retains the old page unless a nested match changes', () => {
  const page = { matches: [{ id: 1 }] };
  assert.equal(retainEqual(page, structuredClone(page)), page);
  assert.notEqual(retainEqual(page, { matches: [{ id: 2 }] }), page);
});

test('pinch combines deltas, clamps, keeps the last focus and cancels on detach', () => {
  let callback;
  const calls = [];
  const zoom = wheelZoom(1, 4, (...args) => calls.push(args));
  globalThis.requestAnimationFrame = fn => { assert.equal(callback, undefined); callback = fn; return 1; };
  globalThis.cancelAnimationFrame = () => { callback = undefined; };
  try {
    zoom.push(-10, { x: 0, y: 0 });
    zoom.push(-200, { x: 1, y: 2 });
    assert.equal(calls.length, 0);
    callback();
    callback = undefined;
    assert.deepEqual(calls, [[4, { x: 1, y: 2 }]]);
    zoom.push(200, { x: 3, y: 4 });
    zoom.cancel();
    assert.equal(callback, undefined);
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
