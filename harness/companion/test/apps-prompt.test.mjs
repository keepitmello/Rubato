import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PIECES, composeCompanionPrompt } from '../companion.mjs';
import { activateSettlement, settlementRow } from '../presentations.mjs';
import { COMPANION_PRODUCT_SKILL_DIRS, COMPANION_SKILL_DIRS, loadRolePrompt, replaceSystemPrompt } from '../../rubato-pi/src/system-prompt.mjs';
import { loadSkillEntries } from '../../rubato-pi/src/skills-section.mjs';
import { LINKED_WRITE_REFUSAL, OUTSIDE_WRITE_REFUSAL, writeRefusal } from '../../pi-runtime/features/companion-home/index.mjs';

const harnessDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const defaultsDir = path.join(harnessDir, 'prompts', 'companion');
const productSkillsDir = path.join(harnessDir, 'companion', 'product-skills');
const companionSkillsDir = path.join(harnessDir, 'companion', 'skills');
const appsSkillPath = path.join(companionSkillsDir, 'companion-apps', 'SKILL.md');

const read = (filePath) => readFileSync(filePath, 'utf8');

function isolatedHome(t, extraEnv = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'rubato-apps-prompt-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const companionHome = path.join(home, 'companion');
  return {
    dir: home,
    env: {
      HOME: home,
      RUBATO_COMPANION_HOME: companionHome,
      ...extraEnv,
    },
  };
}

test('the skill example is a working manifest, with management verbs from the live tool', async t => {
  const { env } = isolatedHome(t);
  const { runtimeFor } = await import('../apps/runtime.mjs');
  const { COMPANION_APP_ACTIONS } = await import('../../pi-runtime/features/companion-home/apps-tool.mjs');
  const skill = read(appsSkillPath);
  for (const action of COMPANION_APP_ACTIONS) assert.ok(skill.includes('`' + action + '`'), action);
  for (const token of [
    '`set_room`', '`undo_shell`', '`shellAppId`', '`defaultView`', '`wallpaper`', '`customCss`', '`iconUrl`',
    '/rubato/companion-apps/_kit.css', 'RubatoApp.apps.list()', 'RubatoApp.apps.open(', 'RubatoApp.apps.url(',
    'RubatoApp.room.get()', 'RubatoApp.room.set(', 'RubatoApp.room.undo(',
  ]) {
    assert.ok(skill.includes(token), token);
  }
  const manifest = JSON.parse(skill.match(/```json\n([\s\S]+?)```/)[1]);
  const root = path.join(env.RUBATO_COMPANION_HOME, 'apps', manifest.id);
  mkdirSync(path.join(root, 'app'), { recursive: true });
  writeFileSync(path.join(root, 'rubato-app.json'), JSON.stringify(manifest));
  writeFileSync(path.join(root, 'app', 'index.html'), 'Places');
  const runtime = runtimeFor(env.RUBATO_COMPANION_HOME);
  t.after(() => runtime.dispose());
  const { app } = await runtime.run({ action: 'validate', appId: manifest.id });
  assert.equal(app.status, 'ready');
  assert.match(read(path.join(productSkillsDir, 'companion-first-week/SKILL.md')), /`companion-apps`/);
});

