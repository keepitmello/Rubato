import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { connectedDreamModels } from '../../../packages/model-core/src/dream-defaults.mjs';
import { defaultAllocation, readAllocation } from '../../pi-runtime/features/session-link/agent-allocation.mjs';
import { resolveDefaultTitleModels } from '../../pi-runtime/features/session-title/session-title.mjs';
import { auxiliaryStatus, configureAuxiliary, smokeAuxiliary } from '../src/onboarding/auxiliary.mjs';

function fixture(t, platform = process.platform, connectedProviders = ['openai-codex']) {
  const home = mkdtempSync(join(tmpdir(), 'auxiliary-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const env = { PATH: process.env.PATH, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home, RUBATO_PI_ENGINE_DIR: join(home, 'engine') };
  if (platform !== 'win32') env.HOME = home;
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const root = join(home, '.rubato');
  return { home, root, options: { platform, env, connectedProviders }, config: join(root, 'rubato.jsonc'), workers: join(root, 'agent-allocation.json') };
}

for (const platform of ['darwin', 'win32']) {
  for (const id of ['openai-codex', 'anthropic', 'agy']) {
    test(`${platform}: ${id} alone supplies defaults for Dream, Titles, and both worker pools without writing them`, async (t) => {
      const { root, options, config, workers } = fixture(t, platform, [id]);
      assert.equal(existsSync(root), false);
      const connected = new Set([id]);
      const result = await configureAuxiliary(options);
      assert.equal(result.done, true);
      assert.deepEqual(result.dreamModels, connectedDreamModels(connected).map(({ model, thinking }) => ({ model, reasoning: thinking })));
      assert.deepEqual(result.titleModels, resolveDefaultTitleModels({ connected }).map(({ provider, id, reasoning }) => ({
        model: `${provider}/${id}`, ...(reasoning && { reasoning }),
      })));
      assert.deepEqual(result.workers, defaultAllocation(connected).seats.workerMain.models);
      assert.deepEqual(result.lightWorkers, defaultAllocation(connected).seats.workerLight.models);
      assert.equal(readAllocation({ env: options.env, connected }).stored, null);
      assert.deepEqual(await auxiliaryStatus(options), result);
      assert.equal(existsSync(config), false);
      assert.equal(existsSync(workers), false);
      assert.equal(existsSync(root), false);
    });
  }
}

test('disabled providers never enter; JSONC, manual settings and worker rules survive', async (t) => {
  const { options, root, config, workers } = fixture(t, process.platform, ['agy', 'openai-codex']);
  mkdirSync(root);
  const manual = JSON.stringify({ seats: { workerMain: { models: [{ model: 'openai-codex/custom', effort: 'high' }] } }, rules: [{ kind: 'note', text: 'keep' }] });
  writeFileSync(workers, manual);
  const original = `{// stay here\n"providers":{"disabled":["agy"]},"memory":{"dream":{"models":["openai-codex/custom"],"min_hours_between":14}},}`;
  writeFileSync(config, original);
  const result = await configureAuxiliary(options);
  assert.equal(result.done, true);
  assert.deepEqual(result.connectedProviders, ['openai-codex']);
  assert.equal(result.dreamModels[0].model, 'openai-codex/custom');
  assert.ok(result.titleModels.every(({ model }) => model.startsWith('openai-codex/')));
  assert.equal(readFileSync(workers, 'utf8'), manual);
  assert.match(readFileSync(config, 'utf8'), /stay here[\s\S]+min_hours_between":\s*14/);
});

test('changing connected providers changes the effective defaults; neither worker pool may be unusable', async (t) => {
  const { options, root, workers } = fixture(t, process.platform, ['anthropic']);
  const before = await configureAuxiliary(options);
  const after = await auxiliaryStatus({ ...options, connectedProviders: ['openai-codex'] });
  for (const key of ['dreamModels', 'titleModels', 'workers', 'lightWorkers']) {
    assert.notDeepEqual(before[key], after[key]);
    assert.ok(after[key].every(({ model }) => model.startsWith('openai-codex/')));
  }
  mkdirSync(root);
  for (const seat of ['workerMain', 'workerLight']) {
    const manual = JSON.stringify({ seats: { [seat]: { models: [{ model: 'agy/main/custom' }] } } });
    writeFileSync(workers, manual);
    assert.equal((await configureAuxiliary(options)).done, false);
    assert.equal(readFileSync(workers, 'utf8'), manual);
  }
});

test('explicit unavailable model, empty array, and invalid settings are not replaced', async (t) => {
  const { root, config, options } = fixture(t);
  mkdirSync(root);
  for (const text of ['{"titles":', '{"memory":{"dream":{"models":[]}},"titles":{"models":["agy/main/custom"]}}']) {
    writeFileSync(config, text);
    assert.equal((await configureAuxiliary(options)).done, false);
    assert.equal(readFileSync(config, 'utf8'), text);
    assert.equal((await smokeAuxiliary(options)).done, false);
  }
});

test('the active profile wins over base settings, without changing either or disabling memory', async (t) => {
  const { options, root, config } = fixture(t);
  options.env.RUBATO_PROFILE = 'work';
  mkdirSync(root);
  const original = JSON.stringify({
    memory: { enabled: false, dream: { models: ['agy/main/other'] } },
    profiles: { work: { '[senpi]': { memory: { dream: { models: ['openai-codex/custom'] } } } } },
    titles: { models: ['openai-codex/title'] },
  });
  writeFileSync(config, original);
  const result = await configureAuxiliary(options);
  assert.equal(result.done, true);
  assert.equal(result.dreamModels[0].model, 'openai-codex/custom');
  assert.equal(readFileSync(config, 'utf8'), original);
});

test('no connection, no configuration', async (t) => {
  const { root, options } = fixture(t, process.platform, []);
  assert.equal((await configureAuxiliary(options)).done, false);
  assert.equal(existsSync(root), false);
});

function engine(env) {
  const cli = join(env.RUBATO_PI_ENGINE_DIR, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js');
  const providers = join(env.RUBATO_PI_ENGINE_DIR, 'rubato-features/child-runtime/provider-extension.mjs');
  for (const file of [cli, providers]) mkdirSync(dirname(file), { recursive: true });
  writeFileSync(providers, '');
  writeFileSync(cli, String.raw`
    const args = process.argv;
    if (!['--no-tools', '--no-extensions', '--no-context-files'].every(flag => args.includes(flag))) process.exit(2);
    if (args.includes('--no-session')) {
      let prompt = '';
      process.stdin.on('data', chunk => { prompt += chunk; });
      process.stdin.on('end', () => console.log(process.env.BAD_TITLE ? '<title>none</title>' :
        prompt.includes('</title>') ? '<title>CSV Export</title>' : 'CSV Export'));
    } else if (args.at(-1).includes('# Session sample')) {
      console.log(JSON.stringify({ project: [{ question: 'Which format?', answer: 'CSV' }] }));
    } else {
      console.log(process.env.BAD_RECORD ? 'SKIP: not useful' : 'WRITE decisions/export.md\nREASON: Format\n---\ndescription: Format\n---\n## Conclusion\n- CSV');
    }
  `);
}

test('real CLI captures into a disposable store, title parser rejects none, no record is a failed dream', async (t) => {
  const { home, root, options } = fixture(t);
  engine(options.env);
  const status = await configureAuxiliary(options);
  const result = await smokeAuxiliary(options);
  assert.equal(result.done, true, JSON.stringify(result));
  assert.deepEqual(result.dream.models, Array(2).fill(status.dreamModels[0].model));
  assert.equal(result.dream.records, 1);
  assert.deepEqual(result.title, { done: true, title: 'CSV Export', model: status.titleModels[0].model });
  options.env.BAD_RECORD = options.env.BAD_TITLE = '1';
  const rejected = await smokeAuxiliary(options);
  assert.equal(rejected.done, false);
  assert.equal(rejected.dream.error, 'no-valid-record');
  assert.equal(rejected.title.done, false);
  assert.equal(existsSync(join(root, 'memory')), false);
  assert.ok(!readdirSync(home).some((name) => name.startsWith('rubato-dream-probe-')));
});

test('opt-in real inference on an isolated Codex profile', { skip: process.env.RUBATO_AUXILIARY_LIVE !== '1' }, async (t) => {
  const { home, options } = fixture(t);
  const agent = join(home, '.rubato-pi', 'agent');
  mkdirSync(agent, { recursive: true });
  copyFileSync(join(process.env.HOME ?? process.env.USERPROFILE, '.rubato-pi', 'agent', 'auth.json'), join(agent, 'auth.json'));
  options.env.RUBATO_PI_ENGINE_DIR = process.env.RUBATO_PI_ENGINE_DIR;
  assert.equal((await configureAuxiliary(options)).done, true);
  const result = await smokeAuxiliary(options);
  t.diagnostic(JSON.stringify(result));
  assert.equal(result.done, true);
});
