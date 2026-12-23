import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createInspector } from '../src/session-inspect.mjs';
import { BACKFILL } from '../src/session-search.mjs';

const message = (id, content, role = 'user') => ({ id, type: 'message', message: { content, role, timestamp: 100 } });
const line = entry => JSON.stringify(entry) + '\n';
function fixture(t, embed, timeoutMs) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-search-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessionsDir = path.join(root, 'sessions');
  mkdirSync(sessionsDir);
  const add = (id, title, content, cwd = root) => {
    const file = path.join(sessionsDir, `${id}.jsonl`);
    writeFileSync(file, [ { type: 'session', id, cwd }, { type: 'session_info', name: title }, message('u', content) ].map(line).join(''));
    return file;
  };
  const { search } = createInspector({ agentDir: root, sessionsDir, cwds: () => [root],
    client: embed ? { model: 'mock', embed } : undefined, timeoutMs });
  const results = async (query, options = {}) => (await search({ query, ...options })).results;
  const ids = async (...args) => (await results(...args)).map(r => r.sessionId ?? r.agentId);
  return { root, add, results, ids, index: () => new DatabaseSync(path.join(root, 'server', 'session-search.sqlite')) };
}

test('spacing in both directions, title weighting, compact readable entry anchors and identifier precision', async t => {
  const { add, results, ids } = fixture(t);
  add('title', '맥 미니', '다음에 사자');
  add('both', '맥미니 구매', '맥 미니를 살까');
  add('body', '비교', '가나다 '.repeat(200) + '맥미니를 살까? rubato_link');
  add('other', 'else', 'rubato_linkage prerelease miniature 맥주 미니어처');
  for (const query of ['맥 미니', '맥미니']) {
    const rows = await results(query);
    assert.equal(rows.length, 3);
    assert.equal(rows.at(-1).sessionId, 'body');
    assert.equal(rows.find(r => r.sessionId === 'title').hits[0].entryId, 'u');
    for (const r of rows) {
      assert.match(r.hits[0].snippet, /맥 ?미니/);
      assert.ok(r.hits[0].snippet.length <= 242);
    }
  }
  assert.deepEqual(await ids('rubato_link'), ['body']);
  assert.deepEqual(await ids('mini'), []);
  assert.deepEqual(await ids('release'), []);
});

test('English queries retrieve Korean samples; only changed samples are embedded, never tools', async t => {
  const calls = [];
  const { add, results, ids, root } = fixture(t, async texts => {
    calls.push(texts);
    return texts.map(s => /맥 미니|mac mini|compact desktop/i.test(s) ? [1, 0, 0] : /스크롤바|timeline/.test(s) ? [0, 1, 0] : [0, 0, 1]);
  });
  const file = add('mac', '맥 미니', '구매 결정');
  appendFileSync(file, line(message('tools', [{ type: 'toolCall', name: 'edit', arguments: { path: 'private_tool_path' } }], 'assistant')));
  add('ui', '스크롤바', '타임라인'.repeat(1000));
  const mac = await results('mac mini purchase decision', { tools: true });
  assert.deepEqual(mac.map(r => r.sessionId), ['mac']);
  assert.equal(mac[0].hits[0].entryId, 'u');
  assert.equal(calls[0].length, 3);
  assert.ok(calls[0].every(s => s.length <= 1500 && !s.includes('private_tool_path')));
  assert.deepEqual(await ids('timeline scrollbar'), ['ui']);
  assert.equal(calls.at(-1).length, 1);
  assert.deepEqual(await ids('compact desktop', { exclude: 'mac' }), []);
  assert.deepEqual(await ids('compact desktop', { sessionId: 'mac', exclude: 'mac' }), ['mac']);
  assert.deepEqual(await ids('compact desktop', { cwd: path.join(root, 'other') }), []);
  assert.deepEqual(await ids('private_tool_path'), []);
  assert.deepEqual(await ids('private_tool_path', { tools: true }), ['mac']);
  appendFileSync(file, line(message('u2', '할인 기다리자')));
  assert.deepEqual(await ids('compact desktop'), ['mac']);
  assert.equal(calls.at(-1).length, 2);
  assert.match(calls.at(-1)[1], /할인/);
  appendFileSync(file, line(message('result', 'private_tool_output', 'toolResult')));
  await ids('compact desktop');
  assert.equal(calls.at(-1).length, 1);
});

