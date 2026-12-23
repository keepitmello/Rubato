// Garden plans contain only references into the bounded export. The runner retains the
// original rows so an edited transcript or a model's paraphrase cannot attest to a quote.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { AREA_LIMIT, canonicalPages, descriptionOf, field, frontmatter } from '../canonicals.mjs';

export const AREA_BYTES = 14 * 1024;
export const EDIT_LIMIT = 30;
export const CHUNK_CHARS = 24_000;
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 20);
const generated = /\r?\n?<!-- rubato:timeline ([a-f0-9]+) ([a-f0-9]+) -->\r?\n[\s\S]*?<!-- \/rubato:timeline -->\r?\n/g;
const manualText = text => text.replace(generated, '');
export function freshManual(text) {
  const blocks = [...text.matchAll(generated)];
  if (!blocks.length) return text;
  const manual = manualText(text);
  return hash(manual) === blocks.at(-1)[1] ? '' : manual;
}

export function gardenerPlan(env, state) {
  const pages = canonicalPages(env);
  const oversized = pages.filter(p => p.size > AREA_BYTES).map(p => p.path);
  const edits = state.gardener?.edits ?? 0;
  const reasons = [];
  if (oversized.length) reasons.push('size');
  if (pages.length > AREA_LIMIT) reasons.push('count');
  if (edits >= EDIT_LIMIT) reasons.push('edits');
  return { due: reasons.length > 0, reasons, oversized, edits, areaBytes: AREA_BYTES, areaLimit: AREA_LIMIT,
    pages: pages.map(({ path, size, description }) => ({ path, size, description })) };
}

export function writeChunks(dir, turns) {
  const files = [];
  let batch = '';
  function flush() {
    const file = path.join(dir, `turns-${files.length + 1}.jsonl`);
    writeFileSync(file, batch, { mode: 0o600 });
    files.push(file);
    batch = '';
  }
  for (const turn of turns) {
    const line = JSON.stringify(turn) + '\n';
    if (batch && batch.length + line.length > CHUNK_CHARS) flush();
    batch += line;
  }
  if (batch) flush();
  return files;
}

const quoted = text => [...text.matchAll(/"([^"\n]+)"|“([^”\n]+)”|「([^」\n]+)」/g)].map(m => m[1] ?? m[2] ?? m[3]);

// Stage an idempotent chronological supplement alongside any existing handwritten entries.
// The hash of the manual part also lets us notice later human edits in a mixed file.
export function timelines(turns, result, layout) {
  const byId = new Map(turns.map(turn => [turn.id, turn]));
  const pending = new Set(turns.map(turn => turn.date));
  const rows = [];
  for (const item of result.timeline ?? []) {
    const turn = byId.get(item?.source);
    const text = typeof item?.text === 'string' ? item.text.trim() : '';
    if (!turn || !text || text.length > 500 || /[\r\n]|<!--/.test(text) ||
        quoted(text).some(quote => !turn.text.includes(quote))) throw new Error('Invalid timeline source, line or quotation');
    rows.push({ file: `${layout.memory}/${turn.date}.md`, key: hash(turn.origin), at: turn.at, time: turn.time, text });
    pending.delete(turn.date);
  }
  if (pending.size) throw new Error(`Missing timeline: ${[...pending].join(', ')}`);
  return rows.sort((a, b) => a.at - b.at);
}

export function continuityTurns(turns, result) {
  const ids = result.scenes ?? [];
  if (!Array.isArray(ids)) throw new Error('Expected raw scene IDs');
  const selected = turns.filter(turn => ids.includes(turn.id));
  if (selected.length !== new Set(ids).size) throw new Error('Unknown raw scene ID');
  return selected;
}

function addTimelines(dreamed, rows) {
  for (const { file, key, time, text } of rows) {
    const current = dreamed.get(file)?.toString() ?? '';
    if (current.includes(` ${key} -->`)) continue;
    const block = `\n<!-- rubato:timeline ${hash(manualText(current))} ${key} -->\n## ${time}\n${text}\n<!-- /rubato:timeline -->\n`;
    dreamed.set(file, Buffer.from(current + block));
  }
}

const normalized = text => text.normalize('NFKC').trim().toLowerCase();
const pageText = (files, name) => files.get(name)?.toString('utf8') ?? '';
const changedPaths = (before, after) => [...new Set([...before.keys(), ...after.keys()])]
  .filter(name => !before.get(name)?.equals(after.get(name) ?? Buffer.alloc(0)) || !after.has(name));

