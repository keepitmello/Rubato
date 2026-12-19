import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyImport } from '../src/onboarding/import-apply.mjs';
import { loadSkillEntries } from '../../rubato-pi/src/skills-section.mjs';
import { loadUserAgents } from '../../rubato-pi/src/system-prompt.mjs';
import { installLeadAgent, LEAD_AGENT } from '../agy-lead.mjs';
import { registerUserMcpServers } from '../../scripts/control/workflow-mcp.mjs';
import { McpProducerRegistry } from '../../pi-runtime/features/mcp-producers/registry.mjs';

const read = file => readFileSync(file, 'utf8');
function put(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, { mode: 0o700 });
  return file;
}
const skill = name => `---\nname: ${name}\ndescription: Fixture skill\n---\nRead references/page.md and local.txt`;
function fixture(t, platform = 'darwin') {
  const home = mkdtempSync(join(tmpdir(), 'apply-import-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const env = platform === 'win32' ? { USERPROFILE: home } : { HOME: home };
  const ctx = { env, platform, harnessDir: join(home, 'harness') };
  const source = put(join(home, '.claude', 'CLAUDE.md'), 'original');
  const root = join(home, '.rubato');
  const skills = join(home, '.rubato-pi', 'agent', 'skills');
  const apply = (kind, content, extra = {}, optimized = {}) => {
    const item = { id: kind, name: 'example', kind, path: source, ...extra };
    return applyImport(item, { id: item.id, content, summary: '', ...optimized }, ctx);
  };
  return { ctx, home, root, skills, source, apply };
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: preserve existing instructions, back up and append each selected rule once`, async t => {
    const { root, home, ctx, source, apply } = fixture(t, platform);
    const agents = put(join(root, 'AGENTS.md'), 'Mine\r\n');
    assert.equal((await apply('instruction', 'My rule')).status, 'imported');
    assert.equal((await apply('instruction', 'New wording')).status, 'skipped');
    assert.equal((await apply('preference', 'My rule')).status, 'skipped');
    assert.equal((await apply('preference', 'Short answers')).status, 'imported');
    const backups = readdirSync(root).filter(name => name.endsWith('.bak')).map(name => read(join(root, name)));
    assert.equal(backups.length, 2);
    assert.ok(backups.includes('Mine\r\n'));
    assert.equal(read(source), 'original');
    const text = loadUserAgents({ env: { ...ctx.env, RUBATO_HOME: root } });
    assert.match(text, /^Mine\r\n[^]*My rule[^]*Short answers$/);
    assert.equal(read(agents).trim(), text);
    put(join(root, 'lead-system-prompt.md'), 'Fixture');
    await installLeadAgent(home, ctx.harnessDir, { env: ctx.env, skillsDir: join(ctx.harnessDir, 'skills') });
    assert.ok(read(join(home, '.gemini', 'config', 'agents', `${LEAD_AGENT}.md`)).includes(text));
  });

  test(`${platform}: optimized skill is visible to native loader, resources are private copies`, async t => {
    const { home, ctx, skills, apply } = fixture(t, platform);
    const dir = join(home, '.codex', 'skills', 'example');
    const path = put(join(dir, 'SKILL.md'), 'old');
    put(join(dir, 'references', 'page.md'), 'reference');
    put(join(dir, 'local.txt'), 'local');
    put(join(dir, 'scripts', 'run.sh'), 'script');
    put(join(dir, 'scripts', '.env'), 'secret');
    put(join(dir, 'scripts', 'nested', 'SKILL.md'), 'not a resource');
    put(join(dir, 'unrelated.txt'), 'unrelated');
    symlinkSync(join(home, '.claude'), join(dir, 'scripts', 'link'), 'junction');
    assert.deepEqual(await apply('skill', skill('other-name'), { path }), { status: 'imported', name: 'other-name' });
    const dest = join(skills, 'other-name');
    assert.equal(read(join(dest, 'SKILL.md')), `${skill('other-name')}\n`);
    assert.equal(read(path), 'old');
    assert.equal(read(join(dest, 'references', 'page.md')), 'reference');
    assert.equal(read(join(dest, 'local.txt')), 'local');
    assert.equal(read(join(dest, 'scripts', 'run.sh')), 'script');
    for (const name of ['scripts/link', 'scripts/.env', 'scripts/nested/SKILL.md', 'unrelated.txt']) {
      assert.equal(existsSync(join(dest, name)), false);
    }
    assert.deepEqual(loadSkillEntries([{ dir: skills, source: 'pi' }], { env: ctx.env })
      .map(({ name, description }) => [name, description]), [['other-name', 'Fixture skill']]);
    assert.equal((await apply('skill', skill('changed'), { path })).status, 'skipped');
    assert.deepEqual(readdirSync(skills), ['other-name']);
    assert.equal(existsSync(join(home, '.agents')), false);
  });

  test(`${platform}: only local stdio declaration reaches actual runtime registry; never echo credentials`, async t => {
    const { home, root, ctx, apply } = fixture(t, platform);
    const previous = '{"other":true,"mcpServers":{"original":{"command":"kept"}}}';
    const file = put(join(root, 'mcp.json'), previous);
    const mcp = { command: 'fixture', args: ['private'], env: { KEY: 'secret' }, disabled_tools: ['remove'] };
    const result = await apply('mcp', '{"command":"model","args":["wrong"]}', { mcp });
    assert.deepEqual(result, { status: 'imported', name: 'example' });
    const registry = new McpProducerRegistry({ registrationCwd: home });
    assert.deepEqual(registerUserMcpServers(registry, { env: ctx.env, cwd: home }).failed, []);
    const [entry, original] = registry.list();
    assert.equal(entry.command, 'fixture');
    assert.deepEqual(entry.args, mcp.args);
    assert.deepEqual(entry.env, mcp.env);
    assert.deepEqual(entry.excludeTools, ['remove']);
    assert.equal(original.command, 'kept');
    assert.equal(JSON.parse(read(file)).other, true);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal((await apply('mcp', '', { mcp: { command: 'changed' } })).status, 'skipped');
    const backups = readdirSync(root).filter(name => name.endsWith('.bak'));
    assert.equal(backups.length, 1);
    assert.equal(read(join(root, backups[0])), previous);
    put(file, '{"secret":broken');
    const failure = await apply('mcp', '', { mcp });
    assert.equal(failure.status, 'skipped');
    assert.ok(!JSON.stringify(failure).includes('secret'));
    assert.equal(read(file), '{"secret":broken');
  });
}

test('preserve bundled, shared and custom skill targets and keep optimized alias stable', async t => {
  const { ctx, home, skills, apply } = fixture(t);
  const path = put(join(home, '.agents', 'skills', 'example', 'SKILL.md'), skill('example'));
  const bundled = put(join(ctx.harnessDir, 'skills', 'example', 'SKILL.md'), 'built-in');
  assert.deepEqual(await apply('skill', skill('example'), { path }), { status: 'imported', name: 'example-rubato' });
  const custom = put(join(skills, 'example-rubato', 'SKILL.md'), 'custom');
  assert.equal((await apply('skill', skill('example'), { path })).status, 'skipped');
  assert.equal(read(path), skill('example'));
  assert.equal(read(bundled), 'built-in');
  assert.equal(read(custom), 'custom');
});

test('block linked targets, ancestors, invalid names, mismatched or skipped output and unsupported MCP', async t => {
  const { home, root, source, apply } = fixture(t);
  symlinkSync(dirname(source), root, 'junction');
  assert.equal((await apply('instruction', 'new')).status, 'skipped');
  assert.equal((await apply('mcp', '', { mcp: { command: 'fixture' } })).status, 'skipped');
  const path = put(join(home, '.agents', 'skills', 'example', 'SKILL.md'), skill('example'));
  mkdirSync(join(home, '.rubato-pi'));
  symlinkSync(join(home, '.agents'), join(home, '.rubato-pi', 'agent'), 'junction');
  assert.equal((await apply('skill', skill('example'), { path })).status, 'skipped');
  assert.equal((await apply('skill', skill('../override'), { path })).reason, 'invalid-skill');
  assert.equal((await apply('skill', 'missing header', { path })).reason, 'invalid-skill');
  assert.deepEqual(readdirSync(join(home, '.agents', 'skills')), ['example']);
  assert.deepEqual(readdirSync(dirname(source)), ['CLAUDE.md']);
  rmSync(root);
  mkdirSync(root);
  linkSync(source, join(root, 'AGENTS.md'));
  assert.equal((await apply('instruction', 'new')).status, 'skipped');
  if (process.platform !== 'win32') {
    symlinkSync(source, join(root, 'mcp.json'));
    assert.equal((await apply('mcp', '', { mcp: { command: 'fixture' } })).status, 'skipped');
    assert.equal(readFileSync(source, 'utf8'), 'original');
  }
  assert.equal((await apply('preference', 'new', {}, { skip: true })).reason, 'not-selected');
  assert.equal((await apply('preference', 'new', {}, { id: 'other' })).reason, 'not-selected');
  assert.equal((await apply('mcp', '', { mcp: { url: 'https://example.test' } })).reason, 'unsupported-mcp');
  assert.equal((await apply('mcp', '', { name: 'rubato-tools', mcp: { command: 'fixture' } })).reason, 'unsupported-mcp');
  assert.equal(read(source), 'original');
});
