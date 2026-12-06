// Shared by the Pi bridge and the GUI server. The prompts a new conversation can open with (the new-thread
// screen's "시스템 프롬프트" chip). The chosen text becomes the session's whole system prompt:
// pi-server's create `systemPrompt`, the session-prompt engine patch's replacement entry.
//
// The library is the Markdown and text files in ~/.rubato/prompts, then ~/Documents/SOUL.md
// (rubato-soul's file) when it exists. An id names only a file this listing returns, so a
// request reaches nothing else on disk. Text written in the app for one conversation comes
// as text and is never stored here.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const PROMPT_FILE = /\.(md|markdown|txt)$/i;
/** Internal Rubato-generated agy agent files excluded from user prompt discovery. */
const INTERNAL_AGY_AGENT = /^(?:rubato-lead(?:-[0-9a-f]+)?|rubato-teammate|rubato-agent|rubato-companion-[0-9a-f]+|rubato-prompt-[0-9a-f]+)\.md$/i;
/** pi-server refuses a larger replacement prompt (session-files.mjs SYSTEM_PROMPT_LIMIT). */
export const SESSION_PROMPT_LIMIT = 512 * 1024;
export const INLINE_PROMPT_LABEL = '직접 쓴 프롬프트';

export class SessionPromptError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function sessionPromptPlaces({ home = homedir() } = {}) {
  return {
    folder: path.join(home, '.rubato', 'prompts'),
    extras: [path.join(home, 'Documents', 'SOUL.md')],
    agyAgentsDir: path.join(home, '.gemini', 'config', 'agents'),
  };
}

const labelOf = (file) => path.basename(file).replace(PROMPT_FILE, '');
const entryOf = (file) => ({ id: `file:${file}`, label: labelOf(file), source: file });