function aliases(header) {
  const inline = field(header, 'aka').replace(/^\[|\]$/g, '');
  const list = /^aka:[ \t]*\r?\n((?:[ \t]*-[ \t]+[^\n]+(?:\n|$))+)/m.exec(header)?.[1] ?? '';
  return (inline ? inline.split(',') : list.split('\n')).map(s => s.trim().replace(/^-\s+/, '').replace(/^['"]|['"]$/g, '')).filter(Boolean);
}

// Report existing problems, block only new ones. Old homes need no wholesale migration.
export function integrityIssues(files, memory = 'memory') {
  const issues = new Set();
  const owners = new Map(), areas = new Map(), names = new Set(), auto = new Set();
  const dir = `${memory}/entities/`;
  const generic = /^(mom|dad|brother|sister|mother|father|엄마|아빠|어머니|아버지|오빠|형|누나|언니|동생)$/i;
  for (const [file, bytes] of files) {
    const text = bytes.toString();
    if (file.startsWith(dir) && file.endsWith('.md') && !/\/(?:aliases|auto-generated)\.md$/.test(file)) {
      const header = frontmatter(text);
      const canonical = field(header, 'canonical') || path.posix.basename(file, '.md');
      names.add(normalized(canonical));
      if (field(header, 'tier') === 'auto') auto.add(file);
      for (const alias of [canonical, ...aliases(header)]) {
        const key = normalized(alias);
        if (owners.has(key) && owners.get(key) !== file) issues.add(`Duplicate alias ${alias}: ${file}, ${owners.get(key)}`);
        owners.set(key, file);
      }
    }
    if (file.startsWith(`${memory}/areas/`) || file.startsWith(`${memory}/work/`)) {
      for (const key of [normalized(descriptionOf(text)), normalized(text.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '')
        .replace(/<!-- source: .*? -->/g, '').replace(/^#+ .*$/gm, '').trim())]) {
        if (key && areas.has(key) && areas.get(key) !== file) issues.add(`Duplicate area: ${file}, ${areas.get(key)}`);
        if (key) areas.set(key, file);
      }
    }
    if (!file.startsWith(`${memory}/`) || !file.endsWith('.md')) continue;
    for (const [, link] of text.matchAll(/\]\(([^()#\n]+\.md)(?:#[^)]*)?\)/g)) {
      const target = link.startsWith(`${memory}/`) ? link : path.posix.join(path.posix.dirname(file), link);
      if (target.startsWith(dir) && !files.has(target)) issues.add(`Missing entity: ${file} -> ${target}`);
    }
  }
  const seen = new Set();
  for (const line of pageText(files, `${dir}aliases.md`).split('\n')) {
    const [, alias, canonical] = line.split('|').map(normalized);
    if (!alias || !canonical || /^(alias|별칭|:?-+:?)$/.test(alias)) continue;
    if (!names.has(canonical)) issues.add(`Unknown canonical: ${alias} -> ${canonical}`);
    if (generic.test(alias)) issues.add(`Generic alias: ${alias}`);
    if (seen.has(alias)) issues.add(`Duplicate alias row: ${alias}`);
    seen.add(alias);
    const owner = owners.get(alias);
    if (owner && normalized(field(frontmatter(pageText(files, owner)), 'canonical') || path.posix.basename(owner, '.md')) !== canonical)
      issues.add(`Mismatched alias: ${alias} -> ${canonical}`);
  }
  for (const [alias, file] of owners) {
    if (generic.test(alias) || !field(frontmatter(pageText(files, file)), 'canonical')) continue;
    if (!seen.has(alias)) issues.add(`Missing alias: ${file} -> ${alias}`);
  }
  const index = pageText(files, `${dir}auto-generated.md`);
  if (index) for (const file of auto) {
    if (!index.includes(path.posix.basename(file))) issues.add(`Missing auto-generated card: ${file}`);
  }
  return [...issues].sort();
}

// A and B start from independent copies of the same base. Their permitted paths are
// disjoint, so a child cannot donate an edit to another job by putting it in changed[].
export function collectGarden({ base, a, b, garden }) {
  const { layout, turns, scenes, result, rows, maintenance } = garden;
  const dreamed = new Map(base);
  const refused = [], guarded = [];
  const memory = `${layout.memory}/`;
  const pages = new Set(maintenance.pages.map(p => p.path));
  const area = file => typeof file === 'string' && (pages.has(file) || ['user.md', 'self.md', 'us.md'].some(name => file === memory + name)
    || (file.startsWith(`${memory}areas/`) && /^[^./\\][^/\\]*\.md$/.test(file.slice(memory.length + 6))));
  const entities = file => file.startsWith(`${memory}entities/`) && file.endsWith('.md');
  const raw = new Map(turns.map(turn => [turn.id, turn]));
  for (const file of garden.manual) raw.set(file, { text: manualText(pageText(base, file)), origin: file });
  const audited = new Map();
  function accept(file, after, refs, voice) {
    const before = pageText(base, file);
    const text = after?.toString() ?? '';
    const header = frontmatter(text);
    const reasons = [];
    const proof = [];
    if (!Array.isArray(refs)) reasons.push('Expected source IDs');
    else for (const ref of refs) {
      const row = voice ? scenes.find(turn => turn.id === ref) : raw.get(ref);
      if (row) proof.push(row);
      else if (!voice && maintenance.due && pages.has(ref) && base.has(ref)) proof.push({ text: pageText(base, ref), origin: ref });
      else reasons.push(`Unknown source: ${ref}`);
    }
    if (!voice && (area(file) || entities(file)) && !proof.length) reasons.push('Missing source');
    if (area(file) && !descriptionOf(text.slice(0, 4096))) reasons.push('Missing one-line description');
    if (!voice && area(file) && !base.has(file) && !/^## (Now|지금)\s*$/m.test(text)) reasons.push('Missing current section');
    if (entities(file) && field(frontmatter(before), 'tier') === 'reviewed') reasons.push('Reviewed entity');
    const original = before.replace(frontmatter(before), '');
    const oldQuotes = new Set();
    let speaker;
    for (const [body, old] of [[original, true], [text.replace(header, ''), false]]) {
      speaker = undefined;
      for (const line of body.split('\n')) {
        if (/^## /.test(line)) speaker = /^## (Words to remember|잊으면 안 되는 말들)\s*$/.test(line) ? 'user'
          : /^## (Words that were unmistakably me|내가 나였던 말들)\s*$/.test(line) ? 'assistant' : undefined;
        for (const quote of quoted(line)) {
          const key = `${speaker}:${quote}`;
          if (old) oldQuotes.add(key);
          else if (!oldQuotes.has(key) && !proof.some(row => (!speaker || row.speaker === speaker) && row.text.includes(quote)))
            reasons.push('Unverified quote');
        }
      }
    }
    if (reasons.length) { guarded.push({ path: file, reason: reasons[0] }); return; }
    if (proof.length) audited.set(file, proof.map(p => p.origin));
    dreamed.set(file, after);
  }
  for (const file of changedPaths(base, a)) {
    if (garden.manual.includes(file) && a.has(file) && raw.get(file).text === pageText(a, file)) continue;
    const allowed = area(file) || entities(file) || file === layout.held || file === `${memory}to-ask.md`;
    if (!allowed || !a.has(file) || file === layout.status || file === layout.resident) { refused.push(file); continue; }
    accept(file, a.get(file), result.sources?.[file] ?? [], false);
  }
  for (const file of changedPaths(base, b)) {
    const date = path.posix.basename(file, '.md');
    if (!b.has(file) || (file !== layout.resident && !(file === `${layout.diary}/${date}.md` && scenes.some(t => t.date === date)))) {
      refused.push(file); continue;
    }
    accept(file, b.get(file), scenes.map(t => t.id), true);
  }
  // Only newly grown area pages may be retired, and only into a validated, retained
  // destination carrying the original as a source. Existing Roo paths remain stable.
  for (const [from, to] of Object.entries(result.mergedInto ?? {})) {
    if (maintenance.due && from.startsWith(`${memory}areas/`) && base.has(from) && from !== to && area(to) &&
        audited.get(to)?.includes(from) && !Object.hasOwn(result.mergedInto, to)) dreamed.delete(from);
    else refused.push(from);
  }
  const old = new Set(integrityIssues(base, layout.memory));
  const problems = integrityIssues(dreamed, layout.memory).filter(problem => !old.has(problem));
  if (problems.length) throw new Error(problems.join('; '));
  for (const [file, origins] of audited) {
    if (area(file) && dreamed.has(file)) {
      const marker = `<!-- source: ${origins.join(', ').replaceAll('--', '')} -->`;
      const text = pageText(dreamed, file);
      if (!text.includes(marker)) dreamed.set(file, Buffer.from(`${text.trimEnd()}\n${marker}\n`));
    }
  }
  addTimelines(dreamed, rows);
  return { dreamed, refused, guarded, audit: [...old], areas: changedPaths(base, dreamed).filter(area) };
}
