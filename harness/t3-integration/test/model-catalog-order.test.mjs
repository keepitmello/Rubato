import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { homedir } from 'node:os';
import {
  CODEX_ULTRAFAST_MODEL_IDS,
  CURSOR_GROK_BASE_ID,
  availableProductModelIds,
} from '../../../packages/model-core/src/product-model-catalog.mjs';
import { deriveCustomModels } from '../../rubato-pi/src/custom-models.mjs';
import { applyAvailableModelPolicy } from '../../pi-runtime/features/providers/provider-switch.mjs';
import {
  MODEL_ORDER,
  applySelectionOptions,
  catalogForPicker,
  catalogSlugs,
  modelPickerLabel,
  modelSupportsFast,
  modelSupportsUltrafast,
  optionDescriptorsFor,
  serviceTierPrompts,
} from '../src/model-catalog-order.mjs';

// 현재 세대 xai/cursor 행은 카탈로그가 소유한다. 여기서 손으로 적으면 세대가 바뀔 때마다
// 이 테스트가 먼저 깨지고, 고치는 일은 값을 다시 베끼는 일이 된다.
const XAI_GROK = MODEL_ORDER.xai[0];
const CURSOR_GROK_FAST = `${CURSOR_GROK_BASE_ID}-high-fast`;
const CODEX_ORDER = MODEL_ORDER['openai-codex'];
const [CODEX_SOL, CODEX_DAYBREAK] = CODEX_ORDER;
// A picker Codex row without Ultrafast, which keeps the plain Fast toggle.
const CODEX_FAST_ONLY = CODEX_ORDER.find((id) => !CODEX_ULTRAFAST_MODEL_IDS.includes(id));
const CODEX_ASTRA = CODEX_ORDER.find((id) => id.includes('astra'));

test('T3 catalogue keeps the curated /model set and drops provider extras', () => {
  // 현재 세대 anthropic 행은 카탈로그가 소유한다.
  const [fable, opus] = MODEL_ORDER.anthropic;
  const models = [
    { provider: 'xai', id: XAI_GROK, name: 'Grok', reasoning: true, thinkingLevelMap: { xhigh: 'xhigh' }, api: 'openai-completions' },
    { provider: 'anthropic', id: opus, name: 'Claude Opus', reasoning: true, api: 'anthropic-messages' },
    { provider: 'anthropic', id: fable, name: 'Claude Fable', reasoning: true, thinkingLevelMap: { max: 'max' } },
    { provider: 'anthropic', id: 'claude-opus-4-7', name: 'Claude Opus 4.7', reasoning: true },
    { provider: 'openai-codex', id: CODEX_SOL, name: 'GPT-6 Sol', reasoning: true, thinkingLevelMap: { xhigh: 'xhigh', max: 'max' }, api: 'openai-codex-responses' },
    { provider: 'openai-codex', id: `${CODEX_DAYBREAK}-fast`, name: 'Daybreak Blue Fast', api: 'openai-codex-responses' },
    { provider: 'openai-codex', id: 'gpt-5.4', name: 'GPT-5.4', reasoning: true, api: 'openai-codex-responses' },
    { provider: 'cursor', id: CURSOR_GROK_BASE_ID, name: 'Grok' },
    { provider: 'cursor', id: CURSOR_GROK_FAST, name: 'Grok High Fast' },
    { provider: 'unknown-lab', id: 'secret', name: 'Secret' },
  ];
  const catalog = catalogForPicker(models);
  assert.deepEqual(catalog.map((item) => `${item.provider}/${item.id}`), [
    `openai-codex/${CODEX_SOL}`,
    `anthropic/${fable}`,
    `anthropic/${opus}`,
    `xai/${XAI_GROK}`,
    `cursor/${CURSOR_GROK_BASE_ID}`,
  ]);
  // 라벨 텍스트는 세대별 사실이다 — 세대가 바뀌면 사람이 한 번 확인한다.
  assert.equal(modelPickerLabel(catalog[1]), 'Fable 5.2');
  assert.equal(modelPickerLabel(catalog[3]), 'Grok 4.7');
  assert.equal(modelPickerLabel(catalog[4]), 'Grok 4.7 fast');
  // 앞은 Codex 전부 + anthropic 첫 행이다 — provider 경계가 계약이다.
  assert.deepEqual(catalogSlugs().slice(0, CODEX_ORDER.length + 1), [
    ...CODEX_ORDER.map((id) => `openai-codex/${id}`),
    `anthropic/${MODEL_ORDER.anthropic[0]}`,
  ]);
});

