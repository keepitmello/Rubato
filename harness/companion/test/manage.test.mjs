// Adding, shaping and picturing a companion from the app (intent companion-manage rev 1).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { avatarFile, basePiecePath, composeCompanionPrompt, companionPaths, personalPiecePath, PIECES, readProfile, readSettings, readUpdatesState, writeSettings, writeState } from '../companion.mjs';
import { applyProposal, changeOnboarding, createCompanion, decideProposal, declineProposal, deleteCompanion, listProposals, onboardingView, propose, setPicture, writeCards, cardsView, UNNAMED_TITLE } from '../manage.mjs';
import { companionEnv, listCompanions } from '../registry.mjs';
import { companionSettings } from '../settings.mjs';
import { firstMeetingSeed, wakeSeedText } from '../control-tower.mjs';
import { newCompanionServices } from '../../pi-server/src/resident-services.mjs';
import { createCompanionService } from '../../t3-integration/src/companion/service.mjs';
import { appEntry, wakeEntry } from '../messenger/test/helpers.mjs';

const defaultsDir = path.resolve(import.meta.dirname, '../../prompts/companion');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');

/** An isolated machine: Segno's home, one hand-registered companion (like Roo), and an empty app area. */
function machine(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-manage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, PATH: process.env.PATH, RUBATO_COMPANIONS_FILE: path.join(root, '.rubato', 'companions.json') };
  const roo = { id: 'roo', title: 'Roo', home: path.join(root, 'roo-home'), memoryAgent: 'roo', telegram: true, promptFiles: {} };
  mkdirSync(roo.home, { recursive: true });
  for (const { id } of PIECES) { roo.promptFiles[id] = path.join(roo.home, `${id}.md`); writeFileSync(roo.promptFiles[id], `roo-${id}`); }
  mkdirSync(path.dirname(env.RUBATO_COMPANIONS_FILE), { recursive: true });
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [roo] }, null, 2));
  const snapshot = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true }).sort()
    .filter((name) => statSync(path.join(dir, name)).isFile()).map((name) => [name, readFileSync(path.join(dir, name), 'utf8')]));
  return { root, env, roo, snapshot };
}

test('create: the app makes and registers a nameless baby-wolf home; Segno and Roo stay exactly as they were', (t) => {
  const { env, roo, snapshot } = machine(t);
  const rooBefore = snapshot(roo.home);
  const entryBefore = listCompanions(env).find((item) => item.id === 'roo');
  const created = createCompanion({ env, defaultsDir, id: 'companion-abc12345' });
  const profiles = listCompanions(env);
  assert.deepEqual(profiles.map((item) => item.id), ['segno', 'roo', 'companion-abc12345']);
  const made = profiles.at(-1);
  assert.equal(made.madeInApp, true);
  assert.equal(made.title, UNNAMED_TITLE);
  assert.equal(made.home, path.join(path.dirname(env.RUBATO_COMPANIONS_FILE), 'companions', 'companion-abc12345'));
  assert.equal(made.memoryAgent, 'companion-abc12345');
  assert.deepEqual(profiles.find((item) => item.id === 'roo'), entryBefore);
  assert.deepEqual(snapshot(roo.home), rooBefore, "Roo's home is untouched");
  assert.equal(existsSync(path.join(env.HOME, '.rubato', 'companion')), false, "Segno's home is not created or touched");
  const own = created.env;
  assert.equal(own.RUBATO_COMPANION_MADE_IN_APP, '1');
  assert.equal(readSettings(own).enabled, true, 'it starts on, so the engine opens its conversation');
  assert.deepEqual(onboardingView(readProfile(own)).items.map((item) => item.state), Array(7).fill('open'));
  const prompt = composeCompanionPrompt({ defaultsDir, env: own });
  assert.doesNotMatch(prompt, /Segno|세뇨|segno sign/, "never Segno's name");
  const onboarding = readFileSync(path.join(defaultsDir, 'new', 'onboarding.pi.md'), 'utf8').trim();
  assert.ok(prompt.includes(onboarding), 'the first meeting rides in its prompt');
  assert.equal(avatarFile(own), null, "no art borrowed from Segno");
  const now = Date.now();
  assert.equal(wakeSeedText({ mode: 'fresh', now, model: 'm', defaultsDir, env: own }), firstMeetingSeed({ now, profile: readProfile(own) }));
});

test('create: a registry that would not load is never written, and its half-made home is gone', (t) => {
  const { env } = machine(t);
  const before = readFileSync(env.RUBATO_COMPANIONS_FILE, 'utf8');
  assert.throws(() => createCompanion({ env, defaultsDir, id: 'roo' }), /unique id/);
  assert.equal(readFileSync(env.RUBATO_COMPANIONS_FILE, 'utf8'), before);
  assert.equal(existsSync(path.join(path.dirname(env.RUBATO_COMPANIONS_FILE), 'companions', 'roo')), false);
});

