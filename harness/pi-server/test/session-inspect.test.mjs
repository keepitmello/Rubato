import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { branchOf, createInspector, readActiveBranchTranscript, turnAround } from '../src/session-inspect.mjs';

const user = (id, parentId, text) => ({ type: 'message', id, parentId, timestamp: new Date().toISOString(),
  message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() } });
const assistant = (id, parentId, text) => ({ type: 'message', id, parentId, timestamp: new Date().toISOString(),
  message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp: Date.now() } });

async function fixture(t, entries) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'rb-inspect-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessionsDir = path.join(root, 'sessions');
  await mkdir(sessionsDir);
  const id = '01a00000-0000-7000-8000-000000000001';
  const file = path.join(sessionsDir, `2026-10-17T00-00-00-000Z_${id}.jsonl`);
  await writeFile(file, [{ type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: root }, ...entries]
    .map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  const inspector = () => createInspector({ agentDir: root, sessionsDir, cwds: () => [root], locate: async () => file });
  return { root, id, file, inspector };
}

const hitIds = (result) => result.results.flatMap((item) => item.hits.map((hit) => hit.entryId)).sort();

test('a reopened search index retains every matching entry', async (t) => {
  const env = await fixture(t, [user('e0', null, '세션 로그 찾기 어려움'), assistant('e1', 'e0', '로그는 여기 있어'), user('e2', 'e1', 'unrelated')]);
  const plain = await env.inspector().search({ query: '로그', limit: 8 });
  assert.deepEqual(hitIds(plain), ['e0', 'e1']);
  assert.deepEqual(hitIds(await env.inspector().search({ query: '로그', limit: 8 })), ['e0', 'e1']);
});

test('a term holding a quote or backslash matches the message text, not the escaped JSON line', async (t) => {
  const env = await fixture(t, [user('e0', null, 'he said "hi" there'), assistant('e1', 'e0', 'path C:\\work here'), user('e2', 'e1', 'said nothing')]);
  const inspector = env.inspector();
  assert.deepEqual(hitIds(await inspector.search({ query: '"hi"', limit: 8 })), ['e0']);
  assert.deepEqual(hitIds(await inspector.search({ query: 'said "hi"', limit: 8 })), ['e0']);
  assert.deepEqual(hitIds(await inspector.search({ query: 'c:\\work', limit: 8 })), ['e1']);
});

test('stored history and active-branch search follow only the selected continuation, oldest first', async (t) => {
  const entries = [user('u', null, 'First'), assistant('a', 'u', 'Answer'),
    user('discarded', 'a', 'Rewound question'), assistant('old', 'discarded', 'Rewound reply'),
    user('edited', 'a', 'New question'), assistant('last', 'edited', 'New reply')];
  const { file } = await fixture(t, entries);
  const expected = ['u', 'a', 'edited', 'last'];
  const { branch, rooted } = branchOf(entries);
  assert.deepEqual(branch.map(e => e.id), expected);
  assert.equal(rooted, true);
  assert.equal(branchOf(entries.slice(1)).rooted, false, 'a bounded tail does not claim to contain its root');
  const projected = await readActiveBranchTranscript(file);
  assert.deepEqual(projected.entries.map(e => e.entryId), expected);
  assert.equal(projected.leafId, 'last');
});

test('the turn of an entry on a rewound branch reads in its own context', () => {
  const entries = [
    { type: 'session', id: 'header' },
    user('e0', null, 'q1'), assistant('e1', 'e0', 'a1'),
    user('e2', 'e1', 'q2 before the edit'), assistant('e3', 'e2', 'old answer'),
    user('e4', 'e1', 'q2 edited'), assistant('e5', 'e4', 'new answer'),
  ];
  assert.deepEqual(turnAround(entries, 'e3').entries.map((entry) => entry.id), ['e2', 'e3']);
  assert.deepEqual(turnAround(entries, 'e1').entries.map((entry) => entry.id), ['e0', 'e1'], 'a turn ends before the next input');
  assert.deepEqual(turnAround(entries, 'e4').entries.map((entry) => entry.id), ['e4', 'e5']);
  assert.equal(turnAround(entries, 'missing'), undefined);
});

