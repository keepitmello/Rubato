import assert from 'node:assert/strict';
import test from 'node:test';
import { automaticSyncPair, linkedLocations, locationRef, saveWorkLocations, workLocationTarget } from '../overlay/packages/client-runtime/src/state/rubatoWorkLocations.ts';

const first = { id: 'same-id', environmentId: 'machine-a', title: 'book', workspaceRoot: '/book' };
const second = { ...first, environmentId: 'machine-b' };
const other = { ...second, id: 'unrelated', workspaceRoot: '/other/book' };
const refs = [first, second].map(locationRef);
const saved = saveWorkLocations([], 'group', refs[0], refs[1]);

test('only an unambiguous repository on two physical machines syncs by itself', () => {
  const machine = p => p.environmentId;
  const a = { ...first, repositoryIdentity: { canonicalKey: 'github.com/me/book' } };
  const b = { ...second, repositoryIdentity: a.repositoryIdentity };
  assert.equal(automaticSyncPair([first, second], undefined, machine), null);
  assert.equal(automaticSyncPair([a, b], undefined, () => 'desktop'), null);
  assert.equal(automaticSyncPair([a, b, { ...a, id: 'worktree' }], undefined, machine), null);
  assert.deepEqual(automaticSyncPair([b, a], undefined, machine), [b, a]);
  assert.deepEqual(automaticSyncPair([a, b], undefined, machine, b.environmentId), [b, a]);
  assert.equal(automaticSyncPair([a, b], saved[0], machine), null);
  const enabled = { ...saved[0], syncFiles: true };
  assert.deepEqual(automaticSyncPair([first, second], enabled, machine), [first, second]);
  assert.equal(saveWorkLocations([enabled], 'group', refs[0], refs[0])[0].syncFiles, true);
});

test('a smaller peer UUID never displaces the primary or an explicitly linked memory owner', () => {
  const machine = p => p.environmentId;
  const git = { canonicalKey: 'github.com/me/book' };
  const mac = { ...first, environmentId: '48000000-0000-4000-8000-000000000001', repositoryIdentity: git };
  const peer = { ...second, environmentId: '06000000-0000-4000-8000-000000000002', repositoryIdentity: git };
  const [link] = saveWorkLocations([], 'book', locationRef(mac), locationRef(peer));
  for (const group of [[mac, peer], [peer, mac]]) {
    assert.deepEqual(automaticSyncPair(group, undefined, machine, mac.environmentId), [mac, peer]);
    assert.deepEqual(automaticSyncPair(group, { ...link, syncFiles: true }, machine, peer.environmentId), [mac, peer]);
  }
});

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
