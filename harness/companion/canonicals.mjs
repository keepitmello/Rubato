// The awake prompt and the Gardener count the same broad pages. Entity cards, dates,
// directories of linked material and the resident page are not additional areas.
import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { landsInside, segnoPaths } from './home.mjs';

export const DIRECTORY_CHARS = 800;
export const AREA_LIMIT = 15;
const names = new Map([['user.md', 'The user'], ['self.md', 'My own story'], ['us.md', 'Our story']]);
const singleLine = value => value.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();
const length = value => [...value].length;

export function frontmatter(text) {
  return /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1] ?? '';
}

export function field(header, key) {
  const value = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(header)?.[1]?.trim() ?? '';
  return value.replace(/^(["'])(.*)\1$/, '$2').trim();
}

export function descriptionOf(text) {
  const value = singleLine(field(frontmatter(text), 'description'));
  return /^[>|][-+]?$/.test(value) ? '' : value;
}

function head(file) {
  const fd = openSync(file, 'r');
  try {
    const bytes = Buffer.allocUnsafe(4096);
    return bytes.toString('utf8', 0, readSync(fd, bytes, 0, bytes.length, 0));
  } finally { closeSync(fd); }
}

export function canonicalPages(env) {
  const { home, memory, resident, status } = segnoPaths(env);
  const pages = [];
  function walk(dir, root = false) {
    if (!landsInside(home, dir)) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const name = entry.name;
      const file = path.join(dir, name);
      if (name.startsWith('.') || /[\u0000-\u001f<>\\]/.test(name)) continue;
      if (root && entry.isDirectory() && ['areas', 'work'].includes(name)) { walk(file); continue; }
      if (!entry.isFile() || !name.endsWith('.md') || file === resident || file === status ||
          (root && /^(?:\d{4}-\d\d-\d\d|to-ask|status|MEMORY|현황)\.md$/i.test(name))) continue;
      try {
        const text = head(file);
        const description = descriptionOf(text);
        if (root && !names.has(name) && !description && !/^## (Now|지금)\s*$/m.test(text)) continue;
        const { size, mtimeMs } = statSync(file);
        const rel = path.relative(home, file).split(path.sep).join('/');
        pages.push({ path: rel, size, mtimeMs, description, label: description || names.get(name) ||
          singleLine(/^# (.+)$/m.exec(text)?.[1] ?? name.slice(0, -3)) });
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  walk(memory, true);
  return pages.sort((a, b) => Number(!a.description) - Number(!b.description) || b.mtimeMs - a.mtimeMs ||
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// Called inside the same persisted window pin as MEMORY.md, never in the turn projection.
export function canonicalDirectory(env) {
  const pages = canonicalPages(env).slice(0, AREA_LIMIT);
  if (!pages.length) return '';
  const lines = ['## Canonical Directory', 'Open a page for their judgment and exceptions.'];
  const remaining = DIRECTORY_CHARS - length(lines.join('\n'));
  const entries = pages.filter(page => length(page.path) < 160);
  while (entries.length && entries.reduce((n, p) => n + length(p.path) + 12, 0) > remaining) entries.pop();
  let spare = remaining - entries.reduce((n, p) => n + length(p.path) + 3, 0);
  // Settle short descriptions first. All unfilled rows share the rest evenly,
  // with the spare characters going to the highest-ranked rows.
  const widths = entries.map(page => Math.min(110, length(page.label)));
  let unfilled = entries.length;
  for (const width of widths.toSorted((a, b) => a - b)) {
    if (width > Math.floor(spare / unfilled)) break;
    spare -= width;
    unfilled--;
  }
  const share = unfilled ? Math.floor(spare / unfilled) : 110;
  let extra = unfilled ? spare % unfilled : 0;
  for (const [i, page] of entries.entries()) {
    const room = widths[i] <= share ? widths[i] : share + (extra-- > 0 ? 1 : 0);
    const label = length(page.label) <= room ? page.label : [...page.label].slice(0, room - 1).join('') + '…';
    lines.push(`${page.path}: ${label}`);
  }
  return entries.length ? lines.join('\n') : '';
}
