// The phone's Rubato surfaces follow DESIGN.md: colours come from the active theme (rubatoThemes.ts
// through T3 mobile's theme variables), Rubato cards and rows draw 0.5 pt hairlines, Liquid Glass
// stays on floating layers, and light/dark follows the app's own appearance setting.
//
// Scope: Rubato's own mobile files (overlay/apps/mobile/src) and the text each mobile/*-edits.mjs
// adds to T3's files. T3's own code is not checked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mobileEdits} from '../mobile/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourceRoot = path.join(here, '../overlay/apps/mobile/src');

function walk(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** Rubato's mobile sources, as [name, text] with comments removed. */
const sources = walk(sourceRoot).map((file) => [
  path.relative(sourceRoot, file),
  readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`\\])\/\/.*$/gm, '$1'),
]);
/** What the mobile edit tables add to T3's files, as [edit file target, added text]. */
const additions = Object.entries(mobileEdits).flatMap(([target, changes]) =>
  changes.map(([, addition]) => [target, addition]));

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/g;
const TAILWIND_PALETTE =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|accent|tint)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b/g;

// Where a fixed colour is the point, and why. Everything else paints with the theme.
const COLOR_EXCEPTIONS = {
  // Vendor and companion marks are brand art.
  'components/RubatoVendorMark.tsx': 'vendor brand marks',
  'features/companions/mascotSvg.ts': 'companion mascot art',
  // Full-screen media and the call screen sit on black like iOS Photos and Phone, whatever the theme.
  'features/companions/CallScreen.tsx': 'immersive call screen (iOS Phone)',
  'features/companions/AvatarCropScreen.tsx': 'photo crop over black',
  'features/companions/CompanionProfileScreen.tsx': 'photo viewer backdrop',
  'features/companions/RoomPicturesScreen.tsx': 'scrim over a photo',
  // Frozen iMessage room (intent rubato-ios-app rev 4): both bubbles carry white words on the deepened accent.
  'features/companions/roomColors.ts': 'white words on the accent bubble, colour maths',
  'features/companions/BubbleMarkdown.tsx': 'muted white on the accent bubble',
  'features/companions/CompanionRoomScreen.tsx': 'white underline on the accent bubble',
  // Colour parsers read theme strings; they name the formats, not colours.
  'features/rubato-voice/RubatoLiveWords.tsx': 'parses and mixes theme colours',
  'features/rubato-voice/RubatoComposerField.tsx': 'parses theme colours',
};
const ADDITION_EXCEPTIONS = {
  // A native splash shows before any theme loads.
  'apps/mobile/app.config.ts': 'splash background',
  // Data series: each provider keeps its own colour in usage charts (DESIGN.md chart exception).
  'apps/mobile/src/features/usage/providerColors.ts': 'usage chart series',
};

test('Rubato mobile sources paint with theme roles, not colour literals', () => {
  const found = [];
  for (const [name, text] of sources) {
    if (name in COLOR_EXCEPTIONS) continue;
    // A shadow is black in every theme.
    const checked = text.replace(/shadowColor:\s*"#000(?:000)?"/g, '');
    for (const match of checked.matchAll(COLOR_LITERAL)) found.push(`${name}: ${match[0]}`);
  }
  assert.deepEqual(found, []);
});

test('mobile edits add no colour literals to T3 files', () => {
  const found = [];
  for (const [target, addition] of additions) {
    if (target in ADDITION_EXCEPTIONS) continue;
    for (const match of addition.matchAll(COLOR_LITERAL)) found.push(`${target}: ${match[0]}`);
  }
  assert.deepEqual(found, []);
});

test('no raw Tailwind palette classes; success green is T3 mobile\'s adaptive emerald', () => {
  const found = [];
  for (const [name, text] of sources)
    for (const match of text.matchAll(TAILWIND_PALETTE)) found.push(`${name}: ${match[0]}`);
  for (const [target, addition] of additions)
    for (const match of addition.matchAll(TAILWIND_PALETTE)) found.push(`${target}: ${match[0]}`);
  assert.deepEqual(found, []);
});

test('light and dark follow the app\'s appearance setting, not the system scheme', () => {
  const found = sources.filter(([, text]) => /\buseColorScheme\s*\(/.test(text)).map(([name]) => name);
  assert.deepEqual(found, []);
});

test('Rubato cards and rows draw 0.5 pt hairlines', () => {
  const found = [];
  for (const [name, text] of sources) {
    // A bare `border` / `border-t` / `border-b` utility is 1 pt; a dashed outline needs its width.
    for (const match of text.matchAll(/(?<=["'`\s])border(?:-[trblxy])?(?=[\s"'`])(?![^"'`]*border-dashed)/g))
      found.push(`${name}: ${match[0]}`);
    for (const match of text.matchAll(/border(?:Top|Bottom|Left|Right)?Width:\s*1\b(?!\.)/g))
      found.push(`${name}: ${match[0]}`);
  }
  assert.deepEqual(found, []);
});

test('Liquid Glass only on floating layers: the room\'s header, composer, search and scrub preview, and the call controls', () => {
  const glassy = sources
    .filter(([, text]) => /<(?:GlassSurface|GlassView|LiquidGlassView|BlurView)\b/.test(text))
    .map(([name]) => name)
    .sort();
  assert.deepEqual(glassy, ['features/companions/CallScreen.tsx', 'features/companions/CompanionRoomScreen.tsx', 'features/companions/RoomTimeline.tsx']);
});

