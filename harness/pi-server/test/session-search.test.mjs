import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createInspector } from '../src/session-inspect.mjs';
import { BACKFILL } from '../src/session-search.mjs';
import { capToolText, INDEX_VERSION, openIndex, packVector, TOOL_TEXT_MAX_CHARS, TURN_CHARS, unpackVector } from '../src/session-search-index.mjs';
import { cosineDistance, vectorNorm, vectorToBlob } from '../../msearch/src/store.mjs';
import { TRANSLATION_KO_PROMPT } from '../../msearch/src/translate-prompt.mjs';
import { EMBEDDING_BATCH_SIZE } from '../../msearch/src/ai.mjs';

const message = (id, content, role = 'user') => ({ id, type: 'message', message: { content, role, timestamp: 100 } });
const line = entry => JSON.stringify(entry) + '\n';
function fixture(t, embed, timeoutMs, extra = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-search-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessionsDir = path.join(root, 'sessions');
  mkdirSync(sessionsDir);
  const add = (id, title, content, cwd = root) => {
    const file = path.join(sessionsDir, `${id}.jsonl`);
    writeFileSync(file, [ { type: 'session', id, cwd }, { type: 'session_info', name: title }, message('u', content) ].map(line).join(''));
    return file;
  };
  const client = embed ? { model: 'mock', embed, ...extra } : undefined;
  const { search } = createInspector({ agentDir: root, sessionsDir, cwds: () => [root], client, timeoutMs });
  const results = async (query, options = {}) => (await search({ query, ...options })).results;
  const ids = async (...args) => (await results(...args)).map(r => r.sessionId ?? r.agentId);
  return { root, add, results, ids, client, index: () => new DatabaseSync(path.join(root, 'server', 'session-search.sqlite')) };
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
  assert.ok(calls[0].every(s => s.length <= TURN_CHARS && !s.includes('private_tool_path')));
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

test('per-vector int8 scale round-trips and preserves cosine with a reusable scan buffer', () => {
  let seed = 7;
  const values = () => Float32Array.from({ length: 1536 }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 31 - 1;
  });
  const dist = (a, b) => cosineDistance(a, vectorNorm(a), b, vectorNorm(b));
  for (let i = 0; i < 32; i++) {
    const query = values(), value = values().map(x => x * (i + 1) / 1000);
    const blob = packVector(value), scratch = new Float32Array(value.length);
    const decoded = unpackVector(blob, scratch);
    assert.ok(blob.byteLength < value.byteLength * 0.26);
    assert.equal(decoded, scratch);
    const scale = blob.readFloatLE(1);
    assert.ok(decoded.every((x, k) => Math.abs(x - value[k]) <= scale * 0.501));
    assert.ok(Math.abs(dist(query, value) - dist(query, decoded)) < 0.001);
  }
  assert.equal(packVector([0, 0]), null);
  assert.equal(packVector([1, NaN]), null);
});

test('a v2 float index is compacted in place without asking for a single embedding', async t => {
  const calls = [];
  const { add, ids, index } = fixture(t, async texts => {
    calls.push(texts);
    return texts.map(() => [1, 0]);
  });
  add('one', '기록', '예전 파일 statev2.sqlite');
  await ids('statev2.sqlite');
  const db = index();
  t.after(() => db.close());
  db.prepare('INSERT INTO embeddings SELECT ?,hash,? FROM turns').run('mock', vectorToBlob([1, 0]));
  db.exec('PRAGMA user_version=2; DROP TABLE translations');
  assert.deepEqual(await ids('statev2.sqlite'), ['one']);
  assert.deepEqual(calls, []);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, INDEX_VERSION);
  assert.deepEqual([...unpackVector(db.prepare('SELECT vector FROM embeddings').get().vector, new Float32Array(2))], [1, 0]);
  assert.deepEqual(await ids('검색'), ['one']);
  assert.deepEqual(calls, [['검색']]);
});

test('Korean translation and English searches share one bounded batch; cache keys include prompt and model', async t => {
  const translations = [], calls = [];
  const query = 'spare battery', ko = '예비 배터리';
  const { add, ids, index, client } = fixture(t, async texts => {
    calls.push(texts);
    return texts.map(() => [0, 1]);
  }, 500, { translateModel: 'test-model', translate: async (...args) => { translations.push(args); return ko; } });
  add('english', '', query);
  add('korean', '', ko);
  for (let i = 0; i < EMBEDDING_BATCH_SIZE; i++) add(`bg${i}`, '', `주제 ${i}`);
  assert.deepEqual((await ids(query)).sort(), ['english', 'korean']);
  assert.deepEqual(translations, [[query, client.translateModel, { target: 'ko', timeoutMs: 500 }]]);
  assert.deepEqual(calls[0].slice(0, 2), [query, ko]);
  assert.equal(calls[0].length, EMBEDDING_BATCH_SIZE);
  await ids(query);
  assert.equal(translations.length, 1);
  assert.equal(calls.length, 2);
  const db = index();
  t.after(() => db.close());
  const digest = createHash('sha256').update(`${client.translateModel}\n${TRANSLATION_KO_PROMPT}`).digest('hex');
  assert.equal(db.prepare('SELECT text FROM translations WHERE version=? AND query=?').get(digest, query).text, ko);
  db.exec("UPDATE translations SET version='old-prompt', text='무효'");
  await ids(query);
  client.translateModel = 'another-model';
  await ids(query);
  assert.equal(translations.length, 3);
  for (const q of ['build error', '수정 확인', 'statev2.sqlite', 'v1.2', 'a/b', 'foo_bar', 'search foo-bar']) await ids(q);
  assert.equal(calls.length, 4);
  for (const q of ['mixed 한글', '1234', '예비 배터리']) await ids(q);
  assert.equal(translations.length, 3);
});

