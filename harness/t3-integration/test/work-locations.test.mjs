import assert from 'node:assert/strict';
import test from 'node:test';
import { linkedLocations, locationRef, saveWorkLocations, workLocationTarget } from '../overlay/packages/client-runtime/src/state/rubatoWorkLocations.ts';

const first = { id: 'same-id', environmentId: 'machine-a', title: 'book', workspaceRoot: '/book' };
const second = { ...first, environmentId: 'machine-b' };
const other = { ...second, id: 'unrelated', workspaceRoot: '/other/book' };
const refs = [first, second].map(locationRef);
const saved = saveWorkLocations([], 'group', refs[0], refs[1]);

test('a link and its default survive restart without names, paths or Git metadata', () => {
  const links = JSON.parse(JSON.stringify(saved));
  const missing = { ...first, workspaceRoot: null, title: 'renamed' };
  assert.equal(workLocationTarget(links, missing, [missing, second, other]), second);
  assert.equal(workLocationTarget(links, other, [first, second, other]), other);
  assert.equal(linkedLocations(links, locationRef(missing)).key, 'group');
  assert.equal(workLocationTarget([], first, [first]), first);
});

test('offline, unpaired, or archived defaults never fall back to a different project', () => {
  assert.equal(workLocationTarget(saved, first, [first, other]), null);
  assert.equal(workLocationTarget(saved, first, [first, { ...second, archivedAt: 'today' }]), null);
  assert.equal(workLocationTarget(saved, second, [first, other]), null);
});
test('a later update retains offline members and never steals a member from another group', () => {
  const third = { ...first, environmentId: 'machine-c' };
  const added = saveWorkLocations(saved, 'group', refs[1], locationRef(third));
  const next = saveWorkLocations(added, 'group', locationRef(third), refs[0]);
  assert.deepEqual(next[0].members, [...refs, locationRef(third)]);
  assert.equal(workLocationTarget(next, second, [first, second, third]), first);
  assert.equal(saveWorkLocations(next, 'new', locationRef(other), refs[1]), next);
  assert.deepEqual(saveWorkLocations([], 'group', refs[0], refs[0]), []);
  assert.equal(workLocationTarget(saved, first, [first, second]), second);
});
