import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  INLINE_PROMPT_LABEL, listSessionPrompts, registerSessionPrompt, renameSessionPrompt, resolveCustomAgyAgentPrompt,
  resolveSessionPrompt, SESSION_PROMPT_LIMIT, sessionPromptPlaces, unregisterSessionPrompt,
} from '../src/session-prompts.mjs';
import { SYSTEM_PROMPT_LIMIT } from '../../pi-server/src/session-files.mjs';

async function places(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-prompts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, ...sessionPromptPlaces({ home: root }) };
}

async function put(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}

const shown = async (where) => (await listSessionPrompts(where)).map((entry) => [entry.label, entry.source, entry.missing ?? false]);

test('the first read fills the registry once from where prompts used to be found', async (t) => {
  const where = await places(t);
  const zeta = await put(path.join(where.folder, 'zeta.md'), 'Z');
  const alpha = await put(path.join(where.folder, 'alpha.txt'), 'A');
  await put(path.join(where.folder, '.hidden.md'), 'H');
  await put(path.join(where.folder, 'image.png'), 'P');
  await mkdir(path.join(where.folder, 'dir.md'));
  const soul = await put(where.extras[0], 'SOUL');
  const helena = await put(path.join(where.agyAgentsDir, 'helena.md'), '---\nname: 헬레나\n---\n안녕\n');
  for (const internal of ['rubato-lead.md', 'rubato-teammate.md', 'rubato-agent.md', 'rubato-companion-deadbeef.md', 'rubato-prompt-deadbeef.md'])
    await put(path.join(where.agyAgentsDir, internal), 'internal');

  assert.deepEqual(await shown(where), [
    ['alpha', alpha, false],
    ['zeta', zeta, false],
    ['SOUL', soul, false],
    ['헬레나', helena, false],
  ]);
  const saved = JSON.parse(await readFile(where.registry, 'utf8'));
  assert.equal(saved.prompts.length, 4);

  // Taken off the list, a seeded file stays off: the registry is filled only when it is missing.
  await unregisterSessionPrompt(`file:${soul}`, where);
  assert.deepEqual((await shown(where)).map(([label]) => label), ['alpha', 'zeta', '헬레나']);
});

test('nothing to find makes an empty registry', async (t) => {
  const where = await places(t);
  assert.deepEqual(await listSessionPrompts(where), []);
  assert.deepEqual(JSON.parse(await readFile(where.registry, 'utf8')), { version: 1, prompts: [] });
});

test('a file is registered where it lives, named by its frontmatter or file name, once', async (t) => {
  const where = await places(t);
  const pirate = await put(path.join(where.root, 'Desktop', 'pirate.md'), 'You are a pirate.\n');
  const agent = await put(path.join(where.root, 'agents', 'x.md'), '---\nname: "Captain"\n---\nAhoy\n');

  assert.deepEqual(await registerSessionPrompt(pirate, where), { id: `file:${pirate}`, label: 'pirate', source: pirate });
  assert.deepEqual(await registerSessionPrompt(agent, where), { id: `file:${agent}`, label: 'Captain', source: agent });
  assert.deepEqual(await registerSessionPrompt(pirate, where), { id: `file:${pirate}`, label: 'pirate', source: pirate });
  assert.deepEqual((await shown(where)).map(([label]) => label), ['pirate', 'Captain']);

  await assert.rejects(registerSessionPrompt('pirate.md', where), /on this Mac/);
  await assert.rejects(registerSessionPrompt(await put(path.join(where.root, 'a.png'), 'P'), where), /Markdown or text/);
  await assert.rejects(registerSessionPrompt(path.join(where.root, 'nope.md'), where), /not a file/);
  await assert.rejects(registerSessionPrompt(await put(path.join(where.root, 'blank.md'), '  \n'), where), /empty/);
  await assert.rejects(registerSessionPrompt(await put(path.join(where.root, 'meta.md'), '---\nname: x\n---\n'), where), /empty/);
});

