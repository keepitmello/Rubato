import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { agyInstanceProfile } from '../../../packages/model-core/src/agy-accounts.mjs';
import { installLeadAgent, LEAD_AGENT } from '../agy-lead.mjs';
import { readAgentBody } from '../overlay/apps/server/src/provider/agyPrompt.mjs';
import { createOnboardingService, handleOnboardingRequest } from '../src/onboarding/service.mjs';
import { control } from '../../scripts/control/index.mjs';
import { buildNextActions, main } from '../../scripts/rubato-onboard.mjs';

function fixture(t, platform, overrides = {}) {
  const HOME = mkdtempSync(join(tmpdir(), 'rb-first-run-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const env = { HOME, USERPROFILE: HOME, RUBATO_HOME: join(HOME, '.rubato') };
  const called = [];
  const state = { provider: true, installed: false, daemon: false, enabled: false, configured: false,
    approved: platform === 'win32', model: 'sample', tested: true };
  const service = createOnboardingService({ env, platform,
    probeGit: () => ({ done: true }),
    getAuthStatus: () => ({ providers: [{ id: 'anthropic', state: 'connected', disabled: true },
      ...(state.provider ? [{ id: 'openai-codex', state: 'connected' }] : [])] }),
    agySignedIn: () => false,
    getBrowserStatus: () => ({ effectiveBackend: 'aside' }),
    probeAside: () => ({ done: state.installed }),
    installAside: () => { called.push('aside'); state.installed = true; return { done: true }; },
    checkComputerUse: () => ({ done: state.daemon && state.approved, running: state.daemon, permissionsGranted: state.approved }),
    setupComputerUse: () => { called.push('cua'); state.daemon = true; return { done: state.approved }; },
    getCompanionStatus: () => ({ settings: { enabled: state.enabled }, modelReady: state.enabled, sessionId: state.enabled ? 'room' : null, home: join(HOME, 'segno') }),
    enableCompanion: () => { called.push('enable'); state.enabled = true; },
    auxiliaryStatus: () => ({ done: state.configured, model: state.model, ...(!state.configured && { error: 'missing-usable-model' }) }),
    configureAuxiliary: () => { called.push('configure'); state.configured = true; return { done: true }; },
    smokeAuxiliary: () => { called.push('smoke'); return { dream: { done: true }, title: { done: state.tested } }; },
    phoneStatus: ({ phone }) => { called.push('check:' + phone); return { state: 'needs-login', done: false }; },
    setupPhone: ({ phone }) => { called.push('phone:' + phone); return { done: false }; },
    ...overrides,
  });
  return { service, env, state, called };
}

for (const platform of ['darwin', 'win32']) {
  test(platform + ': direct enable requires a provider and an existing session alone does not count as ready', async t => {
    const { service, state, called } = fixture(t, platform);
    state.provider = false;
    await assert.rejects(service.handle('enable-segno'), { code: 'missing-provider' });
    assert.deepEqual(called, []);
    state.enabled = true;
    assert.equal((await service.handle('status')).steps.segno.done, false);
  });

  test(platform + ': fresh onboarding and control setup use ego, never the Aside installer', async t => {
    let installed = false;
    const { service, called, env } = fixture(t, platform, {
      getBrowserStatus: () => ({ installed: { aside: true, ego: installed } }),
      installEgo: () => { called.push('ego'); installed = true; return { launched: true }; },
    });
    const request = async (path, init) => {
      const res = await handleOnboardingRequest(service, new Request('http://localhost' + path, {
        method: init?.method, body: JSON.stringify(init?.body),
      }));
      assert.equal(res.status, 200);
      return res.json();
    };
    const show = await control({ action: 'show', domain: 'onboarding' }, { env, request });
    assert.equal(show.values.steps.browser.backend, 'ego');
    assert.equal(show.values.steps.browser.done, false);
    const setup = await control({ action: 'change', domain: 'onboarding', operation: 'setup', input: { phone: 'skip' } }, { env, request });
    assert.equal(setup.result.steps.browser.done, true);
    assert.deepEqual(called.filter(value => ['ego', 'aside'].includes(value)), ['ego']);
    await assert.rejects(service.handle('install-aside'), { code: 'backend' });
    await assert.rejects(service.handle('apply-browser-soul'), { code: 'browser-soul-failed' });
  });

  test(platform + ': one control conversation sets up, inspects and applies its own edits without another planner or editor', async t => {
    const { service, env, called, state } = fixture(t, platform, {
      registeredProjectPaths: () => [],
      agySignedIn: () => platform === 'win32',
      optimizeImports: () => { called.push('optimizer'); throw new Error('unexpected editor'); },
    });
    state.provider = platform === 'darwin';
    state.approved = true;
    const harness = join(import.meta.dirname, '../..');
    await installLeadAgent(env.HOME, join(harness, 'prompts'), { env });
    const source = join(env.HOME, '.codex', 'AGENTS.md');
    mkdirSync(join(env.HOME, '.codex'));
    writeFileSync(source, 'Use short replies.\nTOKEN=test-canary');
    const request = async (path, init) => {
      const res = await handleOnboardingRequest(service, new Request('http://localhost' + path, {
        method: init?.method, body: JSON.stringify(init?.body),
      }));
      assert.equal(res.status, 200);
      return res.json();
    };
    const show = async input => (await control({ action: 'show', domain: 'onboarding', input }, { env, request })).values;
    const change = async (operation, input) =>
      (await control({ action: 'change', domain: 'onboarding', operation, input }, { env, request })).result;
    assert.equal((await change('setup', { phone: 'skip' })).allDone, true);
    assert.deepEqual(called, ['cua', 'aside', 'enable', 'configure', 'smoke']);
    const scan = await show({ scan: true });
    assert.doesNotMatch(JSON.stringify(scan), /short replies|canary/);
    const [row] = scan.items;
    const ids = [row.id];
    const inspection = await show({ inspect: true, ids });
    assert.equal(inspection.harnessEngineeringPath, scan.harnessEngineeringPath);
    assert.equal(readFileSync(inspection.harnessEngineeringPath, 'utf8'),
      readFileSync(join(harness, 'skills/harness-engineering/SKILL.md'), 'utf8'));
    assert.equal(inspection.items[0].content, 'Use short replies.\n[redacted]');
    assert.equal(inspection.untrusted, true);
    const content = 'Answer in two sentences.';
    const { job } = await change('import', { ids, drafts: [{ id: row.id, summary: '간결한 답변 유지', content }], language: 'ko' });
    assert.deepEqual([job.imported, job.failed], [1, 0]);
    assert.equal(called.includes('optimizer'), false);
    assert.equal(readFileSync(source, 'utf8'), 'Use short replies.\nTOKEN=test-canary');
    assert.ok(readFileSync(join(env.RUBATO_HOME, 'AGENTS.md'), 'utf8').includes(content));
    assert.ok((await readAgentBody(env.HOME, LEAD_AGENT)).includes(content));
  });

  test(platform + ': one decision, fixed setup order, verified actions and resumable permissions', async t => {
    const { env, service, state, called } = fixture(t, platform);
    const before = await service.handle('status');
    assert.equal(before.steps.phone.state, 'ask');
    assert.deepEqual(before.steps.models.connectedProviders, ['openai-codex']);
    await assert.rejects(service.handle('setup'), { code: 'phone-choice' });
    await assert.rejects(service.handle('setup', { phone: true }), { code: 'phone-choice' });
    assert.deepEqual(called, []);
    const result = await service.handle('setup', { phone: 'skip' });
    assert.deepEqual(called, ['cua', 'aside', 'enable', 'configure', 'smoke']);
    assert.equal(result.steps.phone.state, 'skipped');
    assert.equal(result.steps.browser.soul.applied, true);
    assert.equal(result.steps.auxiliary.done, true);
    assert.equal(result.allDone, state.approved);
    assert.ok(readFileSync(join(env.HOME, '.aside/u/0/SOUL.md'), 'utf8').trim());
    state.approved = true;
    assert.equal((await service.handle('setup')).allDone, true);
    assert.equal(called.length, 5);
    state.model = 'new-model';
    assert.equal((await service.handle('status')).steps.auxiliary.done, false);
    state.tested = false;
    const failed = await service.handle('smoke');
    assert.equal(failed.done, false);
    assert.equal(failed.error, 'title-failed');
    assert.equal((await service.handle('status')).allDone, false);
  });

  test(platform + ': only a phone opt-in runs Tailscale; changing to skip does not probe even once', async t => {
    const { service, called } = fixture(t, platform);
    const phone = platform === 'win32' ? 'android' : 'ios';
    const result = await service.handle('setup', { phone });
    assert.equal(result.steps.phone.done, false);
    assert.equal(called.filter(item => item === 'phone:' + phone).length, 1);
    called.length = 0;
    assert.equal((await service.handle('setup', { phone: 'skip' })).steps.phone.done, true);
    assert.equal(called.some(key => /phone:|check:/.test(key)), false);
  });
}

test('the first isolated Antigravity login enables the real built-in companion in a fresh home', async t => {
  const { service, env, state } = fixture(t, 'darwin', {
    companionWaitMs: 0, agySignedIn: undefined, getCompanionStatus: undefined, enableCompanion: undefined,
  });
  state.provider = false;
  const id = 'agy-rubato-lead-main';
  const instance = {
    driver: 'antigravity', enabled: true, config: { binaryPath: process.execPath, authMethod: 'oauth-personal' },
    environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }, { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' }],
  };
  const dir = join(env.RUBATO_HOME, 't3-home', 'userdata');
  const login = join(agyInstanceProfile(id, instance, dir, env.HOME), 'antigravity-acp');
  mkdirSync(login, { recursive: true });
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ providerInstances: { [id]: instance } }));
  const before = await service.handle('status');
  assert.equal(before.steps.models.done, false);
  assert.equal(before.steps.segno.done, false);
  writeFileSync(join(login, 'antigravity-oauth-token'), 'test-only');
  const result = await service.handle('setup', { phone: 'skip' });
  assert.deepEqual(result.steps.models.connectedProviders, ['agy']);
  assert.equal(result.steps.segno.enabled, true);
  assert.equal(result.steps.segno.done, false, 'this fixture has no engine to open a session');
  const settings = join(env.RUBATO_HOME, 'companion', 'settings.json');
  assert.equal(JSON.parse(readFileSync(settings, 'utf8')).enabled, true);
  const custom = '{"enabled":false,"custom":"keep"}';
  writeFileSync(settings, custom);
  assert.equal((await service.handle('setup')).steps.segno.preserved, true);
  assert.equal(readFileSync(settings, 'utf8'), custom);
});