test('T3 catalogue keeps the current model even when it is outside the curated set', () => {
  const models = [
    { provider: 'openai-codex', id: 'gpt-5.4', name: 'GPT-5.4' },
    { provider: 'xai', id: XAI_GROK, name: 'Grok' },
  ];
  const catalog = catalogForPicker(models, { provider: 'openai-codex', id: 'gpt-5.4' });
  assert.deepEqual(catalog.map((item) => `${item.provider}/${item.id}`), [
    'openai-codex/gpt-5.4',
    `xai/${XAI_GROK}`,
  ]);
});

test('reasoning models expose effort, and fast-capable models expose Fast', () => {
  const sol = optionDescriptorsFor({
    provider: 'openai-codex',
    id: CODEX_FAST_ONLY,
    reasoning: true,
    thinkingLevelMap: { xhigh: 'xhigh', max: 'max' },
    api: 'openai-codex-responses',
  });
  assert.deepEqual(sol.optionDescriptors.map((item) => item.id), ['reasoningEffort', 'fastMode']);
  assert.deepEqual(sol.optionDescriptors[0].options.map((item) => item.id), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(sol.optionDescriptors[0].currentValue, 'medium');
  assert.equal(sol.optionDescriptors[1].type, 'boolean');

  const fable = optionDescriptorsFor({
    provider: 'anthropic',
    id: 'claude-fable-5-1',
    reasoning: true,
    thinkingLevelMap: { max: 'max' },
  });
  assert.deepEqual(fable.optionDescriptors.map((item) => item.id), ['reasoningEffort']);
  assert.equal(modelSupportsFast({ provider: 'anthropic', id: 'claude-opus-5-5', api: 'anthropic-messages' }), true);
  assert.equal(modelSupportsFast({ provider: 'anthropic', id: 'claude-fable-5-1', api: 'anthropic-messages' }), false);
  assert.equal(modelSupportsFast({ provider: 'anthropic', id: 'claude-fable-5-2', api: 'anthropic-messages' }), true);
  assert.equal(modelSupportsFast({ provider: 'anthropic', id: 'claude-fable-5-2-sub', api: 'anthropic-messages' }), true);
});

for (const family of ['opus', 'sonnet']) {
  test(`${family} 5.6 offers all adaptive efforts but no Fast toggle on any Anthropic account`, () => {
    for (const suffix of ['', '-sub', '-sub2']) {
      const model = { provider: 'anthropic', id: `claude-${family}-5-6${suffix}`, api: 'anthropic-messages',
        reasoning: true, thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: 'max' } };
      assert.equal(modelSupportsFast(model), false, model.id);
      assert.equal(modelSupportsFast({ ...model, id: `claude-${family}-5-5${suffix}` }), family === 'opus');
      const { optionDescriptors } = optionDescriptorsFor(model);
      assert.deepEqual(optionDescriptors.map((item) => item.id), ['reasoningEffort']);
      assert.deepEqual(optionDescriptors[0].options.map((item) => item.id), ['low', 'medium', 'high', 'xhigh', 'max']);
      assert.equal(optionDescriptors[0].currentValue, 'medium');
    }
  });
}

