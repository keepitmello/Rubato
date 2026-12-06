// The phone runs its JavaScript on Hermes, which lacks some methods Node and the desktop's Chromium
// have. Calling one throws "TypeError: undefined is not a function" while a screen renders, and the
// phone shows "This screen couldn't be displayed" (v0.1.33: Array#toSorted took down the Threads tab).
//
// MISSING was measured by evaluating each name on hermes-ios 260318099.0.5, the Hermes that
// react-native 0.88.1 ships (its hermes-compiler pin). Re-measure it when the React Native pin moves.
//
// Scope: Rubato's overlay files under apps/mobile and packages/{shared,client-runtime,contracts}, and
// the text every edit table adds to those T3 files. T3's own code is not checked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {integrationEdits} from '../apply.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const overlayRoot = path.join(here, '../overlay');
const PHONE_ROOTS = ['apps/mobile', 'packages/shared', 'packages/client-runtime', 'packages/contracts'];
const isPhoneSource = (relative) =>
  PHONE_ROOTS.some((root) => relative.startsWith(`${root}/`))
  && /\.(ts|tsx|js|mjs)$/.test(relative)
  && !/\.test\.(ts|tsx|js|mjs)$/.test(relative);

const MISSING = [
  ['Array#toSorted', /\.toSorted\(/, 'copy, then .sort(): [...items].sort(...)'],
  ['Array.fromAsync', /\bArray\.fromAsync\b/, 'collect with for await'],
  ['structuredClone', /\bstructuredClone\(/, 'copy the shape explicitly'],
  ['Intl.Segmenter', /\bIntl\.Segmenter\b/, 'split without Intl.Segmenter'],
  ['WeakRef', /\bnew WeakRef\(|\bWeakRef\./, 'keep a plain reference'],
];

const withoutComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`\\])\/\/.*$/gm, '$1');

function walk(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const overlaySources = PHONE_ROOTS.flatMap((root) => {
  const dir = path.join(overlayRoot, root);
  try {
    return walk(dir);
  } catch {
    return [];
  }
})
  .map((file) => path.relative(overlayRoot, file))
  .filter(isPhoneSource)
  .map((relative) => [`overlay/${relative}`, readFileSync(path.join(overlayRoot, relative), 'utf8')]);

const editAdditions = Object.entries(integrationEdits)
  .filter(([target]) => isPhoneSource(target))
  .flatMap(([target, changes]) => changes.map(([, addition]) => [`edit to ${target}`, addition]));

test('phone code calls nothing the phone\'s Hermes lacks', () => {
  assert.ok(overlaySources.length > 50, 'found the overlay files');
  assert.ok(editAdditions.length > 50, 'found the edit additions');
  const found = [];
  for (const [where, text] of [...overlaySources, ...editAdditions]) {
    const code = withoutComments(text);
    for (const [name, pattern, instead] of MISSING) {
      if (pattern.test(code)) found.push(`${where}: ${name} (${instead})`);
    }
  }
  assert.deepEqual(found, []);
});
