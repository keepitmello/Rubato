import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { createCompanionService } from '../../t3-integration/src/companion/service.mjs';
import { gateway } from '../../t3-integration/src/external-companion/service.mjs';
import { companionEnv, DEFAULT_COMPANION_ID, EXTERNAL_COMPANION_PRESETS } from '../../companion/registry.mjs';
import { readIntent, writeHandoff, writePairing, writeSecret } from '../../companion/messenger/store.mjs';
import { domains } from './connections.mjs';

const { companions, phone, voice, calls, tailscale, 'external-companions': external } = domains;
const secret = () => randomBytes(24).toString('hex');
const privateText = file => {
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0);
  return readFileSync(file, 'utf8');
};
const hidden = (result, ...secrets) => {
  for (const value of secrets) assert.ok(value && !JSON.stringify(result).includes(value), 'credential must not escape');
};

function fixture(t) {
  const HOME = mkdtempSync(path.join(tmpdir(), 'rubato-control-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const home = path.join(HOME, '.rubato');
  const env = { HOME, USERPROFILE: HOME, RUBATO_HOME: home };
  const service = createCompanionService({ env, defaultsDir: path.resolve(import.meta.dirname, '../../prompts/companion'),
    listSessions: async () => [], stopCompanionServices: async () => {} });
  const request = async (route, { method, body }) => {
    assert.equal(method, 'POST');
    assert.ok(route.startsWith('/rubato/companion/'));
    return service.handle(route.split('/').at(-1), body);
  };
  return { home, env, request };
}

test('lifecycle and companion-scoped settings use the registry and its validators', async t => {
  const ctx = fixture(t);
  const modelSelection = { instanceId: 'test', model: 'test/model' };
  const { companionId } = await companions.change(ctx, 'create', { modelSelection });
  const { choices, values } = await companions.show(ctx, { companionId });
  assert.deepEqual(values[0].modelSelection, modelSelection);
  assert.ok(Array.isArray(choices.models));
  assert.deepEqual(choices.voiceModelEffort, ['low', 'medium', 'high']);
  assert.ok(Array.isArray(choices.callVoiceModels));
  assert.match(choices.instanceId, /provider\/model.*Antigravity account/);
  assert.equal(values[0].settings.enabled, true);
  const patch = { heartbeat: { everyMinutes: choices.heartbeatEveryMinutes.at(-1) }, call: { effort: choices.callEffort.at(-1) } };
  await companions.change(ctx, 'settings', { companionId, patch });
  await companions.change(ctx, 'preferences', { companionId, text: 'No morning check-in.' });
  const [after] = (await companions.show(ctx, { companionId })).values;
  assert.equal(after.proactivePreferences, 'No morning check-in.');
  assert.deepEqual(after.settings.call, { ...patch.call, voiceModel: null });
  assert.equal(after.settings.heartbeat.everyMinutes, patch.heartbeat.everyMinutes);
  // Dedicated voice-call model round-trip: set, update effort in place, clear with null and "off", reject invalid.
  const enabledVoice = await companions.change(ctx, 'settings', {
    companionId,
    patch: { call: { voiceModel: { model: 'agy/gemini-helium', effort: 'low' } } },
  });
  assert.deepEqual(enabledVoice.settings.call.voiceModel, { model: 'agy/gemini-helium', effort: 'low' });
  const tunedVoice = await companions.change(ctx, 'settings', {
    companionId,
    patch: { call: { voiceModel: { effort: 'high' } } },
  });
  assert.deepEqual(tunedVoice.settings.call.voiceModel, { model: 'agy/gemini-helium', effort: 'high' });
  const clearedNull = await companions.change(ctx, 'settings', {
    companionId,
    patch: { call: { voiceModel: null } },
  });
  assert.equal(clearedNull.settings.call.voiceModel, null);
  assert.equal(clearedNull.settings.call.effort, patch.call.effort, 'clearing voiceModel preserves call.effort');
  await companions.change(ctx, 'settings', { companionId, patch: { call: { voiceModel: 'anthropic/claude-haiku-5-5' } } });
  const clearedOff = await companions.change(ctx, 'settings', { companionId, patch: { call: { voiceModel: 'off' } } });
  assert.equal(clearedOff.settings.call.voiceModel, null);
  await assert.rejects(companions.change(ctx, 'settings', { companionId, patch: { call: { voiceModel: 'rubato-companion-acp/gemini-helium' } } }));
  await assert.rejects(companions.change(ctx, 'settings', { companionId, patch: { call: { voiceModel: { model: 'agy/gemini-helium', extra: true } } } }));
  await assert.rejects(companions.change(ctx, 'settings', { companionId, patch: { heartbeat: { everyMinutes: -1 } } }));
  await assert.rejects(companions.change(ctx, 'settings', { companionId, patch: { enable: true } }));
  assert.equal((await companions.change(ctx, 'delete', { companionId })).removedHome, true);
  assert.deepEqual((await companions.show(ctx)).choices.companionId, [DEFAULT_COMPANION_ID]);
});

test('switch the selected companion’s live thread, never the caller’s', async t => {
  const ctx = fixture(t);
  const companionId = DEFAULT_COMPANION_ID;
  const modelSelection = { instanceId: 'test', model: 'example' };
  const seen = [];
  ctx.request = async (route, { body }) => {
    seen.push([route, body]);
    return { sessionId: 'selected', threadId: 'its-thread' };
  };
  await companions.change(ctx, 'model', { companionId, modelSelection, freshContext: true });
  assert.deepEqual(seen, [['/rubato/companion/status', { companionId }],
    ['/rubato/companion/thread', { sessionId: 'selected' }],
    ['/rubato/companion-room/model', { threadId: 'its-thread', modelSelection, freshContext: true }]]);
});

test('Telegram opt-in, pending intent, approval state, Fish voice and pairing never echo secrets', async t => {
  const ctx = fixture(t);
  const companionId = DEFAULT_COMPANION_ID;
  const change = (op, args = {}) => companions.change(ctx, op, { companionId, ...args });
  const token = `1234567:${secret()}`, key = secret(), code = secret(), callKey = secret();
  await assert.rejects(change('telegram-set-token', { token }), /capabilities/);
  const registered = await change('capabilities', { patch: { telegram: true, call: { enabled: true, port: 18760, token: callKey } } });
  assert.equal(registered.call.tokenConfigured, true);
  await assert.rejects(change('capabilities', { patch: { call: { host: '0.0.0.0' } } }), /loopback/);
  const voiceId = 'fixture-voice';
  await change('telegram-settings', { patch: { outbound: false, voice: { voiceId } } });
  await change('voice-key', { key });
  const queued = await change('telegram-set-token', { token });
  const own = companionEnv(companionId, ctx.env);
  const intent = readIntent(own);
  assert.ok(intent.token === token);
  await assert.rejects(change('telegram-pair'), /pending/);
  writeSecret(token, own);
  writeHandoff({ intentAt: intent.at, result: 'token-saved' }, own);
  await change('telegram-pair');
  writePairing({ status: 'pending', code }, own);
  const stored = await change('telegram-code');
  assert.ok(privateText(stored.codeFile) === code);
  const shown = await companions.show(ctx);
  const telegram = shown.values[0].telegram;
  assert.ok(telegram.registered && telegram.botConfigured && telegram.fishKeyConfigured);
  assert.equal(telegram.settings.voice.voiceId, voiceId);
  assert.equal(telegram.settings.outbound, false);
  assert.equal(telegram.pairing, 'pending');
  hidden([shown, registered, queued, stored], token, key, code, callKey);
});

test('control resolves secret references without disclosing them on show or change', async t => {
  const { control } = await import('./index.mjs');
  const ctx = fixture(t);
  const companionId = DEFAULT_COMPANION_ID;
  ctx.env.TEST_BOT = `1234567:${secret()}`;
  const change = (operation, input) => control({ action: 'change', domain: 'companions',
    operation, input: { companionId, ...input } }, ctx);
  await change('capabilities', { patch: { telegram: true } });
  const ack = await change('telegram-set-token', { token: { $env: 'TEST_BOT' } });
  assert.ok(readIntent(companionEnv(companionId, ctx.env)).token === ctx.env.TEST_BOT);
  const shown = await control({ action: 'show', domain: 'companions' }, ctx);
  assert.equal(shown.values[0].telegram.pending, 'set-token');
  hidden([shown, ack], ctx.env.TEST_BOT);
});

test('external companion issues and rotates once into distinct private files, then disables and deletes', async t => {
  const ctx = fixture(t);
  const app = gateway('test', ctx.env);
  ctx.request = async (route, { method = 'GET', body } = {}) => {
    const res = await app.handle(new Request(`http://local${route}`, { method, body: JSON.stringify(body) }),
      { followed: () => [], remove: () => {} }, true);
    assert.ok(res.ok);
    return res.json();
  };
  const created = await external.change(ctx, 'create', { title: 'Example', preset: EXTERNAL_COMPANION_PRESETS[0] });
  const { id } = created;
  const first = JSON.parse(privateText(created.credentialsFile));
  const rotated = await external.change(ctx, 'rotate', { id });
  const second = JSON.parse(privateText(rotated.credentialsFile));
  assert.ok(first.mcpToken !== second.mcpToken && first.signalToken !== second.signalToken);
  await external.change(ctx, 'update', { id, enabled: false });
  const shown = await external.show(ctx);
  assert.equal(shown.values[0].enabled, false);
  hidden([shown, created, rotated], first.mcpToken, first.signalToken, second.mcpToken, second.signalToken);
  await external.change(ctx, 'delete', { id });
  assert.equal((await external.show(ctx)).values.length, 0);
});

test('voice settings validate, persist, rotate and clear without returning shortcut or provider keys', async t => {
  const ctx = fixture(t);
  const openaiApiKey = secret(), elevenlabsApiKey = secret();
  const save = await voice.change(ctx, 'save', { openaiApiKey, elevenlabsApiKey, liveProvider: 'openai', languages: ['ko'] });
  const state = () => JSON.parse(privateText(path.join(ctx.home, 'voice.json')));
  const first = state().token;
  const rotated = await voice.change(ctx, 'rotate-token');
  const second = state().token;
  assert.ok(first && second && first !== second);
  assert.equal(rotated.openaiSource, 'settings');
  assert.equal(rotated.elevenlabsSource, 'settings');
  assert.deepEqual(rotated.languages, ['ko']);
  await assert.rejects(voice.change(ctx, 'save', { liveProvider: 'invented' }));
  const macosSaved = await voice.change(ctx, 'save', { liveProvider: 'macos' });
  assert.equal(macosSaved.liveProvider, 'macos');
  const shownAfterMacos = await voice.show(ctx);
  assert.equal(shownAfterMacos.choices.liveProvider.includes('macos'), process.platform === 'darwin');
  const cleared = await voice.change(ctx, 'save', { openaiApiKey: null });
  assert.equal(cleared.openaiSource, null);
  hidden([save, rotated, cleared, await voice.show(ctx)], openaiApiKey, elevenlabsApiKey, first, second);
});

test('phone pairing refuses offline, exposes Tailscale setup, and writes one private PNG and URL', async t => {
  const ctx = fixture(t);
  const credential = secret();
  const network = { state: 'needs-login', dnsName: 'test.ts.net', httpsUrl: 'https://test.ts.net' };
  let issued = 0;
  ctx.request = async (route, { method = 'GET', body } = {}) => {
    if (route === '/rubato/app/mobile-setup') return { tailscale: network };
    assert.equal(method, 'POST');
    if (route === '/rubato/app/tailscale-open') return { action: 'opened-app' };
    assert.equal(route, '/rubato/device/pair');
    assert.equal(body.label, 'Test');
    issued++;
    return { id: 'once', expiresAt: new Date(Date.now() + 300000).toISOString(), credential };
  };
  await assert.rejects(phone.change(ctx, 'pair'), /sign in/);
  assert.equal(issued, 0);
  assert.equal((await tailscale.change(ctx, 'open')).action, 'opened-app');
  network.state = 'ready';
  const pair = await phone.change(ctx, 'pair', { label: 'Test' });
  assert.equal(issued, 1);
  hidden([pair, await phone.show(ctx)], credential);
  assert.ok(privateText(pair.urlFile) === `https://test.ts.net/pair#token=${credential}`);
  const png = readFileSync(pair.qrFile);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const side = png.readUInt32BE(16);
  assert.equal(side, png.readUInt32BE(20));
  const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  assert.equal(pixels.length, side * (side + 1));
  const pixel = (x, y) => pixels[y * (side + 1) + 1 + x];
  assert.equal(pixel(0, 0), 255);
  assert.equal(pixel(32, 32), 0);
  assert.equal(pixel(40, 40), 255);
  assert.equal(pixel(48, 48), 0);
  const { control } = await import('./index.mjs');
  const { result } = await control({ action: 'change', domain: 'phone', operation: 'pair',
    input: { label: 'Test', includeUrl: true } }, ctx);
  assert.ok(result.pairingUrl === privateText(result.urlFile));
  hidden(await control({ action: 'show', domain: 'phone' }, ctx), credential);
});

test('calls show readiness and active status without transcripts; joining saves a private token', async t => {
  const ctx = fixture(t);
  const token = secret();
  ctx.request = async route => {
    if (route.endsWith('/companions')) return [{ id: 'test', ready: true, token }];
    if (route.endsWith('/live')) return [{ id: 'active', status: 'active', transcript: token }];
    return { call: { id: 'active' }, token, url: 'http://localhost', room: 'active' };
  };
  const shown = await calls.show(ctx);
  assert.equal(shown.values.live[0].status, 'active');
  const joined = await calls.change(ctx, 'answer', { callId: 'active' });
  assert.ok(JSON.parse(privateText(joined.joinFile)).token === token);
  hidden([shown, joined], token);
});

test('self switch stays queued until the tower is idle, is scoped to the right room and reports completion', async t => {
  const { modelSwitch, flushSwitch } = await import('../../companion/model-switch.mjs');
  const ctx = fixture(t);
  ctx.env.RUBATO_PI_ROLE = 'companion';
  ctx.sessionId = 'self';
  const own = companionEnv(DEFAULT_COMPANION_ID, ctx.env);
  const seen = [];
  ctx.request = async (route, { body }) => {
    if (route === '/rubato/companion-room/model') seen.push(body);
    return { sessionId: 'self', threadId: 'room' };
  };
  for (const model of ['agy/main/gemini-test', 'native/test']) {
    const modelSelection = { instanceId: 'rubato-pi', model };
    const result = await companions.change(ctx, 'model', { companionId: DEFAULT_COMPANION_ID, modelSelection });
    assert.equal(result.status, 'queued');
    assert.equal(await flushSwitch(own, 'other', ctx.request), false);
    await flushSwitch(own, 'self', async () => { throw new Error('Wait for the companion to finish before changing its model'); });
    assert.equal(modelSwitch(own, 'self').status, 'queued');
    assert.equal(seen.length, 0);
    await flushSwitch(own, 'self', ctx.request);
    assert.equal(modelSwitch(own, 'self').status, 'applied');
    assert.equal(await flushSwitch(own, 'self', ctx.request), false);
    assert.deepEqual(seen.pop(), { threadId: 'room', modelSelection, freshContext: false });
  }
});

test('first partial call patch keeps built-in loopback endpoint and enablement', async t => {
  const ctx = fixture(t);
  const companionId = DEFAULT_COMPANION_ID;
  const before = (await companions.show(ctx, { companionId })).values[0].call;
  const { call } = await companions.change(ctx, 'capabilities', { companionId, patch: { call: { userLabel: 'test' } } });
  assert.deepEqual(call, { ...before, userLabel: 'test' });
});

test('a user-opened lead can carry an explicit review to the app route, but a wake or the companion cannot self-approve', async t => {
  const { control } = await import('./index.mjs');
  const ctx = fixture(t);
  const companionId = DEFAULT_COMPANION_ID;
  const user = { type: 'message', message: { role: 'user' } };
  const wake = { type: 'custom_message', customType: 'rubato-session-message', details: { kind: 'wake' } };
  const opts = { ...ctx, env: { ...ctx.env, RUBATO_PI_ROLE: 'lead' }, sessionId: 'lead', getBranch: () => [user] };
  const items = [{ label: 'end', piece: 'coda', before: "I am on the user's side.", after: 'Stay close.' }];
  const { result: { proposal } } = await control({ action: 'change', domain: 'companions', operation: 'propose', input: { companionId, items } }, opts);
  const { values } = await control({ action: 'show', domain: 'companions', input: { companionId, proposals: true } }, opts);
  assert.deepEqual(values, [proposal]);
  const params = { action: 'change', domain: 'companions', operation: 'decide-proposal',
    input: { companionId, proposalId: proposal.id, applyIds: [proposal.items[0].id], declineIds: [] } };
  await assert.rejects(control(params, { ...opts, getBranch: () => [user, wake] }), /user-opened/);
  await assert.rejects(control(params, { ...opts, env: { ...ctx.env, RUBATO_PI_ROLE: 'companion' } }), /cannot decide/);
  assert.equal((await control(params, opts)).result.proposal.items[0].status, 'applied');
});