test('the effort picker starts where the engine will run the model', () => {
  const sonnet = { provider: 'anthropic', id: 'claude-sonnet-5-5', reasoning: true };
  const effort = (item) => optionDescriptorsFor(item).optionDescriptors[0];
  const high = effort({ ...sonnet, startThinkingLevel: 'high' });
  assert.equal(high.currentValue, 'high');
  assert.deepEqual(high.options.filter((option) => option.isDefault).map((option) => option.id), ['high']);
  // A level the model does not offer meets the next one up, else the next one down, as Pi clamps it.
  assert.equal(effort({ ...sonnet, startThinkingLevel: 'xhigh' }).currentValue, 'high');
  assert.equal(effort({ ...sonnet, startThinkingLevel: 'minimal' }).currentValue, 'low');
  // An engine that does not report it keeps medium.
  assert.equal(effort(sonnet).currentValue, 'medium');
  assert.equal(effort({ ...sonnet, startThinkingLevel: 'bogus' }).currentValue, 'medium');
});

test('an Ultrafast model gets one Speed select instead of the Fast toggle, off by default', () => {
  const [sol] = CODEX_ULTRAFAST_MODEL_IDS;
  const item = { provider: 'openai-codex', id: sol, reasoning: true, api: 'openai-codex-responses' };
  assert.equal(modelSupportsUltrafast(item), true);
  assert.equal(modelSupportsUltrafast({ ...item, id: `${sol}-sub` }), true);
  assert.equal(modelSupportsUltrafast({ ...item, id: 'gpt-6.2-astra' }), false);
  assert.equal(modelSupportsUltrafast({ ...item, api: 'openai-responses' }), false);
  const descriptors = optionDescriptorsFor(item).optionDescriptors;
  assert.deepEqual(descriptors.map((descriptor) => descriptor.id), ['reasoningEffort', 'serviceTier']);
  const speed = descriptors[1];
  assert.equal(speed.type, 'select');
  assert.equal(speed.currentValue, 'default');
  // T3 reads Codex speed tiers by these labels for its trigger text.
  assert.deepEqual(speed.options.map(({ id, label }) => [id, label]), [['default', 'Normal'], ['priority', 'Fast'], ['ultrafast', 'Ultrafast']]);
  assert.equal(speed.options.find((option) => option.isDefault).id, 'default');
});

test('the service tier picked in T3 becomes only the Pi commands that move it there', () => {
  const engine = (state) => ({ supported: true, active: false, ultrafast: false, ultrafastSupported: true, ...state });
  assert.deepEqual(serviceTierPrompts(engine({}), 'ultrafast'), ['/ultrafast on']);
  assert.deepEqual(serviceTierPrompts(engine({ ultrafast: true }), 'ultrafast'), []);
  assert.deepEqual(serviceTierPrompts(engine({ ultrafast: true }), 'priority'), ['/fast on']);
  assert.deepEqual(serviceTierPrompts(engine({ ultrafast: true }), 'default'), ['/ultrafast off']);
  assert.deepEqual(serviceTierPrompts(engine({ active: true }), 'default'), ['/fast off']);
  assert.deepEqual(serviceTierPrompts(engine({}), 'default'), []);
  assert.deepEqual(serviceTierPrompts(engine({}), undefined), []);
  // A model Pi cannot serve fast is already off.
  assert.deepEqual(serviceTierPrompts({ supported: false }, 'ultrafast'), []);
  // A model without Ultrafast is never sent `/ultrafast`; the pick falls back to Normal.
  assert.deepEqual(serviceTierPrompts(engine({ ultrafastSupported: false, active: true }), 'ultrafast'), ['/fast off']);
  // An engine that predates the report never gets `/ultrafast`, which it would pass to the model as text.
  assert.deepEqual(serviceTierPrompts(undefined, 'ultrafast', undefined), ['/fast off']);
  assert.deepEqual(serviceTierPrompts(undefined, 'ultrafast', false), []);
  assert.deepEqual(serviceTierPrompts(undefined, 'priority', undefined), ['/fast on']);
  assert.deepEqual(serviceTierPrompts(undefined, 'priority', true), []);
});