test('companion-apps inheritance holds for all companions (Segno, app-made, and hand-registered homes) while isolated from leads', (t) => {
  const { dir, env: segnoEnv } = isolatedHome(t, { RUBATO_COMPANION_ID: 'segno' });
  const promptsCopy = path.join(dir, 'prompts');
  cpSync(path.join(harnessDir, 'prompts'), promptsCopy, { recursive: true });
  execFileSync('bash', [path.join(promptsCopy, 'build.sh')], { stdio: 'ignore' });

  const hooks = (env) => ({ env: { ...env, RUBATO_PROMPTS_DIR: promptsCopy }, skillDirs: [], loadRolePrompt: () => 'ROLE' });
  const deliveryLine = 'Three surfaces cover what I deliver:';
  const companionLine = 'static mini-apps';
  const toolsLine = 'For mini-apps, see the `companion-apps` skill.';

  // Pristine Segno (Day 0): gets both companion-first-week and companion-apps
  activateSettlement(segnoEnv, []);
  const day0Prompt = replaceSystemPrompt('', 'companion', hooks(segnoEnv));
  assert.match(day0Prompt, /"companion-first-week"/);
  assert.match(day0Prompt, /"companion-apps"/);
  const segnoComposed = composeCompanionPrompt({ defaultsDir, env: segnoEnv });
  assert.ok(segnoComposed.includes(deliveryLine));
  assert.ok(segnoComposed.includes(companionLine));
  assert.ok(segnoComposed.includes(toolsLine));

  // Graduated Segno: companion-first-week drops off, companion-apps stays
  settlementRow(segnoEnv, { event: 'patch', patch: { graduate: true } });
  const graduatedPrompt = replaceSystemPrompt('', 'companion', hooks(segnoEnv));
  assert.doesNotMatch(graduatedPrompt, /"companion-first-week"/);
  assert.match(graduatedPrompt, /"companion-apps"/);

  // App-created companion (new/ persona + shared product pieces)
  const appMade = isolatedHome(t, { RUBATO_COMPANION_ID: 'nova', RUBATO_COMPANION_MADE_IN_APP: '1' });
  mkdirSync(path.join(appMade.env.RUBATO_COMPANION_HOME, 'prompt'), { recursive: true });
  for (const piece of ['preamble', 'soul', 'identity', 'user']) {
    writeFileSync(
      path.join(appMade.env.RUBATO_COMPANION_HOME, 'prompt', `${piece}.md`),
      read(path.join(defaultsDir, 'new', `${piece}.pi.md`)).replaceAll('{{name}}', 'Nova').replaceAll('{{callsUser}}', 'friend'),
    );
  }
  const appMadePrompt = replaceSystemPrompt('', 'companion', hooks(appMade.env));
  assert.match(appMadePrompt, /"companion-apps"/);
  const appMadeComposed = composeCompanionPrompt({ defaultsDir, env: appMade.env });
  assert.ok(appMadeComposed.includes(deliveryLine));
  assert.ok(appMadeComposed.includes(companionLine));
  assert.ok(appMadeComposed.includes(toolsLine));
  assert.match(appMadeComposed, /persistent mini-apps/);

  // Private hand-registered home (roo): gets shared delivery AND universal companion-apps skill
  const rooFiles = Object.fromEntries(
    PIECES.filter((piece) => !piece.shared).map((piece) => [piece.id, path.join(dir, `roo-${piece.id}.md`)]),
  );
  for (const file of Object.values(rooFiles)) writeFileSync(file, 'custom');
  const roo = isolatedHome(t, {
    RUBATO_COMPANION_ID: 'roo',
    RUBATO_COMPANION_PROMPT_FILES: JSON.stringify(rooFiles),
  });
  assert.match(replaceSystemPrompt('', 'companion', hooks(roo.env)), /"companion-apps"/);
  assert.ok(composeCompanionPrompt({ defaultsDir, env: roo.env }).includes(deliveryLine));

  // Non-companion roles never receive companion-apps or companion prompt pieces
  for (const role of ['lead', 'owner', 'verifier', 'agent']) {
    assert.doesNotMatch(replaceSystemPrompt('', role, hooks(segnoEnv)), /"companion-apps"/, `${role} excludes companion-apps`);
    const rolePrompt = loadRolePrompt(role, { env: { ...segnoEnv, RUBATO_PROMPTS_DIR: promptsCopy } });
    assert.equal(rolePrompt.includes(deliveryLine), false, `${role} excludes companion delivery`);
    assert.equal(rolePrompt.includes(companionLine), false, `${role} excludes companion apps bullet`);
  }

  // workflow.mjs skill catalog path loads companion-apps for companion role even after graduation
  const workflowEntries = loadSkillEntries([...COMPANION_SKILL_DIRS, ...COMPANION_PRODUCT_SKILL_DIRS], {
    env: { ...segnoEnv, RUBATO_PI_ROLE: 'companion' },
    filter: (skill) => skill.name !== 'companion-first-week' || Boolean(settlementRow(segnoEnv)),
  });
  const names = workflowEntries.map((entry) => entry.name);
  assert.ok(names.includes('companion-apps'));
  assert.equal(names.includes('companion-first-week'), false);
});

