// A companion's sidebar line icon (line-icon/): the SVG gate, where an icon is kept, when the control
// tower asks for one, and the tool's two calls around the image model.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { companionPaths, iconSourcePicture, pictureFile, readState, writeState } from '../companion.mjs';
import { applyProposal, createCompanion, iconSourceKey, iconState, listProposals, saveDrawnIcon, setPicture } from '../manage.mjs';
import { companionEnv } from '../registry.mjs';
import { companionSettings } from '../settings.mjs';
import { LINE_ICON_TEXT, askLineIcon } from '../control-tower.mjs';
import { ANCHOR_STRIP, lineIconPrompt, prepareLineIcon, sanitizeSvg, traceLineIcon } from '../line-icon/line-icon.mjs';
import { drawLineIcon } from '../../pi-runtime/features/companion-messenger/index.mjs';
import { createCompanionService } from '../../t3-integration/src/companion/service.mjs';
import { appEntry } from '../messenger/test/helpers.mjs';

const defaultsDir = path.resolve(import.meta.dirname, '../../prompts/companion');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="0.45">\n'
  + '  <path fill-rule="evenodd" d="M1 1Q2 2 3 3Z" />\n  <path fill-rule="evenodd" fill="#be896a" stroke="#be896a" d="M4 4Q5 5 6 6Z" />\n</svg>\n';
const OTHER = ICON.replace('M1 1', 'M9 9');
const svgUrl = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

function machine(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-line-icon-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, PATH: process.env.PATH, RUBATO_COMPANIONS_FILE: path.join(root, '.rubato', 'companions.json') };
  mkdirSync(path.dirname(env.RUBATO_COMPANIONS_FILE), { recursive: true });
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [] }));
  const { id } = createCompanion({ env, defaultsDir, id: 'companion-0000dddd' });
  return { root, env, own: companionEnv(id, env), segno: companionEnv('segno', env) };
}

test('the SVG gate keeps a traced icon and refuses anything that loads, links, styles or scripts', () => {
  assert.equal(sanitizeSvg(ICON), ICON);
  assert.equal(sanitizeSvg(`<?xml version="1.0"?>\n<!-- drawn -->\n${ICON}`), ICON);
  for (const [bad, why] of [
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>alert(1)</script></svg>', /<script>/],
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="x()"><path d="M0 0" /></svg>', /onload/],
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path style="fill:red" d="M0 0" /></svg>', /style/],
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="url(#g)" d="M0 0" /></svg>', /fill/],
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><image href="x.png" /></svg>', /<image>/],
    ['<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 24 24"></svg>', /doctype/],
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0" /></svg><svg viewBox="0 0 1 1"></svg>', /one <svg>/],
    ['<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" /></svg>', /viewBox/],
    ['<svg viewBox="0 0 24 24"><g><path d="M0 0" /></svg>', /well formed/],
    [`<svg viewBox="0 0 24 24"><path d="${'M0 0 '.repeat(20_000)}" /></svg>`, /64 KB/],
  ]) assert.throws(() => sanitizeSvg(bad), why, bad.slice(0, 60));
});