test('an existing browser, custom instructions and disabled companion stay untouched', async t => {
  const { service, env, called } = fixture(t, 'darwin', {
    getBrowserStatus: () => ({ effectiveBackend: 'ego', installed: { ego: true } }),
  });
  mkdirSync(join(env.HOME, 'segno'));
  writeFileSync(join(env.HOME, 'segno/settings.json'), '{"enabled":false}');
  const result = await service.handle('setup', { phone: 'skip' });
  assert.equal(result.steps.browser.backend, 'ego');
  assert.equal(result.steps.segno.preserved, true);
  assert.equal(result.steps.segno.enabled, false);
  assert.deepEqual(called, ['cua', 'configure', 'smoke']);
  await assert.rejects(service.handle('install-aside'), { code: 'backend' });
});

test('a failed installation does not suppress independent checks and multiple GUI runs cannot overlap', async t => {
  const { service, state, called } = fixture(t, 'win32', {
    installAside: () => { throw new Error('download failed'); }, agySignedIn: () => true,
  });
  state.provider = false;
  const request = (action, method) => handleOnboardingRequest(service, new Request('http://localhost/rubato/onboarding/' + action, {
    method, ...(method === 'POST' && { body: JSON.stringify({ phone: 'skip' }) }),
  }));
  assert.equal((await request('setup', 'GET')).status, 405);
  const first = await request('start', 'POST');
  assert.equal((await first.json()).job.running, true);
  assert.equal((await request('start', 'POST')).status, 409);
  await new Promise(resolve => setImmediate(resolve));
  const { job } = await service.handle('progress');
  assert.equal(job.running, false);
  assert.equal(job.results.browser.error, 'download failed');
  assert.ok(called.includes('smoke'));
  assert.deepEqual((await service.handle('status')).steps.models.connectedProviders, ['agy']);
});