test('onboarding: one item at a time; finishing needs the four core items, names it everywhere and leaves what waits in memory', (t) => {
  const { env } = machine(t);
  const { id } = createCompanion({ env, defaultsDir, id: 'companion-0000aaaa' });
  const own = companionEnv(id, env);
  changeOnboarding({ set: { name: '미루' } }, { env: own, defaultsDir });
  assert.deepEqual(onboardingView(readProfile(own)).items[0], { key: 'name', state: 'set', value: '미루' });
  assert.throws(() => changeOnboarding({ finish: true }, { env: own, defaultsDir }), /callsUser, work, relationship/);
  assert.throws(() => changeOnboarding({ defer: ['work'] }, { env: own, defaultsDir }), /cannot wait/);
  changeOnboarding({ set: { callsUser: '형', work: '게임 서버 개발', relationship: '곁에 붙어 있는 동반자' }, defer: ['look'] }, { env: own, defaultsDir });
  assert.equal(onboardingView(readProfile(own)).items.find((item) => item.key === 'look').state, 'deferred');
  const titles = [];
  const done = changeOnboarding({ finish: true }, { env: own, defaultsDir });
  titles.push(done.title);
  assert.equal(done.finished, true);
  assert.equal(done.onboarding, null, 'chips go away once settled');
  assert.equal(listCompanions(env).find((item) => item.id === id).title, '미루');
  const prompt = composeCompanionPrompt({ defaultsDir, env: companionEnv(id, env) });
  assert.match(prompt, /미루/);
  assert.match(prompt, /형/);
  const onboarding = readFileSync(path.join(defaultsDir, 'new', 'onboarding.pi.md'), 'utf8').trim();
  assert.ok(!prompt.includes(onboarding), 'the first-meeting text leaves the prompt');
  const memory = readFileSync(path.join(companionPaths(own).home, 'memory', 'MEMORY.md'), 'utf8');
  assert.match(memory, /Things to decide together later/);
  assert.match(memory, /My appearance: We left this open/);
  assert.match(memory, /My voice/, 'items never brought up wait in memory too');
  assert.match(memory, /## Our beginning/, 'the resident memory keeps its frame');
  // The persona files hold no filled-in name: the profile is the one place for it.
  assert.doesNotMatch(readFileSync(personalPiecePath(own, 'identity'), 'utf8'), /미루/);
});

test('proposals: nothing is written until apply; decline leaves the piece byte-identical; a moved excerpt goes stale', (t) => {
  const { env } = machine(t);
  const { id } = createCompanion({ env, defaultsDir, id: 'companion-0000bbbb' });
  const own = companionEnv(id, env);
  const file = personalPiecePath(own, 'soul');
  const before = readFileSync(file);
  const beforeText = before.toString('utf8');
  const excerpt = beforeText.split('\n').find((line) => line.trim() && !line.startsWith('#') && !line.includes('{{') && beforeText.indexOf(line) === beforeText.lastIndexOf(line));
  assert.ok(excerpt, 'expected a unique line in soul piece');
  const replacement = 'When I work I say half a line;';
  assert.throws(() => propose({ piece: 'soul', label: '말투', before: 'not in there', after: 'x' }, { env: own, defaultsDir }), /not in the piece/);
  assert.throws(() => propose({ piece: 'soul', label: '말투', before: 'I', after: 'x' }, { env: own, defaultsDir }), /more than once/);
  assert.throws(() => propose({ piece: 'tools', label: '도구', before: 'a', after: 'b' }, { env: own, defaultsDir }), /follows Rubato/);
  const first = propose({ piece: 'soul', label: '말투', before: excerpt, after: 'When I work I say one line;' }, { env: own, defaultsDir });
  assert.deepEqual(readFileSync(file), before, 'a proposal writes nothing to the piece');
  declineProposal(first.id, { env: own });
  assert.deepEqual(readFileSync(file), before, 'declining leaves it byte-identical');
  assert.throws(() => applyProposal(first.id, { env: own, defaultsDir }), (error) => error.code === 'closed' && error.status === 409);
  const second = propose({ piece: 'soul', label: '말투', before: excerpt, after: 'When I work I say one line;' }, { env: own, defaultsDir });
  const third = propose({ piece: 'soul', label: '말투', before: excerpt, after: replacement }, { env: own, defaultsDir });
  assert.equal(listProposals({ env: own }).find((item) => item.id === second.id).status, 'superseded', '"more" replaces the open card');
  applyProposal(third.id, { env: own, defaultsDir });
  const after = readFileSync(file, 'utf8');
  assert.ok(after.includes(replacement));
  assert.ok(!after.includes(excerpt));
  const stale = propose({ piece: 'soul', label: '말투', before: replacement, after: 'say a word;' }, { env: own, defaultsDir });
  writeFileSync(file, 'the user rewrote it in Advanced\n');
  assert.throws(() => applyProposal(stale.id, { env: own, defaultsDir }), (error) => error.code === 'stale' && error.status === 409);
  assert.equal(readFileSync(file, 'utf8'), 'the user rewrote it in Advanced\n');
  assert.equal(listProposals({ env: own }).find((item) => item.id === stale.id).status, 'stale');
});

test("proposals on Segno: a piece without a copy of the user's own applies as a new copy; the default is not touched", (t) => {
  const { env } = machine(t);
  const segno = companionEnv('segno', env);
  const defaultBefore = readFileSync(path.join(defaultsDir, 'coda.pi.md'));
  const defaultText = defaultBefore.toString('utf8');
  const excerpt = defaultText.split('\n').find((line) => line.trim() && !line.startsWith('#') && defaultText.indexOf(line) === defaultText.lastIndexOf(line));
  assert.ok(excerpt, 'expected a unique line in coda piece');
  const proposal = propose({ piece: 'coda', label: '끝맺음', before: excerpt, after: '나는 언제나 사용자 편이야.' }, { env: segno, defaultsDir });
  assert.equal(existsSync(personalPiecePath(segno, 'coda')), false);
  applyProposal(proposal.id, { env: segno, defaultsDir });
  assert.match(readFileSync(personalPiecePath(segno, 'coda'), 'utf8'), /나는 언제나 사용자 편이야/);
  assert.deepEqual(readFileSync(path.join(defaultsDir, 'coda.pi.md')), defaultBefore);
});

test('picture: set on either device, kept outside every home, so Roo gets a face without its records changing', (t) => {
  const { env, roo, snapshot } = machine(t);
  const own = companionEnv('roo', env);
  const before = snapshot(roo.home);
  assert.equal(avatarFile(own), null, 'Roo shows no character image until the user gives one');
  const file = setPicture(`data:image/png;base64,${PNG.toString('base64')}`, { env: own });
  assert.equal(avatarFile(own), file);
  assert.ok(!file.startsWith(roo.home));
  assert.deepEqual(snapshot(roo.home), before);
  assert.throws(() => setPicture(`data:image/png;base64,${Buffer.from('not a picture').toString('base64')}`, { env: own }), /JPEG, PNG or WebP/);
  assert.throws(() => setPicture('https://example.com/x.png', { env: own }), /data URL/);
  assert.throws(() => setPicture(`data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]).toString('base64')}`, { env: own }),
    (error) => error.status === 413);
  setPicture(null, { env: own });
  assert.equal(avatarFile(own), null);
  // A drawn picture arrives as a proposal; apply makes it the face.
  const drawn = path.join(env.HOME, 'drawn.png');
  writeFileSync(drawn, PNG);
  const proposal = propose({ image: drawn, label: '새 프사' }, { env: own, defaultsDir });
  assert.equal(avatarFile(own), null);
  applyProposal(proposal.id, { env: own, defaultsDir });
  assert.deepEqual(readFileSync(avatarFile(own)), PNG);
  assert.deepEqual(snapshot(roo.home), before);
});

test('cards: the companion writes its two readable summaries; unknown rows are refused', (t) => {
  const { env } = machine(t);
  const segno = companionEnv('segno', env);
  assert.deepEqual(cardsView(readProfile(segno)), { who: null, me: null, updatedAt: null });
  writeCards({ who: { line: '겉은 늑대, 속은 강아지', speech: '짧은 반말' }, me: { work: '게임 서버' } }, { env: segno, now: () => 0 });
  const view = cardsView(readProfile(segno));
  assert.deepEqual(view.who.rows, [{ key: 'line', text: '겉은 늑대, 속은 강아지' }, { key: 'speech', text: '짧은 반말' }]);
  assert.equal(view.updatedAt, new Date(0).toISOString());
  assert.throws(() => writeCards({ who: { mood: 'x' } }, { env: segno }), /who takes/);
});

test('the tool: pieces change only through a proposal; the first meeting is settled only in a turn the user opened', async (t) => {
  const { env } = machine(t);
  const { id } = createCompanion({ env, defaultsDir, id: 'companion-0000cccc' });
  const own = companionEnv(id, env);
  writeState({ sessionId: 'S1' }, own);
  const sessionsDir = path.join(env.HOME, 'sessions');
  mkdirSync(sessionsDir, { recursive: true });
  const transcript = (entries) => writeFileSync(path.join(sessionsDir, '2026-11-21T00-00-00-000Z_S1.jsonl'), entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  const service = createCompanionService({ env: own, defaultsDir, telegram: false });
  const retitled = [];
  const call = (request) => companionSettings({ sessionId: 'S1', sessionsDir, env: own, service, request, telegram: false, defaultsDir,
    retitle: async (title) => { retitled.push(title); } });
  transcript([wakeEntry('w1', 'heartbeat', 'tick')]);
  await assert.rejects(call({ action: 'onboarding', onboarding: { set: { name: '미루' } } }), (error) => error.code === 'not-the-user');
  transcript([appEntry('u1', '미루 어때')]);
  const answer = await call({ action: 'onboarding', onboarding: { set: { name: '미루', callsUser: '형', work: '개발', relationship: '친구' } } });
  assert.equal(answer.onboarding.items.filter((item) => item.state === 'set').length, 4);
  const finished = await call({ action: 'onboarding', onboarding: { finish: true } });
  assert.equal(finished.finished, true);
  assert.match(finished.next, /new_context/);
  assert.deepEqual(retitled, ['미루'], 'the conversation takes the name');
  await assert.rejects(call({ action: 'change', change: { piece: { id: 'soul', text: 'x' } } }), (error) => error.code === 'invalid' && /propose/.test(error.message));
  transcript([wakeEntry('w2', 'heartbeat', 'tick')]);
  const identityText = readFileSync(personalPiecePath(own, 'identity'), 'utf8');
  const lookLine = identityText.split('\n').find((line) => line.includes('{{look}}'));
  assert.ok(lookLine, 'expected a {{look}} line in identity piece');
  const proposed = await call({ action: 'propose', proposal: { piece: 'identity', label: '모습', before: lookLine, after: lookLine.replace('{{look}}', '검은 늑대 귀') } });
  assert.equal(proposed.proposal.status, 'open', 'any turn may propose: the apply is the authority');
  assert.match(readFileSync(personalPiecePath(own, 'identity'), 'utf8'), /\{\{look\}\}/);
  const cards = await call({ action: 'summary', summary: { who: { line: '새로 태어난 늑대' } } });
  assert.equal(cards.cards.who.rows[0].text, '새로 태어난 늑대');
  const shown = await call({ action: 'show' });
  assert.equal(shown.cards.who.rows.length, 1);
  assert.equal(shown.onboarding, undefined);
});

test('the engine starts a new companion without a restart: its control tower and dream join the running services', (t) => {
  const { env } = machine(t);
  writeSettings({ enabled: true }, companionEnv('roo', env));
  const running = new Set(newCompanionServices(() => false, env).map((spec) => spec.name));
  assert.ok(running.has('companion:roo'));
  assert.deepEqual(newCompanionServices((name) => running.has(name), env), []);
  createCompanion({ env, defaultsDir, id: 'companion-0000dddd' });
  const added = newCompanionServices((name) => running.has(name), env);
  assert.deepEqual(added.map((spec) => spec.name).sort(), ['companion-dream:companion-0000dddd', 'companion:companion-0000dddd']);
  assert.equal(added[0].options.env.RUBATO_COMPANION_MADE_IN_APP, '1');
  assert.ok(!added.some((spec) => spec.name.startsWith('messenger')), 'no Telegram for a new companion');
});

test('rewriting itself: a new companion gets the product prompting-principles; a companion with its own keeps its own', async (t) => {
  const { COMPANION_SKILL_DIRS } = await import('../../rubato-pi/src/system-prompt.mjs');
  const { loadSkillEntries } = await import('../../rubato-pi/src/skills-section.mjs');
  // A developer may already have a personal override beside the settings skill. Model a clean install.
  const defaults = COMPANION_SKILL_DIRS.filter(entry => entry.source === 'companion-default');
  const product = loadSkillEntries(defaults).find((skill) => skill.name === 'prompting-principles');
  assert.match(product.filePath, /companion\/skill-defaults\/prompting-principles\/SKILL\.md$/);
  assert.doesNotMatch(readFileSync(product.filePath, 'utf8'), /Segno|세뇨|루\b/);
  const own = mkdtempSync(path.join(tmpdir(), 'rb-own-skill-'));
  t.after(() => rmSync(own, { recursive: true, force: true }));
  mkdirSync(path.join(own, 'prompting-principles'));
  writeFileSync(path.join(own, 'prompting-principles', 'SKILL.md'), '---\nname: prompting-principles\ndescription: mine\n---\nmine\n');
  const mine = loadSkillEntries([{ dir: own, source: 'personal-companion' }, ...defaults]).find((skill) => skill.name === 'prompting-principles');
  assert.equal(mine.description, 'mine');
});

test('deleteCompanion removes app-made home, preserves hand-registered external home, and refuses default', (t) => {
  const { env } = machine(t);
  const created = createCompanion({ env, defaultsDir, id: 'companion-deadbeef' });
  assert.ok(existsSync(created.home));
  const res = deleteCompanion({ id: 'companion-deadbeef', env });
  assert.deepEqual(res, { id: 'companion-deadbeef', removedHome: true });
  assert.equal(existsSync(created.home), false, 'app-made home is deleted');
  assert.equal(listCompanions(env).some((p) => p.id === 'companion-deadbeef'), false);

  const rooBefore = listCompanions(env).find((p) => p.id === 'roo');
  assert.ok(rooBefore && existsSync(rooBefore.home));
  const rooRes = deleteCompanion({ id: 'roo', env });
  assert.deepEqual(rooRes, { id: 'roo', removedHome: false });
  assert.equal(existsSync(rooBefore.home), true, 'external hand-registered home stays untouched');
  assert.equal(listCompanions(env).some((p) => p.id === 'roo'), false);

  assert.throws(() => deleteCompanion({ id: 'segno', env }), (err) => err.code === 'forbidden');
});

test('a built-in rename follows the user-opened turn into live title, registry, wake and rendered identity', async t => {
  const { env } = machine(t);
  const own = companionEnv('segno', env);
  const service = createCompanionService({ env: own, defaultsDir, telegram: false });
  writeState({ sessionId: 'segno-room' }, own);
  const titles = [];
  const rename = kind => companionSettings({ sessionId: 'segno-room', env: own, service, defaultsDir, origin: { kind },
    request: { action: 'onboarding', onboarding: { set: { name: '소리' } } }, retitle: async title => titles.push(title) });
  await assert.rejects(rename('wake'), { code: 'not-the-user' });
  assert.equal(listCompanions(env)[0].title, 'Segno');
  await rename('app');
  assert.deepEqual(titles, ['소리']);
  assert.equal(listCompanions(env)[0].title, '소리');
  assert.equal((await service.handle('status')).title, '소리');
  assert.equal(companionEnv('segno', env).RUBATO_COMPANION_TITLE, '소리');
  assert.match(wakeSeedText({ mode: 'wake', now: Date.now(), env: own, defaultsDir }), /It’s me, 소리/);
  const prompt = composeCompanionPrompt({ env: own, defaultsDir });
  assert.match(prompt, /소리/);
  assert.doesNotMatch(prompt, /\bSegno\b/);
  assert.equal(existsSync(personalPiecePath(own, 'identity')), false);
  assert.equal(listCompanions(env)[1].title, 'Roo');
});

test('proposals: initialize empty work.md, migrate companion.md atomically, and resolve updates on decide', (t) => {
  const { env } = machine(t);
  const own = companionEnv('segno', env);
  mkdirSync(companionPaths(own).prompt, { recursive: true });
  const compFile = personalPiecePath(own, 'companion');
  const workFile = personalPiecePath(own, 'work');
  writeFileSync(compFile, '# Old Segno companion\n\n- Personal rule: always use tabs.\n');

  // Non-empty piece still refuses empty before.
  assert.throws(() => propose({ piece: 'companion', label: 'bad', before: '', after: 'x' }, { env: own, defaultsDir }), /not empty/);
  // resetCompanion is rejected outside work.
  assert.throws(() => propose({ piece: 'soul', label: 'bad', before: 'a', after: 'b', resetCompanion: true }, { env: own, defaultsDir }), /only supported on the work piece/);

  // Empty work.md allows before: "" with mode: 'rewrite', summary, updateIds, and resetCompanion.
  const staleCard = propose({
    items: [{
      piece: 'work',
      label: '작업 규칙 분리',
      before: '',
      after: '## Personal rules\n- Always use tabs.\n',
      mode: 'rewrite',
      summary: 'Moved personal tab rule out of companion.md',
      updateIds: ['companion-2026-12-24-gardener-v2'],
      resetCompanion: true,
    }],
  }, { env: own, defaultsDir });

  // If companion.md drifts before apply, neither work.md nor companion.md is modified.
  writeFileSync(compFile, '# Old Segno companion\n\n- Personal rule: always use spaces.\n');
  const staleItemId = staleCard.items[0].id;
  // Legacy clients omitting confirmResetCompanionIds are rejected with 409 without mutating files.
  assert.throws(
    () => decideProposal(staleCard.id, { applyIds: [staleItemId], declineIds: [] }, { env: own, defaultsDir }),
    (error) => error.code === 'confirm-reset-required' && error.status === 409,
  );
  assert.equal(existsSync(workFile), false);
  assert.equal(existsSync(compFile), true);

  const staleResult = decideProposal(staleCard.id, {
    applyIds: [staleItemId],
    declineIds: [],
    confirmResetCompanionIds: [staleItemId],
  }, { env: own, defaultsDir });
  assert.equal(staleResult.status, 'stale');
  assert.equal(existsSync(workFile), false, 'stale migration must not create work.md');
  assert.match(readFileSync(compFile, 'utf8'), /spaces/);

  // Propose fresh and decline: both files untouched, companion update recorded declined.
  const declinedCard = propose({
    items: [{
      piece: 'work',
      label: '작업 규칙 분리',
      before: '',
      after: '## Personal rules\n- Always use spaces.\n',
      mode: 'rewrite',
      summary: 'Moved personal spaces rule',
      updateIds: ['companion-2026-12-24-gardener-v2'],
      resetCompanion: true,
    }],
  }, { env: own, defaultsDir });
  const declinedResult = decideProposal(declinedCard.id, { applyIds: [], declineIds: [declinedCard.items[0].id] }, { env: own, defaultsDir });
  assert.equal(declinedResult.status, 'declined');
  assert.equal(existsSync(workFile), false);
  assert.equal(existsSync(compFile), true);
  assert.equal(readUpdatesState(own).companion.resolved['companion-2026-12-24-gardener-v2'], 'declined');

  // Propose again and apply: work.md is written and companion.md is reset atomically.
  const applyCard = propose({
    items: [{
      piece: 'work',
      label: '작업 규칙 분리',
      before: '',
      after: '## Personal rules\n- Always use spaces.\n',
      mode: 'rewrite',
      summary: 'Moved personal spaces rule',
      updateIds: ['companion-2026-12-24-gardener-v2'],
      resetCompanion: true,
    }],
  }, { env: own, defaultsDir });
  const applyItemId = applyCard.items[0].id;
  const appliedResult = decideProposal(applyCard.id, {
    applyIds: [applyItemId],
    declineIds: [],
    confirmResetCompanionIds: [applyItemId],
  }, { env: own, defaultsDir });
  assert.equal(appliedResult.status, 'applied');
  assert.equal(readFileSync(workFile, 'utf8'), '## Personal rules\n- Always use spaces.\n');
  assert.equal(existsSync(compFile), false, 'companion.md removed so bundled updates resume');
  assert.equal(existsSync(basePiecePath(own, 'companion')), false);
  assert.equal(readUpdatesState(own).companion.resolved['companion-2026-12-24-gardener-v2'], 'applied');
});

test('review regressions: private migration block, empty/mixed migration reject, rewrite exactness, pinned scope, mixed outcomes, and rollback', (t) => {
  const { env, roo } = machine(t);
  const rooEnv = companionEnv('roo', env);
  // #2: Private companion cannot propose or apply resetCompanion migration.
  assert.throws(
    () => propose({ items: [{ piece: 'work', label: 'bad', before: '', after: 'x', resetCompanion: true }] }, { env: rooEnv, defaultsDir }),
    /only available for product companions/,
  );
  // #2: Even a pre-existing migration proposal file cannot execute on a private companion.
  const fakeId = '11111111-1111-1111-1111-111111111111';
  mkdirSync(companionPaths(rooEnv).proposals, { recursive: true });
  writeFileSync(path.join(companionPaths(rooEnv).proposals, `${fakeId}.json`), JSON.stringify({
    id: fakeId, kind: 'piece', createdAt: 1, status: 'open', label: 'old',
    items: [{ id: 'm1', piece: 'work', status: 'open', label: 'm', before: '', after: 'x', resetCompanion: true }],
  }));
  assert.throws(
    () => decideProposal(fakeId, { applyIds: ['m1'], declineIds: [], confirmResetCompanionIds: ['m1'] }, { env: rooEnv, defaultsDir }),
    /only available for product companions/,
  );
  assert.equal(existsSync(roo.promptFiles.companion), true);

  // #3: Empty resulting work.md and combining migration with companion/work edits are rejected.
  const own = companionEnv('segno', env);
  mkdirSync(companionPaths(own).prompt, { recursive: true });
  writeFileSync(personalPiecePath(own, 'companion'), '# Legacy companion\n');
  writeFileSync(personalPiecePath(own, 'work'), 'Old rule\n');
  assert.throws(
    () => propose({ items: [{ piece: 'work', label: 'empty', before: 'Old rule', after: '', resetCompanion: true }] }, { env: own, defaultsDir }),
    /non-empty working rules/,
  );
  assert.throws(
    () => propose({
      items: [
        { piece: 'work', label: 'mig', before: 'Old rule', after: 'New rule', resetCompanion: true },
        { piece: 'companion', label: 'edit', before: '# Legacy companion', after: '# Edited companion' },
      ],
    }, { env: own, defaultsDir }),
    /cannot be combined/,
  );

  // #4 & #5: Pinned updateIds, unseen newer update stays pending, mixed apply/decline records accurately.
  const vA = mkdtempSync(path.join(tmpdir(), 'rb-va-'));
  const vB = mkdtempSync(path.join(tmpdir(), 'rb-vb-'));
  t.after(() => { rmSync(vA, { recursive: true, force: true }); rmSync(vB, { recursive: true, force: true }); });
  for (const { id } of PIECES) {
    writeFileSync(path.join(vA, `${id}.pi.md`), readFileSync(path.join(defaultsDir, `${id}.pi.md`), 'utf8'));
    writeFileSync(path.join(vB, `${id}.pi.md`), readFileSync(path.join(defaultsDir, `${id}.pi.md`), 'utf8'));
  }
  writeFileSync(path.join(vA, 'soul.pi.md'), 'Soul A line 1\n\nSoul A line 2\n');
  writeFileSync(path.join(vA, 'default-update-notes.json'), JSON.stringify({
    pieces: {
      soul: [
        { id: 'upd-A1', kind: 'major', note: 'Update A1' },
        { id: 'upd-A2', kind: 'minor', note: 'Update A2' },
      ],
    },
  }));
  writeFileSync(personalPiecePath(own, 'soul'), 'Personal 1\n\nPersonal 2\n');
  mkdirSync(path.dirname(basePiecePath(own, 'soul')), { recursive: true });
  writeFileSync(basePiecePath(own, 'soul'), 'Soul old\n');

  // Unknown updateId rejected.
  assert.throws(
    () => propose({ items: [{ piece: 'soul', label: 'bad', before: 'Personal 1', after: 'New 1', updateIds: ['nonexistent'] }] }, { env: own, defaultsDir: vA }),
    /Unknown updateIds/,
  );
  // #8: mode: 'rewrite' rejects partial excerpt and multiple edits on same piece.
  assert.throws(
    () => propose({ items: [{ piece: 'soul', label: 'partial', before: 'Personal 1', after: 'New 1', mode: 'rewrite' }] }, { env: own, defaultsDir: vA }),
    /entire current piece/,
  );
  const card = propose({
    items: [
      { piece: 'soul', label: 'part 1', before: 'Personal 1', after: 'New 1', updateIds: ['upd-A1'] },
      { piece: 'soul', label: 'part 2', before: 'Personal 2', after: 'New 2', updateIds: ['upd-A2'] },
    ],
  }, { env: own, defaultsDir: vA });
  // Simulate upstream moving to B before user decides card from A.
  writeFileSync(path.join(vB, 'soul.pi.md'), 'Soul B\n');
  writeFileSync(path.join(vB, 'default-update-notes.json'), JSON.stringify({
    pieces: {
      soul: [
        { id: 'upd-A1', kind: 'major', note: 'Update A1' },
        { id: 'upd-A2', kind: 'minor', note: 'Update A2' },
        { id: 'upd-B', kind: 'minor', note: 'Unseen update B' },
      ],
    },
  }));
  decideProposal(card.id, { applyIds: [card.items[0].id], declineIds: [card.items[1].id] }, { env: own, defaultsDir: vB });
  const soulState = readUpdatesState(own).soul;
  assert.equal(soulState.resolved['upd-A1'], 'applied');
  assert.equal(soulState.resolved['upd-A2'], 'declined');
  assert.equal(soulState.resolved['upd-B'], undefined, 'unseen B must stay unresolved');
  assert.equal(readFileSync(basePiecePath(own, 'soul'), 'utf8').trim(), 'Soul old', '.base/ must not advance to unseen B');

  // #1: ENOSPC-safe two-phase rollback (Phase 1 write failure AND Phase 3 rename failure with zero writes allowed during rollback).
  const fEnv = machine(t).env;
  const fOwn = companionEnv('segno', fEnv);
  mkdirSync(path.join(companionPaths(fOwn).prompt, '.base'), { recursive: true });
  const fComp = personalPiecePath(fOwn, 'companion');
  const fCompBase = basePiecePath(fOwn, 'companion');
  const fWork = personalPiecePath(fOwn, 'work');
  writeFileSync(fComp, '# Keep me safe\n');
  writeFileSync(fCompBase, '# Old default\n');
  const fCard = propose({
    items: [{
      piece: 'work',
      label: 'mig',
      before: '',
      after: '## Migrated\n- Keep me.\n',
      mode: 'rewrite',
      updateIds: ['companion-2026-12-24-gardener-v2'],
      resetCompanion: true,
    }],
  }, { env: fOwn, defaultsDir });
  // Phase 1 ENOSPC on updates.json.*.tmp: zero live files touched, zero .tmp left behind.
  assert.throws(() => decideProposal(fCard.id, {
    applyIds: [fCard.items[0].id],
    declineIds: [],
    confirmResetCompanionIds: [fCard.items[0].id],
  }, {
    env: fOwn,
    defaultsDir,
    io: {
      writeFileSync(file, data, opts) {
        if (String(file).includes('updates.json')) {
          const err = new Error('No space left on device');
          err.code = 'ENOSPC';
          throw err;
        }
        return writeFileSync(file, data, opts);
      },
    },
  }), { code: 'ENOSPC' });
  assert.equal(existsSync(fWork), false, 'work.md never created when Phase 1 fails');
  assert.equal(readFileSync(fComp, 'utf8'), '# Keep me safe\n');
  assert.equal(readFileSync(fCompBase, 'utf8'), '# Old default\n');
  assert.equal(listProposals({ env: fOwn }).find((p) => p.id === fCard.id).status, 'open');
  assert.deepEqual(readdirSync(companionPaths(fOwn).prompt).filter((n) => n.endsWith('.tmp')), []);

  // Phase 3 rename failure AFTER work.md was placed and companion.md was staged to .bak:
  // rollback uses ONLY renameSync (writeFileSync throws ENOSPC) and restores both files cleanly.
  let blockWrites = false;
  assert.throws(() => decideProposal(fCard.id, {
    applyIds: [fCard.items[0].id],
    declineIds: [],
    confirmResetCompanionIds: [fCard.items[0].id],
  }, {
    env: fOwn,
    defaultsDir,
    io: {
      writeFileSync(file, data, opts) {
        if (blockWrites) {
          const err = new Error('No space left on device');
          err.code = 'ENOSPC';
          throw err;
        }
        return writeFileSync(file, data, opts);
      },
      renameSync(from, to) {
        if (String(to).endsWith('updates.json')) {
          blockWrites = true;
          const err = new Error('Injected Phase 3 rename failure');
          err.code = 'EIO';
          throw err;
        }
        return renameSync(from, to);
      },
    },
  }), { code: 'EIO' });
  assert.equal(existsSync(fWork), false, 'newly created work.md removed on Phase 3 rollback');
  assert.equal(readFileSync(fComp, 'utf8'), '# Keep me safe\n', 'companion.md restored via rename-only backup');
  assert.equal(readFileSync(fCompBase, 'utf8'), '# Old default\n', '.base/companion.md restored via rename-only backup');
  assert.equal(listProposals({ env: fOwn }).find((p) => p.id === fCard.id).status, 'open', 'proposal stays open');
  assert.deepEqual(readdirSync(companionPaths(fOwn).prompt).filter((n) => n.includes('.bak') || n.includes('.tmp')), []);

  // Unrecoverable restore error surfaces AggregateError instead of silently swallowing.
  assert.throws(() => decideProposal(fCard.id, {
    applyIds: [fCard.items[0].id],
    declineIds: [],
    confirmResetCompanionIds: [fCard.items[0].id],
  }, {
    env: fOwn,
    defaultsDir,
    io: {
      renameSync(from, to) {
        if ((String(from).includes('.base/companion.md') && String(to).includes('.bak')) ||
            (String(from).includes('.bak') && String(to).endsWith('/companion.md'))) {
          throw new Error('Rename boom');
        }
        return renameSync(from, to);
      },
    },
  }), (err) => err instanceof AggregateError);
});

test('migration detects companion.pi.md drift and unannotated minor updates resolve cleanly', (t) => {
  const { env } = machine(t);
  const own = companionEnv('segno', env);
  const d1 = mkdtempSync(path.join(tmpdir(), 'rb-d1-'));
  const d2 = mkdtempSync(path.join(tmpdir(), 'rb-d2-'));
  t.after(() => { rmSync(d1, { recursive: true, force: true }); rmSync(d2, { recursive: true, force: true }); });
  for (const { id } of PIECES) {
    writeFileSync(path.join(d1, `${id}.pi.md`), readFileSync(path.join(defaultsDir, `${id}.pi.md`), 'utf8'));
    writeFileSync(path.join(d2, `${id}.pi.md`), readFileSync(path.join(defaultsDir, `${id}.pi.md`), 'utf8'));
  }
  writeFileSync(path.join(d1, 'companion.pi.md'), '# Companion v1\n');
  writeFileSync(path.join(d2, 'companion.pi.md'), '# Companion v2\n');
  mkdirSync(path.join(companionPaths(own).prompt, '.base'), { recursive: true });
  writeFileSync(personalPiecePath(own, 'companion'), '# Custom companion\n');
  writeFileSync(basePiecePath(own, 'companion'), '# Companion v0\n');

  // #2: Migration proposed against d1 goes stale if bundled companion.pi.md moves to d2 before decision.
  const mig = propose({
    items: [{
      piece: 'work',
      label: 'Migrate rules',
      before: '',
      after: '## Work\n- Keep rule.\n',
      mode: 'rewrite',
      resetCompanion: true,
    }],
  }, { env: own, defaultsDir: d1 });
  assert.ok(mig.items[0].reviewedCompanionDefaultHash);
  const staleMig = decideProposal(mig.id, {
    applyIds: [mig.items[0].id],
    declineIds: [],
    confirmResetCompanionIds: [mig.items[0].id],
  }, { env: own, defaultsDir: d2 });
  assert.equal(staleMig.status, 'stale');
  assert.equal(existsSync(personalPiecePath(own, 'work')), false);
  assert.equal(readFileSync(personalPiecePath(own, 'companion'), 'utf8'), '# Custom companion\n');

  // #3: Unannotated minor update (no default-update-notes.json, empty updateIds) resolves on BOTH apply and decline.
  writeFileSync(path.join(d2, 'soul.pi.md'), '# Soul minor tweak\n');
  writeFileSync(path.join(d2, 'identity.pi.md'), '# Identity minor tweak\n');
  writeFileSync(personalPiecePath(own, 'soul'), 'My soul text\n');
  writeFileSync(basePiecePath(own, 'soul'), '# Soul old\n');
  writeFileSync(personalPiecePath(own, 'identity'), 'My identity text\n');
  writeFileSync(basePiecePath(own, 'identity'), '# Identity old\n');

  const unannotated = propose({
    items: [
      { piece: 'soul', label: 'soul tweak', before: 'My soul text', after: 'My soul updated' },
      { piece: 'identity', label: 'identity tweak', before: 'My identity text', after: 'My identity updated' },
    ],
  }, { env: own, defaultsDir: d2 });
  decideProposal(unannotated.id, {
    applyIds: [unannotated.items[0].id],
    declineIds: [unannotated.items[1].id],
  }, { env: own, defaultsDir: d2 });
  assert.equal(readFileSync(basePiecePath(own, 'soul'), 'utf8').trim(), '# Soul minor tweak', 'applied unannotated minor advances .base/');
  assert.equal(readFileSync(basePiecePath(own, 'identity'), 'utf8').trim(), '# Identity minor tweak', 'declined unannotated minor advances .base/');

  // Legacy card lacking reviewedDefaultHash & updateIds must NOT advance .base/.
  const d3 = mkdtempSync(path.join(tmpdir(), 'rb-d3-'));
  t.after(() => rmSync(d3, { recursive: true, force: true }));
  for (const { id } of PIECES) writeFileSync(path.join(d3, `${id}.pi.md`), readFileSync(path.join(d2, `${id}.pi.md`), 'utf8'));
  writeFileSync(path.join(d3, 'identity.pi.md'), '# Identity v3 unseen\n');
  const legacyId = '22222222-2222-2222-2222-222222222222';
  mkdirSync(companionPaths(own).proposals, { recursive: true });
  writeFileSync(path.join(companionPaths(own).proposals, `${legacyId}.json`), JSON.stringify({
    id: legacyId, kind: 'piece', createdAt: 1, status: 'open', label: 'legacy',
    piece: 'identity', before: 'My identity text', after: 'My legacy identity',
  }));
  decideProposal(legacyId, { applyIds: [legacyId], declineIds: [] }, { env: own, defaultsDir: d3 });
  assert.equal(readFileSync(basePiecePath(own, 'identity'), 'utf8').trim(), '# Identity minor tweak', 'legacy card without hash must not advance .base/');
});

test('picture views reuse a cached URL only while the source stamp matches', async t => {
  const { proposalView } = await import('../manage.mjs');
  const env = companionEnv('roo', machine(t).env);
  const dir = companionPaths(env).proposals;
  mkdirSync(dir, { recursive: true });
  const card = { image: 'portrait.svg', status: 'open' };
  const file = path.join(dir, card.image);
  writeFileSync(file, '<svg/>');
  const first = proposalView(card, { env });
  const encode = t.mock.method(Buffer.prototype, 'toString');
  const second = proposalView(card, { env });
  const encoded = encode.mock.calls.some(call => call.arguments[0] === 'base64');
  encode.mock.restore();
  assert.equal(encoded, false);
  assert.deepEqual(second, first);
  writeFileSync(file, '<svg></svg>');
  assert.notEqual(proposalView(card, { env }).image.url, first.image.url);
  rmSync(file);
  assert.equal(proposalView(card, { env }).image, null);
});