test('inspector.notes exposes both now.md and system-generated read-only user.md after rollover', async (t) => {
  const { ContextNotesStore, databasePath } = await import('../../rubato-pi/src/context-notes/store.mjs');
  const { CHECKPOINT_NOTE, INIT_ENTRY, NOTE_ENTRY, SOURCE, USER_HISTORY_NOTE, encodeBootstrap, initialWindow, nextWindow } = await import('../../rubato-pi/src/context-notes/protocol.mjs');
  const env = await fixture(t, []);
  const w0 = initialWindow();
  const w1 = nextWindow(w0);
  const branch = [
    { type: 'custom', id: 'i0', parentId: null, customType: INIT_ENTRY, data: { window: w0, hint: 'No notes yet.' } },
    { type: 'message', id: 'u1', parentId: 'i0', timestamp: new Date().toISOString(), message: { role: 'user', rubatoOrigin: 'person', content: [{ type: 'text', text: 'important requirement' }] } },
    { type: 'custom', id: 'n1', parentId: 'u1', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'saved working state', windowId: w0.windowId } },
    { type: 'compaction', id: 'c1', parentId: 'n1', firstKeptEntryId: 'n1', summary: encodeBootstrap(w1, 'rollover'), details: { source: SOURCE, window: w1, checkpointEntryId: 'n1' } },
  ];
  const store = new ContextNotesStore(databasePath(env.root, env.id));
  t.after(() => store.close());
  store.sync(branch);
  const allNotes = await env.inspector().notes(env.id, { chars: 4000 });
  assert.equal(allNotes.available, true);
  assert.deepEqual(allNotes.notes.map((n) => n.path).sort(), [CHECKPOINT_NOTE, USER_HISTORY_NOTE]);
  const userNote = allNotes.notes.find((n) => n.path === USER_HISTORY_NOTE);
  assert.match(userNote.text, /important requirement/);
});

test('inspector.notes follows active_notes across cold reopen after rewind and keeps legacy user.md consistent', async (t) => {
  const { ContextNotesStore, databasePath } = await import('../../rubato-pi/src/context-notes/store.mjs');
  const { CHECKPOINT_NOTE, INIT_ENTRY, LEGACY_USER_NOTE, NOTE_ENTRY, SOURCE, USER_HISTORY_NOTE, encodeBootstrap, initialWindow, nextWindow } = await import('../../rubato-pi/src/context-notes/protocol.mjs');
  const env = await fixture(t, []);
  const dbPath = databasePath(env.root, env.id);
  const w0 = initialWindow();
  const w1 = nextWindow(w0);
  const w2 = nextWindow(w1);
  const u1 = { type: 'message', id: 'u1', parentId: 'i0', timestamp: new Date().toISOString(), message: { role: 'user', rubatoOrigin: 'person', content: [{ type: 'text', text: 'first' }] } };
  const n1 = { type: 'custom', id: 'n1', parentId: 'u1', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'w1 checkpoint', windowId: w0.windowId } };
  const c1 = { type: 'compaction', id: 'c1', parentId: 'n1', firstKeptEntryId: 'n1', summary: encodeBootstrap(w1, 'w1'), details: { source: SOURCE, window: w1, checkpointEntryId: 'n1' } };
  const u2 = { type: 'message', id: 'u2', parentId: 'c1', timestamp: new Date().toISOString(), message: { role: 'user', rubatoOrigin: 'person', content: [{ type: 'text', text: 'second' }] } };
  const n2 = { type: 'custom', id: 'n2', parentId: 'u2', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'w2 checkpoint', windowId: w1.windowId } };
  const c2 = { type: 'compaction', id: 'c2', parentId: 'n2', firstKeptEntryId: 'n2', summary: encodeBootstrap(w2, 'w2'), details: { source: SOURCE, window: w2, checkpointEntryId: 'n2' } };
  const i0 = { type: 'custom', id: 'i0', parentId: null, customType: INIT_ENTRY, data: { window: w0, hint: 'No notes yet.' } };

  // Sync through Window 2 and close.
  let store = new ContextNotesStore(dbPath);
  store.sync([i0, u1, n1, c1, u2, n2, c2]);
  store.close();

  // Cold reopen rewound to Window 0 (only i0, u1): both local store and inspector must see zero notes.
  store = new ContextNotesStore(dbPath);
  store.sync([i0, u1]);
  assert.deepEqual(store.noteList({}).files, []);
  const atW0 = await env.inspector().notes(env.id, { chars: 4000 });
  assert.deepEqual(atW0.notes, [], 'cold reopen rewind to window 0 exposes no stale user.md or now.md');
  store.close();

  // Cold reopen rewound to Window 1 (i0..c1): inspector sees Window 1 now.md and user.md (only "first", never "second").
  store = new ContextNotesStore(dbPath);
  store.sync([i0, u1, n1, c1]);
  const atW1 = await env.inspector().notes(env.id, { chars: 4000 });
  assert.deepEqual(atW1.notes.map((n) => n.path).sort(), [CHECKPOINT_NOTE, USER_HISTORY_NOTE]);
  assert.equal(atW1.notes.find((n) => n.path === CHECKPOINT_NOTE).text, 'w1 checkpoint');
  const w1User = atW1.notes.find((n) => n.path === USER_HISTORY_NOTE).text;
  assert.match(w1User, /first/);
  assert.doesNotMatch(w1User, /second/);
  store.close();

  // Legacy user-authored user.md saved even after rollover maps to legacy/user.md consistently in local and inspector.
  const legacyAfter = { type: 'custom', id: 'n_legacy', parentId: 'c1', customType: NOTE_ENTRY, data: { path: USER_HISTORY_NOTE, text: 'old user authored note', windowId: w1.windowId } };
  store = new ContextNotesStore(dbPath);
  t.after(() => store.close());
  store.sync([i0, u1, n1, c1, legacyAfter]);
  assert.deepEqual(store.noteList({}).files.map((f) => f.path).sort(), [LEGACY_USER_NOTE, CHECKPOINT_NOTE, USER_HISTORY_NOTE]);
  const withLegacy = await env.inspector().notes(env.id, { chars: 4000 });
  assert.deepEqual(withLegacy.notes.map((n) => n.path).sort(), [LEGACY_USER_NOTE, CHECKPOINT_NOTE, USER_HISTORY_NOTE]);
  assert.equal(withLegacy.notes.find((n) => n.path === LEGACY_USER_NOTE).text, 'old user authored note');
  assert.match(withLegacy.notes.find((n) => n.path === USER_HISTORY_NOTE).text, /first/);
});

