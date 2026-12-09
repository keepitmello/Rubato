// 합의 기록(intent): 찾기·조각내기·색인·신선도·고르기·출력 계약.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { isStale } from '../src/indexer.mjs';
import * as intent from '../src/intent.mjs';
import { openStore, vectorToBlob } from '../src/store.mjs';
import { CACHE_BODY, record } from './intent-fixtures.mjs';
import { tempDir, write } from './helpers.mjs';

const STOCK_PI_BODY = `# Intent: Rubato 엔진을 stock pi 0.86.1로 올린다

## Problem

핀이 0.85.1에 멈춰 있고 업스트림은 0.86.1이다. 패치 전체가 무효가 된다.

## Constraints

- **Rubato의 엔진은 pi다. senpi를 실행 경로에 되살리지 않는다.** 출처: 사용자, 2026-09-20.
- pi를 먼저 올리고 senpi는 그다음에 본다. 출처: 사용자, 2026-09-20.
- live 설치 \`~/.rubato-pi/stock-engine\`은 staged 복사본이다. 레포 편집이 도는 세션을 흔들지 않고, 재-stage는 의도적으로만 한다.
- 0.86.0의 Breaking Changes 셋은 자동 수용 대상이 아니라 판정 대상이다.
- **Rubato는 98~99% 프롬프트 캐시 히트를 지향한다.** 캐시 가능한 프리픽스(시스템 프롬프트, 툴 스키마, 초기 메시지)를 턴마다 흔드는 변경은 하지 않는다. 창마다 바뀌는 값을 프리픽스에 넣는 설계는 기각한다. 출처: 사용자, 2026-09-21.

## Open questions

0.86.0 의 Breaking Changes 중 우리 feature 가 실제로 의존하는 것은 조사하면서 판정한다.
`;

class Workspace {
  constructor() {
    this.tmp = tempDir('msearch-intent-');
    this.root = this.tmp.dir;
    this.agents = path.join(this.root, 'memory', 'agents');
    this.project = path.join(this.root, 'work', 'rubato-lab');
    this.other = path.join(this.root, 'work', 'other');
    this.store('rubato', [this.project, path.join(this.project, 'rubato')]);
    this.store('other', [this.other]);
  }
  store(name, roots) {
    mkdirSync(path.join(this.agents, name), { recursive: true });
    writeFileSync(path.join(this.agents, name, 'store.json'), JSON.stringify({ roots }));
  }
  write(root, id, text) { return write(path.join(root, 'intent', id, 'intent.md'), text); }
  cleanup() { this.tmp.cleanup(); }
}

describe('discovery', () => {
  let ws;
  beforeEach(() => { ws = new Workspace(); });
  afterEach(() => ws.cleanup());

  test('store roots find intents of that store only', () => {
    const mine = ws.write(ws.project, 'a', record('a', 'active', CACHE_BODY));
    ws.write(ws.other, 'b', record('b', 'active', CACHE_BODY));
    assert.deepEqual(intent.discover(intent.storeRoots(ws.agents, 'rubato')), [mine]);
    assert.equal(intent.corpus(ws.agents).length, 2);
  });
  test('hidden directories and symlinks are not intents', () => {
    ws.write(ws.project, '.hidden', record('h', 'active', CACHE_BODY));
    const real = ws.write(ws.other, 'real', record('r', 'active', CACHE_BODY));
    mkdirSync(path.join(ws.project, 'intent'), { recursive: true });
    symlinkSync(path.dirname(real), path.join(ws.project, 'intent', 'linked'), 'dir');
    assert.deepEqual(intent.discover([ws.project]), []);
  });
  test('a store without roots has no intents', () => {
    ws.store('empty', []);
    assert.deepEqual(intent.storeRoots(ws.agents, 'empty'), []);
  });
  test('frontmatter fields reach every chunk; unknown status is not promoted', () => {
    const file = ws.write(ws.project, 'stock-pi-0-86-1', record('stock-pi-0-86-1', 'superseded', CACHE_BODY, { revision: 2, supersededBy: 'next-id' }));
    const chunks = intent.chunkIntent(file, record('stock-pi-0-86-1', 'superseded', CACHE_BODY, { revision: 2, supersededBy: 'next-id' }), 'k:');
    assert.ok(chunks.length >= 2);
    for (const chunk of chunks) {
      assert.equal(chunk.meta.intentId, 'stock-pi-0-86-1');
      assert.equal(chunk.meta.status, 'superseded');
      assert.equal(chunk.meta.revision, '2');
      assert.equal(chunk.meta.supersededBy, 'next-id');
      assert.equal(chunk.meta.title, 'Rubato 엔진을 stock pi 0.86.1로 올린다');
    }
    assert.equal(intent.readMeta(record('x', 'weird', CACHE_BODY), '/p/intent/x/intent.md').meta.status, 'unknown');
  });
});