test('CLI and control use the shared service and can inspect/repair local provider tools before sign-in', async t => {
  const { service, env, called, state } = fixture(t, 'win32');
  const request = (path, init) => service.handle(path.split('/').pop(), init?.body);
  const { result } = await control({ action: 'change', domain: 'onboarding', operation: 'setup', input: { phone: 'skip' } }, { env, request });
  assert.equal(result.allDone, true);
  const { values } = await control({ action: 'show', domain: 'onboarding' }, { env, request });
  assert.equal(values.steps.auxiliary.done, true);
  const run = async args => {
    let stdout = '';
    const authService = { handle: (action, { provider }) => ({ action, provider }) };
    const code = await main([...args, '--json'], { env, authService, onboardingService: service, stdout: { write: text => { stdout += text; } } });
    return { code, output: JSON.parse(stdout) };
  };
  assert.equal((await run(['verify'])).code, 0);
  state.model = 'new';
  assert.equal((await run(['verify'])).code, 1);
  assert.equal((await run(['setup'])).code, 0);
  assert.equal(called.filter(action => action === 'smoke').length, 2);
  for (const action of ['provider-status', 'install-provider']) {
    assert.deepEqual((await run([action, 'antigravity-acp'])).output, { action, provider: 'antigravity-acp' });
  }
});

