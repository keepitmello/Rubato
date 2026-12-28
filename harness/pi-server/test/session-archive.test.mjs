import { SessionManager } from '@earendil-works/pi-coding-agent';
import { findRewindTarget, messageFingerprint } from '../../pi-runtime/features/conversation-rewind/rewind.mjs';
import { openTodoTaskContents } from '../../pi-runtime/features/user-commands-agent/goal/todo-nag.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ARCHIVE_ENTRY,
  archiveDirFor,
  archiveSegmentFiles,
  archiveSegmentFilesSync,
  archiveSessionFile,
} from '../src/session-archive.mjs';
import { readSessionMetadata } from '../src/session-metadata.mjs';
import { SessionFiles } from '../src/session-files.mjs';
import { threadPage } from '../src/thread-history.mjs';
import { createInspector } from '../src/session-inspect.mjs';
import { createSessionLink } from '../src/session-link.mjs';
import { openIndex } from '../src/session-search-index.mjs';
import { journals } from '../../companion/dream/journal.mjs';
import { COMPANION_ENTRY } from '../../companion/companion.mjs';
import { INIT_ENTRY, MODE_ENTRY, NOTE_ENTRY, PREPARE_ENTRY, SOURCE, encodeBootstrap, initialWindow, nextWindow } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { ContextNotesStore, databasePath } from '../../rubato-pi/src/context-notes/store.mjs';
import { readAuthoritativeBranch } from '../../rubato-pi/src/context-notes/history-source.mjs';