const candidate = (file, status, content, distance, section = 'Constraints') => ({
  fields: {
    path: file, intent_id: path.basename(path.dirname(file)), status, revision: '1', updated: '2026-10-03T16:04:44.615Z',
    superseded_by: '', title: path.basename(path.dirname(file)), section, content,
  },
  distance, hits: [], overlap: 0, score: 0, focus: '',
});

describe('select', () => {
  const corpus = (cacheDistance, noiseDistance) => [
    candidate('/p/intent/cache/intent.md', 'fulfilled', 'Rubato는 98~99% 프롬프트 캐시 히트를 지향한다.', cacheDistance),
    candidate('/p/intent/cache/intent.md', 'fulfilled', '핀을 올린다.', 0.95, 'Problem'),
    candidate('/p/intent/noise/intent.md', 'active', '모델 작업 순서를 바꾼다.', noiseDistance),
    ...Array.from({ length: 6 }, (_, i) => candidate(`/p/intent/f${i}/intent.md`, 'active', '모델 작업 기록을 정리한다.', 0.9)),
  ];
  test('rare words close in meaning win one slot per intent', () => {
    const found = intent.select(corpus(0.72, 0.6), ['프롬프트', '캐시', '히트', '목표']);
    assert.deepEqual(found.map((item) => item.fields.intent_id), ['cache']);
    assert.equal(found[0].fields.section, 'Constraints');
  });
  test('common words are not evidence', () => {
    assert.deepEqual(intent.select(corpus(0.9, 0.6), ['모델', '작업']), []);
  });
  test('a rare predicate is not a topic', () => {
    const items = corpus(0.9, 0.62);
    items[2].fields.content = '모델 목록을 모든 표면이 같이 읽는다.';
    assert.deepEqual(intent.select(items, ['모델', '이미지', '읽는다']), []);
  });
  test('a lexical match far in meaning is dropped', () => {
    assert.deepEqual(intent.select(corpus(0.8, 0.9), ['프롬프트', '캐시', '히트']), []);
  });
  test('very close meaning alone is enough', () => {
    assert.deepEqual(intent.select(corpus(0.4, 0.9), ['prompt', 'cache']).map((i) => i.fields.intent_id), ['cache']);
  });
  test('latin tokens match whole words', () => {
    assert.deepEqual(intent.select([candidate('/p/intent/a/intent.md', 'active', 'the api pipeline', 0.7)], ['pi']), []);
  });
});

describe('render', () => {
  const found = (status, supersededBy = '') => {
    const item = candidate('/w/intent/stock-pi-0-86-1/intent.md', status, CACHE_BODY.split('## Constraints')[1], 0.7);
    item.fields.superseded_by = supersededBy;
    item.fields.revision = '2';
    item.hits = ['캐시'];
    return [item];
  };
  test('the block follows memory and never looks like a memory result', () => {
    const memory = '**prompt-cache**\n[rubato/repo/reference/project/prompt-cache-prefix.md]\n본문';
    const out = intent.render(memory, found('fulfilled'), '/w');
    assert.ok(out.startsWith(memory));
    const block = out.slice(memory.length);
    assert.deepEqual(block.match(/^\[/gm), null);
    assert.deepEqual(out.match(/^\[[^\]]*\]/gm), ['[rubato/repo/reference/project/prompt-cache-prefix.md]']);
    for (const piece of [intent.BLOCK_HEADER, 'intent stock-pi-0-86-1', 'rev 2', '2026-10-03', 'intent/stock-pi-0-86-1/intent.md', '98~99% 프롬프트 캐시 히트']) {
      assert.ok(block.includes(piece), piece);
    }
  });
  test('closed records are marked past and open ones are not', () => {
    for (const status of ['fulfilled', 'abandoned', 'superseded']) {
      assert.ok(intent.isPast(status));
      assert.ok(intent.formatBlock(found(status)).includes('지난 기록'));
    }
    assert.ok(intent.formatBlock(found('superseded', 'next-id')).includes('→ next-id'));
    for (const status of ['draft', 'active']) {
      assert.ok(!intent.isPast(status));
      const block = intent.formatBlock(found(status));
      assert.ok(!block.includes('지난 기록 ·'));
      assert.ok(block.includes(status));
    }
  });
  test('nothing found leaves the memory output untouched', () => {
    assert.equal(intent.render('NO RELEVANT MEMORY', []), 'NO RELEVANT MEMORY');
  });
});