test('the tracer is asked for the picture\'s colour, then for the drawn strip in that colour', async () => {
  const calls = [];
  const vectorize = async (args) => { calls.push(args); return args[0] === 'accent' ? '#be896a\n' : ICON; };
  const plan = await prepareLineIcon('/p/face.png', { vectorize });
  assert.deepEqual(plan.images, [ANCHOR_STRIP, '/p/face.png']);
  assert.equal(plan.prompt, lineIconPrompt('#be896a'));
  assert.match(plan.prompt, /#be896a/);
  assert.equal(await traceLineIcon('/w/strip.png', plan.accent, { vectorize }), ICON);
  assert.deepEqual(calls, [['accent', '/p/face.png'], ['trace', '/w/strip.png', '#be896a']]);
  await assert.rejects(traceLineIcon('/w/strip.png', 'pink', { vectorize }), /#rrggbb/);
  await assert.rejects(traceLineIcon('/w/strip.png', '#be896a', { vectorize: async () => '<svg viewBox="0 0 1 1"><script/></svg>' }), /script/);
});

test('an icon: an uploaded SVG stays a vector the person chose; a drawn one follows the picture and never covers a chosen one', (t) => {
  const { own } = machine(t);
  assert.deepEqual(iconState(own), { kind: 'none' });
  // Drawn while unset: kept at once, marked with the picture it came from.
  assert.ok(saveDrawnIcon(ICON, { env: own, source: 'face:1' }).stored);
  assert.deepEqual(iconState(own), { kind: 'drawn', source: 'face:1' });
  assert.equal(readFileSync(pictureFile(own, 'icon'), 'utf8'), ICON);
  // Drawn again from a new picture: replaces the drawn one.
  assert.ok(saveDrawnIcon(OTHER, { env: own, source: 'face:2' }).stored);
  assert.equal(readFileSync(pictureFile(own, 'icon'), 'utf8'), OTHER);
  // The person's own SVG: kept as SVG, and from then on a drawn icon waits as a card.
  assert.equal(path.basename(setPicture(svgUrl(ICON), { env: own, slot: 'icon' })), 'icon.svg');
  assert.deepEqual(iconState(own), { kind: 'chosen' });
  const { proposal } = saveDrawnIcon(OTHER, { env: own, source: 'face:3' });
  assert.equal(proposal.kind, 'icon');
  assert.equal(readFileSync(pictureFile(own, 'icon'), 'utf8'), ICON, 'the chosen icon stays until Apply');
  applyProposal(proposal.id, { env: own, defaultsDir });
  assert.equal(readFileSync(pictureFile(own, 'icon'), 'utf8'), OTHER);
  assert.deepEqual(iconState(own), { kind: 'chosen' }, 'an applied card is the person\'s choice');
  // A raster icon replaces the SVG; clearing leaves nothing behind.
  setPicture(`data:image/png;base64,${PNG.toString('base64')}`, { env: own, slot: 'icon' });
  assert.equal(path.extname(pictureFile(own, 'icon')), '.png');
  assert.equal(existsSync(path.join(path.dirname(pictureFile(own, 'icon')), 'icon.svg')), false);
  setPicture(null, { env: own, slot: 'icon' });
  assert.deepEqual(iconState(own), { kind: 'none' });
  assert.throws(() => setPicture(svgUrl('<svg viewBox="0 0 1 1"><script/></svg>'), { env: own, slot: 'icon' }), /script/);
  assert.throws(() => setPicture(svgUrl(ICON), { env: own }), /JPEG, PNG or WebP/, 'a profile picture is never SVG');
  assert.equal(listProposals({ env: own }).filter((item) => item.status === 'open').length, 0);
});

test('the control tower asks once, only while there is a picture and no icon; a new picture keeps the icon', (t) => {
  const { own, segno } = machine(t);
  assert.equal(askLineIcon(own), false, 'no picture of its own: nothing to draw from');
  setPicture(`data:image/png;base64,${PNG.toString('base64')}`, { env: own });
  assert.equal(askLineIcon(own), true);
  assert.equal(readState(own).iconAskedFor, iconSourceKey(own));
  assert.equal(askLineIcon(own), false, 'asked once for this picture, even if the draw failed');
  saveDrawnIcon(ICON, { env: own, source: iconSourceKey(own) });
  writeState({ iconAskedFor: 'older' }, own);
  assert.equal(askLineIcon(own), false, 'already drawn from this picture');
  utimesSync(pictureFile(own), new Date(), new Date(Date.now() + 5000));
  assert.equal(askLineIcon(own), false, 'a new picture never changes an icon that exists');
  setPicture(svgUrl(ICON), { env: own, slot: 'icon' });
  utimesSync(pictureFile(own), new Date(), new Date(Date.now() + 9000));
  assert.equal(askLineIcon(own), false, 'never over the icon the person chose');
  // Segno keeps the icon Rubato ships whatever its picture; it draws one only when asked.
  mkdirSync(companionPaths(segno).art, { recursive: true });
  writeFileSync(path.join(companionPaths(segno).art, 'avatar.png'), PNG);
  assert.equal(iconSourcePicture(segno), path.join(companionPaths(segno).art, 'avatar.png'));
  assert.equal(askLineIcon(segno), false);
  setPicture(`data:image/png;base64,${PNG.toString('base64')}`, { env: segno });
  assert.equal(askLineIcon(segno), false);
  assert.match(LINE_ICON_TEXT, /action "icon"/);
});

test('the tool draws on its own login between the engine\'s two calls; any turn may draw, and it says what is missing', async (t) => {
  const { root, env, own } = machine(t);
  writeState({ sessionId: 'S1' }, own);
  const sessionsDir = path.join(root, 'sessions');
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(path.join(sessionsDir, '2026-12-01T00-00-00-000Z_S1.jsonl'), JSON.stringify(appEntry('u1', '아이콘 만들어 줘')) + '\n');
  const service = createCompanionService({ env: own, defaultsDir, telegram: false });
  const traced = [];
  const lineIcon = {
    prepareLineIcon: async (picture) => ({ accent: '#be896a', prompt: lineIconPrompt('#be896a'), images: [ANCHOR_STRIP, picture], size: '1536x1024', quality: 'high' }),
    traceLineIcon: async (strip, accent) => { traced.push([readFileSync(strip, 'utf8'), accent]); return ICON; },
  };
  const sessionLink = { companionSettings: (request) => companionSettings({ ...request, sessionsDir, env: own, service, telegram: false, defaultsDir, lineIcon,
    request: { action: request.action, icon: request.icon } }) };
  const registry = { find: () => ({ baseUrl: 'https://chatgpt.com/backend-api/codex/responses' }), isUsingOAuth: () => true };
  const sent = [];
  const generate = async (request) => { sent.push(request); return { ok: true, data: Buffer.from('STRIP').toString('base64') }; };

  const none = await drawLineIcon({ sessionLink, sessionId: 'S1', registry, generate });
  assert.equal(none.picture, null);
  assert.match(none.shown, /no picture/);
  assert.equal(sent.length, 0);

  setPicture(`data:image/png;base64,${PNG.toString('base64')}`, { env: own });
  assert.match((await drawLineIcon({ sessionLink, sessionId: 'S1', registry: { find: () => undefined }, generate })).message, /openai-codex login/);
  const drawn = await drawLineIcon({ sessionLink, sessionId: 'S1', registry, generate });
  assert.equal(drawn.icon, 'drawn');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].images.length, 2, 'the anchor strip and the picture');
  assert.equal(sent[0].images[1].data, PNG.toString('base64'));
  assert.deepEqual(traced, [['STRIP', '#be896a']]);
  assert.deepEqual(iconState(own), { kind: 'drawn', source: iconSourceKey(own) });
  assert.equal(readFileSync(pictureFile(own, 'icon'), 'utf8'), ICON);
  const failed = await drawLineIcon({ sessionLink, sessionId: 'S1', registry, generate: async () => ({ ok: false, reason: 'provider_error', message: 'busy' }) });
  assert.deepEqual(failed, { error: 'provider_error', message: 'busy' });
  // The rail reads the SVG as SVG.
  const answer = await service.handle('icon', {});
  assert.match(answer.icon.url, /^data:image\/svg\+xml;base64,/);
});

