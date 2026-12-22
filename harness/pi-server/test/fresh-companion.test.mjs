import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { connectedDreamModels } from '../../../packages/model-core/src/dream-defaults.mjs';
import { PRODUCT_MODEL_ORDER } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { resolveModels } from '../../companion/dream/service.mjs';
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

for (const provider of ['anthropic', 'openai-codex', 'agy']) {
  test(`${provider} alone supplies both a fresh companion and its Dream`, async t => {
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
      put(path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'auth.json'), { [provider]: { type: 'oauth', access: 'fixture' } });
    }
    const selected = open();
    const model = PRODUCT_MODEL_ORDER[provider][0];
    assert.equal(selected.model, `${provider === 'agy' ? 'agy/main' : provider}/${model}`);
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