test('isolated-HOME workspace allows writing apps/<slug>/ while protecting linked and outside paths', (t) => {
  const { dir, env } = isolatedHome(t, { RUBATO_COMPANION_ID: 'segno' });
  const home = env.RUBATO_COMPANION_HOME;
  const outside = path.join(dir, 'outside');
  mkdirSync(outside, { recursive: true });
  mkdirSync(path.join(home, 'memory', 'ref'), { recursive: true });
  symlinkSync(path.join(outside, 'secret.txt'), path.join(home, 'memory', 'ref', 'secret.txt'));

  const check = (target) => writeRefusal({ toolName: 'write', input: { path: target } }, { cwd: home, env });
  assert.equal(check('apps/spot-map/rubato-app.json'), undefined);
  assert.equal(check('apps/spot-map/app/index.html'), undefined);
  assert.equal(check('apps/spot-map/data/places.json'), undefined);
  assert.equal(check('memory/ref/secret.txt'), LINKED_WRITE_REFUSAL);
  assert.equal(check(path.join(outside, 'evil.html')), OUTSIDE_WRITE_REFUSAL);
});

test('bundled companion prompts and product skills are English-only, em-dash-free, and free of personal/legacy leaks', () => {
  const promptFiles = readdirSync(defaultsDir).filter((name) => name.endsWith('.pi.md')).map((name) => path.join(defaultsDir, name));
  const newPromptFiles = readdirSync(path.join(defaultsDir, 'new')).filter((name) => name.endsWith('.pi.md')).map((name) => path.join(defaultsDir, 'new', name));
  const productSkillFiles = readdirSync(productSkillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(productSkillsDir, entry.name, 'SKILL.md'))
    .filter((filePath) => existsSync(filePath));
  const companionSkillFiles = readdirSync(companionSkillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(companionSkillsDir, entry.name, 'SKILL.md'))
    .filter((filePath) => existsSync(filePath));

  const privacyPatterns = [
    /\/Users\/[A-Za-z0-9._-]+/,
    /\/home\/[A-Za-z0-9._-]+/,
    /t3code/i,
    /wy-server/i,
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  ];
  const legacyPatterns = [
    /voice_text/i,
    /\/heartbeat/i,
    /\/context/i,
    /tell_user/i,
  ];

  const allowedExistingKorean = new Map([
    ['prompts/companion/companion.pi.md', ['"컴팩션"', '"새 세션"', '"자"']],
    ['companion/product-skills/companion-records/SKILL.md', ['## 지금', '## 이야기', '[메타]']],
    ['companion/product-skills/companion-sleep/SKILL.md', ['"컴팩션"', '"새 세션"', '"다음 세션"', '"자"', '"자고 와"']],
  ]);

  for (const filePath of [...promptFiles, ...newPromptFiles, ...productSkillFiles, ...companionSkillFiles]) {
    const text = read(filePath);
    const label = path.relative(harnessDir, filePath).split(path.sep).join('/');
    let checked = text;
    for (const token of allowedExistingKorean.get(label) ?? []) checked = checked.replaceAll(token, '');
    assert.doesNotMatch(checked, /[가-힣ㄱ-ㅎㅏ-ㅣ]/, `${label} has unexpected Korean text`);
    assert.doesNotMatch(text, /—/, `${label} has em-dash`);
    for (const pattern of privacyPatterns) assert.doesNotMatch(text, pattern, `${label} matches privacy pattern ${pattern}`);
    for (const pattern of legacyPatterns) assert.doesNotMatch(text, pattern, `${label} matches legacy pattern ${pattern}`);
  }

  // Files edited in section 5 (excluding pre-existing Telegram mention in companion-first-week) exclude telegram/messenger too.
  for (const rel of [
    'prompts/companion/delivery.pi.md',
    'prompts/companion/companion.pi.md',
    'prompts/companion/tools.pi.md',
    'companion/skills/companion-apps/SKILL.md',
  ]) {
    assert.doesNotMatch(read(path.join(harnessDir, rel)), /telegram|messenger/i, `${rel} excludes telegram/messenger`);
  }
  assert.match(read(path.join(defaultsDir, 'delivery.pi.md')), /On `present` cards, choices go in native `actions`/);
});