describe('items', () => {
  test('top-level items keep their continuation lines', () => {
    const content = '앞 문단은 어느 항목에도 붙지 않는다.\n- 첫 항목은 충분히 길게 적은 조건이다\n  이어지는 줄도 같은 항목이다\n\n- 둘째 항목도 충분히 길게 적은 조건이다\n뒤 문단은 붙지 않는다.';
    assert.deepEqual(intent.items(content), ['- 첫 항목은 충분히 길게 적은 조건이다 이어지는 줄도 같은 항목이다', '- 둘째 항목도 충분히 길게 적은 조건이다']);
  });
  test('a single item or plain prose adds nothing', () => {
    assert.deepEqual(intent.items('- 하나뿐인 항목은 절 조각과 같은 말이다.'), []);
    assert.deepEqual(intent.items('목록이 없는 문단이다. 문장이 둘이다.'), []);
  });
  test('long items split into sentences, including bold ones', () => {
    const found = intent.items(STOCK_PI_BODY.split('## Constraints')[1].split('## Open')[0]);
    assert.ok(found.includes('- **Rubato는 98~99% 프롬프트 캐시 히트를 지향한다.**'));
    assert.ok(found.includes('캐시 가능한 프리픽스(시스템 프롬프트, 툴 스키마, 초기 메시지)를 턴마다 흔드는 변경은 하지 않는다.'));
    assert.ok(found.includes('- pi를 먼저 올리고 senpi는 그다음에 본다. 출처: 사용자, 2026-09-20.'));
  });
});

// 거리 d 인 2차원 단위 벡터. 질의는 [1, 0] 이다.
const at = (distance) => [1 - distance, Math.sqrt(1 - (1 - distance) ** 2)];
const QUERY = Float32Array.from([1, 0]);
const FILLER_BODY = CACHE_BODY.replaceAll('캐시', '목록').replaceAll('프리픽스', '순서').replaceAll('지향', '선호').replaceAll('히트', '결과');

describe('diluted sections: list items narrow a section distance', () => {
  let ws;
  let rows;
  beforeEach(() => {
    ws = new Workspace();
    const files = [ws.write(ws.project, 'stock-pi-0-86-1', record('stock-pi-0-86-1', 'fulfilled', STOCK_PI_BODY))];
    for (let i = 0; i < 5; i += 1) files.push(ws.write(ws.project, `other-${i}`, record(`other-${i}`, 'active', FILLER_BODY)));
    rows = files.flatMap((file) => intent.chunkIntent(file, require_read(file), 'k:')).map((chunk) => ({
      path: chunk.path, section: chunk.section, content: chunk.content, part: chunk.part, title: chunk.meta.title,
      intent_id: chunk.meta.intentId, status: chunk.meta.status, revision: chunk.meta.revision, updated: chunk.meta.updated,
      superseded_by: chunk.meta.supersededBy,
    }));
  });
  afterEach(() => ws.cleanup());
  const fakeStore = (hideItems) => ({ ns: 'x', all: () => rows.filter((row) => !(hideItems && row.part === 'item')) });
  const search = (tokens, distanceOf, hideItems = false) => {
    for (const row of rows) {
      const vector = Float32Array.from(at(distanceOf(row)));
      row.vector = vectorToBlob(vector);
      row.norm = 1;
    }
    return intent.searchIntents(fakeStore(hideItems), tokens, () => QUERY, null);
  };
  const CASES = [
    [['캐시', '98'], 0.773, '98~99%', 0.676],
    [['캐시', '히트율', '지향', '조건'], 0.752, '98~99%', 0.599],
    [['프리픽스', '흔들지'], 0.804, '캐시 가능한 프리픽스', 0.694],
  ];
  const distanceFor = (section, marker, item) => (row) => {
    if (row.intent_id !== 'stock-pi-0-86-1' || row.section !== 'Constraints') return 0.95;
    if (row.part === 'item') return row.content.includes(marker) ? item : 0.85;
    return section;
  };
  test('focused items recover constraints the whole section missed', () => {
    for (const [tokens, section, marker, item] of CASES) {
      const found = search(tokens, distanceFor(section, marker, item));
      assert.deepEqual(found.map((c) => [c.fields.intent_id, c.fields.section]), [['stock-pi-0-86-1', 'Constraints']], tokens.join(' '));
      assert.ok(Math.abs(found[0].distance - item) < 1e-5);
      assert.notEqual(found[0].fields.part, 'item');
    }
  });
  test('the excerpt shows the constraint that matched', () => {
    const [tokens, section, marker, item] = CASES[2];
    const block = intent.formatBlock(search(tokens, distanceFor(section, marker, item)));
    assert.ok(block.includes('Constraints: **Rubato는 98~99% 프롬프트 캐시 히트를 지향한다.**'));
    assert.ok(!block.includes('live 설치'));
  });
  test('without items the same queries miss', () => {
    for (const [tokens, section, marker, item] of CASES) {
      assert.deepEqual(search(tokens, distanceFor(section, marker, item), true), []);
    }
  });
  test('the excerpt falls back to the nearest item when no word matched', () => {
    const found = search(['upstream', 'breaking'], (row) => (row.part === 'item' && row.content.includes('Breaking Changes 셋') ? 0.3 : 0.95));
    assert.equal(found[0].fields.intent_id, 'stock-pi-0-86-1');
    assert.ok(intent.formatBlock(found).includes('Breaking Changes 셋은 자동 수용 대상이 아니라'));
  });
});

