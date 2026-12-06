import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { INBOX_STATUSES, inboxPath, openInbox } from '../inbox.mjs';

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-segno-inbox-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'companion') };
}

const clock = (start = Date.parse('2026-10-19T10:00:00Z')) => {
  let now = start;
  return () => (now += 60_000);
};

test('a bug report from another chat becomes one item, and the same message twice is one item', (t) => {
  const env = sandbox(t);
  const inbox = openInbox({ env, now: clock() });
  t.after(() => inbox.close());
  const first = inbox.add({ title: '앱이 자꾸 죽어요', body: '로그인 화면에서 죽습니다.', source: 'telegram',
    sourceRef: 'telegram:-1001:77', reporter: 'Gildong' });
  const again = inbox.add({ title: '앱이 자꾸 죽어요', source: 'telegram', sourceRef: 'telegram:-1001:77', reporter: 'Gildong' });
  assert.equal(first.item.id, 'S-1');
  assert.equal(first.item.status, 'open');
  assert.equal(first.item.reporter, 'Gildong');
  assert.equal(again.duplicate, true);
  assert.equal(again.item.id, 'S-1');
  assert.equal(inbox.list().length, 1);
});

test('the list reads newest first, filters by status and source, and counts what is open', (t) => {
  const env = sandbox(t);
  const inbox = openInbox({ env, now: clock() });
  t.after(() => inbox.close());
  inbox.add({ title: '첫 번째', source: 'telegram', sourceRef: 'telegram:1:1' });
  inbox.add({ title: '두 번째', source: 'user' });
  inbox.add({ title: '세 번째', source: 'telegram', sourceRef: 'telegram:1:2' });
  assert.deepEqual(inbox.list().map((item) => item.title), ['세 번째', '두 번째', '첫 번째']);
  assert.deepEqual(inbox.list({ source: 'telegram' }).map((item) => item.title), ['세 번째', '첫 번째']);
  inbox.update('S-1', { status: 'in-progress', leadSessionId: 'lead-7' });
  // "open" means still somebody's work: open, in-progress and waiting all count.
  assert.deepEqual(inbox.list({ status: 'open' }).map((item) => item.id), ['S-3', 'S-2', 'S-1']);
  assert.equal(inbox.counts().open, 3, 'open work = open + in-progress + waiting');
  assert.equal(inbox.counts()['in-progress'], 1);
});

test('a status change and a note are kept as the item\'s own history', (t) => {
  const env = sandbox(t);
  const inbox = openInbox({ env, now: clock() });
  t.after(() => inbox.close());
  inbox.add({ title: '로그인이 안 돼요', source: 'telegram', sourceRef: 'telegram:-5:9' });
  const linked = inbox.update('S-1', { status: 'in-progress', leadSessionId: 'lead-3', note: '재현은 리드가 맡았어.' });
  assert.equal(linked.status, 'in-progress');
  assert.equal(linked.leadSessionId, 'lead-3');
  const done = inbox.update('S-1', { status: 'done' });
  assert.equal(done.status, 'done');
  assert.ok(done.closedAt, 'closing stamps the time');
  const full = inbox.get('S-1');
  assert.deepEqual(full.notes.map((note) => note.kind), ['created', 'status', 'linked', 'note', 'status']);
  assert.deepEqual(full.notes.filter((note) => note.kind === 'status').map((note) => note.text), ['open → in-progress', 'in-progress → done']);
  assert.equal(inbox.update('S-1', { status: 'open' }).closedAt, undefined, 'reopening clears the closing time');
});

test('the inbox survives a restart and refuses what it cannot store', (t) => {
  const env = sandbox(t);
  const first = openInbox({ env, now: clock() });
  first.add({ title: '남아 있어야 해요' });
  first.close();
  const second = openInbox({ env });
  t.after(() => second.close());
  assert.deepEqual(second.list().map((item) => item.title), ['남아 있어야 해요']);
  assert.ok(inboxPath(env).endsWith('inbox/inbox.sqlite'));
  assert.throws(() => second.add({ title: '  ' }), /title/);
  assert.throws(() => second.add({ title: 'x', source: 'carrier-pigeon' }), /source must be/);
  assert.throws(() => second.update('S-1', { status: 'maybe' }), /status must be one of/);
  assert.deepEqual(INBOX_STATUSES, ['open', 'in-progress', 'waiting', 'done', 'dropped']);
});