// The image model may draw the strip on a transparent canvas; read as plain RGB, that canvas turned
// black and the whole icon traced as one filled blob (2026-12-01). Runs the real tracer under uv.
const uvRuns = (() => { try { return spawnSync('uv', ['--version']).status === 0; } catch { return false; } })();
test('the tracer reads a transparent strip as lines on white', { skip: !uvRuns && 'uv is not installed', timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-trace-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const strip = path.join(dir, 'strip.png');
  const made = spawnSync('uv', ['run', '--quiet', '--with', 'pillow', 'python', '-c', [
    'from PIL import Image, ImageDraw',
    'im = Image.new("RGBA", (1536, 1024), (0, 0, 0, 0))',
    'd = ImageDraw.Draw(im)',
    'd.arc((1050, 380, 1450, 780), 180, 360, fill=(24, 24, 27, 255), width=28)',
    'd.line((1250, 460, 1250, 600), fill=(24, 24, 27, 255), width=28)',
    'd.line((1320, 330, 1350, 300), fill=(190, 137, 106, 255), width=18)',
    `im.save(${JSON.stringify(strip)})`].join('\n')]);
  assert.equal(made.status, 0, String(made.stderr));
  // Lines, not a blob: what the tracer takes for the outline is a small part of the icon's box.
  const share = spawnSync('uv', ['run', '--quiet', '--with', 'numpy', '--with', 'opencv-python-headless', '--with', 'pillow', 'python', '-c',
    `import vectorize\n(_, dark, _a) = vectorize.masks(${JSON.stringify(strip)}, "#be896a")\nprint(dark.mean())`],
  { cwd: path.dirname(ANCHOR_STRIP), encoding: 'utf8' });
  assert.equal(share.status, 0, share.stderr);
  assert.ok(Number(share.stdout) < 0.3, `outline covers ${share.stdout.trim()} of the box`);
  const svg = await traceLineIcon(strip, '#be896a');
  assert.match(svg, /fill="#be896a"/);
});
