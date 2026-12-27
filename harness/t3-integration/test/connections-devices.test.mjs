import assert from 'node:assert/strict';
import test from 'node:test';
import { projectDeviceMap } from '../overlay/apps/web/src/components/settings/rubatoDeviceMap.ts';
import { saveWorkLocations } from '../overlay/packages/client-runtime/src/state/rubatoWorkLocations.ts';

const machines = ['Mac', 'server', 'PC', 'VM'].map(id => ({ id, label: id, connected: true }));
const folders = machines.map(({ id }) => ({ machineId: id, environmentId: id, projectId: 'same' }));
const map = (links, count = 3) => projectDeviceMap(machines.slice(0, count), [], folders, links, 'Mac', 0).cards;
const pair = saveWorkLocations([], 'book', folders[0], folders[1]);

test('only a primary machine without a paired phone gets the welcome hero', () => {
  const home = machines.slice(0, 1);
  assert.equal(projectDeviceMap(home, [], [], [], 'Mac', 0).welcome, true);
  assert.equal(projectDeviceMap(home, [], [], [], 'Mac', 1).welcome, false);
  assert.equal(projectDeviceMap([], [], [], [], null, 0).welcome, false);
  assert.equal(projectDeviceMap(machines, [], [], [], 'Mac', 0).welcome, false);
});
test('a reachable peer joins the primary without pretending to be a work location', () => {
  const peer = { environmentId: 'PC', label: 'Windows', status: 'reachable' };
  const initial = projectDeviceMap(machines.slice(0, 1), [peer], folders, [], 'Mac', 0);
  assert.equal(initial.welcome, false);
  const pc = initial.cards[1];
  assert.ok(pc.peerOnly && pc.reachable && !pc.workLocationConnected);
  assert.equal(pc.rows[0].folder.machineId, 'PC');
  const next = projectDeviceMap(machines.slice(0, 3), [peer], folders, [], 'Mac', 0);
  assert.equal(next.cards.length, 3);
  assert.ok(!next.cards[2].peerOnly && next.cards[2].workLocationConnected);
});
test('three machines share one highlight key, two bridges and a single default', () => {
  const links = saveWorkLocations(pair, 'book', folders[1], folders[2]);
  const rows = map(links).map(c => c.rows[0]);
  assert.deepEqual(rows.map(r => r.group), ['book', 'book', 'book']);
  assert.deepEqual(rows.map(r => r.bridge), [true, true, false]);
  assert.ok(rows.every(r => !r.showNames));
  assert.deepEqual(rows.map(r => r.preferred), [false, false, true]);
  assert.deepEqual(rows[1].others, ['Mac', 'PC']);
  const four = map(saveWorkLocations(links, 'book', folders[0], folders[3]), 4);
  assert.deepEqual(four.map(c => c.rows[0].bridge), [true, true, true, false]);
});
test('non-adjacent links name both endpoints and never cross an unrelated machine', () => {
  const rows = map(saveWorkLocations([], 'book', folders[0], folders[2])).map(c => c.rows[0]);
  assert.deepEqual(rows.map(r => r.group), ['book', null, 'book']);
  assert.deepEqual(rows.map(r => r.others), [['PC'], [], ['Mac']]);
  assert.ok(rows.every(r => !r.bridge));
  assert.deepEqual(rows.map(r => r.showNames), [true, false, true]);
});
test('physical grouping retains the WSL project ref and excludes an unrelated checkout', () => {
  const wsl = { machineId: 'PC', environmentId: 'WSL', projectId: 'same' };
  const cards = projectDeviceMap(machines, [], [...folders, wsl], saveWorkLocations([], 'x', folders[0], wsl), 'Mac', 0).cards;
  assert.deepEqual(cards[2].rows.map(r => [r.folder.environmentId, r.preferred]), [['WSL', true], ['PC', false]]);
});