test('tools-enabled search does not contaminate subsequent default searches with wakes or restarts', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rubato-inspect-wake-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessionsDir = path.join(root, 'sessions');
  await mkdir(sessionsDir, { recursive: true });
  const sessionFile = path.join(sessionsDir, '2026-12-25T00-00-00-000Z_01010101-0101-4101-8101-010101010101.jsonl');
  await writeFile(sessionFile, [
    JSON.stringify({ type: 'session', id: '01010101-0101-4101-8101-010101010101', cwd: root }),
    JSON.stringify({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'ordinary topic alpha' } }),
    JSON.stringify({ type: 'custom_message', id: 'w1', parentId: 'u1', customType: 'rubato-session-message', details: { kind: 'wake', text: 'unique-wake-sentinel-991' }, content: [{ type: 'text', text: 'unique-wake-sentinel-991' }] }),
    JSON.stringify({ type: 'message', id: 'r1', parentId: 'w1', message: { role: 'user', rubatoOrigin: 'restart', content: 'unique-restart-sentinel-882' } }),
  ].join('\n') + '\n');
  const inspector = createInspector({ agentDir: root, sessionsDir, cwds: () => [root], locate: () => sessionFile });
  const beforeDefault = await inspector.search({ query: 'unique-wake-sentinel-991', tools: false });
  assert.equal(beforeDefault.results.length, 0);
  const withTools = await inspector.search({ query: 'unique-wake-sentinel-991', tools: true });
  assert.equal(withTools.results.length, 1);
  const afterDefault = await inspector.search({ query: 'unique-wake-sentinel-991', tools: false });
  assert.equal(afterDefault.results.length, 0, 'default search must not return wake cached by tools search');
  const afterRestartDefault = await inspector.search({ query: 'unique-restart-sentinel-882', tools: false });
  assert.equal(afterRestartDefault.results.length, 0, 'default search must not return restart cached by tools search');
  const restartWithTools = await inspector.search({ query: 'unique-restart-sentinel-882', tools: true });
  assert.equal(restartWithTools.results.length, 1);
});
