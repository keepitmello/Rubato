import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agyInstanceProfile } from '../../../packages/model-core/src/agy-accounts.mjs';
import { connectedDreamModels } from '../../../packages/model-core/src/dream-defaults.mjs';
import { PRODUCT_MODEL_ORDER } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { resolveModels } from '../../companion/dream/service.mjs';
import { allocationPath, recommendedModelsBySeat } from '../../pi-runtime/features/session-link/agent-allocation.mjs';
import { resolveCompanionAgy } from '../src/companion-agy.mjs';
import { normalizeCompanionAgySelection, openingCompanionSelection } from '../src/hosted-runtime.mjs';

function fresh(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'rb-fresh-segno-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { HOME: home, USERPROFILE: home, RUBATO_T3_STATE_DIR: path.join(home, 'userdata'),
    RUBATO_PI_CODING_AGENT_DIR: path.join(home, 'agent') };
}

function put(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(content));
}

for (const provider of new Set([...Object.keys(PRODUCT_MODEL_ORDER), 'google'])) {
  test(`${provider} alone opens a fresh companion and respects the connected Dream catalog`, async t => {
    const env = fresh(t);
    const open = current => openingCompanionSelection(null, 'segno', current, env);
    if (provider === 'agy') {
      put(path.join(env.RUBATO_T3_STATE_DIR, 'settings.json'), { providerInstances: {
        official: { driver: 'antigravity', enabled: true, config: { binaryPath: process.execPath },
          environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }] },
      } });
      assert.equal(open(), null, 'configured but not yet signed in');
      assert.deepEqual(await resolveModels(env), []);
      put(path.join(env.HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), {});
    } else {
      const credential = ['anthropic', 'openai-codex', 'cursor'].includes(provider)
        ? { type: 'oauth', access: 'fixture' } : { type: 'api_key', key: 'fixture' };
      put(path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'auth.json'), { [provider]: credential });
    }
    const selected = open();
    const model = PRODUCT_MODEL_ORDER[provider]?.[0];
    const expected = model ? `${provider === 'agy' ? 'agy/main' : provider}/${model}`
      : recommendedModelsBySeat().leadMain.find(entry => entry.model.startsWith(`${provider}/`)).model;
    assert.equal(selected.model, expected);
    assert.deepEqual(open({ provider: 'unknown', id: 'unknown' }), selected);
    assert.deepEqual(await resolveModels(env, assert.fail), connectedDreamModels(new Set([provider])));
    if (provider === 'agy') {
      const account = await resolveCompanionAgy(normalizeCompanionAgySelection(selected), env);
      assert.equal(account.command, process.execPath);
      assert.equal(account.model, model);
    }
    const explicit = { instanceId: 'rubato-pi', model: 'custom/model' };
    assert.equal(open({ provider: 'custom', id: 'model' }), null);
    assert.deepEqual(openingCompanionSelection({ data: explicit }, 'segno', undefined, env), explicit);
    put(path.join(env.HOME, '.rubato', 'rubato.jsonc'), { memory: { dream: { models: [explicit.model] } } });
    assert.deepEqual((await resolveModels(env, assert.fail)).map(rung => rung.model), [explicit.model]);
  });
}

test('the Primary pool takes precedence and skips disabled, signed-out and unavailable models', t => {
  const env = fresh(t);
  const custom = 'local-provider/team/custom';
  const [first, second] = PRODUCT_MODEL_ORDER.opengateway.map(id => `opengateway/${id}`);
  put(path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'auth.json'), Object.fromEntries(
    ['openai-codex', 'opengateway', 'local-provider'].map(provider => [provider, { type: 'api_key', key: 'fixture' }])));
  put(path.join(env.HOME, '.rubato', 'rubato.jsonc'), { providers: { disabled: ['openai-codex'] } });
  put(allocationPath(env), { seats: { leadMain: { models: [
    { model: `openai-codex/${PRODUCT_MODEL_ORDER['openai-codex'][0]}` },
    { model: `anthropic/${PRODUCT_MODEL_ORDER.anthropic[0]}` },
    { model: custom }, { model: second },
  ] } } });
  const open = hasModel => openingCompanionSelection(null, 'segno', undefined, env, hasModel);
  assert.equal(open().model, custom);
  assert.equal(open((provider, id) => `${provider}/${id}` !== custom).model, second);
  assert.equal(open((provider, id) => `${provider}/${id}` === first).model, first);
  assert.equal(open(() => false), null);
});

test('a Primary pool can name a signed-in secondary AGY profile without promoting it to main', t => {
  const env = fresh(t);
  const instance = { driver: 'antigravity', enabled: true, config: { binaryPath: process.execPath },
    environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
      { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' }] };
  put(path.join(env.RUBATO_T3_STATE_DIR, 'settings.json'), { providerInstances: { secondary: instance } });
  const model = `agy/secondary/${PRODUCT_MODEL_ORDER.agy[0]}`;
  put(allocationPath(env), { seats: { leadMain: { models: [model] } } });
  const open = () => openingCompanionSelection(null, 'segno', undefined, env);
  assert.equal(open(), null);
  const profile = agyInstanceProfile('secondary', instance, env.RUBATO_T3_STATE_DIR, env.HOME);
  put(path.join(profile, 'antigravity-acp', 'antigravity-oauth-token'), {});
  assert.equal(open().model, model);
  put(allocationPath(env), {});
  assert.equal(open(), null);
});
