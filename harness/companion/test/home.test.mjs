import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  SEGNO_MEMORY_AGENT, WAKE_WISH_CAP_MS, canonManifestPath, clearWakeWish, accountHome, companionHomeFor, ensureSegnoHome,
  isReadOnlyCanonPath, memoryAgentOf, readCanonManifest, readNote, readRecord, readWakeWish, record,
  searchCanonManifest, searchCanonManifestAsync, searchSegnoMemory, searchSegnoMemoryAsync, segnoPaths, setWakeWish, wakeWishAt, wakeWishState,
} from '../home.mjs';
import { registryPath } from '../registry.mjs';
import { expandHome } from '../schedule.mjs';
import { companionHome } from '../companion.mjs';

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-segno-home-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'companion') };
}

const at = (hour, minute = 0) => new Date(2026, 9, 19, hour, minute).getTime();

test("Segno's home has its notes and its two records, and its folder points at its own memory store", (t) => {
  const env = sandbox(t);
  const home = ensureSegnoHome(env);
  const paths = segnoPaths(env);
  assert.equal(home.config, 'written');
  assert.ok(existsSync(paths.notes));
  assert.ok(existsSync(paths.diary));
  const config = JSON.parse(readFileSync(paths.projectConfig, 'utf8'));
  assert.deepEqual(config, { memory: { agent: SEGNO_MEMORY_AGENT } });
  assert.equal(memoryAgentOf(env), 'segno');

  // A config the person wrote is the answer, not ours to overwrite.
  writeFileSync(paths.projectConfig, '{ "memory": { "agent": "mine" } }\n');
  assert.equal(ensureSegnoHome(env).config, 'existing');
  assert.equal(memoryAgentOf(env), 'mine');
});

test('Windows ignores an MSYS HOME but accepts native overrides; POSIX keeps HOME', () => {
  const env = { USERPROFILE: 'C:/Users/me', HOME: '/c/Users/other' };
  assert.equal(accountHome(env, 'win32'), env.USERPROFILE);
  assert.equal(expandHome('~\\events\\schedule.ics', env, 'win32'), 'C:\\Users\\me\\events\\schedule.ics');
  assert.equal(expandHome('~/events/schedule.ics', env, 'win32'), 'C:\\Users\\me\\events\\schedule.ics');
  assert.equal(accountHome(env, 'linux'), env.HOME);
  for (const HOME of ['D:/custom', 'D:\\custom', '\\\\server\\share'])
    assert.equal(accountHome({ ...env, HOME }, 'win32'), HOME);
  const profile = { USERPROFILE: tmpdir() };
  assert.equal(registryPath(profile), path.join(tmpdir(), '.rubato', 'companions.json'));
  assert.equal(companionHome(profile), path.join(tmpdir(), '.rubato', 'companion'));
});

test('the home rule here and companion.mjs name the same folder', (t) => {
  const env = sandbox(t);
  assert.equal(companionHomeFor(env), companionHome(env));
  assert.equal(companionHomeFor({ HOME: '/tmp/x' }), companionHome({ HOME: '/tmp/x' }));
});

