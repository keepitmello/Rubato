import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PIECES, composeCompanionPrompt, readState, stageArtFile, writeSettings } from '../companion.mjs';
import { clearCapability, commitOwned, ensureSegnoHome, record, renewCapability, segnoSearchEnv } from '../home.mjs';
import { DEFAULT_COMPANION_ID, companionEnv, formatCompanionTarget, listCompanions, resolveCompanionProfile } from '../registry.mjs';
import { workerEnv } from '../../pi-server/src/hosted-runtime.mjs';
import { CALL_SERVICE, companionReconciler, newCompanionServices, residentServices } from '../../pi-server/src/resident-services.mjs';
import { replaceSystemPrompt } from '../../rubato-pi/src/system-prompt.mjs';

const defaultsDir = path.resolve(import.meta.dirname, '../../prompts/companion');
function box(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-companions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, PATH: process.env.PATH, RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json') };
  const profile = { id: 'other', title: 'Other', home: path.join(root, 'existing-repo'), memoryAgent: 'other',
    layout: { resident: 'MEMORY.md', held: 'notes/held-original.md', status: 'memory/current.md' },
    historyPaths: ['MEMORY.md', 'docs/'], telegram: true, promptFiles: {},
    env: { ROO_MC_BRIDGE_ENABLED: '0' } };
  mkdirSync(profile.home);
  for (const { id } of PIECES) {
    const file = path.join(profile.home, id === 'memory' ? 'MEMORY.md' : `${id}.md`);
    profile.promptFiles[id] = file;
    writeFileSync(file, `private-${id}`);
  }
  const save = () => writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [profile] }));
  save();
  return { root, env, profile, save };
}

test('a local registration leaves legacy Segno home/settings/session exactly where they were', t => {
  const { env, profile } = box(t);
  const original = { ...env, RUBATO_COMPANION_HOME: path.join(env.HOME, '.rubato/companion') };
  writeSettings({ enabled: true, heartbeat: { everyMinutes: 15 } }, original);
  const settings = path.join(original.RUBATO_COMPANION_HOME, 'settings.json');
  const before = readFileSync(settings);
  assert.deepEqual(listCompanions(env).map(p => p.id), ['segno', profile.id]);
  assert.equal(companionEnv('segno', env).RUBATO_COMPANION_HOME, original.RUBATO_COMPANION_HOME);
  assert.deepEqual(readFileSync(settings), before);
  assert.equal(readState(companionEnv(profile.id, env)).sessionId, undefined);
});

test('workers resolve persisted identity, not the caller persona; leads inherit neither companion', t => {
  const { env, profile } = box(t);
  const own = companionEnv(profile.id, env);
  assert.equal(workerEnv({ companion: true, companionId: profile.id }, { env: own }).RUBATO_COMPANION_HOME, profile.home);
  const sibling = workerEnv({ companion: true }, { env: own });
  assert.equal(sibling.RUBATO_COMPANION_ID, 'segno');
  assert.notEqual(sibling.RUBATO_COMPANION_HOME, profile.home);
  assert.equal(sibling.ROO_MC_BRIDGE_ENABLED, undefined);
  const lead = workerEnv({}, { env: { ...own, RUBATO_PI_ROLE: 'companion' } });
  assert.equal(lead.RUBATO_COMPANION_HOME, undefined);
  assert.equal(lead.ROO_MC_BRIDGE_ENABLED, undefined);
  assert.equal(lead.RUBATO_PI_ROLE, undefined);
  assert.equal(own.RUBATO_COMPANION_AUTO_RECALL, '0');
});

test('Segno reserves its loopback bridge unless explicitly disabled', t => {
  const { env, profile, save } = box(t);
  const bridge = () => JSON.parse(companionEnv('segno', env).RUBATO_COMPANION_CALL);
  const expected = { enabled: true, host: '127.0.0.1', port: 18760 };
  rmSync(env.RUBATO_COMPANIONS_FILE);
  assert.deepEqual(bridge(), expected);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ default: { telegram: false }, companions: [profile] }));
  assert.deepEqual(bridge(), expected);
  profile.call = { enabled: true, port: expected.port };
  save();
  assert.throws(() => listCompanions(env), /distinct port/);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ default: { call: { enabled: false } }, companions: [profile] }));
  assert.deepEqual(bridge(), { enabled: false });
});

