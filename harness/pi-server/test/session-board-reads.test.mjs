import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInspector } from '../src/session-inspect.mjs';

test("reading a board opens only its members' task records", async (t) => {
  const cwd = await fs.mkdtemp(path.join(tmpdir(), 'rb-board-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const stateDir = path.join(cwd, '.rubato', 'task');
  const tasks = path.join(stateDir, 'tasks');
  await fs.mkdir(tasks, { recursive: true });
  for (const [id, status] of [['st_a1', 'completed'], ['st_b2', 'running']]) {
    await fs.writeFile(path.join(tasks, `${id}.json`), JSON.stringify({ task_id: id, status }));
  }
  for (const [id, lead, members] of [['a', 'lead', { worker: 'st_a1', pending: 'st_c3' }], ['b', 'other', { worker: 'st_b2' }]]) {
    const dir = path.join(stateDir, 'teams', 'runtime', id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({ teamRunId: id, leadSessionId: lead,
      members: Object.keys(members).map((name) => ({ name, status: 'starting' })) }));
    await fs.writeFile(path.join(dir, 'task-members.json'), JSON.stringify(members));
  }

  const reads = [];
  const readFile = fs.readFile;
  const mock = t.mock.method(fs, 'readFile', (file, ...args) => {
    if (path.dirname(file) === tasks) reads.push(path.basename(file));
    return readFile(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });

  const inspector = createInspector({ cwds: () => [cwd] });
  assert.deepEqual(await inspector.boards({ sessionId: 'no-team', cwd }), []);
  assert.deepEqual(reads, []);
  const [board] = await inspector.boards({ sessionId: 'lead', cwd });
  assert.deepEqual(board.members.map(({ name, status }) => [name, status]), [['worker', 'completed'], ['pending', 'starting']]);
  assert.deepEqual(reads, ['st_a1.json']);
  reads.length = 0;
  const [fromMember] = await inspector.boards({ agentId: 'st_a1' });
  assert.deepEqual(fromMember, board);
  assert.ok(!reads.includes('st_b2.json'));
});
