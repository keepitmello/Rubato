import assert from 'node:assert/strict';
import test from 'node:test';
import { scanTestSource } from './check-no-prose-tests.mjs';

test('flags regex and literal phrase assertions on repo prompt and skill markdown', () => {
  const bad = [
    "test('bad prose check', () => {",
    "  const skill = readFileSync(path.join(skillsDir, 'model-guide/SKILL.md'), 'utf8');",
    "  assert.match(skill, /never use raw emojis/i);",
    "  assert.ok(skill.includes('exact phrase'));",
    "});",
    "test('bad inline check', () => {",
    "  expect(readFileSync(join(import.meta.dir, persona), 'utf8')).toContain('$PROMPTING_STANDARD');",
    "});",
  ].join('\n');
  const violations = scanTestSource(bad);
  assert.equal(violations.length, 3);
});

test('allows structural composition, hash integrity, and temp fixture tests', () => {
  const good = [
    "test('composition includes bundled piece verbatim', () => {",
    "  const defaultText = readFileSync(path.join(defaultsDir, 'soul.pi.md'), 'utf8').trim();",
    "  assert.ok(composedPrompt.includes(defaultText));",
    "});",
    "test('temp fixture round-trip', () => {",
    "  expect(readFileSync(join(dir, 'harness', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('demo\\n');",
    "});",
  ].join('\n');
  assert.deepEqual(scanTestSource(good), []);
});
