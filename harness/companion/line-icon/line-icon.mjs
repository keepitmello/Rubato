// A companion's sidebar icon: a 24x24 line drawing of the top of its head, drawn from its picture,
// on the same grid and stroke as the Lucide icons beside it on the rail. The way Segno's and Roo's
// were made, as a product step any companion takes:
//
//   strip     anchor-strip.png (House, Folders, Segno's head) and the picture go to the image model,
//             which redraws only the third icon as the companion's head in the same line weight
//   trace     vectorize.py cuts that icon out and traces it: the outline as currentColor, so it
//             follows the text colour, and one accent stroke in the picture's own colour
//
// The image call runs in the companion's own session, which owns the ChatGPT login (the companion_settings
// tool, companion-messenger); everything else runs here (settings.mjs action "icon"). The tracer runs
// under uv, which every Rubato install has. sanitizeSvg is the one gate an SVG passes before it is
// stored or drawn inline.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ANCHOR_STRIP = path.join(here, 'anchor-strip.png');
const VECTORIZE = path.join(here, 'vectorize.py');
const UV_ARGS = ['run', '--quiet', '--with', 'numpy', '--with', 'opencv-python-headless', '--with', 'pillow', 'python'];

/** What the image model is asked: the third icon only, redrawn as the companion's head. */
export function lineIconPrompt(accent) {
  return [
    'Keep the exact layout, pure white background, and the first two black Lucide line icons (House and Folders) from Image 1 unchanged.',
    'Replace ONLY the 3rd icon on the right with a matching minimalist Lucide-style monoline stroke icon of the character in Image 2,',
    'drawn in the EXACT same bold black stroke weight, rounded linecaps, hollow un-filled line-art style, and bottom-peeking upper-head scale as the 3rd icon in Image 1.',
    "The 3rd icon shows ONLY the top of the character's head peeking up from the bottom baseline: the hair silhouette with 3-4 clean bangs strokes,",
    'and its most recognizable features above the eyes (ears, horns, hat, hair ornament) if it has any.',
    `Draw one or two small accent strokes (such as inner ears or an ornament) in ${accent}; all other lines are pure black (#18181B).`,
    'Constraints: Hollow monoline stroke icon — NO solid dark hair fill, NO face, NO eyes, NO text.',
  ].join(' ');
}

/** Runs vectorize.py under uv and gives its stdout; a failure carries its stderr. */
export function runVectorize(args, { spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl('uv', [...UV_ARGS, VECTORIZE, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', (error) => reject(error.code === 'ENOENT' ? new Error('uv is not installed: the icon tracer runs under uv') : error));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`icon tracer failed: ${err.trim().split('\n').pop() || `exit ${code}`}`))));
  });
}

/**
 * What the image model gets for `picture` (a JPEG, PNG or WebP file): the prompt, the anchor strip
 * and the picture, in that order, and the accent colour the tracer looks for afterwards.
 */
export async function prepareLineIcon(picture, { vectorize = runVectorize } = {}) {
  const accent = (await vectorize(['accent', picture])).trim();
  if (!/^#[0-9a-f]{6}$/i.test(accent)) throw new Error(`icon tracer gave no colour: ${accent.slice(0, 40)}`);
  return { accent, prompt: lineIconPrompt(accent), images: [ANCHOR_STRIP, picture], size: '1536x1024', quality: 'high' };
}

/** The drawn strip's third icon as a checked 24x24 SVG. */
export async function traceLineIcon(strip, accent, { vectorize = runVectorize } = {}) {
  if (!/^#[0-9a-f]{6}$/i.test(accent ?? '')) throw new Error('accent is the #rrggbb colour prepareLineIcon gave');
  return sanitizeSvg(await vectorize(['trace', strip, accent]));
}

// ---- the SVG gate ---------------------------------------------------------------------------

export const SVG_LIMIT = 64 * 1024;
const ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'title', 'desc']);
const ATTRIBUTES = new Set(['xmlns', 'viewBox', 'width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'fill-rule', 'clip-rule', 'opacity', 'fill-opacity', 'stroke-opacity', 'transform',
  'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'points']);
const TEXT_ELEMENTS = new Set(['title', 'desc']);
const SVG_NS = 'http://www.w3.org/2000/svg';

export class SvgRefused extends Error {
  constructor(message) { super(message); this.name = 'SvgRefused'; }
}

/**
 * The icon as it may be stored and drawn inline: only shape elements and presentation attributes,
 * nothing that loads, links, styles or scripts. Anything else refuses the whole file rather than
 * being stripped, so what is stored is exactly what was checked. Gives the trimmed text.
 */
export function sanitizeSvg(input) {
  if (typeof input !== 'string') throw new SvgRefused('An SVG icon is text');
  if (Buffer.byteLength(input) > SVG_LIMIT) throw new SvgRefused(`An SVG icon holds at most ${SVG_LIMIT / 1024} KB`);
  const text = input.replace(/^\uFEFF/, '').replace(/^\s*<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  if (/<!|<\?|\]\]>/.test(text)) throw new SvgRefused('An SVG icon carries no doctype, CDATA or processing instruction');
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.test(text)) throw new SvgRefused('An SVG icon carries no entities');
  const stack = [];
  let seenRoot = false;
  const tag = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
  let index = 0;
  while (index < text.length) {
    const open = text.indexOf('<', index);
    const between = text.slice(index, open === -1 ? text.length : open);
    if (between.trim() && !TEXT_ELEMENTS.has(stack.at(-1))) throw new SvgRefused('An SVG icon has text only in title or desc');
    if (open === -1) break;
    tag.lastIndex = open;
    const match = tag.exec(text);
    if (!match) throw new SvgRefused('The SVG could not be read');
    const [, closing, name, attributes, selfClosing] = match;
    if (!ELEMENTS.has(name)) throw new SvgRefused(`An SVG icon may not contain <${name}>`);
    if (closing) {
      if (stack.pop() !== name) throw new SvgRefused('The SVG is not well formed');
    } else {
      if (stack.length === 0 && (seenRoot || name !== 'svg')) throw new SvgRefused('An SVG icon is one <svg> element');
      if (stack.length > 0 && name === 'svg') throw new SvgRefused('An SVG icon is one <svg> element');
      seenRoot = true;
      for (const [, key, , value] of attributes.matchAll(/([^\s=]+)\s*=\s*(["'])([\s\S]*?)\2/g)) {
        if (!ATTRIBUTES.has(key)) throw new SvgRefused(`An SVG icon may not use the attribute ${key}`);
        if (/url\s*\(|javascript:|expression\s*\(|[<>]/i.test(value)) throw new SvgRefused(`The attribute ${key} holds what an icon may not`);
        if (key === 'xmlns' && value !== SVG_NS) throw new SvgRefused('An SVG icon is in the SVG namespace');
      }
      if (!selfClosing) stack.push(name);
    }
    index = tag.lastIndex;
  }
  if (!seenRoot || stack.length) throw new SvgRefused('The SVG is not well formed');
  if (!/^<svg\b[^>]*\sviewBox\s*=/.test(text)) throw new SvgRefused('An SVG icon has a viewBox');
  return `${text}\n`;
}