test('T3 catalogue shows manual Anthropic account copies after all base models', () => {
  const [fable, opus] = MODEL_ORDER.anthropic;
  const catalog = catalogForPicker([
    { provider: 'anthropic', id: opus, name: 'Claude Opus', reasoning: true, api: 'anthropic-messages' },
    { provider: 'anthropic', id: `${opus}-sub`, name: 'Claude Opus [sub]', reasoning: true, api: 'anthropic-messages' },
    { provider: 'anthropic', id: fable, name: 'Claude Fable', reasoning: true, thinkingLevelMap: { max: 'max' } },
    { provider: 'anthropic', id: `${fable}-sub`, name: 'Claude Fable [sub]', reasoning: true, thinkingLevelMap: { max: 'max' } },
  ]);
  assert.deepEqual(catalog.map((item) => `${item.provider}/${item.id}`), [
    `anthropic/${fable}`,
    `anthropic/${opus}`,
    `anthropic/${fable}-sub`,
    `anthropic/${opus}-sub`,
  ]);
  assert.equal(modelPickerLabel(catalog[0]), 'Fable 5.2');
  assert.equal(modelPickerLabel(catalog[1]), 'Opus 5.6');
  assert.equal(modelPickerLabel(catalog[2]), 'Fable 5.2 [sub]');
  assert.equal(modelPickerLabel(catalog[3]), 'Opus 5.6 [sub]');
});

test('T3 catalogue exposes unified multi-account AGY models with Neon 4 / Neon 4 [sub] labels and reasoning effort', () => {
  const [fable, opus] = MODEL_ORDER.anthropic;
  const catalog = catalogForPicker([
    { provider: 'agy', id: 'sub2/gemini-4-neon', reasoning: true, thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }, startThinkingLevel: 'high', agyAccount: { primary: false, label: 'sub2' } },
    { provider: 'anthropic', id: opus, reasoning: true, api: 'anthropic-messages' },
    { provider: 'agy', id: 'sub/gemini-4-neon', reasoning: true, thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }, startThinkingLevel: 'high', agyAccount: { primary: false, label: 'sub' } },
    { provider: 'agy', id: 'main/gemini-4-neon', reasoning: true, thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }, startThinkingLevel: 'high', agyAccount: { primary: true, label: null } },
    { provider: 'agy', id: 'main/gemini-4-argon', reasoning: true, thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high' }, startThinkingLevel: 'medium', agyAccount: { primary: true, label: null } },
    { provider: 'anthropic', id: `${opus}-sub`, reasoning: true, api: 'anthropic-messages' },
    { provider: 'anthropic', id: fable, reasoning: true },
  ]);
  assert.deepEqual(catalog.map((item) => [`${item.provider}/${item.id}`, item.name]), [
    [`anthropic/${fable}`, 'Fable 5.2'],
    [`anthropic/${opus}`, 'Opus 5.6'],
    ['agy/main/gemini-4-neon', 'Neon 4'],
    ['agy/main/gemini-4-argon', 'Argon 4'],
    [`anthropic/${opus}-sub`, 'Opus 5.6 [sub]'],
    ['agy/sub/gemini-4-neon', 'Neon 4 [sub]'],
    ['agy/sub2/gemini-4-neon', 'Neon 4 [sub2]'],
  ]);
  const neon = catalog.find((item) => item.id === 'main/gemini-4-neon');
  assert.deepEqual(neon.capabilities.optionDescriptors.map((d) => d.id), ['reasoningEffort']);
  assert.equal(neon.capabilities.optionDescriptors[0].currentValue, 'high');
  assert.deepEqual(neon.capabilities.optionDescriptors[0].options.map((o) => o.id), ['low', 'medium', 'high', 'xhigh']);
  assert.equal(neon.capabilities.optionDescriptors[0].options.at(-1).label, 'Extra High');
  const argon = catalog.find((item) => item.id === 'main/gemini-4-argon');
  assert.deepEqual(argon.capabilities.optionDescriptors[0].options.map((o) => o.id), ['low', 'medium', 'high']);
});

