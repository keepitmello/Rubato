import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leadSkillSources } from '../agy-lead.mjs';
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
    const enabled = backend === 'ego';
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