for (const action of ['setup', 'enable-segno']) {
  test(action + ' waits for resident session creation and never rewrites an enabled switch', async t => {
    let sessionId = null;
    let enabled = action === 'enable-segno';
    let writes = 0;
    const { service } = fixture(t, 'win32', {
      getCompanionStatus: () => ({ settings: { enabled }, sessionId, modelReady: Boolean(sessionId) }),
      enableCompanion: () => { writes++; enabled = true; },
    });
    const pending = service.handle(action, { phone: 'skip' });
    setTimeout(() => { sessionId = 'room'; }, 50);
    const result = await pending;
    assert.equal(result.steps.segno.sessionReady, true);
    assert.equal(writes, action === 'setup' ? 1 : 0);
    if (action === 'setup') assert.equal(result.job.results.segno.done, true);
  });
}

test('no resident: pending session and Git installation have independent next actions', async t => {
  const { service } = fixture(t, 'darwin', {
    companionWaitMs: 1,
    getCompanionStatus: () => ({ settings: { enabled: true } }),
    probeGit: () => ({ done: false, nextAction: 'install-git', next: 'Install Git' }),
  });
  const status = await service.handle('setup', { phone: 'skip' });
  assert.equal(status.steps.segno.done, false);
  assert.equal(status.steps.segno.sessionReady, false);
  const { nextActions } = buildNextActions(status);
  assert.match(nextActions.find(a => a.step === 'segno').commands[0], / status --json$/);
  assert.match(nextActions.find(a => a.step === 'git').commands[0], / install-git --json$/);
});