test('a registered file is read when chosen; later edits reach the next conversation; anything else is refused', async (t) => {
  const where = await places(t);
  const file = await put(path.join(where.root, 'Desktop', 'helena.md'), '---\nname: 헬레나\n---\nYou are Helena.\n');
  const { id } = await registerSessionPrompt(file, where);
  assert.deepEqual(await resolveSessionPrompt({ id }, where), { text: 'You are Helena.\n', label: '헬레나', source: file });
  await writeFile(file, 'Helena, revised.');
  assert.equal((await resolveSessionPrompt({ id }, where)).text, 'Helena, revised.');

  const secret = await put(path.join(where.root, 'secret.md'), 'secret');
  await assert.rejects(resolveSessionPrompt({ id: `file:${secret}` }, where), /no longer registered/);

  await unlink(file);
  assert.deepEqual(await shown(where), [['헬레나', file, true]]);
  await assert.rejects(resolveSessionPrompt({ id }, where), /no longer there/);
});

test('a text file keeps a leading frontmatter-looking block as prompt text', async (t) => {
  const where = await places(t);
  const file = await put(path.join(where.root, 'plain.txt'), '---\nname: x\n---\nbody');
  const { id, label } = await registerSessionPrompt(file, where);
  assert.equal(label, 'plain');
  assert.equal((await resolveSessionPrompt({ id }, where)).text, '---\nname: x\n---\nbody');
});

test('renaming and removing change only the list', async (t) => {
  const where = await places(t);
  const file = await put(path.join(where.root, 'memo.md'), 'Memo');
  const { id } = await registerSessionPrompt(file, where);
  assert.deepEqual((await renameSessionPrompt(id, '  비망록  ', where)).map((entry) => entry.label), ['비망록']);
  assert.equal((await resolveSessionPrompt({ id }, where)).label, '비망록');
  await assert.rejects(renameSessionPrompt(id, '   ', where), /empty/);
  await assert.rejects(renameSessionPrompt('file:/elsewhere.md', 'x', where), /not registered/);
  assert.deepEqual(await unregisterSessionPrompt(id, where), []);
  assert.equal(await readFile(file, 'utf8'), 'Memo', 'the file itself stays');
  await assert.rejects(unregisterSessionPrompt(id, where), /not registered/);
});

test('text handed over whole keeps its name or gets the inline name', async () => {
  assert.deepEqual(await resolveSessionPrompt({ text: 'Be brief.', label: '  terse ' }), { text: 'Be brief.', label: 'terse' });
  assert.deepEqual(await resolveSessionPrompt({ text: 'Be brief.' }), { text: 'Be brief.', label: INLINE_PROMPT_LABEL });
  await assert.rejects(resolveSessionPrompt({ text: 'x'.repeat(SESSION_PROMPT_LIMIT + 1) }), /longer than/);
  assert.equal(SESSION_PROMPT_LIMIT, SYSTEM_PROMPT_LIMIT, 'the app refuses what pi-server would refuse');
});

test('a legacy AGY thread finds its agent in the agents folder whether or not it is registered', async (t) => {
  const where = await places(t);
  await put(path.join(where.agyAgentsDir, 'helena.md'), '---\nname: 헬레나\n---\nYou are Helena.\n');
  await put(where.registry, '{"version":1,"prompts":[]}\n');
  assert.deepEqual(await resolveCustomAgyAgentPrompt('헬레나', where),
    { text: 'You are Helena.\n', label: '헬레나', source: path.join(where.agyAgentsDir, 'helena.md') });
  assert.equal((await resolveCustomAgyAgentPrompt('HELENA', where))?.label, '헬레나');
  assert.equal(await resolveCustomAgyAgentPrompt('rubato-lead', where), null);
  assert.equal(await resolveCustomAgyAgentPrompt('nobody', where), null);
});

test('removing one prompt while renaming another keeps both edits', async (t) => {
  const where = await places(t);
  const remove = await put(path.join(where.root, 'remove.md'), 'Remove me');
  const keep = await put(path.join(where.root, 'keep.md'), 'Keep me');
  const first = await registerSessionPrompt(remove, where);
  const second = await registerSessionPrompt(keep, where);

  await Promise.all([
    unregisterSessionPrompt(first.id, where),
    renameSessionPrompt(second.id, 'Renamed', where),
  ]);

  assert.deepEqual(await shown(where), [['Renamed', keep, false]]);
});