test('the items no lead holds yet are their own list: what still waits to be handed over', (t) => {
  const env = sandbox(t);
  const inbox = openInbox({ env, now: clock() });
  t.after(() => inbox.close());
  inbox.add({ title: '아직 아무도 안 맡았어', source: 'telegram', sourceRef: 'telegram:1:1' });
  inbox.add({ title: '리드가 맡았어' });
  inbox.update('S-2', { status: 'in-progress', leadSessionId: 'lead-1' });
  assert.deepEqual(inbox.list({ unlinked: true }).map((item) => item.title), ['아직 아무도 안 맡았어']);
  assert.equal(inbox.list({ unlinked: true, status: 'open' }).length, 1);
  inbox.update('S-1', { leadSessionId: 'lead-2' });
  assert.deepEqual(inbox.list({ unlinked: true }), []);
});

test('a full disk is reported as itself, not as a failed rollback', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const env = sandbox(t);
  const inbox = openInbox({ env, now: clock() });
  t.after(() => inbox.close());
  inbox.add({ title: '공간 있을 때', source: 'user' });
  // Every transaction from here on runs on a database that cannot grow, the way a full disk behaves.
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) {
    const result = exec.call(this, sql);
    if (/^BEGIN\b/.test(sql)) exec.call(this, `PRAGMA max_page_count = ${this.prepare('PRAGMA page_count').get().page_count}`);
    return result;
  };
  t.after(() => { DatabaseSync.prototype.exec = exec; });
  assert.throws(() => inbox.add({ title: '공간 없을 때', body: 'x'.repeat(200_000), source: 'user' }), /database or disk is full/);
  DatabaseSync.prototype.exec = exec;
  assert.equal(inbox.list().length, 1, 'the failed report left nothing behind');
});

test('additive v2 migration upgrades a legacy inbox database idempotently without losing rows', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdirSync } = await import('node:fs');
  const env = sandbox(t);
  const file = inboxPath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  const legacy = new DatabaseSync(file);
  legacy.exec(`
    CREATE TABLE items (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL,
      source_ref TEXT UNIQUE,
      reporter TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      lead_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT
    );
    CREATE TABLE item_notes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id TEXT NOT NULL REFERENCES items(id),
      at TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT
    );
    INSERT INTO items (seq, id, title, body, source, source_ref, reporter, status, created_at, updated_at)
    VALUES (1, 'S-1', 'Legacy item', 'kept intact', 'telegram', 'telegram:1:1', 'Alex', 'open', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
  `);
  legacy.close();

  // Re-open twice to prove migration is idempotent.
  const first = openInbox({ env, now: clock() });
  first.close();
  const inbox = openInbox({ env, now: clock() });
  t.after(() => inbox.close());

  const existing = inbox.get('S-1');
  assert.equal(existing.title, 'Legacy item');
  assert.equal(existing.rev, 1);
  assert.equal(existing.protected, false);

  // Verify additive columns, item_events, and outbox tables exist.
  const raw = new DatabaseSync(file);
  t.after(() => raw.close());
  const cols = new Set(raw.prepare('PRAGMA table_info(items)').all().map((c) => c.name));
  for (const col of ['channel', 'room_id', 'thread_key', 'class', 'done_condition', 'waiting_on', 'revisit_at', 'expires_at', 'protected', 'rev', 'last_event_at']) {
    assert.ok(cols.has(col), `missing migrated column ${col}`);
  }
  const tables = new Set(raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  assert.ok(tables.has('item_events'));
  assert.ok(tables.has('outbox'));

  // Generalized channel sources and event_key dedup + info excluded from open count.
  const added = inbox.add({
    title: 'Partner webhook question',
    source: 'channel:partner-ops',
    channel: 'telegram',
    roomId: 'room-101',
    threadKey: 'thread-9',
    class: 'act',
    doneCondition: 'reply',
    protected: true,
    eventKey: 'tg:acct:room-101:9001:v1',
  });
  assert.equal(added.duplicate, false);
  assert.equal(added.item.id, 'S-2');
  assert.equal(added.item.protected, true);
  assert.equal(added.item.class, 'act');

  const dupEvent = inbox.add({
    title: 'Duplicate delivery',
    source: 'channel',
    eventKey: 'tg:acct:room-101:9001:v1',
  });
  assert.equal(dupEvent.duplicate, true);
  assert.equal(dupEvent.item.id, 'S-2');

  const ev1 = inbox.appendEvent('S-2', { eventKey: 'tg:acct:room-101:9002:v1', kind: 'message', actor: 'Alex', excerpt: 'follow up' });
  const ev2 = inbox.appendEvent('S-2', { eventKey: 'tg:acct:room-101:9002:v1', kind: 'message', actor: 'Alex', excerpt: 'follow up' });
  assert.equal(ev1.duplicate, false);
  assert.equal(ev2.duplicate, true);
  assert.equal(inbox.get('S-2').rev, 2, 'appendEvent must bump items.rev for new events (L1) and ignore duplicates');

  // Info items are excluded from open work count.
  inbox.add({ title: 'FYI deploy completed', source: 'channel:alerts', class: 'info', status: 'open' });
  assert.equal(inbox.counts().open, 2, 'info item must not inflate open count');
});