function buildSyntheticCompanionSession({ dir, sessionId, cwd, windowCount, startWindow = 0, existingLines = null, prevId = null, win = null }) {
  const lines = existingLines ? [...existingLines] : [];
  let parentId = prevId;
  let seq = existingLines ? existingLines.length + 100 : 1;
  const nextId = (prefix) => `${prefix}${String(seq++).padStart(4, '0')}`;
  const baseMs = Date.parse('2026-11-01T00:00:00.000Z');
  const ts = () => new Date(baseMs + seq * 60_000).toISOString();
  let currentWin = win ?? initialWindow();

  const push = (entry) => {
    const full = { ...entry, parentId, timestamp: entry.timestamp ?? ts() };
    lines.push(JSON.stringify(full));
    parentId = full.id;
    return full;
  };

  if (!existingLines) {
    lines.push(JSON.stringify({ type: 'session', version: 3, id: sessionId, timestamp: ts(), cwd }));
    push({ id: nextId('cp'), type: 'custom', customType: COMPANION_ENTRY, data: { since: ts(), id: 'segno' } });
    push({ id: nextId('si'), type: 'session_info', name: 'Segno' });
    push({ id: nextId('md'), type: 'model_change', provider: 'rubato-companion-acp-segno', modelId: 'gemini-4-neon-high' });
    push({ id: nextId('tl'), type: 'thinking_level_change', thinkingLevel: 'high' });
    push({ id: nextId('in'), type: 'custom', customType: INIT_ENTRY, data: { window: currentWin } });
    push({ id: nextId('mo'), type: 'custom', customType: MODE_ENTRY, data: { mode: 'history-notes' } });
    // A reference note written in window 0 that is never rewritten later; must survive archiving.
    push({
      id: nextId('nt'), type: 'custom', customType: NOTE_ENTRY,
      data: { path: 'ref-plan.md', text: 'Immutable reference note from window 0', windowId: currentWin.windowId, operationId: 'op-ref-0' },
    });
  }

  const userIdsByWindow = new Map();
  for (let w = startWindow; w < startWindow + windowCount; w += 1) {
    const uId = nextId('u');
    const userTs = baseMs + seq * 60_000;
    push({
      id: uId, type: 'message',
      message: {
        role: 'user', timestamp: userTs, rubatoAppText: true, rubatoAppMessageId: `app-w${w}`,
        content: [{ type: 'text', text: `window-${w} unique keyword alpha_w${w} 질문` }],
      },
    });
    const aId = nextId('a');
    push({
      id: aId, type: 'message',
      message: {
        role: 'assistant', provider: 'rubato-companion-acp-segno', model: 'gemini-4-neon-high',
        stopReason: 'stop', timestamp: userTs + 1000,
        content: [{ type: 'text', text: `window-${w} answer beta_w${w} 답변` }],
      },
    });
    userIdsByWindow.set(w, { uId, aId });
    if (w < startWindow + windowCount - 1) {
      push({
        id: nextId('nw'), type: 'custom', customType: NOTE_ENTRY,
        data: { path: 'now.md', text: `Checkpoint at window ${w}`, windowId: currentWin.windowId, operationId: `op-now-${w}` },
      });
      const prep = push({ id: nextId('pr'), type: 'custom', customType: PREPARE_ENTRY, data: { windowId: currentWin.windowId } });
      currentWin = nextWindow(currentWin);
      push({
        id: nextId('cm'), type: 'compaction', firstKeptEntryId: prep.id, tokensBefore: 50000,
        summary: encodeBootstrap(currentWin, `Window ${w + 1}`),
        details: { source: SOURCE, window: currentWin },
      });
    }
  }

  const file = path.join(dir, `2026-11-01T00-00-00-000Z_${sessionId}.jsonl`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  return { file, lines, leafId: parentId, currentWin, userIdsByWindow };
}

function fakeManagerFromFile(file) {
  const all = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const header = all.find((e) => e.type === 'session');
  const entries = all.filter((e) => e.type !== 'session');
  return {
    getSessionId: () => header.id,
    getEntries: () => entries,
    getLeafId: () => entries.at(-1)?.id ?? null,
  };
}

test('window archiving keeps newest 10 windows hot across multiple rollovers while preserving metadata, notes SQLite, thread scrolling, session_read, and session_search', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-archive-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const sessionsDir = path.join(agentDir, 'sessions');
  const cwd = path.join(root, 'companion-home');
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  const sessionId = '01a19761-258f-7697-9f4d-b1fc0dfac547';
  const built = buildSyntheticCompanionSession({ dir: sessionsDir, sessionId, cwd, windowCount: 15 });

  // Sync context-notes SQLite BEFORE archiving to prove existing message hashes stay 100% intact.
  const store = new ContextNotesStore(databasePath(agentDir, sessionId));
  t.after(() => store.close());
  store.sync(readAuthoritativeBranch(fakeManagerFromFile(built.file)));
  assert.equal(store.noteText('ref-plan.md'), 'Immutable reference note from window 0');

  const metaBefore = await readSessionMetadata(built.file, statSync(built.file, { bigint: true }));
  assert.equal(metaBefore.messageCount, 30);
  assert.equal(metaBefore.companion, true);
  assert.equal(metaBefore.companionId, 'segno');

  // Rollover #1: 14 compactions -> keep 10 hot, archive older 4 windows into 0001.jsonl.
  const r1 = archiveSessionFile(built.file, { keepWindows: 10, triggerWindows: 11 });
  assert.equal(r1.archived, true);
  assert.equal(r1.segment, '0001.jsonl');
  assert.ok(r1.afterBytes < r1.beforeBytes);
  assert.deepEqual(archiveSegmentFilesSync(built.file).map((f) => path.basename(f)), ['0001.jsonl']);

  // Context-notes SQLite syncs cleanly against the rotated active file with ZERO hash errors and keeps ref-plan.md.
  store.sync(readAuthoritativeBranch(fakeManagerFromFile(built.file)));
  assert.equal(store.noteText('ref-plan.md'), 'Immutable reference note from window 0');
  assert.equal(store.noteText('now.md'), 'Checkpoint at window 13');

  // Metadata matches 100% before vs after rollover, and SessionFiles.list() never lists archive segments as sessions.
  const metaAfter1 = await readSessionMetadata(built.file, statSync(built.file, { bigint: true }));
  assert.equal(metaAfter1.id, metaBefore.id);
  assert.equal(metaAfter1.title, metaBefore.title);
  assert.equal(metaAfter1.messageCount, metaBefore.messageCount);
  assert.equal(metaAfter1.companion, true);
  assert.equal(metaAfter1.companionId, 'segno');

  const sf = new SessionFiles(sessionsDir);
  const listed = await sf.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, sessionId);
  assert.equal(listed[0].messageCount, 30);

  // Append 4 more windows and run Rollover #2 -> creates 0002.jsonl.
  const activeLines = readFileSync(built.file, 'utf8').trim().split('\n');
  const activeLeaf = JSON.parse(activeLines.at(-1)).id;
  const built2 = buildSyntheticCompanionSession({
    dir: sessionsDir, sessionId, cwd, windowCount: 4, startWindow: 15,
    existingLines: activeLines, prevId: activeLeaf, win: built.currentWin,
  });
  const r2 = archiveSessionFile(built2.file, { keepWindows: 10, triggerWindows: 11 });
  assert.equal(r2.archived, true);
  assert.equal(r2.segment, '0002.jsonl');
  assert.deepEqual((await archiveSegmentFiles(built2.file)).map((f) => path.basename(f)), ['0001.jsonl', '0002.jsonl']);

  // Context-notes SQLite still syncs cleanly after Rollover #2 and retains ref-plan.md from window 0.
  store.sync(readAuthoritativeBranch(fakeManagerFromFile(built2.file)));
  assert.equal(store.noteText('ref-plan.md'), 'Immutable reference note from window 0');
  const metaAfter2 = await readSessionMetadata(built2.file, statSync(built2.file, { bigint: true }));
  assert.equal(metaAfter2.messageCount, 38);

  // Thread history pagination (`threadPage`) scrolls across active -> 0002.jsonl -> 0001.jsonl to window 0!
  const pages = [];
  let cursor;
  do {
    const page = await threadPage({ file: built2.file, id: sessionId, version: 3, cursor });
    pages.push(page.messages);
    cursor = page.next;
  } while (cursor);
  const allThreadMessages = pages.reverse().flat();
  assert.equal(allThreadMessages.length, 38, 'every message across active + 2 archive segments is returned');
  assert.match(allThreadMessages[0].content[0].text, /window-0/);
  assert.match(allThreadMessages.at(-1).content[0].text, /window-18/);

  // session_read (recent, beforeEntryId scrolling, entryId jumps) and session_search across all segments!
  const host = {
    directory: {
      value: {
        sessions: [{
          sessionId, cwd, title: 'Segno', status: 'stored', messageCount: 38,
          companion: true, companionId: 'segno', modifiedAt: Date.now(), updatedAt: Date.now(),
        }],
      },
    },
    files: sf,
    resolveSession: (id) => sf.resolve(id),
    getSessionWorker: () => null,
  };
  const link = createSessionLink();
  link.bind({ host, sessionsDir, socketPath: path.join(root, 'pi.sock'), serverId: 'test-server', env: { HOME: root } });

  // Scroll all the way back to window 0 via repeated `beforeEntryId`!
  const scrolled = [];
  let page = await link.api.read({ sessionId, messages: 8 });
  scrolled.unshift(...page.messages);
  while (page.truncated && page.messages.length > 0) {
    page = await link.api.read({ sessionId, messages: 8, beforeEntryId: page.messages[0].entryId });
    scrolled.unshift(...page.messages);
  }
  assert.equal(scrolled.length, 38, 'session_read beforeEntryId scrolls seamlessly through all archive segments');
  assert.match(scrolled[0].text, /alpha_w0/);
  assert.match(scrolled.at(-1).text, /beta_w18/);

  // Jump directly to window 0 entryId (lives in 0001.jsonl), both normal and activeBranch: true!
  const w0User = built.userIdsByWindow.get(0).uId;
  const jumpAll = await link.api.read({ sessionId, entryId: w0User });
  assert.match(jumpAll.messages[0].text, /alpha_w0/);
  const jumpActive = await link.api.read({ sessionId, entryId: w0User, activeBranch: true });
  assert.match(jumpActive.messages[0].text, /alpha_w0/);

  // session_search finds keywords in 0001.jsonl (window 0), 0002.jsonl (window 5), and active file (window 18)!
  for (const [kw, expectedWin] of [['alpha_w0', 0], ['alpha_w5', 5], ['alpha_w18', 18]]) {
    const found = await link.api.search({ query: kw, sessionId });
    assert.equal(found.results.length, 1, `search must find ${kw} from window ${expectedWin}`);
    assert.equal(found.results[0].sessionId, sessionId);
    const hit = found.results[0].hits.find((m) => m.snippet.includes(kw));
    assert.ok(hit, `expected snippet containing ${kw}`);
    const opened = await link.api.read({ sessionId, entryId: hit.entryId });
    assert.ok(opened.messages.some((m) => m.text.includes(kw)), `session_read must open search hit ${hit.entryId}`);
  }

  // Confirm dream journal discovery ignores -archive directory and returns the companion once.
  const discovered = [...journals([sessionsDir], { profile: { id: 'segno', home: cwd } })];
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].path, built2.file);
});

