import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_DREAM_CANDIDATES } from '../../../packages/model-core/src/dream-defaults.mjs';
import { ALLOCATION_VERSION, DEFAULTS_VERSION } from '../../pi-runtime/features/session-link/agent-allocation.mjs';
import { createMemoryService } from '../src/memory/service.mjs';
import { createModelsService, handleModelsRequest } from '../src/models/service.mjs';

const seed = (provider) => {
  const { model, thinking } = DEFAULT_DREAM_CANDIDATES.find((item) => item.provider === provider);
  return { model, ...(thinking && { reasoning: thinking }) };
};
const pinnedV6 = ['b-ai', 'xai', 'anthropic', 'agy', 'openai-codex'].map(seed);
const customDream = ['google/gemini-4-hydrogen', 'openai-codex/gpt-6.2-sol'];
const staleVersion = 6;
const otherDream = {
  min_hours_between: 14,
  stores: { quiet: { enabled: false } },
  skill_triage_models: ['xai/grok-4.7'],
  skill_draft_models: ['agy/main/gemini-helium'],
};

function fixture(t, extraEnv, extension = 'jsonc') {
  const home = mkdtempSync(join(tmpdir(), 'rubato-defaults-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, '.rubato');
  mkdirSync(dir);
  const env = { HOME: home, ...extraEnv };
  const configFile = join(dir, `rubato.${extension}`);
  const allocationFile = join(dir, 'agent-allocation.json');
  const service = createModelsService({ env, connected: new Set(['openai-codex']) });
  const request = async (name, input) => {
    const response = await handleModelsRequest(service, new Request(`http://local/rubato/models/${name}`, input === undefined ? {} : {
      method: 'POST', body: JSON.stringify(input),
    }));
    assert.equal(response.status, 200);
    return response.json();
  };
  return {
    env, configFile, allocationFile, service,
    setConfig: (data) => writeFileSync(configFile, JSON.stringify(data, null, 2)),
    setAllocation: (data) => writeFileSync(allocationFile, JSON.stringify({ version: ALLOCATION_VERSION, ...data }, null, 2)),
    status: () => request('allocation-status'),
    update: (value) => request('allocation-update', value),
    readConfig: () => JSON.parse(readFileSync(configFile, 'utf8').replace(/^\s*\/\/.*$/gm, '')),
    readAllocation: () => JSON.parse(readFileSync(allocationFile, 'utf8')),
  };
}

for (const update of ['dismissDefaultsUpdate', 'adoptDefaults']) {
  test(`v6 Dream-only onboarding snapshot: ${update} works without an allocation file`, async (t) => {
    const f = fixture(t);
    const original = `{\n  // retain my config comment\n  "memory": ${JSON.stringify({ dream: { ...otherDream, models: pinnedV6 } })}\n}\n`;
    writeFileSync(f.configFile, original);
    assert.equal(existsSync(f.allocationFile), false);
    const before = await f.status();
    assert.equal(before.hasCustomSeats, false);
    assert.deepEqual(before.defaultsUpdate.targets, { allocation: false, dream: true });
    assert.equal(before.defaultsUpdate.available, true);
    const result = await f.update({ [update]: true });
    assert.equal(result.defaultsUpdate.available, false);
    assert.equal(result.defaultsUpdate.acknowledgedVersion, DEFAULTS_VERSION);
    assert.equal(f.readAllocation().acknowledgedDefaultsVersion, DEFAULTS_VERSION);
    const saved = readFileSync(f.configFile, 'utf8');
    if (update === 'dismissDefaultsUpdate') assert.equal(saved, original);
    else {
      assert.match(saved, /retain my config comment/);
      assert.deepEqual(f.readConfig(), { memory: { dream: otherDream } });
    }
    assert.deepEqual((await f.status()).defaultsUpdate, result.defaultsUpdate);
  });
}

test('combined v6 defaults adoption removes only allocation seats and applicable Dream model pins', async (t) => {
  const f = fixture(t, { RUBATO_PROFILE: 'work' }, 'json');
  const scope = { memory: { dream: { models: customDream, ...otherDream } } };
  const inactive = { memory: { dream: { models: customDream } } };
  const config = {
    ...scope, titles: { models: ['anthropic/claude-haiku-5-5'] },
    '[senpi]': scope, '[codex]': inactive,
    profiles: { work: { ...scope, '[senpi]': scope }, private: inactive },
  };
  f.setConfig(config);
  const outside = join(f.env.HOME, 'project', '.rubato');
  mkdirSync(outside, { recursive: true });
  const projectConfig = join(outside, 'rubato.jsonc');
  writeFileSync(projectConfig, JSON.stringify(inactive));
  const rules = [
    { kind: 'fixed', work: 'On-call', model: 'openai-codex/custom', effort: 'high' },
    { kind: 'note', text: '  Preserve my exact spacing.  ' },
    { kind: 'future-rule', payload: true },
  ];
  f.setAllocation({
    acknowledgedDefaultsVersion: staleVersion, seats: { leadMain: { usual: ['openai-codex/custom'], selectionNote: 'Old seat note' } },
    rules, considerQuota: true, unknownMetadata: 123,
  });
  assert.deepEqual((await f.status()).defaultsUpdate.targets, { allocation: true, dream: true });
  const next = await f.update({ adoptDefaults: true });
  assert.equal(next.defaultsUpdate.available, false);
  assert.deepEqual(next.allocation.seats, next.defaults.seats);
  assert.deepEqual(f.readAllocation(), {
    version: ALLOCATION_VERSION, acknowledgedDefaultsVersion: DEFAULTS_VERSION, seats: {},
    rules: [...rules, { kind: 'note', text: 'Lead main: Old seat note' }], considerQuota: true, unknownMetadata: 123,
  });
  const preserved = { memory: { dream: otherDream } };
  assert.deepEqual(f.readConfig(), {
    ...preserved, titles: config.titles, '[senpi]': preserved, '[codex]': inactive,
    profiles: { work: { ...preserved, '[senpi]': preserved }, private: inactive },
  });
  assert.equal(readFileSync(projectConfig, 'utf8'), JSON.stringify(inactive));
});

test('writing a current Dream customization in the effective user layer preserves it through allocation adoption', async (t) => {
  const f = fixture(t, { OCX_PROFILE: 'work' });
  f.setConfig({ profiles: { work: { '[senpi]': { memory: { dream: { models: pinnedV6 } } } } } });
  f.setAllocation({ acknowledgedDefaultsVersion: staleVersion, seats: { workerMain: { models: ['openai-codex/custom'] } } });
  const memory = createMemoryService({ env: f.env });
  await memory.handle('config', { models: customDream.map((model) => ({ model })) });
  assert.deepEqual((await f.status()).defaultsUpdate.targets, { allocation: true, dream: false });
  await f.update({ adoptDefaults: true });
  assert.equal(f.readConfig().memory, undefined);
  assert.deepEqual(f.readConfig().profiles.work['[senpi]'].memory.dream.models.map(({ model }) => model), customDream);
});

test('saving fresh seats neither hides the stale Dream notice nor makes those seats adoptable', async (t) => {
  const f = fixture(t);
  f.setConfig({ memory: { dream: { models: pinnedV6 } } });
  const seat = { models: [{ model: 'openai-codex/custom', effort: 'high' }] };
  const fresh = await f.update({ seats: { workerMain: seat } });
  assert.deepEqual(fresh.defaultsUpdate.targets, { allocation: false, dream: true });
  const adopted = await f.update({ adoptDefaults: true });
  assert.deepEqual(adopted.stored.seats.workerMain, seat);
  assert.equal(f.readConfig().memory.dream.models, undefined);
});

test('fresh, unrelated manual edits, and malformed Dream config are never treated as stale overrides', async (t) => {
  const f = fixture(t);
  assert.equal((await f.status()).defaultsUpdate.available, false);
  f.setConfig({ memory: { dream: { models: customDream } } });
  assert.equal((await f.status()).defaultsUpdate.available, false);
  assert.equal(existsSync(f.allocationFile), false);
  f.setAllocation({ acknowledgedDefaultsVersion: staleVersion });
  for (const text of [
    '{"memory":{"dream":{"models":',
    '{"memory":{"dream":{"models":[],"models":["openai-codex/custom"]}}}',
    '{"memory":{"dream":{"models":["openai-codex/custom"],"stores":false}}}',
    '{"memory":{"dream":{"models":["openai-codex/custom"],"category":"grok"}}}',
  ]) {
    writeFileSync(f.configFile, text);
    assert.deepEqual((await f.status()).defaultsUpdate.targets, { allocation: false, dream: false });
    await f.update({ adoptDefaults: true });
    assert.equal(readFileSync(f.configFile, 'utf8'), text);
    assert.equal(f.readAllocation().acknowledgedDefaultsVersion, staleVersion);
  }
});

test('a profile already following defaults does not offer to clear a hidden base override', async (t) => {
  const f = fixture(t, { RUBATO_PROFILE: 'work' });
  const original = {
    memory: { dream: { models: pinnedV6 } },
    profiles: { work: { memory: { dream: { models: [] } } } },
  };
  f.setConfig(original);
  f.setAllocation({ acknowledgedDefaultsVersion: staleVersion });
  assert.equal((await f.status()).defaultsUpdate.available, false);
  await f.update({ adoptDefaults: true });
  assert.deepEqual(f.readConfig(), original);
});

test('adoption refuses to erase a malformed allocation and ignores a symlinked Dream config', { skip: process.platform === 'win32' }, async (t) => {
  const f = fixture(t);
  f.setConfig({ memory: { dream: { models: pinnedV6 } } });
  writeFileSync(f.allocationFile, '{"seats":[]');
  const original = readFileSync(f.configFile, 'utf8');
  await assert.rejects(f.service.handle('allocation-update', { adoptDefaults: true }), /allocation file is invalid/);
  assert.equal(readFileSync(f.allocationFile, 'utf8'), '{"seats":[]');
  assert.equal(readFileSync(f.configFile, 'utf8'), original);
  rmSync(f.allocationFile);
  const target = join(f.env.HOME, 'target.json');
  writeFileSync(target, original);
  rmSync(f.configFile);
  symlinkSync(target, f.configFile);
  assert.equal((await f.status()).defaultsUpdate.available, false);
  await f.update({ adoptDefaults: true });
  assert.equal(readFileSync(target, 'utf8'), original);
});