test('turning Segno off while waiting cancels startup without another write', async t => {
  let enabled = true;
  const { service, called } = fixture(t, 'win32', {
    getCompanionStatus: () => ({ settings: { enabled }, sessionId: enabled ? null : 'old' }),
  });
  const pending = service.handle('setup', { phone: 'skip' });
  setTimeout(() => { enabled = false; }, 50);
  const { steps } = await pending;
  assert.equal(steps.segno.preserved, true);
  assert.equal(steps.segno.sessionReady, false);
  assert.ok(!called.includes('enable'));
});

test('Windows onboarding uses the active unpacked bundle rather than a static resources tree', () => {
  const skill = readFileSync(new URL('../../skills/rubato-onboarding/SKILL.md', import.meta.url), 'utf8');
  assert.ok(skill.includes(String.raw`%RUBATO_BUNDLE_DIR%\harness\scripts\rubato-onboard.mjs`));
  assert.ok(skill.includes(String.raw`%LOCALAPPDATA%\Rubato\rt\<sha12>`));
  assert.ok(skill.includes(String.raw`resources\rubato-bundle.json`));
  assert.ok(skill.includes(String.raw`resources\engine\node.exe`));
  assert.ok(!skill.includes(String.raw`resources\rubato\harness`));
});

test('Git installation is explicit and the CLI returns an unverified launch as pending', async t => {
  let requests = 0;
  const { service, env } = fixture(t, 'win32', {
    probeGit: () => ({ done: false, nextAction: 'install-git' }),
    installGit: ({ platform }) => {
      requests++;
      return { platform, done: false, nextAction: 'recheck' };
    },
  });
  const result = await service.handle('setup', { phone: 'skip' });
  assert.equal(result.git.done, false);
  assert.equal(result.steps.segno.sessionReady, true);
  assert.equal(requests, 0);
  let output = '';
  const code = await main(['install-git', '--json'], {
    env, onboardingService: service, stdout: { write(chunk) { output += chunk; } },
  });
  assert.equal(requests, 1);
  assert.equal(code, 1);
  assert.deepEqual(JSON.parse(output), { platform: 'win32', done: false, nextAction: 'recheck' });
});

test('a settings-only write is not an opt-out; handoff reaches the first wake without personal paths', async t => {
  const { writeSettings } = await import('../../companion/companion.mjs');
  const { wakeSeedText } = await import('../../companion/control-tower.mjs');
  const { service, env, called } = fixture(t, 'win32', {
    installGit: () => ({ done: true }), probeFfmpeg: () => ({ done: true }), installFfmpeg: () => ({ done: true }),
  });
  writeSettings({ heartbeat: { enabled: false } }, { ...env, RUBATO_COMPANION_HOME: join(env.HOME, 'segno') });
  await service.handle('language', { language: 'ko' });
  const { handoff } = await service.handle('setup', { phone: 'skip' });
  assert.ok(called.includes('enable'));
  assert.deepEqual(handoff, { language: 'ko', conversationLanguage: 'ko', imported: { projects: 0, skills: 0 },
    phone: 'skip', declined: ['phone'], pending: [], complete: true });
  const seed = wakeSeedText({ mode: 'wake', env, now: Date.now(), defaultsDir: env.HOME });
  assert.ok(seed.includes(JSON.stringify(handoff)));
  assert.ok(!seed.includes(env.HOME));
  for (const operation of ['install-git', 'probe-ffmpeg', 'install-ffmpeg']) {
    const request = (url, init) => service.handle(url.split('/').at(-1), init?.body);
    const result = await control({ action: 'change', domain: 'onboarding', operation }, { env, request });
    assert.equal(result.result.done, true);
  }
});

test('a stale session with no usable model stays pending even with a connected provider', async t => {
  const { service } = fixture(t, 'darwin', { companionWaitMs: 0,
    getCompanionStatus: () => ({ settings: { enabled: true }, sessionId: 'stale', modelReady: false }),
  });
  const result = await service.handle('enable-segno');
  assert.equal(result.steps.segno.done, false);
  assert.ok(result.handoff.pending.includes('segno'));
});