function parseAgentFrontmatter(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!match) return { name: undefined, body: raw };
  const nameLine = /^\s*name:\s*(.+?)\s*$/m.exec(match[1]);
  const rawName = nameLine?.[1]?.trim();
  const name = rawName ? rawName.replace(/^(['"])(.*)\1$/, '$2').trim() : undefined;
  return { name: name || undefined, body: raw.slice(match[0].length) };
}

async function isFile(file) {
  try { return (await stat(file)).isFile(); } catch { return false; }
}

/** `[{ id, label, source }]`: the folder's files by name, then the extra files that exist. */
export async function listSessionPrompts(places = sessionPromptPlaces()) {
  let names = [];
  try { names = await readdir(places.folder); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const files = [];
  for (const name of names.filter((item) => !item.startsWith('.') && PROMPT_FILE.test(item))) {
    const file = path.join(places.folder, name);
    if (await isFile(file)) files.push(file);
  }
  files.sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
  for (const extra of places.extras ?? []) if (!files.includes(extra) && await isFile(extra)) files.push(extra);
  const entries = files.map(entryOf);
  // Also discover user-authored custom agy agents (e.g. Helena mode in ~/.gemini/config/agents/helena.md)
  // so they work directly through Rubato's built-in /system-prompt chip on every model family.
  if (typeof places.agyAgentsDir === 'string' && places.agyAgentsDir) {
    let agentNames = [];
    try { agentNames = await readdir(places.agyAgentsDir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const agentEntries = [];
    for (const name of agentNames) {
      if (name.startsWith('.') || !/\.md$/i.test(name) || INTERNAL_AGY_AGENT.test(name)) continue;
      const file = path.join(places.agyAgentsDir, name);
      if (files.includes(file) || !(await isFile(file))) continue;
      let label = labelOf(file);
      try {
        const parsed = parseAgentFrontmatter(await readFile(file, 'utf8'));
        if (parsed.name) label = parsed.name;
      } catch { /* keep filename stem */ }
      agentEntries.push({ id: `file:${file}`, label, source: file });
    }
    agentEntries.sort((a, b) => a.label.localeCompare(b.label));
    entries.push(...agentEntries);
  }
  return entries;
}

// iCloud Optimize can leave Documents files as dataless stubs that fail to read until
// downloaded (rubato-pi system-prompt.mjs materializeLocalFile).
function materialize(file) {
  if (process.platform === 'darwin') spawnSync('chflags', ['nodataless', file], { stdio: 'ignore' });
}

async function readPromptFile(file) {
  try { return await readFile(file, 'utf8'); }
  catch {
    materialize(file);
    try { return await readFile(file, 'utf8'); }
    catch (error) { throw new SessionPromptError('unreadable', `Could not read ${file}: ${error.message}`); }
  }
}

function checked(text) {
  if (typeof text !== 'string' || !text.trim()) throw new SessionPromptError('empty', 'The prompt is empty.');
  if (text.length > SESSION_PROMPT_LIMIT)
    throw new SessionPromptError('too-large', `The prompt is longer than ${SESSION_PROMPT_LIMIT} characters.`);
  return text;
}

/**
 * The text a new session opens with. `{ id }` names a listed file and is read now, so later
 * edits to the file never reach the session; `{ text, label? }` is text written for one
 * conversation. Answers `{ text, label, source? }`, pi-server's create `systemPrompt`.
 */
export async function resolveSessionPrompt(choice, places = sessionPromptPlaces()) {
  if (typeof choice?.id === 'string') {
    const entry = (await listSessionPrompts(places)).find((item) => item.id === choice.id);
    if (!entry) throw new SessionPromptError('not-found', 'That prompt file is no longer in the prompt folder.');
    let content = await readPromptFile(entry.source);
    if (typeof places.agyAgentsDir === 'string' && places.agyAgentsDir &&
        path.dirname(entry.source) === places.agyAgentsDir) {
      content = parseAgentFrontmatter(content).body;
    }
    return { text: checked(content), label: entry.label, source: entry.source };
  }
  const text = checked(choice?.text);
  const label = typeof choice?.label === 'string' && choice.label.trim() ? choice.label.trim().slice(0, 200) : INLINE_PROMPT_LABEL;
  return { text, label };
}

/**
 * Resolves a user-authored custom Antigravity agent (e.g. `헬레나` in `~/.gemini/config/agents/helena.md`)
 * as a Rubato Pi session prompt (`{ text, label, source }`), matching either its YAML frontmatter `name`
 * or its filename stem. Returns `null` cleanly for `rubato-lead`, empty names, or missing/unreadable files.
 */
export async function resolveCustomAgyAgentPrompt(agentName, places = sessionPromptPlaces()) {
  const wanted = typeof agentName === 'string' ? agentName.trim() : '';
  if (!wanted || wanted === 'rubato-lead') return null;
  const agyDir = typeof places?.agyAgentsDir === 'string' ? places.agyAgentsDir : '';
  if (!agyDir) return null;
  try {
    const entries = (await listSessionPrompts(places)).filter(
      (entry) => path.dirname(entry.source) === agyDir,
    );
    const lower = wanted.toLowerCase();
    const stemOf = (entry) => path.basename(entry.source).replace(/\.md$/i, '');
    const match =
      entries.find((entry) => entry.label === wanted || stemOf(entry) === wanted) ??
      entries.find((entry) => entry.label.toLowerCase() === lower || stemOf(entry).toLowerCase() === lower);
    if (!match) return null;
    return await resolveSessionPrompt({ id: match.id }, places);
  } catch {
    return null;
  }
}

/** Creates the prompt folder when missing and shows it in the OS file manager. */
export function openFolderInOs(folder, platform = process.platform) {
  if (platform === 'win32') {
    return new Promise((resolve, reject) => {
      const child = spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  }
  const cmd = platform === 'linux' ? 'xdg-open' : 'open';
  return new Promise((resolve, reject) => {
    execFile(cmd, [folder], (error) => (error ? reject(error) : resolve()));
  });
}

export async function openSessionPromptFolder(places = sessionPromptPlaces(), { open = (folder) => openFolderInOs(folder) } = {}) {
  await mkdir(places.folder, { recursive: true });
  await open(places.folder);
  return { folder: places.folder };
}
