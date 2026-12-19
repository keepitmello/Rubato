import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { agyInstanceProfile } from '../../../packages/model-core/src/agy-accounts.mjs';
import { createOnboardingService, handleOnboardingRequest } from '../src/onboarding/service.mjs';
import { control } from '../../scripts/control/index.mjs';
import { main } from '../../scripts/rubato-onboard.mjs';

function fixture(t, platform, overrides = {}) {
  const HOME = mkdtempSync(join(tmpdir(), 'rb-first-run-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const env = { HOME, USERPROFILE: HOME, RUBATO_HOME: join(HOME, '.rubato') };
  const called = [];
  const state = { provider: true, installed: false, daemon: false, enabled: false, configured: false,
    approved: platform === 'win32', model: 'sample', tested: true };
  const service = createOnboardingService({ env, platform,
    getAuthStatus: () => ({ providers: [{ id: 'anthropic', state: 'connected', disabled: true },
      ...(state.provider ? [{ id: 'openai-codex', state: 'connected' }] : [])] }),
    agySignedIn: () => false,
    getBrowserStatus: () => ({ effectiveBackend: 'aside' }),
    probeAside: () => ({ done: state.installed }),
    installAside: () => { called.push('aside'); state.installed = true; return { done: true }; },
    checkComputerUse: () => ({ done: state.daemon && state.approved, running: state.daemon, permissionsGranted: state.approved }),
    setupComputerUse: () => { called.push('cua'); state.daemon = true; return { done: state.approved }; },
    getCompanionStatus: () => ({ settings: { enabled: state.enabled }, home: join(HOME, 'segno') }),
    enableCompanion: () => { called.push('enable'); state.enabled = true; },
    auxiliaryStatus: () => ({ done: state.configured, model: state.model, ...(!state.configured && { error: 'missing-usable-model' }) }),
    configureAuxiliary: () => { called.push('configure'); state.configured = true; return { done: true }; },
    smokeAuxiliary: () => { called.push('smoke'); return { dream: { done: true }, title: { done: state.tested } }; },
    phoneStatus: ({ phone }) => { called.push('check:' + phone); return { state: 'needs-login', done: false }; },
    setupPhone: ({ phone }) => { called.push('phone:' + phone); return { done: false }; },
    planSetup: ({ pending }) => { called.push('agent'); return { order: ['browser', 'phone', 'browser', 'arbitrary'], model: 'fixture', pending }; },
    ...overrides,
  });
  return { service, env, state, called };
}

for (const platform of ['darwin', 'win32']) {
  test(platform + ': one decision, bounded agent plan, verified actions and resumable permissions', async t => {
    const { env, service, state, called } = fixture(t, platform);
    const before = await service.handle('status');
    assert.equal(before.steps.phone.state, 'ask');
    assert.deepEqual(before.steps.models.connectedProviders, ['openai-codex']);
    await assert.rejects(service.handle('setup'), { code: 'phone-choice' });
    await assert.rejects(service.handle('setup', { phone: true }), { code: 'phone-choice' });
    assert.deepEqual(called, []);
    const result = await service.handle('setup', { phone: 'skip' });
    assert.deepEqual(called, ['agent', 'aside', 'cua', 'enable', 'configure', 'smoke']);
    assert.equal(result.steps.phone.state, 'skipped');
    assert.equal(result.steps.browser.soul.applied, true);
    assert.equal(result.steps.auxiliary.done, true);
    assert.equal(result.allDone, state.approved);
    assert.ok(readFileSync(join(env.HOME, '.aside/u/0/SOUL.md'), 'utf8').trim());
    state.approved = true;
    assert.equal((await service.handle('setup')).allDone, true);
    assert.equal(called.length, 6);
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
    agySignedIn: undefined, getCompanionStatus: undefined, enableCompanion: undefined,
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
  const settings = join(env.RUBATO_HOME, 'companion', 'settings.json');
  assert.equal(JSON.parse(readFileSync(settings, 'utf8')).enabled, true);
  const custom = '{"enabled":false,"custom":"keep"}';
  writeFileSync(settings, custom);
  assert.equal((await service.handle('setup')).steps.segno.preserved, true);
  assert.equal(readFileSync(settings, 'utf8'), custom);
});

test('an existing browser, custom instructions and disabled companion stay untouched even when planning fails', async t => {
  const { service, env, called } = fixture(t, 'darwin', {
    planSetup: () => { throw new Error('offline'); },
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