test('offline, stalled, rejected and common translations leave the original query intact', async t => {
  const query = 'desk lamp';
  for (const translate of [() => { throw new Error('offline'); }, async () => { throw Object.assign(new Error('429'), { status: 429 }); },
    () => new Promise(() => {}), async () => '', async () => '수정 확인']) {
    const calls = [];
    const { add, ids } = fixture(t, async texts => { calls.push(texts); return texts.map(() => [1, 0]); }, 20, { translate });
    add('one', '', query);
    add('noise', '', '수정 확인');
    assert.deepEqual(await ids(query), ['one']);
    assert.equal(calls[0].length, 3);
    assert.equal(calls[0][0], query);
  }
});

test('an ambiguous English plateau cannot drown out an isolated Korean turn or promote a translated negative', async t => {
  const query = 'orbital velocity', negative = 'quantum blockchain submarine';
  const { add, ids } = fixture(t, async texts => texts.map(s => {
    if (s === query) return [1, 0, 0];
    if (s === '공전 속도') return [0, 1, 0];
    if (s === negative || s === '양자 블록체인 잠수함') return [0, 0, 1];
    return s.includes('행성') ? [0, 1, 0] : [1, 0, 0];
  }), 500, { translate: async q => q === query ? '공전 속도' : '양자 블록체인 잠수함' });
  add('answer', '', '행성이 움직이는 빠르기');
  for (let i = 0; i < 35; i++) add(`bg${i}`, '', `잡담 ${i}`);
  assert.deepEqual(await ids(query), ['answer']);
  assert.deepEqual(await ids(negative), []);
  assert.deepEqual(await ids(negative), []);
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
  db.exec(`
    CREATE TABLE writes(op TEXT, key TEXT);
    CREATE TABLE deleted_entries(rowid INTEGER);
    CREATE TRIGGER watch_ins AFTER INSERT ON sources BEGIN INSERT INTO writes VALUES('insert', new.key); END;
    CREATE TRIGGER watch_upd AFTER UPDATE ON sources BEGIN INSERT INTO writes VALUES('update', new.key); END;
    CREATE TRIGGER watch_del AFTER DELETE ON entries BEGIN INSERT INTO deleted_entries VALUES(old.rowid); END;
  `);
  assert.deepEqual(await ids('rarephrase'), ['lead']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM writes').get().n, 0);
  appendFileSync(file, line(message('a', 'newterm', 'assistant')));
  assert.deepEqual(await ids('newterm'), ['lead']);
  assert.deepEqual(db.prepare('SELECT op FROM writes').all().map(r => r.op), ['update']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM deleted_entries').get().n, 0);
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
    const { input, target } = JSON.parse(text);
    if (req.url === '/v1/translate-query') {
      assert.equal(target, 'ko');
      return res.writeHead(429).end('{}');
    }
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

test('inflected Korean stems start at a word edge, including with a misleading semantic match', async t => {
  const { add, ids } = fixture(t);
  add('forms', '일정', '카드를 이동해서 배치하고 사용조차 안 된 것은 삭제했습니다.');
  for (const query of ['이동', '사용', '삭제', '카드 이동', '사용 삭제']) {
    assert.deepEqual(await ids(query), ['forms'], query);
  }
  const trap = fixture(t, async texts => texts.map(() => [1, 0]));
  trap.add('other', '간단', '수정 확인 가나다라 마바사 종이거래 이맥 미니멀');
  for (const query of ['정확', '라마', '이거', '맥미니', '맥 미니']) assert.deepEqual(await trap.ids(query), []);
});

test('rare words cover a question despite a missing qualifier, but generic or weak fragments do not', async t => {
  const { add, ids } = fixture(t);
  for (let i = 0; i < 16; i++) add(`f${i}`, `기록 ${i}`, '화면 구성을 자세하게 설명하자');
  add('yes', '메뉴', '우클릭으로 대화 상단 고정하는 기능');
  add('no', '상단', '화면 구성을 자세하게 설명하자');
  assert.deepEqual(await ids('오른쪽 클릭으로 대화 상단 고정'), ['yes']);
  assert.deepEqual(await ids('상단에서 대화를 고정하는 방법'), ['yes']);
  assert.deepEqual(await ids('화면 구성을 자세하게'), []);
  assert.deepEqual(await ids('고정 고정 재고 물류 지도'), []);
  assert.deepEqual(await ids('화면 구성 상단 소화기 경보'), []);
  assert.deepEqual(await ids('대화 상단 고정 statev2.sqlite'), []);
  add('full', '정리', '오른쪽 클릭으로 대화 상단 고정');
  assert.deepEqual(await ids('오른쪽 클릭으로 대화 상단 고정'), ['full'], 'do not pad exact results with partial matches');
  add('log', '로그', `증기선 ${'기록 '.repeat(200)}교량 ${'기록 '.repeat(200)}외곽`);
  assert.deepEqual(await ids('증기선 교량 외곽 터널'), [], 'one passage must support the partial match');
  for (let i = 0; i < 12; i++) add(`b${i}`, '참고', '상세한 내용');
  assert.deepEqual(await ids('상세'), [], 'a widespread adjective is not enough for stem-only recall');
});

test('a semantic hit anchors the matching question and answer deep in a long transcript; migration and append reuse hashes', async t => {
  const calls = [];
  const { add, results, index } = fixture(t, async texts => {
    calls.push(texts);
    return texts.map(s => /orbital period|공전주기/.test(s) ? [1, 0] : [0, 1]);
  });
  const file = add('long', '여행', '다른 계획 '.repeat(1200));
  appendFileSync(file, [
    message('a1', '첫 답변', 'assistant'),
    message('u2', '금성에 대해 알려줘'),
    message('tool', 'sensitive output', 'toolResult'),
    message('a2', '공전주기는 224.7일이야', 'assistant'),
    message('u3', '이제 돌아가자'),
    message('a3', '네', 'assistant'),
  ].map(line).join(''));
  const query = 'orbital period';
  const [found] = await results(query, { tools: true });
  assert.deepEqual(found.hits.map(h => h.entryId), ['u2', 'a2']);
  assert.match(found.hits[1].snippet, /224.7일/);
  assert.equal(calls[0].length, 4);
  assert.ok(calls[0].every(x => x.length <= TURN_CHARS && !x.includes('sensitive')));
  const db = index();
  t.after(() => db.close());
  // Construct a legacy database, including its pre-int8 payloads.
  for (const { sample, hash } of db.prepare('SELECT sample,hash FROM turns').all()) {
    db.prepare('UPDATE embeddings SET vector=? WHERE hash=?').run(vectorToBlob(sample.includes('공전주기') ? [1, 0] : [0, 1]), hash);
  }
  db.exec('DROP TABLE turns; PRAGMA user_version=1');
  assert.equal((await results(query))[0].hits[0].entryId, 'u2');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, INDEX_VERSION);
  assert.equal(db.prepare('SELECT count(*) n FROM turns').get().n, 3);
  assert.deepEqual(calls.at(-1), [query]);
  appendFileSync(file, line(message('u4', '내일 또 만나')));
  await results(query);
  assert.deepEqual(calls.at(-1), [query, '내일 또 만나']);
  rmSync(file);
  assert.deepEqual(await results(query), []);
  assert.equal(db.prepare('SELECT count(*) n FROM embeddings').get().n, 0);
});

test('a passage with both clues beats a distant first occurrence, retaining the answer entry', async t => {
  const { add, results } = fixture(t);
  const file = add('page', '색인', '설명해줘');
  appendFileSync(file, line(message('long-answer', '활주로 '.repeat(1500) + '활주로 야간 조명은 청색이야.', 'assistant')));
  const [result] = await results('활주로 야간 조명');
  assert.equal(result.hits[0].entryId, 'long-answer');
  assert.match(result.hits[0].snippet, /활주로 야간 조명은 청색/);
  assert.ok(result.hits[0].snippet.length <= 242);
});

test('semantic ties and unrelated queries abstain; backfill includes both ends of one long thread', async t => {
  const calls = [];
  const { add, ids } = fixture(t, async texts => {
    calls.push(texts);
    return texts.map(s => /submarine|펭귄/.test(s) ? [0, 1] : [1, 0]);
  });
  const file = add('long', 'history', 'firstEntry');
  for (let i = 0; i < BACKFILL + 2; i++) appendFileSync(file, line(message(`u${i}`, `turn${i}`)));
  assert.deepEqual(await ids('quantum blockchain submarine'), []);
  assert.equal(calls[0].length, BACKFILL + 1);
  assert.equal(calls[0][1], `turn${BACKFILL + 1}`);
  assert.ok(calls[0].some(s => s.includes('firstEntry')));
  add('another', 'second', 'other information');
  for (const query of ['남극 펭귄 짝짓기 계절', '수정 확인', 'build error', 'ambiguous']) assert.deepEqual(await ids(query), []);
});

test('a separated semantic outlier can win a narrow distribution but not a flat plateau', async t => {
  const { add, ids } = fixture(t, async texts => texts.map(s => {
    if (s === 'distant concept') return [1, 0];
    const cos = s.startsWith('winner') ? 0.40 : 0.31 + (Number(s.slice(1)) % 6) / 200;
    return [cos, Math.sqrt(1 - cos * cos)];
  }));
  for (let i = 0; i < 36; i++) add(`row${i}`, '', `x${i}`);
  add('one', '', 'winner');
  assert.deepEqual(await ids('distant concept'), ['one']);
  add('two', '', 'winner too');
  assert.deepEqual(await ids('distant concept'), []);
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

test('verification regressions: multi-term single new stem, translation cache hygiene, and corrupt vector safety', async t => {
  // B1: single newly-stemmed 2-syllable Korean term inside a 3-term query keeps conjugation matching
  const fx1 = fixture(t);
  fx1.add('target', '', '우클릭 메뉴를 고정하는 기능');
  for (let i = 0; i < 11; i++) fx1.add(`s${i}`, '', i < 4 ? `고정 항목 ${i}` : `기타 기록 ${i}`);
  assert.deepEqual(await fx1.ids('우클릭 미존재 고정은'), ['target']);

  // B2: translation cache normalizes case/whitespace and rejects oversized/multi-line replies
  let tCalls = 0;
  const fx2 = fixture(t, async texts => texts.map(s => /배터리/.test(s) ? [1, 0] : [0, 1]), undefined, {
    translate: async q => {
      tCalls += 1;
      return q.includes('bad') ? 'line1\n"ignored" ' + 'word '.repeat(200) + '가' : '  "예비 배터리"  ';
    },
  });
  fx2.add('bat', '전원', '예비 배터리 교체');
  assert.deepEqual(await fx2.ids('spare battery'), ['bat']);
  assert.deepEqual(await fx2.ids('  Spare Battery  '), ['bat']);
  assert.equal(tCalls, 1, 'case/whitespace variants reuse one cached translation');
  assert.deepEqual(await fx2.ids('bad multiline reply'), [], 'oversized multi-line reply is rejected and not cached');
  const db2 = fx2.index();
  t.after(() => db2.close());
  assert.equal(db2.prepare('SELECT count(*) n FROM translations').get().n, 1);

  // B3: corrupt/non-blob/truncated/negative-scale/subnormal vectors never brick migration or invert cosine
  const { openIndex, packVector, unpackVector } = await import('../src/session-search-index.mjs');
  assert.equal(packVector([1e-44, 0, 0, 0]), null, 'subnormal float32 scale underflow returns null');
  const packed = packVector([-1, 0, 0, 0]);
  packed.writeFloatLE(-new DataView(packed.buffer, packed.byteOffset).getFloat32(1, true), 1);
  assert.equal(unpackVector(packed, new Float32Array(4)), null, 'negative scale is rejected');

  const fx3 = fixture(t);
  fx3.add('ok', '제목', '정상 대화');
  await fx3.ids('정상');
  const db3 = fx3.index();
  db3.exec(`
    INSERT INTO embeddings VALUES('m', 'bad-text', 'not-a-blob');
    INSERT INTO embeddings VALUES('m', 'bad-len', X'01020304050607');
    PRAGMA user_version=2;
  `);
  db3.close();
  const reopened = openIndex(fx3.root);
  t.after(() => reopened.close());
  assert.equal(reopened.prepare('PRAGMA user_version').get().user_version, INDEX_VERSION);
  assert.equal(reopened.prepare('SELECT count(*) n FROM embeddings').get().n, 0, 'corrupt rows dropped cleanly');
});

test('scoped semantic search preserves backfill, warm results and tied anchors without changing cross-conversation search', async t => {
  const calls = [];
  const { add, results } = fixture(t, async texts => {
    calls.push(texts);
    return texts.map(s => s === 'delivery window' || /배송/.test(s) ? [1, 0] : /출고/.test(s) ? [0.94, Math.sqrt(1 - 0.94 ** 2)] : [0, 1]);
  });
  const file = add('target', '', '배송 예정');
  appendFileSync(file, [
    message('a', '내일부터', 'assistant'),
    message('u2', '배송 확정'),
  ].map(line).join(''));
  const other = add('other', '', '출고 일정');
  for (let i = 0; i < BACKFILL + 10; i++) add('bg' + i, '', '잡담 ' + i);
  utimesSync(other, new Date(), new Date(Date.now() + 4000));
  const query = 'delivery window';
  const scope = { sessionId: 'target' };
  const scoped = await results(query, scope);
  assert.deepEqual(scoped.map(r => r.sessionId), ['target']);
  assert.deepEqual(scoped[0].hits.map(h => h.entryId), ['u', 'a', 'u2']);
  assert.deepEqual(calls[0], [query, '배송 확정', '배송 예정\n내일부터']);
  assert.deepEqual(await results(query, scope), scoped);
  assert.deepEqual(calls.at(-1), [query]);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await results(query)).map(r => r.sessionId), ['target', 'other']);
  }
  assert.deepEqual(await results(query, scope), scoped);
  assert.deepEqual(calls.at(-1), [query]);
});

test('v3 to v4 auto-upgrade shrinks bloated DB via atomic swap, enables INCREMENTAL, and preserves embeddings and translations', async t => {
  const { statSync } = await import('node:fs');
  const embedCalls = [];
  const translateCalls = [];
  const { root, add, ids } = fixture(t, async texts => {
    embedCalls.push(texts);
    return texts.map(s => /battery|배터리/.test(s) ? [1, 0] : [0, 1]);
  }, 500, {
    translateModel: 'test-v4',
    translate: async q => { translateCalls.push(q); return '배터리 교체'; },
  });
  add('bat', '전원', '배터리 교체 일정');
  add('other', '기타', '일반 기록');
  assert.deepEqual(await ids('battery replacement'), ['bat']);
  assert.equal(embedCalls.length, 1);
  assert.equal(translateCalls.length, 1);

  // Simulate a bloated legacy v3 database with huge toolText rows and dead freelist pages.
  const dbPath = path.join(root, 'server', 'session-search.sqlite');
  const bloated = new DatabaseSync(dbPath);
  bloated.exec('PRAGMA auto_vacuum=NONE; VACUUM; PRAGMA journal_mode=WAL;');
  const bloat = 'BLOAT_TOKEN '.repeat(4000);
  const ins = bloated.prepare('INSERT INTO entries(source, original, toolText, metadata) VALUES(?,?,?,?)');
  const insFts = bloated.prepare('INSERT INTO messages(rowid, title, body, calls) VALUES(?,?,?,?)');
  const srcKey = bloated.prepare('SELECT key FROM sources LIMIT 1').get().key;
  bloated.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < 60; i++) {
    const id = Number(ins.run(srcKey, '', `${bloat}_${i}`, JSON.stringify({ entryId: `b${i}`, role: 'tool', at: 100 })).lastInsertRowid);
    insFts.run(id, '', '', `${bloat}_${i}`);
  }
  // Also create dead freelist pages by inserting and deleting dummy rows.
  bloated.exec('CREATE TABLE dead_bloat(x TEXT)');
  const insDead = bloated.prepare('INSERT INTO dead_bloat VALUES(?)');
  for (let i = 0; i < 40; i++) insDead.run('Z'.repeat(50_000));
  bloated.exec('DROP TABLE dead_bloat; PRAGMA user_version=3; COMMIT;');
  bloated.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  bloated.close();

  const sizeBefore = statSync(dbPath).size;
  assert.ok(sizeBefore > 2_000_000, `expected bloated v3 DB > 2 MiB, got ${sizeBefore}`);

  // Next search triggers automatic v3 -> v4 atomic swap upgrade.
  assert.deepEqual(await ids('battery replacement'), ['bat']);
  const sizeAfter = statSync(dbPath).size;
  assert.ok(sizeAfter < sizeBefore / 4, `expected v4 DB (${sizeAfter}) to shrink dramatically from v3 (${sizeBefore})`);
  assert.equal(translateCalls.length, 1, 'translation cache preserved across v3 -> v4 upgrade');
  assert.deepEqual(embedCalls.at(-1), ['battery replacement', '배터리 교체'], 'embeddings preserved across v3 -> v4 upgrade without re-embedding turns');

  const upgraded = new DatabaseSync(dbPath);
  t.after(() => upgraded.close());
  assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, INDEX_VERSION);
  assert.equal(upgraded.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2, 'auto_vacuum=INCREMENTAL enabled');
});

