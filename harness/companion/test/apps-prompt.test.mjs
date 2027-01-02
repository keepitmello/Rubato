import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('companion app manifest validates and resolves iconUrl when icon asset exists', async t => {
  const { env } = isolatedHome(t);
  const { runtimeFor } = await import('../apps/runtime.mjs');
  const manifest = {
    id: 'places',
    name: 'Places',
    version: '1.0.0',
    description: 'Save and filter places on a map.',
    icon: 'icon.png',
    mode: 'static',
    permissions: [],
    source: 'local',
  };
  const root = path.join(env.RUBATO_COMPANION_HOME, 'apps', manifest.id);
  mkdirSync(path.join(root, 'app'), { recursive: true });
  writeFileSync(path.join(root, 'rubato-app.json'), JSON.stringify(manifest));
  writeFileSync(path.join(root, 'app', 'index.html'), 'Places');
  const runtime = runtimeFor(env.RUBATO_COMPANION_HOME);
  t.after(() => runtime.dispose());
  const { app } = await runtime.run({ action: 'validate', appId: manifest.id });
  assert.equal(app.status, 'ready');
  writeFileSync(path.join(root, manifest.icon), 'png');
  const withIcon = await runtime.run({ action: 'validate', appId: manifest.id });
  assert.match(withIcon.app.iconUrl, new RegExp(`/_icon/${manifest.id}\\?v=\\d+`));
});

test('companion-apps inheritance holds for all companions (Segno, app-made, and hand-registered homes) while isolated from leads', (t) => {
  const { dir, env: segnoEnv } = isolatedHome(t, { RUBATO_COMPANION_ID: 'segno' });
  const promptsCopy = path.join(dir, 'prompts');
  cpSync(path.join(harnessDir, 'prompts'), promptsCopy, { recursive: true });
  execFileSync('bash', [path.join(promptsCopy, 'build.sh')], { stdio: 'ignore' });

  const hooks = (env) => ({ env: { ...env, RUBATO_PROMPTS_DIR: promptsCopy }, skillDirs: [], loadRolePrompt: () => 'ROLE' });
  const deliveryPiece = read(path.join(defaultsDir, 'delivery.pi.md')).trim();
  const companionPiece = read(path.join(defaultsDir, 'companion.pi.md')).trim();
  const toolsPiece = read(path.join(defaultsDir, 'tools.pi.md')).trim();

  // Pristine Segno (Day 0): gets both companion-first-week and companion-apps
  activateSettlement(segnoEnv, []);
  const day0Prompt = replaceSystemPrompt('', 'companion', hooks(segnoEnv));
  assert.match(day0Prompt, /"companion-first-week"/);
  assert.match(day0Prompt, /"companion-apps"/);
  const segnoComposed = composeCompanionPrompt({ defaultsDir, env: segnoEnv });
  assert.ok(segnoComposed.includes(deliveryPiece));
  assert.ok(segnoComposed.includes(companionPiece));
  assert.ok(segnoComposed.includes(toolsPiece));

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
  assert.ok(appMadeComposed.includes(deliveryPiece));
  assert.ok(appMadeComposed.includes(companionPiece));
  assert.ok(appMadeComposed.includes(toolsPiece));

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
  assert.ok(composeCompanionPrompt({ defaultsDir, env: roo.env }).includes(deliveryPiece));

  // Non-companion roles never receive companion-apps or companion prompt pieces
  for (const role of ['lead', 'owner', 'verifier', 'agent']) {
    assert.doesNotMatch(replaceSystemPrompt('', role, hooks(segnoEnv)), /"companion-apps"/, `${role} excludes companion-apps`);
    const rolePrompt = loadRolePrompt(role, { env: { ...segnoEnv, RUBATO_PROMPTS_DIR: promptsCopy } });
    assert.equal(rolePrompt.includes(deliveryPiece), false, `${role} excludes companion delivery`);
    assert.equal(rolePrompt.includes(companionPiece), false, `${role} excludes companion prompt`);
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
  assert.match(OUTSIDE_WRITE_REFUSAL, /Room apps.*apps\/<slug>\//);
});

test('companion prompts and companion-apps skill stay free of em-dashes and raw emojis', () => {
  const delivery = read(path.join(defaultsDir, 'delivery.pi.md'));
  const tools = read(path.join(defaultsDir, 'tools.pi.md'));
  const companion = read(path.join(defaultsDir, 'companion.pi.md'));
  const newSoul = read(path.join(defaultsDir, 'new', 'soul.pi.md'));
  const skill = read(path.join(harnessDir, 'companion', 'skills', 'companion-apps', 'SKILL.md'));

  // Zero em-dashes and zero raw emoji icons across companion prompts and skill.
  const emojiRe = /\p{Extended_Pictographic}/u;
  for (const [label, text] of [
    ['delivery.pi.md', delivery],
    ['tools.pi.md', tools],
    ['companion.pi.md', companion],
    ['new/soul.pi.md', newSoul],
    ['companion-apps/SKILL.md', skill],
  ]) {
    assert.equal(text.includes('\u2014'), false, `${label} must not contain em-dashes`);
    assert.equal(emojiRe.test(text), false, `${label} must not contain emojis`);
  }
});