test('commitGuard returning false aborts rollover without modifying sessionFile or leaving orphan segment/temp files', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-archive-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessionId = '01a19761-258f-7697-9f4d-b1fc0dfac548';
  const built = buildSyntheticCompanionSession({ dir: root, sessionId, cwd: root, windowCount: 15 });
  const original = readFileSync(built.file, 'utf8');
  const res = archiveSessionFile(built.file, { keepWindows: 10, triggerWindows: 11, commitGuard: () => false });
  assert.equal(res.archived, false);
  assert.equal(res.reason, 'concurrent-write');
  assert.equal(readFileSync(built.file, 'utf8'), original);
  const archDir = archiveDirFor(built.file);
  assert.deepEqual(existsSync(archDir) ? readdirSync(archDir) : [], []);
});

test('reopened ordinary sessions keep their outstanding tasks and cache-warming choice across rollover', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-archive-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessionId = '01a19761-258f-7697-9f4d-b1fc0dfac548';
  const warming = { enabled: false };
  const phases = [{ name: 'Release', tasks: [{ content: 'Publish notes', status: 'pending' }] }];
  const entries = [
    { type: 'session', version: 3, id: sessionId, cwd: root, timestamp: new Date().toISOString() },
    { type: 'custom', id: 'warm-on', parentId: null, customType: 'rubato.cache-warming', data: { enabled: true } },
    { type: 'custom', id: 'warm-off', parentId: 'warm-on', customType: 'rubato.cache-warming', data: warming },
    { type: 'custom', id: 'todo', parentId: 'warm-off', customType: 'senpi.todo-state', data: { schema: 'v2', phases } },
  ];
  const { file } = buildSyntheticCompanionSession({
    dir: root, cwd: root, sessionId, windowCount: 15,
    existingLines: entries.map(entry => JSON.stringify(entry)), prevId: 'todo',
  });
  const verify = () => {
    const branch = SessionManager.open(file, root).getBranch();
    assert.deepEqual({
      tasks: openTodoTaskContents(branch),
      warming: branch.findLast(entry => entry.customType === 'rubato.cache-warming')?.data,
    }, { tasks: ['Publish notes'], warming });
  };
  verify();
  assert.equal(archiveSessionFile(file).archived, true);
  verify();
});

