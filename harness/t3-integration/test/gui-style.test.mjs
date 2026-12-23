import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Mechanical guards for DESIGN.md across Rubato's settings and management overlays, so new code
// cannot introduce hardcoded Tailwind palette colors, pill status tags, or raw <select>/<details>.
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const settingsDir = path.join(here, '../overlay/apps/web/src/components/settings');
const polishCssPath = path.join(here, '../overlay/apps/web/src/rubatoPolish.css');

const TAILWIND_PALETTE_COLOR =
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via)-(?:emerald|amber|sky|blue|rose|red|green|yellow|purple|violet|indigo|zinc|slate|neutral|gray|stone|cyan|teal|orange|pink|fuchsia|lime)-\d+(?:\/\d+)?\b/g;

// Scheduled is the one tracked legacy file left; its cleanup lands with the Scheduled revamp after
// v0.1.21. Remove it here when that lands; never add new files to these lists.
const LEGACY_COLOR_FILES = new Set([
  'RubatoScheduleSettings.tsx',
]);

const LEGACY_RAW_SELECT_FILES = new Set([]);

const LEGACY_RAW_DETAILS_FILES = new Set([]);

const LEGACY_PILL_TAG_FILES = new Set([]);

async function settingsTsxFiles() {
  const entries = await readdir(settingsDir);
  return entries
    .filter((name) => name.endsWith('.tsx') && !name.endsWith('.test.tsx'))
    .sort();
}

test('DESIGN.md exists and review-principles links to it', async () => {
  const design = await readFile(path.join(repoRoot, 'DESIGN.md'), 'utf8');
  assert.match(design, /rubatoThemes\.ts/);
  assert.match(design, /rubatoPolish\.css/);
  assert.match(design, /RubatoSettingsPatterns\.tsx/);

  const review = await readFile(path.join(repoRoot, 'docs/review-principles.md'), 'utf8');
  assert.match(review, /DESIGN\.md/);
});

test('rubatoPolish.css defines canonical settings geometry tokens and inset dividers', async () => {
  const css = await readFile(polishCssPath, 'utf8');
  for (const token of [
    '--rb-radius-card: 12px;',
    '--rb-radius-control: 6px;',
    '--rb-radius-seg: 7px;',
    '--rb-radius-seg-thumb: 5px;',
    '--rb-radius-tag: 5px;',
    '--rb-card-inset: 16px;',
    '--rb-row-pad-y: 10px;',
  ]) {
    assert.ok(css.includes(token), `missing token in rubatoPolish.css: ${token}`);
  }
  assert.match(css, /\[data-settings-page-scroll\] \[data-slot="settings-group"\]/);
  assert.match(css, /\[data-rubato-inactive-section\]/);
});

test('RubatoSettingsPatterns.tsx is registered in polishOverlays and exports all 4 shared patterns', async () => {
  const patterns = await readFile(path.join(settingsDir, 'RubatoSettingsPatterns.tsx'), 'utf8');
  for (const symbol of [
    'export function RubatoPageTabs',
    'export function RubatoFilterBar',
    'export function RubatoStatusTag',
    'export function RubatoInactiveSection',
    'export function RubatoInactiveRow',
  ]) {
    assert.ok(patterns.includes(symbol), `missing export: ${symbol}`);
  }
  assert.doesNotMatch(patterns, TAILWIND_PALETTE_COLOR);
  assert.doesNotMatch(patterns, /\brounded-full\b/);
  assert.doesNotMatch(patterns, /<select\b|<details\b/);

  const polishEdits = await readFile(path.join(here, '../polish-edits.mjs'), 'utf8');
  assert.match(polishEdits, /RubatoSettingsPatterns\.tsx/);
});