test('selection options map T3 TraitsPicker ids onto Pi thinking and the service tier', () => {
  assert.deepEqual(applySelectionOptions([
    { id: 'reasoningEffort', value: 'xhigh' },
    { id: 'fastMode', value: true },
  ]), { thinking: 'xhigh', tier: 'priority', fast: true });
  assert.deepEqual(applySelectionOptions([{ id: 'fastMode', value: false }]), { thinking: undefined, tier: 'default', fast: false });
  assert.deepEqual(applySelectionOptions([{ id: 'thinking', value: 'high' }]), { thinking: 'high', tier: undefined, fast: undefined });
  assert.deepEqual(applySelectionOptions([{ id: 'serviceTier', value: 'priority' }]), { thinking: undefined, tier: 'priority', fast: true });
  assert.deepEqual(applySelectionOptions([{ id: 'serviceTier', value: 'ultrafast' }]), { thinking: undefined, tier: 'ultrafast', fast: false });
  assert.deepEqual(applySelectionOptions([{ id: 'serviceTier', value: 'default' }]), { thinking: undefined, tier: 'default', fast: false });
  assert.throws(() => applySelectionOptions([{ id: 'unknown', value: 'x' }]), /Unsupported Pi option/);
});

test('T3 catalogue never lists the OpenAI API provider, even as the current model', () => {
  const models = [
    { provider: 'openai', id: CODEX_ASTRA, name: 'Astra', api: 'openai-responses' },
    { provider: 'openai-codex', id: CODEX_ASTRA, name: 'Astra', api: 'openai-codex-responses' },
    { provider: 'xai', id: XAI_GROK, name: 'Grok' },
  ];
  const catalog = catalogForPicker(models, { provider: 'openai', id: CODEX_ASTRA });
  assert.deepEqual(catalog.map((item) => `${item.provider}/${item.id}`), [
    `openai-codex/${CODEX_ASTRA}`,
    `xai/${XAI_GROK}`,
  ]);
});

test('T3 catalogue lists a custom model registered on top of a catalog row', () => {
  const base = { provider: 'anthropic', id: MODEL_ORDER.anthropic[1], name: 'Base', reasoning: true, api: 'anthropic-messages' };
  const custom = deriveCustomModels([base], [{ id: 'claude-custom-9', baseId: base.id, name: 'Custom 9' }]);
  const picked = catalogForPicker([base, ...custom]);
  assert.deepEqual(picked.map((item) => item.id), [base.id, 'claude-custom-9']);
  assert.equal(picked[1].name, 'Custom 9');
});