test('a full ordinary-thread rewind never treats the oldest hot prompt as the start', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-archive-rewind-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessionId = '01a19761-258f-7697-9f4d-b1fc0dfac549';
  const header = { type: 'session', version: 3, id: sessionId, cwd: root, timestamp: new Date().toISOString() };
  const { file, userIdsByWindow } = buildSyntheticCompanionSession({
    dir: root, cwd: root, sessionId, windowCount: 15, existingLines: [JSON.stringify(header)],
  });
  const branch = () => SessionManager.open(file, root).getBranch();
  const first = userIdsByWindow.get(0).uId;
  assert.equal(findRewindTarget(branch(), { keep: [] }), first);
  assert.equal(archiveSessionFile(file).archived, true);
  const hot = branch();
  assert.ok(!hot.some(entry => entry.id === first));
  const lastReply = hot.find(entry => entry.id === userIdsByWindow.get(13).aId);
  assert.equal(findRewindTarget(hot, { keep: [messageFingerprint(lastReply.message)] }), userIdsByWindow.get(14).uId);
  assert.throws(() => findRewindTarget(hot, { keep: [] }), /archived/i);
});

test('directory polling never publishes a new archive segment as a second conversation', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-directory-archive-'));
  const sf = new SessionFiles(dir);
  t.after(async () => { await sf.close(); rmSync(dir, { recursive: true, force: true }); });
  const input = { dir, sessionId: 'test-watched', cwd: dir };
  const first = buildSyntheticCompanionSession({ ...input, windowCount: 15 });
  assert.equal(archiveSessionFile(first.file, { keepWindows: 10, triggerWindows: 11 }).archived, true);
  if (!await sf.startWatch()) return t.skip('recursive file watching unavailable');
  assert.equal((await sf.poll()).records.length, 1);
  const active = readFileSync(first.file, 'utf8').trim().split('\n');
  const next = buildSyntheticCompanionSession({ ...input, windowCount: 4, startWindow: 15,
    existingLines: active, prevId: JSON.parse(active.at(-1)).id, win: first.currentWin });
  assert.equal(archiveSessionFile(next.file, { keepWindows: 10, triggerWindows: 11 }).segment, '0002.jsonl');
  // Watch delivery is asynchronous. Wait for the updated live conversation without forcing a full scan.
  const deadline = Date.now() + 3000;
  do {
    await new Promise(r => setTimeout(r, 15));
    const rows = (await sf.poll()).records;
    assert.deepEqual(rows.map(row => path.basename(row.file)), [path.basename(first.file)]);
    if (rows[0]?.messageCount === 38) return;
  } while (Date.now() < deadline);
  assert.fail('updated conversation never reached the directory');
});