test('explicit bridge settings win and arbitrary private tokens cannot cross workers', t => {
  const { env, profile, save } = box(t);
  profile.env.OTHER_PRIVATE_TOKEN = 'only-own-worker';
  profile.call = { enabled: true, port: 18766 };
  save();
  const own = companionEnv(profile.id, env);
  assert.equal(own.OTHER_PRIVATE_TOKEN, 'only-own-worker');
  assert.equal(workerEnv({}, { env: own }).OTHER_PRIVATE_TOKEN, undefined);
  assert.equal(companionEnv('segno', own).OTHER_PRIVATE_TOKEN, undefined);
  assert.equal(JSON.parse(companionEnv('segno', env).RUBATO_COMPANION_CALL).enabled, true);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({
    default: { call: { enabled: true, port: 18765 }, telegram: true }, companions: [profile],
  }));
  assert.equal(listCompanions(env)[0].telegram, true);
  assert.equal(JSON.parse(companionEnv('segno', env).RUBATO_COMPANION_CALL).port, 18765);
  profile.call.port = 18765;
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({
    default: { call: { enabled: true, port: 18765 } }, companions: [profile],
  }));
  assert.throws(() => listCompanions(env), /distinct port/);
});

test('nested homes cannot register another identity over a sibling record subtree', t => {
  const { env, profile, save } = box(t);
  profile.home = path.join(listCompanions(env)[0].home, 'notes'); save();
  assert.throws(() => listCompanions(env), /distinct absolute home/);
});

test('records use the registered existing layout and preserve unrelated history and untracked material', t => {
  const { env, profile } = box(t);
  const own = companionEnv(profile.id, env);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', ...args],
    { cwd: profile.home, encoding: 'utf8' }).trim();
  git('init', '--quiet'); git('add', '.'); git('commit', '-qm', 'original');
  const original = git('rev-parse', 'HEAD');
  writeFileSync(path.join(profile.home, 'untracked.bin'), 'keep');
  ensureSegnoHome(own);
  const written = record('daily', 'new fact', { env: own, date: '2026-01-01' });
  assert.equal(written.file, path.join(profile.home, 'memory/2026-01-01.md'));
  writeFileSync(path.join(profile.home, 'MEMORY.md'), 'resident');
  const result = commitOwned(['MEMORY.md', 'memory/2026-01-01.md'], 'records', { env: own });
  assert.equal(result.committed, true);
  assert.equal(git('rev-parse', 'HEAD^'), original);
  assert.match(git('status', '--porcelain'), /untracked.bin/);
  assert.equal(readFileSync(path.join(profile.home, '.rubato/rubato.jsonc'), 'utf8').includes('"other"'), true);
});

test('private prompt mappings replace every piece without seeding or falling back to Segno', t => {
  const { env, profile, save } = box(t);
  const prompt = composeCompanionPrompt({ defaultsDir, env: companionEnv(profile.id, env) });
  for (const { id } of PIECES) assert.ok(prompt.includes(`private-${id}`));
  assert.doesNotMatch(prompt, /Chief of Staff|세뇨/);
  assert.throws(() => stageArtFile(companionEnv(profile.id, env)), /No personal companion art/);
  rmSync(profile.promptFiles.soul);
  assert.throws(() => composeCompanionPrompt({ defaultsDir, env: companionEnv(profile.id, env) }), /no private soul piece/);
  profile.layout.resident = '../outside'; save();
  assert.throws(() => companionEnv(profile.id, env), /stay in the home/);
});

test('services and search indices are distinct while Segno Telegram remains off', t => {
  const { env, profile } = box(t);
  for (const id of ['segno', profile.id]) writeSettings({ enabled: true }, companionEnv(id, env));
  const services = residentServices(env);
  assert.deepEqual(services.map(s => s.name), ['companion', 'companion-dream', 'companion:other', 'companion-dream:other', 'messenger:other', 'gardener', 'scheduler', ...(process.platform === 'darwin' ? ['simulator-watch'] : []), CALL_SERVICE.name]);
  const a = segnoSearchEnv(companionEnv('segno', env));
  const b = segnoSearchEnv(companionEnv(profile.id, env));
  assert.notEqual(a.MSEARCH_INDEX, b.MSEARCH_INDEX);
  assert.equal(b.MSEARCH_ROOT, path.join(profile.home, 'memory'));
  assert.equal(services.find(s => s.name === 'messenger:other').options.env.RUBATO_COMPANION_TELEGRAM, '1');
  // Every companion service claims its own kind in its own home; the shared services claim nothing.
  assert.deepEqual(services.find(s => s.name === 'companion:other').options.claim, { home: profile.home, kind: 'companion' });
  assert.deepEqual(services.find(s => s.name === 'messenger:other').options.claim, { home: profile.home, kind: 'messenger' });
  assert.equal(services.find(s => s.name === 'companion-dream').options.claim.home, listCompanions(env)[0].home);
  assert.equal(services.find(s => s.name === 'scheduler').options?.claim, undefined);
});