test('no new settings overlay introduces hardcoded Tailwind palette colors', async () => {
  const files = await settingsTsxFiles();
  const unexpected = [];
  for (const file of files) {
    if (LEGACY_COLOR_FILES.has(file)) continue;
    const src = await readFile(path.join(settingsDir, file), 'utf8');
    const hits = [...new Set(src.match(TAILWIND_PALETTE_COLOR) || [])];
    if (hits.length > 0) unexpected.push(`${file}: ${hits.join(', ')}`);
  }
  assert.deepEqual(unexpected, []);
});

test('no new settings overlay uses raw <select> or <details> instead of T3 primitives', async () => {
  const files = await settingsTsxFiles();
  const badSelect = [];
  const badDetails = [];
  for (const file of files) {
    const src = await readFile(path.join(settingsDir, file), 'utf8');
    if (!LEGACY_RAW_SELECT_FILES.has(file) && /<select\b/.test(src)) badSelect.push(file);
    if (!LEGACY_RAW_DETAILS_FILES.has(file) && /<details\b/.test(src)) badDetails.push(file);
  }
  assert.deepEqual(badSelect, []);
  assert.deepEqual(badDetails, []);
});

test('no new settings overlay paints rounded-full status tag spans', async () => {
  const files = await settingsTsxFiles();
  const badPills = [];
  // Match rounded-full spans carrying text padding (excludes small status dots & avatars).
  const pillTagRe = /<span[^>]*\brounded-full\b[^>]*\bpx-(?:1\.5|2|2\.5|3)\b/;
  for (const file of files) {
    if (LEGACY_PILL_TAG_FILES.has(file)) continue;
    const src = await readFile(path.join(settingsDir, file), 'utf8');
    if (pillTagRe.test(src)) badPills.push(file);
  }
  assert.deepEqual(badPills, []);
});

test('private pages stay a browse list; only Memory edits automatic upkeep, in both languages', async () => {
  const source = name => readFile(path.join(settingsDir, `Rubato${name}.tsx`), 'utf8');
  const me = await source('MePages');
  assert.match(me, /<MemorySection[\s\S]*?<MemoryList>[\s\S]*?<ListRow>/);
  const dashboard = await source('MemoryDream');
  assert.match(dashboard, /<MemoryCard>[\s\S]*?<Switch aria-label=\{improvementLabel\}[\s\S]*?<\/MemoryCard>/);
  assert.match(dashboard, /<FoldedSettingsSection id="rubato-upkeep-targets"[\s\S]*?<FoldedSettingsSection id="rubato-upkeep-advanced"[\s\S]*?<DreamModelsEditor/);
  assert.match(dashboard, /<CompanionUpkeep/);
  const proposals = await source('SkillProposals');
  assert.match(proposals, /<ChatMarkdown /);
  assert.doesNotMatch(proposals, /<pre\b|Apply over latest|Verified PASS|Structural note/);
  assert.doesNotMatch(await source('UserMemory'), /<SessionRules\b/);
  for (const file of ['ModelsPage', 'CompanionSettings', 'MemoryIntro']) {
    const page = await source(file);
    assert.doesNotMatch(page, /DreamModelsEditor|<DocsUpkeep/);
    assert.match(page, /<DreamLink/);
  }
  const { exact } = JSON.parse(await readFile(path.join(here, '../overlay/packages/shared/src/rubatoI18n.ko.json'), 'utf8'));
  assert.equal(exact['Automatic upkeep'], '자동 정리');
  assert.equal(exact['Choose models'], '모델 선택하기');
  assert.equal(exact[dashboard.match(/const improvementLabel = "([^"]+)"/)[1]], '일하는 방법 개선 제안 받기');
  assert.equal(exact.Reject, '그만두기');
  assert.equal(exact['Reject proposal'], '거절');
  assert.equal(exact['Always apply'], '항상 적용');
  for (const label of ['What each companion remembers separately', 'Share selection', 'Also tell all agents',
    'Replace with link', 'Forget page', 'Shared with all agents', 'Open automatic upkeep',
    'Assign to an agent', 'View progress', 'Apply skill', 'Manage upkeep by target', 'Advanced · Models and search']) {
    assert.match(exact[label], /[가-힣]/);
  }
});