test('incremental JSONL append preserves prior entries, exact turn hashes, and falls back cleanly on rename/truncate/title change', async t => {
  const embedCalls = [];
  const { root, add, results, ids, index } = fixture(t, async texts => {
    embedCalls.push(texts);
    return texts.map(s => /mars|화성/.test(s) ? [1, 0] : [0, 1]);
  });
  const file = add('thread', '우주', '첫 질문');
  await results('mars mission');
  assert.equal(embedCalls[0].length, 2); // query + turn1('우주\n첫 질문')

  const db = index();
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE entry_deletes(rowid INTEGER);
    CREATE TRIGGER watch_entry_del AFTER DELETE ON entries BEGIN INSERT INTO entry_deletes VALUES(old.rowid); END;
  `);
  const initialRowids = db.prepare('SELECT rowid, original FROM entries WHERE source=? ORDER BY rowid').all(file);
  assert.ok(initialRowids.length >= 2); // title + u

  // 1. Append assistant reply -> pairs with first turn (preserving title), zero entry deletes.
  appendFileSync(file, line(message('a1', '화성 탐사 첫 답변', 'assistant')));
  assert.deepEqual(await ids('mars mission'), ['thread']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM entry_deletes').get().n, 0);
  assert.deepEqual(
    db.prepare('SELECT rowid, original FROM entries WHERE source=? ORDER BY rowid').all(file).slice(0, initialRowids.length),
    initialRowids,
    'prior entry rowids remain untouched on append',
  );

  // 2. Append second assistant reply in same turn -> replaces tail turn answer only.
  appendFileSync(file, line(message('a1b', '화성 탐사 최종 답변', 'assistant')));
  assert.deepEqual(await ids('최종 답변'), ['thread']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM entry_deletes').get().n, 0);

  // 3. Append new user turn + tool result + assistant reply -> only new turn embedded, prior turns untouched.
  appendFileSync(file, [
    message('u2', '두번째 질문'),
    message('t1', 'tool output', 'toolResult'),
    message('a2', '두번째 답변', 'assistant'),
  ].map(line).join(''));
  await results('mars mission');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM entry_deletes').get().n, 0);
  assert.deepEqual(embedCalls.at(-1), ['mars mission', '두번째 질문\n두번째 답변']);

  // Verify turns and hashes match a fresh full rebuild bit-for-bit.
  const incrementalTurns = db.prepare('SELECT sample, hash FROM turns WHERE source=? ORDER BY first').all(file);
  const freshRoot = mkdtempSync(path.join(tmpdir(), 'rb-fresh-'));
  t.after(() => rmSync(freshRoot, { recursive: true, force: true }));
  const freshSessions = path.join(freshRoot, 'sessions');
  mkdirSync(freshSessions);
  const { copyFileSync } = await import('node:fs');
  copyFileSync(file, path.join(freshSessions, 'thread.jsonl'));
  const freshInspector = createInspector({ agentDir: freshRoot, sessionsDir: freshSessions, cwds: () => [freshRoot] });
  await freshInspector.search({ query: '두번째' });
  const freshDb = new DatabaseSync(path.join(freshRoot, 'server', 'session-search.sqlite'));
  t.after(() => freshDb.close());
  const freshTurns = freshDb.prepare('SELECT sample, hash FROM turns ORDER BY first').all();
  assert.deepEqual(incrementalTurns, freshTurns, 'incremental append turns and hashes match fresh full index');

  // 4. Appending session_info title change falls back cleanly to full replace.
  appendFileSync(file, line({ type: 'session_info', name: '변경된 제목' }));
  assert.deepEqual(await ids('변경된 제목'), ['thread']);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM entry_deletes').get().n > 0);

  // 5. Truncation falls back cleanly to full replace.
  writeFileSync(file, [
    { type: 'session', id: 'thread', cwd: root },
    { type: 'session_info', name: '짧은 파일' },
    message('u_short', '트렁케이트 확인'),
  ].map(line).join(''));
  assert.deepEqual(await ids('트렁케이트'), ['thread']);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM entries WHERE original LIKE '%두번째 답변%'").get().n, 0, 'truncated entries removed');

  // 6. Inode replacement (even when larger than prior offset) falls back cleanly to full replace.
  const { renameSync } = await import('node:fs');
  const deletesBeforeIno = db.prepare('SELECT COUNT(*) n FROM entry_deletes').get().n;
  const swapped = path.join(root, 'swapped.jsonl');
  writeFileSync(swapped, [
    { type: 'session', id: 'thread', cwd: root },
    { type: 'session_info', name: '인오드 교체' },
    message('u_ino', '새로운_인오드_토큰 ' + '패딩 '.repeat(80)),
  ].map(line).join(''));
  renameSync(swapped, file);
  assert.deepEqual(await ids('새로운_인오드_토큰'), ['thread']);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM entry_deletes').get().n > deletesBeforeIno, 'inode swap triggers full replace');
});

test('oversized toolText and base64 blobs are capped cleanly, and tools=1 sources do not thrash 1->0->1', async t => {
  const dataUri = 'data:image/png;base64,' + 'iVBORw0KGgoAAAANSUhEUg'.repeat(400);
  const rawBase64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0NTY3ODkw+/='.repeat(200);
  const hugeTool = `HEAD_SENTINEL_ALPHA ${dataUri} ${'middle noise '.repeat(400)} ${rawBase64} TAIL_SENTINEL_OMEGA`;

  const capped = capToolText(hugeTool);
  assert.ok(capped.length <= TOOL_TEXT_MAX_CHARS);
  assert.match(capped, /HEAD_SENTINEL_ALPHA/);
  assert.match(capped, /TAIL_SENTINEL_OMEGA/);
  assert.ok(!capped.includes('iVBORw0KGgo'), 'data-URI base64 stripped');
  assert.ok(!capped.includes('QUJDREVGR0hJSktM'), 'raw base64 blob stripped');

  const { add, ids, index } = fixture(t);
  const file = add('toolcap', '도구 캡', '일반 대화');
  appendFileSync(file, line(message('tr1', hugeTool, 'toolResult')));
  assert.deepEqual(await ids('HEAD_SENTINEL_ALPHA', { tools: true }), ['toolcap']);
  assert.deepEqual(await ids('TAIL_SENTINEL_OMEGA', { tools: true }), ['toolcap']);
  assert.deepEqual(await ids('HEAD_SENTINEL_ALPHA'), [], 'default search still ignores toolText');

  const db = index();
  t.after(() => db.close());
  const row = db.prepare("SELECT toolText FROM entries WHERE source=? AND toolText != ''").get(file);
  assert.ok(row.toolText.length <= TOOL_TEXT_MAX_CHARS);
  assert.ok(!row.toolText.includes('iVBORw0KGgo'));
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(file).tools, 1);

  // Watch for delete/re-insert thrash when appending during a tools=false search.
  db.exec(`
    CREATE TABLE thrash_deletes(rowid INTEGER);
    CREATE TRIGGER watch_thrash AFTER DELETE ON entries BEGIN INSERT INTO thrash_deletes VALUES(old.rowid); END;
  `);
  appendFileSync(file, line(message('tr2', 'APPENDED_TOOL_MARKER_777', 'toolResult')));
  // Default search (tools: false) appends incrementally while keeping tools=1.
  await ids('일반 대화');
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(file).tools, 1, 'tools=1 preserved across tools=false append');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM thrash_deletes').get().n, 0, 'no full rewrite during tools=false append');
  // Next tools=true search immediately finds the appended tool output with zero rewrites.
  assert.deepEqual(await ids('APPENDED_TOOL_MARKER_777', { tools: true }), ['toolcap']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM thrash_deletes').get().n, 0, 'no 1->0->1 rewrite thrash');

  // AppThread entries are also capped through the same toolText bound.
  const appRoot = mkdtempSync(path.join(tmpdir(), 'rb-app-cap-'));
  t.after(() => rmSync(appRoot, { recursive: true, force: true }));
  const appSessions = path.join(appRoot, 'sessions');
  mkdirSync(appSessions);
  const appInspector = createInspector({
    agentDir: appRoot, sessionsDir: appSessions, cwds: () => [appRoot],
    appThreads: {
      async indexThreads(visit, tools) {
        visit({ key: 'app:t1', id: 't1', cwd: appRoot, title: 'App Cap', listed: true, updatedAt: 100 }, () => [
          { entryId: 'm1', role: 'user', at: 100, text: 'app user msg', calls: '' },
          ...(tools ? [{ entryId: 'm2', role: 'tool', at: 101, text: '', calls: hugeTool }] : []),
        ]);
      },
    },
  });
  const appRes = await appInspector.search({ query: 'TAIL_SENTINEL_OMEGA', tools: true });
  assert.deepEqual(appRes.results.map(r => r.sessionId), ['t1']);
  const appDb = new DatabaseSync(path.join(appRoot, 'server', 'session-search.sqlite'));
  t.after(() => appDb.close());
  const appRow = appDb.prepare("SELECT toolText FROM entries WHERE source='app:t1' AND toolText != ''").get();
  assert.ok(appRow.toolText.length <= TOOL_TEXT_MAX_CHARS);
  assert.ok(!appRow.toolText.includes('iVBORw0KGgo'));
});

test('scoped tools=true searches do not poison unrelated sources or wipe preserved embeddings', async t => {
  const embedCalls = [];
  const { root, add, ids, index } = fixture(t, async texts => {
    embedCalls.push(texts);
    return texts.map(s => /alpha|알파/.test(s) ? [1, 0] : [0, 1]);
  });
  const cwdA = path.join(root, 'proj-a');
  const cwdB = path.join(root, 'proj-b');
  const fA = add('sess-a', 'A', '알파 작업', cwdA);
  appendFileSync(fA, line(message('ta', 'tool_only_alpha', 'toolResult')));
  const fB = add('sess-b', 'B', '베타 작업', cwdB);
  appendFileSync(fB, line(message('tb', 'tool_only_beta', 'toolResult')));

  // Initial unscoped default search indexes both at tools=0 and embeds both.
  await ids('alpha task');
  const db = index();
  t.after(() => { try { db.close(); } catch {} });
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(fA).tools, 0);
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(fB).tools, 0);

  // Scoped sessionId + tools=true upgrades ONLY sess-a, leaving sess-b at tools=0.
  assert.deepEqual(await ids('tool_only_alpha', { sessionId: 'sess-a', tools: true }), ['sess-a']);
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(fA).tools, 1);
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(fB).tools, 0, 'unrelated session stayed tools=0');

  // Add a third session in proj-a; cwd-scoped tools=true upgrades proj-a only, leaving proj-b at tools=0.
  const fA2 = add('sess-a2', 'A2', '추가 작업', cwdA);
  appendFileSync(fA2, line(message('ta2', 'tool_only_a2', 'toolResult')));
  assert.deepEqual(await ids('tool_only_a2', { cwd: cwdA, tools: true }), ['sess-a2']);
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(fA2).tools, 1);
  assert.equal(db.prepare('SELECT tools FROM sources WHERE key=?').get(fB).tools, 0, 'out-of-cwd session stayed tools=0');

  // After v3->v4 swap, a scoped search must NOT delete preserved embeddings for other sessions.
  const embBefore = db.prepare('SELECT COUNT(*) n FROM embeddings').get().n;
  assert.ok(embBefore >= 2);
  db.close();
  const tmpDb = new DatabaseSync(path.join(root, 'server', 'session-search.sqlite'));
  tmpDb.exec('PRAGMA user_version=3');
  tmpDb.close();
  assert.deepEqual(await ids('tool_only_alpha', { sessionId: 'sess-a', tools: true }), ['sess-a']);
  const afterScoped = new DatabaseSync(path.join(root, 'server', 'session-search.sqlite'));
  t.after(() => afterScoped.close());
  assert.equal(afterScoped.prepare('SELECT COUNT(*) n FROM embeddings').get().n, embBefore, 'scoped search preserved other sessions embeddings');
});

test('hosted sessionId "current" offloads stored active-branch and .live.json resolution to search worker', async t => {
  const { createSessionLink } = await import('../src/session-link.mjs');
  const { root } = fixture(t);
  const sessionsDir = path.join(root, 'sessions');
  const id = '11111111-2222-4333-8444-555555555555';
  const file = path.join(sessionsDir, `2026-12-26T00-00-00-000Z_${id}.jsonl`);
  const entries = [
    { type: 'session', id, cwd: root },
    { type: 'session_info', name: 'Hosted Current' },
    { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'root-question', timestamp: 100 } },
    { id: 'a_abandoned', parentId: 'u1', type: 'message', message: { role: 'assistant', content: 'abandoned-offbranch-secret', timestamp: 110 } },
    { id: 'a_active', parentId: 'u1', type: 'message', message: { role: 'assistant', content: 'active-onbranch-signal', timestamp: 120 } },
  ];
  writeFileSync(file, entries.map(line).join(''));
  writeFileSync(`${file}.live.json`, JSON.stringify({
    updatedAt: Date.now(),
    branchLeafId: 'a_active',
    entries: [{
      id: 'live-1', type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: 'inflight-worker-beacon' }], stopReason: 'toolUse', timestamp: 130 },
    }],
  }));
  const link = createSessionLink();
  const host = {
    directory: { value: { sessions: [{ sessionId: id, cwd: root, title: 'Hosted Current', status: 'running', modifiedAt: 130 }] } },
    getSessionWorker() { return null; }, // no in-process runtime -> must take fromFile worker path
    resolveSession: async () => ({ id, file, cwd: root, title: 'Hosted Current', modifiedAt: 130 }),
  };
  link.bind({
    host, sessionsDir, socketPath: path.join(root, 'unused.sock'), serverId: 'test',
    hostedSearch: true, env: { HOME: root, RUBATO_T3_STATE_DB: '' },
  });
  t.after(() => link.close());

  const abandoned = await link.api.search({ query: 'abandoned-offbranch-secret', sessionId: 'current', callerSessionId: id });
  assert.equal(abandoned.results.length, 0, 'rewound off-branch entry excluded in hosted worker');
  const active = await link.api.search({ query: 'active-onbranch-signal', sessionId: 'current', callerSessionId: id });
  assert.equal(active.results.length, 1);
  assert.equal(active.results[0].hits[0].entryId, 'a_active');
  const liveHit = await link.api.search({ query: 'inflight-worker-beacon', sessionId: 'current', callerSessionId: id });
  assert.equal(liveHit.results.length, 1);
  assert.equal(liveHit.results[0].hits[0].entryId, 'live-1');
});

test('an explicit workspace finds its project term before a global search warms unrelated sources', async t => {
  const { root, add, ids } = fixture(t);
  const project = path.join(root, 'audio');
  const other = path.join(root, 'other');
  for (let i = 0; i < 10; i++) {
    add('audio' + i, '', i < 6 ? 'Track metronome changes' : 'Draft new instrument', project);
    add('other' + i, '', 'Review upcoming delivery', other);
  }
  const searchProject = () => ids('metronome', { cwd: project });
  const cold = await searchProject();
  await ids('delivery');
  const warm = await searchProject();
  assert.equal(warm.length, 6);
  assert.deepEqual(cold.sort(), warm.sort());
  assert.deepEqual(await ids('error', { cwd: project }), []);
});

test('scoped lexical queries return only in-scope message bodies from SQLite', async t => {
  const { root, add, ids } = fixture(t);
  const project = path.join(root, 'project');
  for (let i = 0; i < 20; i++) {
    add('s' + i, '', i < 8 ? 'Inspect the recording pipeline' : 'Adjust the microphone', i < 2 ? project : root);
  }
  await ids('warm_index');
  // Count scored messages crossing into JS, not milliseconds on the CI machine.
  const iterate = StatementSync.prototype.iterate;
  let candidates = 0;
  t.mock.method(StatementSync.prototype, 'iterate', function* (...args) {
    for (const row of iterate.apply(this, args)) {
      if ('original' in row && 'score' in row) candidates++;
      yield row;
    }
  });
  assert.deepEqual(await ids('pipeline', { sessionId: 's0' }), ['s0']);
  assert.equal(candidates, 1);
  candidates = 0;
  assert.deepEqual((await ids('pipeline', { cwd: project })).sort(), ['s0', 's1']);
  assert.equal(candidates, 2);
  candidates = 0;
  assert.equal((await ids('pipeline')).length, 8);
  assert.equal(candidates, 8);
});