test('common-only and corpus-wide terms, unrelated and ambiguous semantic queries abstain', async t => {
  const { add, ids } = fixture(t, async texts => texts.map(s => s === 'unrelated' ? [0, 0, 1] : s === 'ambiguous' ? [1, 0, 0] : [0.5, Math.sqrt(0.75), 0]));
  for (let i = 0; i < 12; i++) add(`id${i}`, `title${i}`, 'build error 수정 확인 ubiquitous');
  for (const query of ['build error', '수정 확인', 'ubiquitous', 'unrelated', 'ambiguous']) assert.deepEqual(await ids(query), []);
});

test('a failed or stalled embedding request cannot suppress lexical evidence', async t => {
  for (const embed of [async () => { throw Object.assign(new Error('429'), { status: 429 }); }, async () => { throw new Error('network'); }, () => new Promise(() => {})]) {
    const { add, ids } = fixture(t, embed, 20);
    add('one', 'one', 'rareterm');
    assert.deepEqual(await ids('rareterm'), ['one']);
  }
});

test('one newest-first batch, no warm source rewrites; append, delete and scoped ACP child', async t => {
  const calls = [];
  const { root, add, ids, index } = fixture(t, async texts => { calls.push(texts); return texts.map((_, i) => i ? [0, 1] : [1, 0]); });
  for (let i = 0; i < BACKFILL * 3; i++) add('s' + i, 'project', 'topic' + i);
  const file = add('lead', 'most recent', 'rarephrase');
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(await ids('rarephrase'), ['lead']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, BACKFILL + 1);
  assert.match(calls[0][1], /most recent/);
  const db = index();
  t.after(() => db.close());
  db.exec(`CREATE TABLE writes(key); CREATE TRIGGER watch AFTER INSERT ON sources BEGIN INSERT INTO writes VALUES(new.key); END;`);
  assert.deepEqual(await ids('rarephrase'), ['lead']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM writes').get().n, 0);
  appendFileSync(file, line(message('a', 'newterm', 'assistant')));
  assert.deepEqual(await ids('newterm'), ['lead']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM writes').get().n, 1);
  const dir = path.join(root, '.rubato', 'task');
  mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  mkdirSync(path.join(dir, 'children', 'st_123'), { recursive: true });
  writeFileSync(path.join(dir, 'tasks', 'st_123.json'), line({ task_id: 'st_123', parent_session_id: 'lead' }));
  writeFileSync(path.join(dir, 'children', 'st_123', 'acp-transcript.jsonl'), line(message('a', 'childphrase')));
  assert.deepEqual(await ids('childphrase', { sessionId: 'lead' }), ['st_123']);
  rmSync(file);
  assert.deepEqual(await ids('newterm'), []);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM messages WHERE messages MATCH 'newterm'").get().n, 0);
});

test('same project breaks ties without overriding explicit cwd or the confidence threshold', async t => {
  const { add, root, ids } = fixture(t);
  const elsewhere = path.join(root, 'other');
  add('self', 'self', 'needle');
  add('local', 'local', 'needle');
  const file = add('remote', 'remote', 'needle', elsewhere);
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(await ids('needle', { exclude: 'self' }), ['local', 'remote']);
  assert.deepEqual(await ids('needle', { exclude: 'self', cwd: elsewhere }), ['remote']);
  assert.deepEqual(await ids('unrelated', { exclude: 'self' }), []);
});

test('hosted worker uses the configured route, scopes samples and falls back on HTTP 429', async t => {
  const { createServer } = await import('node:http');
  const { createSessionLink } = await import('../src/session-link.mjs');
  const { root, add } = fixture(t);
  add('mac', '맥 미니', '구매 결정');
  add('other', '다른 대화', '범위 밖');
  const requests = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const { input } = JSON.parse(text);
    requests.push({ url: req.url, input });
    if (requests.length > 1) return res.writeHead(429).end('{}');
    res.end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const link = createSessionLink();
  const host = { directory: { value: { sessions: [{ sessionId: 'mac', cwd: root, title: '맥 미니' }] } }, getSessionWorker() {} };
  link.bind({ host, sessionsDir: path.join(root, 'sessions'), socketPath: path.join(root, 'unused.sock'), serverId: 'test',
    hostedSearch: true, env: { HOME: root, MSEARCH_ROUTE: 'gateway', RUBATO_T3_STATE_DB: '',
      RUBATO_AI_GATEWAY_URL: `http://127.0.0.1:${server.address().port}` } });
  t.after(() => link.close());
  for (const query of ['mac mini purchase decision', '맥미니']) {
    const found = await link.api.search({ query, sessionId: 'mac' });
    assert.equal(found.results[0].sessionId, 'mac');
  }
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, '/v1/embeddings');
  assert.deepEqual(requests[0].input, ['mac mini purchase decision', '맥 미니\n구매 결정']);
  assert.deepEqual(requests[1].input, ['맥미니']);
});

test('Hangul compounds respect word edges, query splits, qualifiers and particles', async t => {
  const { add, ids } = fixture(t);
  add('stop', '점검', '수정 확인');
  add('bridge', '가나다라 마바사', '종이거래');
  add('partial', '대조', '이맥 미니멀 맥주 미니어처');
  add('split', '구매', '맥 미니를 살까?');
  add('joined', '맥미니', '맥미니 구매 결정');
  add('audio', '에어팟을', '이어폰');
  add('audio2', '에어 팟', '이어폰');
  for (const query of ['정확', '라마', '이거']) assert.deepEqual(await ids(query), [], query);
  for (const query of ['맥미니', '맥 미니', '새 맥 미니']) assert.deepEqual((await ids(query)).sort(), ['joined', 'split'], query);
  assert.deepEqual(await ids('구매 맥 미니 결정'), ['joined'], 'a split word need not start the query or share its order');
  for (const query of ['에어 팟', '에어팟']) assert.deepEqual((await ids(query)).sort(), ['audio', 'audio2'], query);
});

test('NFC and NFD search each other, including titles; index explicitly enables FK cascades', async t => {
  const { root, add, ids } = fixture(t);
  add('nfd', '제목', '맥 미니를'.normalize('NFD'));
  add('nfc', '맥미니', '대화');
  for (const query of ['맥미니', '맥 미니'.normalize('NFD')]) assert.deepEqual((await ids(query)).sort(), ['nfc', 'nfd']);
  const { openIndex } = await import('../src/session-search-index.mjs');
  const db = openIndex(root);
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  db.exec('DELETE FROM messages; PRAGMA user_version=0');
  assert.deepEqual((await ids('맥미니')).sort(), ['nfc', 'nfd'], 'pre-normalization index is refreshed without source changes');
  db.exec('DELETE FROM sources');
  assert.equal(db.prepare('SELECT count(*) n FROM entries').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n, 0);
});

test('clear identifiers never send a query or sample; prose still uses embeddings', async t => {
  const calls = [];
  const { add, ids } = fixture(t, async texts => { calls.push(texts); return texts.map(() => [1, 0]); });
  const identifiers = ['statev2.sqlite', 'v1.2', 'macOS26.1', 'node:sqlite', 'foo-bar', 'foo_bar', 'a/b', 'foo.bar'];
  add('source', '파일', identifiers.join(' '));
  for (const query of identifiers) assert.deepEqual(await ids(query), ['source'], query);
  assert.deepEqual(await ids('unrelated.sqlite'), []);
  assert.deepEqual(calls, []);
  await ids('purchase decision: which one?');
  assert.equal(calls.length, 1);
});

test('common English and Korean inflections abstain even on a tiny profile', async t => {
  const calls = [];
  const { add, ids } = fixture(t, async texts => { calls.push(texts); return texts.map(() => [1, 0]); });
  const forms = ['builds', 'errors', 'fixes', '수정해', '확인해', '수정은', '확인을', '확인했어', '수정해주세요'];
  add('one', '테스트', forms.join(' ') + ' uniqueProbe');
  for (const query of [...forms, 'builds errors fixes', '수정해 확인해']) assert.deepEqual(await ids(query), [], query);
  assert.deepEqual(calls, []);
  assert.deepEqual(await ids('확인을 uniqueProbe'), ['one']);
});

test('oldest of 300 is not starved, newest stays first, five bounded calls cover all samples', async t => {
  const { EMBEDDING_BATCH_SIZE } = await import('../../msearch/src/ai.mjs');
  const calls = [];
  const { add, ids } = fixture(t, async texts => {
    calls.push(texts);
    return texts.map(s => /맥 미니|mac mini/.test(s) ? [1, 0] : [0, 1]);
  });
  for (let i = 0; i < 300; i++) {
    const file = add(`s${i}`, i ? `newer ${i}` : '맥 미니', `topic${i}`);
    utimesSync(file, i + 1, i + 1);
  }
  for (let i = 0; i < 5; i++) assert.deepEqual(await ids('mac mini purchase'), ['s0']);
  assert.equal(calls.length, 5);
  assert.match(calls[0][1], /^newer 299/);
  assert.ok(calls.every(batch => batch.length <= EMBEDDING_BATCH_SIZE));
  const samples = calls.flatMap(batch => batch.slice(1));
  assert.equal(samples.length, 300);
  assert.equal(new Set(samples).size, 300);
});

test('relative semantic cluster requires >=32 sessions, tighter gap when partial, and supports EN-KO near-ties', async t => {
  const unit = (cos) => [cos, Math.sqrt(Math.max(0, 1 - cos * cos))];
  const { add, ids } = fixture(t, async texts => texts.map(s => {
    if (s === 'english query') return [1, 0];
    if (s.startsWith('mac1')) return unit(0.35); // dist = 0.65 (real EN->KO distance)
    if (s.startsWith('mac2')) return unit(0.33); // dist = 0.67 (near-tie cluster)
    if (s.startsWith('borderline')) return unit(0.35); // dist = 0.65, gap = 0.09 (passes complete 0.08, rejected partial 0.10)
    return unit(0.26); // dist = 0.74 -> gap = 0.09 vs 0.65
  }));
  const fBorder = add('borderline', 'borderline', '결정');
  utimesSync(fBorder, new Date(), new Date(Date.now() + 10000));
  for (let i = 1; i < 31; i++) add(`s${i}`, `irrelevant ${i}`, `topic${i}`);
  assert.deepEqual(await ids('english query'), [], '31/31 is too small for relative promotion');
  add('s31', 'irrelevant 31', 'topic31');
  assert.deepEqual(await ids('english query'), ['borderline'], '32/32 complete passes 0.09 >= 0.08 gap');
  assert.deepEqual(await ids('english query', { sessionId: 'borderline' }), [], 'scope is measured after filtering');
  for (let i = 32; i < 33 + BACKFILL; i++) add(`s${i}`, `irrelevant ${i}`, `topic${i}`);
  assert.deepEqual(await ids('english query'), [], 'partial coverage requires >=0.10 gap so 0.09 is rejected');
  assert.deepEqual(await ids('english query'), ['borderline'], 'completing coverage restores 0.08 gap');

  // Two real-distribution near-ties (0.49 & 0.56, and 0.64 & 0.66) vs unrelated background (0.80)
  const fx2 = fixture(t, async texts => texts.map(s => {
    if (s === 'mac mini purchase') return [1, 0];
    if (s.startsWith('mac1')) return unit(0.51); // dist 0.49
    if (s.startsWith('mac2')) return unit(0.44); // dist 0.56 (0.07 behind mac1, still 0.24 ahead of background)
    return unit(0.20); // dist 0.80
  }));
  fx2.add('mac1', 'mac1', '맥미니 구매');
  fx2.add('mac2', 'mac2', '윈도우 이사 맥 미니');
  for (let i = 0; i < 35; i++) fx2.add(`bg${i}`, `bg${i}`, `잡담 ${i}`);
  assert.deepEqual(await fx2.ids('mac mini purchase'), ['mac1', 'mac2'], 'two related hits do not cancel each other out against 0.80 background');
});
