// Local canonical pages are never a shared-memory operation. The host receives
// only the confirmed excerpt OR a shared path to check, never the private page.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { canonicalPages } from '../../../companion/canonicals.mjs';
import { writeFileAtomic } from '../../../companion/home.mjs';
import { CompanionMemoryError } from './companion.mjs';

const bad = () => new CompanionMemoryError(400, 'bad-request', 'Check the page and the selected text.');
const stale = () => new CompanionMemoryError(409, 'memory-conflict', 'This page changed. Reopen it before editing.');
const sharedRecord = /^(?:[\p{L}\p{N}_-][\p{L}\p{N}._-]*\/)*[\p{L}\p{N}_-][\p{L}\p{N}._-]*\.md$/u;
const inProgress = new Set();

function directory({ home, memory, layout }) {
  let dir = home;
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  for (const part of path.relative(home, memory).split(path.sep)) {
    if (!part || part === '..' || path.isAbsolute(part)) return [];
    dir = path.join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  }
  const env = { RUBATO_COMPANION_HOME: home, RUBATO_COMPANION_LAYOUT: JSON.stringify({ ...layout, memory: path.relative(home, memory) }) };
  return canonicalPages(env).map(page => ({ ...page, file: path.join(home, page.path), env }));
}

function snapshot(page) {
  const stat = lstatSync(page.file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1) return null;
  const text = readFileSync(page.file, 'utf8');
  const revision = createHash('sha256').update(page.file).update('\0').update(text).digest('hex');
  const title = /^# (.+)$/m.exec(text)?.[1]?.trim() || (page.description ? path.basename(page.path, '.md') : page.label);
  return { path: page.path, title, description: page.description, text, revision };
}

export function createMeActions({ companionMemory, client, remote, run, rubato, home }) {
  async function pages() {
    const { companions } = await companionMemory.companions();
    return { companions: await Promise.all(companions.map(async ({ id, title }) => {
      const profile = await companionMemory.profile(id);
      return { id, title, pages: directory(profile).map(snapshot).filter(Boolean) };
    })) };
  }

  async function current({ companionId, path, revision }) {
    if (typeof companionId !== 'string' || typeof path !== 'string' || typeof revision !== 'string') throw bad();
    const page = directory(await companionMemory.profile(companionId)).find(entry => entry.path === path);
    if (!page) throw bad();
    const value = snapshot(page);
    if (!value || value.revision !== revision) throw stale();
    return { ...page, text: value.text };
  }

  async function promote(operation, host = false) {
    const result = await run([...rubato, 'memory', 'promote', ...(host ? ['--host'] : [])], {
      cwd: home, stdin: JSON.stringify(operation),
    });
    if (result.code !== 0) throw new CompanionMemoryError(502, 'promotion-failed', 'Could not confirm the shared record.');
    return JSON.parse(result.stdout);
  }

  async function change(input, share) {
    const page = await current(input);
    if (inProgress.has(page.file)) throw stale();
    inProgress.add(page.file);
    try {
      let { text } = input;
      if (share) {
        const { confirmed, selection, sharedPath } = input;
        if (confirmed !== true || typeof selection !== 'string' || !selection.trim() || selection.length > 16_000 ||
            selection.includes('\0') || !page.text.includes(selection) || page.text.indexOf(selection) !== page.text.lastIndexOf(selection) ||
            (sharedPath !== undefined && (typeof sharedPath !== 'string' || !sharedRecord.test(sharedPath)))) throw bad();
        const operation = { op: 'user-promote', confirmed, ...(sharedPath === undefined ? { selection } : { sharedPath }) };
        const result = await (client() ? remote(operation) : promote(operation));
        if (typeof result?.path !== 'string' || !sharedRecord.test(result.path) || (sharedPath !== undefined && result.path !== sharedPath)) throw bad();
        text = page.text.replace(selection, () => `[user.shared/${result.path}]`);
      } else if (text !== null && (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > 1024 * 1024)) throw bad();
      // Check again after the host round trip. A retry finds the existing
      // shared record even if this device lost the reply or the page changed.
      const fresh = await current(input);
      if (text === null) unlinkSync(fresh.file);
      else writeFileAtomic(fresh.file, text, fresh.env);
      return { ok: true };
    } finally { inProgress.delete(page.file); }
  }

  return { pages, edit: input => change(input, false), share: input => change(input, true), promote };
}