test('duplicate homes, memory agents and IDs cannot register aliases to another companion', t => {
  const { env, profile, save } = box(t);
  profile.home = listCompanions(env)[0].home; save();
  assert.throws(() => listCompanions(env), /distinct absolute home/);
  profile.home = path.join(env.HOME, 'private'); profile.memoryAgent = 'segno'; save();
  assert.throws(() => listCompanions(env), /distinct memory agent/);
  profile.memoryAgent = 'other'; profile.id = 'segno'; save();
  assert.throws(() => listCompanions(env), /unique id/);
});

test('a home alias cannot evade isolation and private skills only enter their companion prompt', t => {
  const { env, profile, save } = box(t);
  const skillDir = path.join(profile.home, 'private-skills');
  mkdirSync(path.join(skillDir, 'private-only'), { recursive: true });
  writeFileSync(path.join(skillDir, 'private-only/SKILL.md'), '---\nname: private-only\ndescription: PRIVATE_SKILL_SENTINEL\n---\nOwn instructions.');
  profile.skillDirs = [skillDir]; save();
  const own = companionEnv(profile.id, env);
  const prompt = replaceSystemPrompt('', 'companion', { env: own, loadRolePrompt: () => 'own identity', skillDirs: [] });
  assert.match(prompt, /PRIVATE_SKILL_SENTINEL/);
  assert.doesNotMatch(replaceSystemPrompt('', 'lead', { env: own, loadRolePrompt: () => 'ordinary lead', skillDirs: [] }),
    /PRIVATE_SKILL_SENTINEL/);
  const segno = listCompanions(env)[0].home;
  mkdirSync(segno, { recursive: true });
  const alias = path.join(env.HOME, 'alias');
  symlinkSync(segno, alias, 'dir');
  profile.home = alias; save();
  assert.throws(() => listCompanions(env), /distinct absolute home/);
});

test('resolveCompanionProfile matches default, companion:<id>, and user-registered names/aliases without ambiguity', t => {
  const { env, profile, save } = box(t);
  const secondHome = path.join(env.HOME, 'app-companion');
  mkdirSync(secondHome, { recursive: true });
  const appMade = { id: 'companion-a1b2c3d4', title: '하늘', home: secondHome, memoryAgent: 'companion-a1b2c3d4', madeInApp: true };
  profile.title = 'Roo';
  profile.aliases = ['루', '루루'];
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [profile, appMade] }));

  assert.equal(resolveCompanionProfile('companion', env).profile?.id, DEFAULT_COMPANION_ID);
  assert.equal(resolveCompanionProfile('COMPANION', env).profile?.id, DEFAULT_COMPANION_ID);
  assert.equal(resolveCompanionProfile('companion:segno', env).profile?.id, DEFAULT_COMPANION_ID);
  assert.equal(resolveCompanionProfile('companion:세뇨', env).profile?.id, DEFAULT_COMPANION_ID);
  assert.equal(resolveCompanionProfile('세뇨', env).profile?.id, DEFAULT_COMPANION_ID);

  for (const ref of ['companion:other', 'companion:Roo', 'companion:루', 'other', 'roo', '루', '루루']) {
    assert.equal(resolveCompanionProfile(ref, env).profile?.id, 'other', ref);
  }
  for (const ref of ['companion:companion-a1b2c3d4', 'companion:하늘', 'companion-a1b2c3d4', '하늘']) {
    assert.equal(resolveCompanionProfile(ref, env).profile?.id, 'companion-a1b2c3d4', ref);
  }

  const unknown = resolveCompanionProfile('companion:missing', env);
  assert.equal(unknown.kind, 'unknown');
  assert.equal(unknown.query, 'missing');
  assert.ok(unknown.profiles.map(formatCompanionTarget).some((line) => line.includes('companion:companion-a1b2c3d4')));

  assert.equal(resolveCompanionProfile('01a258d7-9f2b-76eb-9ec2-888f98c579a3', env).kind, 'none');

  // Two user-registered companions sharing the same display title report ambiguity; companion:<id> disambiguates.
  const dupHome = path.join(env.HOME, 'dup-companion');
  mkdirSync(dupHome, { recursive: true });
  const dup = { id: 'companion-deadbeef', title: '하늘', home: dupHome, memoryAgent: 'companion-deadbeef', madeInApp: true };
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [profile, appMade, dup] }));
  const ambiguous = resolveCompanionProfile('하늘', env);
  assert.equal(ambiguous.kind, 'ambiguous');
  assert.deepEqual(ambiguous.matches.map((p) => p.id), ['companion-a1b2c3d4', 'companion-deadbeef']);
  assert.equal(resolveCompanionProfile('companion:하늘', env).kind, 'ambiguous');
  assert.equal(resolveCompanionProfile('companion:companion-deadbeef', env).profile?.id, 'companion-deadbeef');
});