import { readFileSync as require_read_raw } from 'node:fs';
function require_read(file) { return require_read_raw(file, 'utf8'); }

describe('index and freshness', () => {
  let ws;
  let store;
  let embedded;
  let config;
  beforeEach(async () => {
    ws = new Workspace();
    config = loadConfig({ HOME: ws.root, MSEARCH_ROOT: ws.agents, MSEARCH_STATE_DIR: path.join(ws.root, 'state') });
    store = await openStore(config);
    embedded = [];
  });
  afterEach(() => { store.close(); ws.cleanup(); });
  const embedMany = async (texts) => { embedded.push(...texts); return texts.map(() => ({ vector: Float32Array.from([0.1, 0.2, 0.3, 0.4]), hash: 'h' })); };
  const index = (incremental = true) => intent.indexIntents(store, { agentsDir: ws.agents, keyPrefix: config.intentKeyPrefix, embedMany, incremental });
  const statusesOf = (file) => new Set(store.all('SELECT status FROM intent_chunks WHERE path = ?', file).map((r) => r.status));

  test('changed, added and removed intents are seen and caught up', async () => {
    const first = ws.write(ws.project, 'a', record('a', 'active', CACHE_BODY));
    assert.ok(intent.intentsStale(store, ws.agents));
    assert.deepEqual(await index(), { processed: 1, failures: [] });
    assert.ok(!intent.intentsStale(store, ws.agents));

    const second = ws.write(ws.other, 'b', record('b', 'draft', CACHE_BODY));
    assert.ok(intent.intentsStale(store, ws.agents));
    embedded = [];
    assert.deepEqual(await index(), { processed: 1, failures: [] });
    assert.ok(embedded.every((text) => text.includes('stock pi')));
    assert.equal(embedded.length, intent.chunkIntent(second, require_read(second), 'k:').length);

    writeFileSync(first, record('a', 'fulfilled', CACHE_BODY));
    assert.ok(intent.intentsStale(store, ws.agents));
    await index();
    assert.deepEqual(statusesOf(first), new Set(['fulfilled']));

    unlinkSync(second);
    assert.ok(intent.intentsStale(store, ws.agents));
    await index();
    assert.ok(!intent.intentsStale(store, ws.agents));
    assert.equal(statusesOf(second).size, 0);
  });
  test('a full reindex rebuilds everything', async () => {
    ws.write(ws.project, 'a', record('a', 'active', CACHE_BODY));
    await index();
    embedded = [];
    assert.deepEqual(await index(false), { processed: 1, failures: [] });
    assert.ok(embedded.length > 0);
  });
  test('the search freshness check covers intents', async () => {
    const file = ws.write(ws.project, 'a', record('a', 'active', CACHE_BODY));
    assert.ok(isStale(store, config));
    await index();
    assert.ok(!isStale(store, config));
    writeFileSync(file, record('a', 'fulfilled', CACHE_BODY));
    assert.ok(isStale(store, config));
  });
});