test('opengateway and nanogpt custom models survive stock Pi modelFromJson stripping and yield to upstream', async () => {
  const ogEco = MODEL_ORDER.opengateway[1];
  const ngBase = MODEL_ORDER.nanogpt[0];
  const customModels = {
    opengateway: [
      { id: 'deepseek/deepseek-v4.1-flash-custom', baseId: ogEco, name: 'Flash Custom' },
      { id: ogEco, baseId: ogEco, name: 'Stale Custom Eco' },
    ],
    nanogpt: [
      { id: 'z-ai/glm-5.4-preview', baseId: ngBase, name: 'GLM 5.4 Preview' },
    ],
  };
  const piCoreDir = path.join(homedir(), '.rubato-pi', 'pi', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'core');
  let composed = [
    { provider: 'opengateway', id: ogEco, name: 'v4.1 Flash Eco', reasoning: true, customModel: true },
    { provider: 'opengateway', id: 'deepseek/deepseek-v4.1-flash-custom', name: 'Flash Custom', reasoning: true },
    { provider: 'nanogpt', id: 'z-ai/glm-5.4-preview', name: 'GLM 5.4 Preview', reasoning: true },
    { provider: 'opengateway', id: 'unlisted/extra', name: 'Extra', reasoning: true },
  ];
  let dir;
  try {
    if (existsSync(path.join(piCoreDir, 'model-config.js')) && existsSync(path.join(piCoreDir, 'provider-composer.js'))) {
      const { ModelConfig } = await import(path.join(piCoreDir, 'model-config.js'));
      const { composeModelProvider } = await import(path.join(piCoreDir, 'provider-composer.js'));
      dir = mkdtempSync(path.join(tmpdir(), 'og-custom-e2e-'));
      const modelsPath = path.join(dir, 'models.json');
      writeFileSync(modelsPath, JSON.stringify({
        providers: {
          opengateway: {
            name: 'OpenGateway',
            baseUrl: 'https://apis.opengateway.ai/v1',
            api: 'openai-completions',
            apiKey: '$OPENGATEWAY_API_KEY',
            authHeader: true,
            models: [
              { id: ogEco, name: 'Stale Custom Eco', customModel: true, reasoning: true, input: ['text', 'image'], contextWindow: 1_000_000, maxTokens: 384_000 },
              { id: 'deepseek/deepseek-v4.1-flash-custom', name: 'Flash Custom', customModel: true, reasoning: true, input: ['text', 'image'], contextWindow: 1_000_000, maxTokens: 384_000 },
              { id: 'unlisted/extra', name: 'Extra', reasoning: true, input: ['text'], contextWindow: 128_000, maxTokens: 16_384 },
            ],
          },
          nanogpt: {
            name: 'NanoGPT',
            baseUrl: 'https://api.nano-gpt.com/api/v1',
            api: 'openai-completions',
            apiKey: '$NANOGPT_API_KEY',
            authHeader: true,
            models: [
              { id: ngBase, name: 'GLM 5.3 Uncensored', reasoning: true, input: ['text'], contextWindow: 1_048_576, maxTokens: 131_072 },
              { id: 'z-ai/glm-5.4-preview', name: 'GLM 5.4 Preview', customModel: true, reasoning: true, input: ['text'], contextWindow: 1_048_576, maxTokens: 131_072 },
            ],
          },
        },
      }));
      const cfg = await ModelConfig.load(modelsPath);
      composed = [
        ...composeModelProvider('opengateway', undefined, cfg, undefined).getModels(),
        ...composeModelProvider('nanogpt', undefined, cfg, undefined).getModels(),
      ];
      assert.equal(composed.find((m) => m.id === 'deepseek/deepseek-v4.1-flash-custom').customModel, undefined);
    }

    const picked = catalogForPicker(composed, null, { customModels });
    assert.deepEqual(
      picked.map((item) => `${item.provider}/${item.id}`),
      [
        `opengateway/${ogEco}`,
        'opengateway/deepseek/deepseek-v4.1-flash-custom',
        ...(composed.some((m) => m.provider === 'nanogpt' && m.id === ngBase) ? [`nanogpt/${ngBase}`] : []),
        'nanogpt/z-ai/glm-5.4-preview',
      ],
    );
    const ecoRow = picked.find((item) => item.id === ogEco);
    const ogCustom = picked.find((item) => item.id === 'deepseek/deepseek-v4.1-flash-custom');
    const ngCustom = picked.find((item) => item.id === 'z-ai/glm-5.4-preview');
    assert.equal(ecoRow.customModel, undefined);
    assert.equal(ecoRow.name, 'v4.1 Flash Eco');
    assert.equal(ogCustom.customModel, true);
    assert.equal(ogCustom.name, 'Flash Custom');
    assert.equal(ngCustom.customModel, true);
    assert.equal(ngCustom.name, 'GLM 5.4 Preview');

    const customLookup = new Map(Object.entries(customModels).map(([p, list]) => [p, new Map(list.map((e) => [e.id, e]))]));
    const engineAvailable = applyAvailableModelPolicy(composed, new Set(), customLookup);
    assert.deepEqual(
      availableProductModelIds(engineAvailable),
      [
        `opengateway/${ogEco}`,
        ...(composed.some((m) => m.provider === 'nanogpt' && m.id === ngBase) ? [`nanogpt/${ngBase}`] : []),
        'opengateway/deepseek/deepseek-v4.1-flash-custom',
        'nanogpt/z-ai/glm-5.4-preview',
      ],
    );
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});