// T3 mobile rounds every grouped card with one token (lib/designTokens.ts MOBILE_SHAPE.group:
// iOS 26's 24 pt, Android's 28 dp), so a Rubato card beside T3's reads the same. The companion room
// keeps its frozen iMessage geometry (intent rubato-ios-app rev 4): cards and bubbles in a
// conversation round with the bubbles, not with settings cards.
const CONVERSATION_GEOMETRY = new Set([
  'features/companions/ProposalCard.tsx',
  'features/companions/CallCard.tsx',
  'features/companions/CallTranscriptScreen.tsx',
  'features/companions/AgentConversationScreen.tsx',
  'features/companions/CompanionProfileScreen.tsx', // its sheet's top corners
  'features/companions/RoomPicturesScreen.tsx', // photo thumbnails
]);

test('Rubato grouped cards round with T3\'s MOBILE_SHAPE.group token, not ad hoc radii', () => {
  const found = [];
  for (const [name, text] of sources) {
    if (CONVERSATION_GEOMETRY.has(name)) continue;
    for (const line of text.split('\n')) {
      if (!/\bbg-grouped-card\b/.test(line)) continue;
      const radius = /\brounded-(?!full\b)[\w[\].-]+|\brounded(?=[\s"'`])/.exec(line);
      if (radius) found.push(`${name}: ${radius[0]}`);
    }
  }
  assert.deepEqual(found, []);
  for (const name of ['features/rubato-shell/usageWeights.tsx', 'features/companions/SessionActivityScreen.tsx'])
    assert.match(Object.fromEntries(sources)[name], /MOBILE_SHAPE\.group\.android : MOBILE_SHAPE\.group\.ios/, name);
});

// The phone's theme variables are T3 mobile's names (mobileTheme.ts); a class or key that is not one
// paints nothing, as `bg-destructive` once left the cold-cache bar invisible.
test('every theme colour Rubato names exists on the phone', {skip: !process.env.T3_SOURCE}, () => {
  const pin = JSON.parse(readFileSync(path.join(here, '../upstream.json'), 'utf8')).upstreamCommit;
  const css = execFileSync('git', ['-C', process.env.T3_SOURCE, 'show', `${pin}:apps/mobile/generated-uniwind-themes.css`],
    {encoding: 'utf8', maxBuffer: 1 << 26});
  const tokens = new Set([...css.matchAll(/--color-([a-z0-9-]+):/g)].map((match) => match[1]));
  for (const plain of ['white', 'black', 'transparent', 'current']) tokens.add(plain);
  const classes = /(?<![\w-])(?:active:)?(?:bg|text|border(?:-[trblxy])?|accent)-([a-z][a-z0-9-]*?)(?:\/\d+)?(?=[\s"'`]|$)/g;
  const notColors = new Set(['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '2xs', '3xs', 'center', 'left', 'right',
    'continuous', 'dashed', 'solid', 'dotted', 'none', 'hidden', 't', 'r', 'b', 'l', 'x', 'y']);
  const missing = [];
  for (const [name, text] of [...sources, ...additions]) {
    for (const match of text.matchAll(classes))
      if (!tokens.has(match[1]) && !notColors.has(match[1])) missing.push(`${name}: ${match[0]}`);
    for (const match of text.matchAll(/"--color-([a-z0-9-]+)"/g))
      if (!tokens.has(match[1])) missing.push(`${name}: --color-${match[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('mobile responsive invariants hold across weighted usage, keyboard anchors, call pill, and scaled text controls', () => {
  const byName = Object.fromEntries(sources);
  const usageText = mobileEdits['apps/mobile/src/features/usage/UsageLimitsPooled.tsx']
    .map(([, addition]) => addition)
    .join('\n');
  assert.match(usageText, /\bmobilePoolLayout\s*\(/, 'UsageLimitsPooled must derive weighted bar/forecast widths from mobilePoolLayout');
  assert.doesNotMatch(usageText, /barWidth\s*\/\s*Math\.max\(/, 'UsageLimitsPooled must not divide barWidth evenly when weights apply');

  const room = byName['features/companions/CompanionRoomScreen.tsx'];
  assert.match(room, /<RoomRail\b[\s\S]*?<\/RoomHits>[\s\S]*?awayFromEnd\s*\?[\s\S]*?<\/GestureDetector>/,
    'awayFromEnd button must sit inside the keyboard-resized list container, not outside GestureDetector');
  assert.match(room, /max-w-\[45%\][^"\n]*shrink|shrink[^"\n]*max-w-\[45%\]/,
    'RoomProgress collapsed status text must shrink/cap width so the active task title stays legible');

  const call = byName['features/companions/CallScreen.tsx'];
  assert.doesNotMatch(call, /top:\s*insets\.top\s*\+\s*52/,
    'CallPill must not anchor at insets.top + 52 where it collides with RoomHeader and top filters');

  const timeline = byName['features/companions/RoomTimeline.tsx'];
  assert.doesNotMatch(timeline, /height:\s*INDEX_HEIGHT\b/,
    'RoomRail scrub-peek pill must use minHeight instead of fixed height: INDEX_HEIGHT');

  const inner = byName['features/companions/RoomInnerSheet.tsx'];
  assert.doesNotMatch(inner, /width:\s*64\b/,
    'RoomInnerSheet header must not fix width: 64 on Done/spacer');

  const watchLaterText = mobileEdits['apps/mobile/src/features/home/ThreadListFilters.tsx']
    .map(([, addition]) => addition)
    .join('\n');
  assert.match(watchLaterText, /Math\.max\(\s*0\s*,\s*20\s*-\s*props\.gutter\s*\)/,
    'ThreadListFilters must clamp horizontal padding with Math.max(0, 20 - props.gutter)');
});
