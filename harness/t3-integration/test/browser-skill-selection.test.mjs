import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installLeadSkills, leadSkillSources } from '../agy-lead.mjs';
import { loadSkillEntries } from '../../rubato-pi/src/skills-section.mjs';
import { filterBrowserSkills, replaceSystemPrompt } from '../../rubato-pi/src/system-prompt.mjs';
import { detectBlockedGuiCommand } from '../../pi-runtime/features/tool-policy/gui-command-guard.mjs';

test('browser selection controls both skill sources and direct CLI calls across switches', async t => {
  const home = mkdtempSync(join(tmpdir(), 'browser-selection-'));
  const old = process.env.RUBATO_BROWSER_AGENT_CONFIG;
  t.after(() => {
    if (old === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
    else process.env.RUBATO_BROWSER_AGENT_CONFIG = old;
    rmSync(home, { recursive: true, force: true });
  });
  const config = process.env.RUBATO_BROWSER_AGENT_CONFIG = join(home, 'config.json');
  const dir = join(home, '.agents', 'skills', 'ego-browser');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: ego-browser\ndescription: prefer ego\n---\n');
  for (const name of ['aside', 'ordinary']) {
    const path = join(home, '.agents', 'skills', name);
    mkdirSync(path);
    writeFileSync(join(path, 'SKILL.md'), `---\nname: ${name}\ndescription: test\n---\n`);
  }
  const listing = '<available_skills><skill><name>ego-browser</name></skill><skill><name>aside</name></skill></available_skills>';
  for (const backend of [undefined, 'aside', 'ego', 'aside']) {
    if (backend) writeFileSync(config, JSON.stringify({ backend }));
    const enabled = backend !== 'aside';
    const skillDirs = [{ dir: join(home, '.agents', 'skills'), source: 'agents' }];
    const expected = enabled ? 'ego-browser' : 'aside';
    const other = enabled ? 'aside' : 'ego-browser';
    assert.deepEqual(loadSkillEntries(skillDirs).map(s => s.name), [expected, 'ordinary']);
    for (const role of ['lead', 'companion']) {
      const prompt = replaceSystemPrompt('', role, { skillDirs, loadRolePrompt: () => 'test' });
      assert.ok(prompt.includes(`["${expected}",`), role);
      assert.ok(!prompt.includes(`["${other}",`), role);
      assert.ok(prompt.includes('["ordinary",'));
    }
    assert.equal(filterBrowserSkills(listing).includes('ego-browser'), enabled);
    assert.equal(filterBrowserSkills(listing).includes('aside'), !enabled);
    assert.equal((await leadSkillSources(home)).some(([name]) => name === 'aside'), !enabled);
    assert.equal((await leadSkillSources(home)).some(([name]) => name === 'ego-browser'), enabled);
    for (const cmd of ['ego-browser skill', 'ego-browser nodejs', '/usr/bin/ego-browser.exe nodejs']) {
      assert.equal(Boolean(detectBlockedGuiCommand(cmd)), !enabled);
    }
    assert.equal(Boolean(detectBlockedGuiCommand('aside exec')), enabled);
  }
});

test('installLeadSkills removes managed inactive browser skill symlinks on switch while keeping user-owned ones', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'browser-agy-switch-'));
  const old = process.env.RUBATO_BROWSER_AGENT_CONFIG;
  t.after(() => {
    if (old === undefined) delete process.env.RUBATO_BROWSER_AGENT_CONFIG;
    else process.env.RUBATO_BROWSER_AGENT_CONFIG = old;
    rmSync(home, { recursive: true, force: true });
  });
  const config = process.env.RUBATO_BROWSER_AGENT_CONFIG = join(home, 'config.json');
  const userEgo = join(home, '.agents', 'skills', 'ego-browser');
  mkdirSync(userEgo, { recursive: true });
  writeFileSync(join(userEgo, 'SKILL.md'), '---\nname: ego-browser\ndescription: ego\n---\n');
  const dest = join(home, '.gemini', 'config', 'skills');

  writeFileSync(config, JSON.stringify({ backend: 'aside' }));
  await installLeadSkills(home);
  assert.ok(lstatSync(join(dest, 'aside')).isSymbolicLink());
  assert.equal(existsSync(join(dest, 'ego-browser')), false);

  writeFileSync(config, JSON.stringify({ backend: 'ego' }));
  const toEgo = await installLeadSkills(home);
  assert.deepEqual(toEgo.removed, ['aside']);
  assert.equal(existsSync(join(dest, 'aside')), false);
  assert.ok(lstatSync(join(dest, 'ego-browser')).isSymbolicLink());

  // External user-owned symlink for inactive skill must be preserved.
  const externalAside = join(home, 'custom-aside');
  mkdirSync(externalAside, { recursive: true });
  symlinkSync(externalAside, join(dest, 'aside'));
  const stayEgo = await installLeadSkills(home);
  assert.deepEqual(stayEgo.removed, []);
  assert.equal(readlinkSync(join(dest, 'aside')), externalAside);

  // Switching back to Aside removes the managed ego-browser link and preserves external aside.
  writeFileSync(config, JSON.stringify({ backend: 'aside' }));
  const backToAside = await installLeadSkills(home);
  assert.deepEqual(backToAside.removed, ['ego-browser']);
  assert.equal(existsSync(join(dest, 'ego-browser')), false);
  assert.equal(readlinkSync(join(dest, 'aside')), externalAside);
});