test('disabled profiles have no workers and rapid toggles never overlap home claims', async t => {
  const { env, profile } = box(t);
  writeSettings({ enabled: true }, companionEnv(profile.id, env));
  const active = new Set(residentServices(env).map(s => s.name));
  assert.equal(active.has('companion'), false);
  assert.equal(active.has('companion-dream'), false);
  assert.ok(active.has('companion:other'));
  const closing = Promise.withResolvers();
  const starts = [];
  const pass = companionReconciler({
    has: name => active.has(name),
    companionEntries: () => [...active].filter(name => name.startsWith('companion')).map(name => ({ name })),
    remove: async name => { active.delete(name); await closing.promise; },
    add: spec => { starts.push(spec.name); active.add(spec.name); },
  }, env);
  const toggle = enabled => writeSettings({ enabled }, companionEnv('segno', env));
  toggle(true); await pass();
  toggle(false); const stopped = pass();
  toggle(true); assert.equal(pass(), stopped);
  toggle(false); closing.resolve(); await stopped; await pass();
  assert.deepEqual(starts, ['companion', 'companion-dream', CALL_SERVICE.name]);
  assert.equal(active.has(CALL_SERVICE.name), false);
  assert.equal(active.has('companion'), false);
  assert.ok(active.has('companion:other') && active.has('companion-dream:other'));
});

test('first call opt-in starts one shared service; changes and sibling opt-outs leave existing calls alone', async t => {
  const { env, profile } = box(t);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ default: { call: { enabled: false } }, companions: [profile] }));
  writeSettings({ enabled: true }, companionEnv(profile.id, env));
  writeSettings({ enabled: true }, companionEnv('segno', env));
  const active = new Map(residentServices(env).map(spec => [spec.name, spec]));
  const initial = new Map(active);
  const changes = [];
  const has = name => active.has(name);
  const pass = companionReconciler({
    has,
    companionEntries: () => [...active.values()].filter(spec => spec.options?.claim),
    add(spec) { changes.push(['add', spec.name]); active.set(spec.name, spec); },
    async remove(name) { changes.push(['remove', name]); active.delete(name); },
  }, env);
  const configure = (builtin, other) => writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({
    default: { call: builtin }, companions: [{ ...profile, call: other }],
  }));
  const first = { enabled: true, port: 18765 }, second = { enabled: true, port: 18766 };
  assert.ok(!has(CALL_SERVICE.name));
  configure(first);
  assert.deepEqual(newCompanionServices(has, env), [CALL_SERVICE]);
  await Promise.all([pass(), pass()]);
  assert.ok(has(CALL_SERVICE.name));
  configure(first, second);
  await pass();
  configure({ ...first, port: 18767 }, second);
  await pass();
  configure({ enabled: false }, second);
  await pass();
  assert.deepEqual(changes, [['add', CALL_SERVICE.name]]);
  const own = companionEnv(profile.id, env);
  renewCapability('call', 'current', { env: own });
  configure({ enabled: false }, { enabled: false });
  await pass();
  assert.ok(has(CALL_SERVICE.name), 'last opt-out waits for the ongoing conversation');
  clearCapability('call', 'current', own);
  await pass();
  assert.deepEqual(changes, [['add', CALL_SERVICE.name], ['remove', CALL_SERVICE.name]]);
  assert.deepEqual(active, initial);
});

test('a resident reconciliation uses one consistent registry snapshot for all scoped environments', t => {
  const { env, profile } = box(t);
  const profiles = listCompanions(env);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, '{');
  const specs = residentServices(env, profiles);
  assert.ok(specs.some(spec => spec.options?.env?.RUBATO_COMPANION_ID === profile.id));
  assert.throws(() => residentServices(env), SyntaxError, 'the next pass reads the registry again');
});