test('a daily entry is a time heading and the day as it happened', (t) => {
  const env = sandbox(t);
  const first = record('daily', '리드 하나 시작했어. 발주는 사용자 말 그대로 옮겼어.', { at: at(19, 30), env });
  record('daily', '텔레그램 버그 리포트 하나 닫았어.', { at: at(21, 5), env });
  const text = readRecord('daily', { date: '2026-10-19', env });
  assert.match(text, /## 19:30\n리드 하나 시작했어/);
  assert.match(text, /## 21:05\ntelegram|## 21:05\n텔레그램/);
  assert.ok(text.indexOf('19:30') < text.indexOf('21:05'), 'entries keep the order they were written in');
  assert.equal(first.date, '2026-10-19');
  assert.equal(readRecord('daily', { date: '2026-10-18', env }), '');
});

test('a diary entry is a named scene, and a second entry that day starts after a rule', (t) => {
  const env = sandbox(t);
  record('diary', '아침엔 조용했고, 오후에 버그 리포트가 들어오면서 판이 살아났어.', { heading: '버그 리포트가 들어온 오후', at: at(15), env });
  record('diary', '밤엔 좀 뿌듯했어. 내가 잡은 걸 내가 닫았으니까.', { heading: '밤', at: at(23), env });
  const text = readRecord('diary', { date: '2026-10-19', env });
  assert.match(text, /## 버그 리포트가 들어온 오후/);
  assert.match(text, /---/);
  assert.match(text, /## 밤\n밤엔 좀 뿌듯했어/);
});

test('a note is Segno\'s own land, named in lowercase', (t) => {
  const env = sandbox(t);
  record('note', '세뇨 봇은 @BotFather 에서 만들고 토큰은 0600 으로 둔다.', { name: 'telegram-bot', at: at(10), env });
  assert.match(readNote('telegram-bot', { env }), /## 10:00\n세뇨 봇은/);
  assert.throws(() => record('note', 'x', { name: 'Not A Name', env }), /lowercase/);
  assert.throws(() => record('note', 'x', { env }), /a note needs a name/);
});

test('a record refuses nothing to say and a kind that is not one of the three', (t) => {
  const env = sandbox(t);
  assert.throws(() => record('daily', '   ', { env }), /some text/);
  assert.throws(() => record('log', 'x', { env }), /kind must be one of/);
});


test('wakeWishAt reads minutes, HH:MM (the next one) and ISO 8601, as wake-wish.sh does', () => {
  const now = new Date(2026, 9, 20, 22, 30).getTime();
  assert.equal(wakeWishAt('90', now), now + 90 * 60_000);
  assert.equal(wakeWishAt('0', now), now);
  assert.equal(wakeWishAt('23:00', now), new Date(2026, 9, 20, 23, 0).getTime());
  assert.equal(wakeWishAt('7:30', now), new Date(2026, 9, 21, 7, 30).getTime(), 'a time already past today is tomorrow');
  assert.equal(wakeWishAt('22:30', now), now, 'the same minute is now, not tomorrow');
  assert.equal(wakeWishAt('2026-10-21T09:00:00+09:00', now), Date.parse('2026-10-21T09:00:00+09:00'));
  assert.throws(() => wakeWishAt('25:00', now), /HH:MM/);
  assert.throws(() => wakeWishAt('later', now), /minutes, HH:MM or an ISO 8601 time/);
});

test('a wake wish is kept in the home until it is cleared, and waits until its time, cut to six hours', (t) => {
  const env = sandbox(t);
  assert.equal(readWakeWish(env), undefined);
  const now = new Date(2026, 9, 20, 12, 0).getTime();
  setWakeWish({ target: '600', reason: '  저녁에\t다시 ' }, { now, env });
  const wish = readWakeWish(env);
  assert.deepEqual(wish, { wishAt: now + 600 * 60_000, setAt: now, reason: '저녁에 다시' });
  assert.equal(path.basename(segnoPaths(env).wake), 'wake-wish.json');
  assert.deepEqual(wakeWishState(wish, now + WAKE_WISH_CAP_MS - 1), { mode: 'wait' });
  assert.deepEqual(wakeWishState(wish, now + WAKE_WISH_CAP_MS), { mode: 'due', effectiveAt: now + WAKE_WISH_CAP_MS, clamped: true });
  clearWakeWish(env);
  assert.equal(readWakeWish(env), undefined);
});

test('searchSegnoMemoryAsync runs without blocking and handles empty query, results, and missing binary', async (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env);
  assert.match(await searchSegnoMemoryAsync('   ', { env }), /무엇을 찾을지/);
  const found = await searchSegnoMemoryAsync('coffee', {
    env,
    run: async (bin, args) => ({ stdout: `hit:${bin === process.execPath ? args.slice(1).join(' ') : args.join(' ')}\n` }),
  });
  assert.equal(found, 'hit:-a coffee');
  const missing = await searchSegnoMemoryAsync('coffee', {
    env,
    run: async () => { throw Object.assign(new Error('not found'), { code: 'ENOENT' }); },
  });
  assert.match(missing, /msearch/);
});

test('canon.jsonc indexes external and local reference docs read-only without symlinks and returns path:line', async (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env);
  const externalDir = path.join(env.HOME, 'shared-canon');
  mkdirSync(externalDir, { recursive: true });
  const guidePath = path.join(externalDir, 'webhook-guide.md');
  writeFileSync(guidePath, '# Webhook Guide\n\nAllowed callback IPv4 address: 203.0.113.42\nContact ops for rotation.\n');

  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'canon.jsonc'), `
    // Canonical reference manifest
    [
      {
        "id": "webhook-guide",
        "path": ${JSON.stringify(guidePath)},
        "title": "Webhook Allowlist Guide",
        "purpose": "Reference for callback IPv4 and rotation (https://example.invalid/docs)",
        "readOnly": true,
      },
    ]
  `);

  assert.equal(canonManifestPath(env), path.join(env.RUBATO_COMPANION_HOME, 'canon.jsonc'));
  const manifest = readCanonManifest(env);
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].id, 'webhook-guide');
  assert.equal(manifest[0].readOnly, true);
  assert.equal(isReadOnlyCanonPath(guidePath, env), true);

  const hits = searchCanonManifest('203.0.113.42', { env });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, guidePath);
  assert.equal(hits[0].line, 3);

  const syncRes = searchSegnoMemory('203.0.113.42', {
    env,
    run: () => 'NO RELEVANT MEMORY\n',
  });
  assert.match(syncRes, /\[canon:webhook-guide\]/);
  assert.ok(syncRes.includes(`${guidePath}:3`), `expected path:line in output: ${syncRes}`);

  const asyncRes = await searchSegnoMemoryAsync('203.0.113.42', {
    env,
    run: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
  });
  assert.ok(asyncRes.includes(`${guidePath}:3`), 'canon search still works even when msearch binary is absent');
  assert.match(asyncRes, /\[주의\].*msearch/, 'missing msearch warning is preserved alongside canon hits (L3)');
});