test('reopening an already-migrated v2 inbox skips BEGIN IMMEDIATE migration lock via PRAGMA user_version (L2)', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const env = sandbox(t);
  const initial = openInbox({ env, now: clock() });
  initial.close();

  const immediateCalls = [];
  const origExec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) {
    if (/^BEGIN IMMEDIATE\b/i.test(sql)) immediateCalls.push(sql);
    return origExec.call(this, sql);
  };
  t.after(() => { DatabaseSync.prototype.exec = origExec; });

  const reopened = openInbox({ env, now: clock() });
  t.after(() => reopened.close());
  assert.equal(immediateCalls.length, 0, 'opening a v2 database must not acquire a write lock');
  assert.deepEqual(reopened.list(), []);
});

test('update guards against stale-read revision conflicts and concurrent partial updates do not lose fields', (t) => {
  const env = sandbox(t);
  const connA = openInbox({ env, now: clock() });
  const connB = openInbox({ env, now: clock() });
  t.after(() => { connA.close(); connB.close(); });

  const { item } = connA.add({ title: 'Initial title', body: 'initial body', source: 'user' });
  assert.equal(item.rev, 1);

  const updatedA = connA.update(item.id, { status: 'in-progress', expectedRev: 1 });
  assert.equal(updatedA.rev, 2);

  // Stale expectedRev fails cleanly with REVISION_CONFLICT.
  assert.throws(
    () => connB.update(item.id, { title: 'Stale write', expectedRev: 1 }),
    (err) => err?.code === 'REVISION_CONFLICT' && err.expectedRev === 1 && err.actualRev === 2,
  );

  // Partial update on connB without expectedRev reads latest inside BEGIN IMMEDIATE and preserves connA's status.
  const updatedB = connB.update(item.id, { title: 'Updated title' });
  assert.equal(updatedB.rev, 3);
  assert.equal(updatedB.title, 'Updated title');
  assert.equal(updatedB.status, 'in-progress', 'must not clobber concurrent status change');
});

test('concurrent multi-worker writers allocate unique monotonic IDs and deduplicate source_ref safely', async (t) => {
  const { Worker } = await import('node:worker_threads');
  const { pathToFileURL } = await import('node:url');
  const env = sandbox(t);
  // Pre-initialize schema once, then blast concurrent writes from 4 worker threads.
  const init = openInbox({ env });
  init.close();

  const inboxUrl = pathToFileURL(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../inbox.mjs')).href;
  const workerScript = `
    import { parentPort, workerData } from 'node:worker_threads';
    const { openInbox } = await import(workerData.inboxUrl);
    const inbox = openInbox({ env: workerData.env });
    const results = [];
    try {
      const dup = inbox.add({ title: 'Shared event', source: 'channel:demo', sourceRef: 'shared:ref:1' });
      results.push({ kind: 'shared', id: dup.item.id, duplicate: dup.duplicate });
      for (let i = 0; i < 8; i += 1) {
        const added = inbox.add({ title: 'W' + workerData.workerId + '-' + i, source: 'channel:demo' });
        results.push({ kind: 'unique', id: added.item.id, duplicate: added.duplicate });
      }
    } finally {
      inbox.close();
    }
    parentPort.postMessage(results);
  `;

  const workers = [1, 2, 3, 4].map((workerId) => new Promise((resolve, reject) => {
    const worker = new Worker(workerScript, { eval: true, workerData: { inboxUrl, env, workerId } });
    worker.once('message', resolve);
    worker.once('error', reject);
  }));
  const batches = await Promise.all(workers);
  const flat = batches.flat();

  const shared = flat.filter((r) => r.kind === 'shared');
  assert.equal(shared.filter((r) => !r.duplicate).length, 1, 'exactly one worker creates the shared source_ref row');
  assert.equal(shared.filter((r) => r.duplicate).length, 3, 'other three workers observe duplicate: true');
  assert.equal(new Set(shared.map((r) => r.id)).size, 1, 'all workers resolve the same item id');

  const unique = flat.filter((r) => r.kind === 'unique');
  assert.equal(unique.length, 32);
  assert.equal(new Set(unique.map((r) => r.id)).size, 32, 'every concurrent add gets a distinct monotonic id');

  const verify = openInbox({ env });
  t.after(() => verify.close());
  assert.equal(verify.list({ limit: 100 }).length, 33);
});
