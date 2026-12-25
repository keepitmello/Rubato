import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { installLeadAgent } from '../agy-lead.mjs';
import { createPromptsService, handlePromptsRequest } from '../src/prompts/service.mjs';

const promptsDir = fileURLToPath(new URL('../../prompts', import.meta.url));

async function setup(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-prompts-svc-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const rubatoHome = path.join(home, '.rubato');
  const revealed = [];
  const service = createPromptsService({
    home,
    rubatoHome,
    promptsDir,
    env: {},
    revealFile: async (filePath) => { revealed.push(filePath); },
  });
  return { home, rubatoHome, revealed, service };
}

test('prompts service reads default lead prompt and empty AGENTS.md initially', async (t) => {
  const { service, rubatoHome } = await setup(t);
  const state = await service.state();
  assert.equal(state.agents.path, path.join(rubatoHome, 'AGENTS.md'));
  assert.equal(state.agents.exists, false);
  assert.equal(state.agents.text, '');
  assert.equal(state.lead.path, path.join(rubatoHome, 'lead-system-prompt.md'));
  assert.equal(state.lead.isCustom, false);
  assert.equal(state.lead.text, state.lead.defaultText);
  const builtLead = await readFile(path.join(promptsDir, '.build', 'lead.pi.md'), 'utf8');
  assert.equal(state.lead.defaultText, builtLead.replace(/^<!--[^\n]*-->\s*/, '').trim());
});

test('saving and clearing AGENTS.md updates disk and syncs installed agy lead agent', async (t) => {
  const { home, rubatoHome, service } = await setup(t);
  await installLeadAgent(home, promptsDir, { env: {}, rubatoHome });
  const leadAgentFile = path.join(home, '.gemini', 'config', 'agents', 'rubato-lead.md');

  const saved = await service.saveAgents('Always run bun test first.');
  assert.equal(saved.agents.exists, true);
  assert.equal(saved.agents.text, 'Always run bun test first.');
  assert.equal(await readFile(path.join(rubatoHome, 'AGENTS.md'), 'utf8'), 'Always run bun test first.');
  assert.match(await readFile(leadAgentFile, 'utf8'), /<user_instructions source="~\/\.rubato\/AGENTS\.md">\nAlways run bun test first\.\n<\/user_instructions>/);

  const cleared = await service.saveAgents('   \n');
  assert.equal(cleared.agents.exists, false);
  assert.equal(cleared.agents.text, '');
  assert.doesNotMatch(await readFile(leadAgentFile, 'utf8'), /<user_instructions/);
});

test('saving and resetting lead system prompt toggles custom override and syncs agy lead', async (t) => {
  const { home, rubatoHome, service } = await setup(t);
  await installLeadAgent(home, promptsDir, { env: {}, rubatoHome });
  const leadAgentFile = path.join(home, '.gemini', 'config', 'agents', 'rubato-lead.md');

  const custom = await service.saveLead('# Custom Lead\nKeep answers concise.');
  assert.equal(custom.lead.isCustom, true);
  assert.equal(custom.lead.text, '# Custom Lead\nKeep answers concise.');
  assert.notEqual(custom.lead.text, custom.lead.defaultText);
  const agyCustom = await readFile(leadAgentFile, 'utf8');
  assert.match(agyCustom, /# Custom Lead/);
  assert.match(agyCustom, /# Here/);

  const reset = await service.resetLead();
  assert.equal(reset.lead.isCustom, false);
  assert.equal(reset.lead.text, reset.lead.defaultText);
  const agyReset = await readFile(leadAgentFile, 'utf8');
  assert.doesNotMatch(agyReset, /# Custom Lead/);
  const baseText = (await readFile(path.join(promptsDir, 'base.pi.md'), 'utf8')).trim();
  assert.ok(agyReset.includes(baseText));
});

test('openAgents creates AGENTS.md when absent and reveals it', async (t) => {
  const { rubatoHome, revealed, service } = await setup(t);
  const result = await service.openAgents();
  const expected = path.join(rubatoHome, 'AGENTS.md');
  assert.equal(result.path, expected);
  assert.deepEqual(revealed, [expected]);
  assert.equal(await readFile(expected, 'utf8'), '');
});

test('HTTP handler validates methods, empty lead prompt, and actions', async (t) => {
  const { service } = await setup(t);
  const getRes = await handlePromptsRequest(service, new Request('http://local/rubato/prompts/state', { method: 'GET' }));
  assert.equal(getRes.status, 405);

  const emptyLead = await handlePromptsRequest(
    service,
    new Request('http://local/rubato/prompts/save-lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    }),
  );
  assert.equal(emptyLead.status, 400);
  assert.equal((await emptyLead.json()).error.code, 'empty');

  const ok = await handlePromptsRequest(
    service,
    new Request('http://local/rubato/prompts/save-agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Rule A' }),
    }),
  );
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).agents.text, 'Rule A');
});