test('canon.jsonc string-aware JSONC parsing preserves ,} and ,] and escaped backslashes inside strings (L4) and enforces async search budget (M4)', async (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env);
  const docsDir = path.join(env.HOME, 'canon-budget');
  mkdirSync(docsDir, { recursive: true });
  for (let i = 0; i < 10; i += 1) {
    writeFileSync(path.join(docsDir, `doc-${String(i).padStart(2, '0')}.md`), `budget-token file ${i}\n${'a'.repeat(400)}\n`);
  }

  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'canon.jsonc'), `
    // Leading comment
    {
      "entries": [
        {
          "id": "budget-dir",
          "path": ${JSON.stringify(docsDir)},
          "title": "Comma brace ,} and bracket ,] plus path C:\\\\docs\\\\guide.md",
          "purpose": "Literal ,} and ,] inside string must survive trailing-comma stripping",
          "readOnly": true, // trailing comma with inline comment
        },
      ],
    }
  `);

  const manifest = readCanonManifest(env);
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0].title, 'Comma brace ,} and bracket ,] plus path C:\\docs\\guide.md');
  assert.match(manifest[0].purpose, /,}.*,\]/);

  // Async search respects maxFiles and maxBytes budgets cleanly.
  const cappedByFiles = await searchCanonManifestAsync('budget-token', { env, limit: 20, maxFiles: 2 });
  assert.equal(cappedByFiles.length, 2, 'maxFiles caps the number of files scanned');
  const cappedByBytes = await searchCanonManifestAsync('budget-token', { env, limit: 20, maxFiles: 10, maxBytes: 500 });
  assert.equal(cappedByBytes.length, 1, 'maxBytes caps total bytes read across canon files');
});
