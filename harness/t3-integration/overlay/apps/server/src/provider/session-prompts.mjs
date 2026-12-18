// Shared by the Pi bridge and the GUI server. The prompts a new conversation can open with: the
// "시스템 프롬프트" row at the bottom of the composer's model picker, its slash items, and the
// phone's thread settings sheet. The chosen text becomes the session's whole system prompt:
// pi-server's create `systemPrompt`, the session-prompt engine patch's replacement entry.
//
// The library is the files a person registered (~/.rubato/session-prompts.json): each entry names
// a file where it already lives and the name the app shows for it. A file is read when a
// conversation starts on it, so later edits reach the next new conversation, never a started one.
// The first read of a missing registry fills it once from where prompts used to be found: the
// files in ~/.rubato/prompts, ~/Documents/SOUL.md and the person's own agents in
// ~/.gemini/config/agents (Helena). An id names only a registered file, so a request reaches
// nothing else on disk.
import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const PROMPT_FILE = /\.(md|markdown|txt)$/i;
/** Internal Rubato-generated agy agent files excluded from user prompt discovery. */
const INTERNAL_AGY_AGENT = /^(?:rubato-lead(?:-[0-9a-f]+)?|rubato-teammate|rubato-agent|rubato-companion-[0-9a-f]+|rubato-prompt-[0-9a-f]+)\.md$/i;
/** pi-server refuses a larger replacement prompt (session-files.mjs SYSTEM_PROMPT_LIMIT). */
export const SESSION_PROMPT_LIMIT = 512 * 1024;
export const INLINE_PROMPT_LABEL = '직접 쓴 프롬프트';
const LABEL_LIMIT = 200;

export class SessionPromptError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function sessionPromptPlaces({ home = homedir() } = {}) {
  return {
    registry: path.join(home, '.rubato', 'session-prompts.json'),
    folder: path.join(home, '.rubato', 'prompts'),
    extras: [path.join(home, 'Documents', 'SOUL.md')],
    agyAgentsDir: path.join(home, '.gemini', 'config', 'agents'),
  };
}

const stemOf = (file) => path.basename(file).replace(PROMPT_FILE, '');
const idOf = (file) => `file:${file}`;

/** `{ name, body }`: a Markdown agent file's YAML `name` and the text after its frontmatter. */
function parseFrontmatter(raw) {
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

/** The prompt a file holds: Markdown frontmatter is the file's metadata, not part of the prompt. */
async function promptTextOf(file) {
  const raw = await readPromptFile(file);
  return /\.(md|markdown)$/i.test(file) ? parseFrontmatter(raw).body : raw;
}

function checked(text) {
  if (typeof text !== 'string' || !text.trim()) throw new SessionPromptError('empty', 'The prompt is empty.');
  if (text.length > SESSION_PROMPT_LIMIT)
    throw new SessionPromptError('too-large', `The prompt is longer than ${SESSION_PROMPT_LIMIT} characters.`);
  return text;
}

function cleanLabel(label) {
  return typeof label === 'string' && label.trim() ? label.trim().slice(0, LABEL_LIMIT) : undefined;
}

/** The name a file shows by default: an agent file's frontmatter `name`, else its file name. */
async function defaultLabel(file) {
  if (/\.(md|markdown)$/i.test(file)) {
    try {
      const { name } = parseFrontmatter(await readFile(file, 'utf8'));
      if (name) return name.slice(0, LABEL_LIMIT);
    } catch { /* the file name stands */ }
  }
  return stemOf(file);
}

/** The person's own agents in the agy agents folder, by name (Rubato's generated ones left out). */
async function userAgyAgentFiles(dir) {
  if (typeof dir !== 'string' || !dir) return [];
  let names = [];
  try { names = await readdir(dir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const files = [];
  for (const name of names) {
    if (name.startsWith('.') || !/\.md$/i.test(name) || INTERNAL_AGY_AGENT.test(name)) continue;
    const file = path.join(dir, name);
    if (await isFile(file)) files.push(file);
  }
  return files;
}

/** Where prompts were found before the registry existed: the registry's first contents. */
async function seedFiles(places) {
  let names = [];
  try { names = await readdir(places.folder); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const files = [];
  for (const name of names.filter((item) => !item.startsWith('.') && PROMPT_FILE.test(item)).sort()) {
    const file = path.join(places.folder, name);
    if (await isFile(file)) files.push(file);
  }
  for (const extra of places.extras ?? []) if (!files.includes(extra) && await isFile(extra)) files.push(extra);
  for (const file of await userAgyAgentFiles(places.agyAgentsDir)) if (!files.includes(file)) files.push(file);
  return files;
}

// The route serves concurrent requests, but they edit one registry. Serialize the whole
// read/modify/write, including the first read that seeds it, not just the file replacement.
let registryQueue = Promise.resolve();
function withRegistry(operation) {
  const result = registryQueue.then(operation);
  registryQueue = result.then(() => {}, () => {});
  return result;
}

async function writeRegistry(places, prompts) {
  await mkdir(path.dirname(places.registry), { recursive: true });
  const temporary = `${places.registry}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, prompts }, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, places.registry);
}

/** `[{ path, label }]` as saved; a missing registry is filled once from the old places. */
async function readRegistry(places, { initialize = true } = {}) {
  let raw;
  try { raw = await readFile(places.registry, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const prompts = [];
    for (const file of await seedFiles(places)) prompts.push({ path: file, label: await defaultLabel(file) });
    if (initialize) await writeRegistry(places, prompts);
    return prompts;
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new SessionPromptError('unreadable', `${places.registry} is not valid JSON.`); }
  const list = Array.isArray(parsed?.prompts) ? parsed.prompts : [];
  return list.filter((item) => typeof item?.path === 'string' && path.isAbsolute(item.path))
    .map((item) => ({ path: item.path, label: cleanLabel(item.label) ?? stemOf(item.path) }));
}

/**
 * `[{ id, label, source, missing? }]` in the order they were registered. `missing` marks a file
 * that is no longer there: the picker leaves it out, settings offers to remove it.
 */
export async function listSessionPrompts(places = sessionPromptPlaces(), options) {
  const entries = [];
  for (const item of await withRegistry(() => readRegistry(places, options))) {
    const entry = { id: idOf(item.path), label: item.label, source: item.path };
    entries.push(await isFile(item.path) ? entry : { ...entry, missing: true });
  }
  return entries;
}

/** Registers a prompt file where it lives; registering it again answers the existing entry. */
export async function registerSessionPrompt(file, places = sessionPromptPlaces()) {
  if (typeof file !== 'string' || !path.isAbsolute(file))
    throw new SessionPromptError('invalid', 'Choose a prompt file on this Mac.');
  const resolved = path.resolve(file);
  if (!PROMPT_FILE.test(resolved))
    throw new SessionPromptError('invalid', 'A prompt file is a Markdown or text file (.md, .markdown, .txt).');
  if (!(await isFile(resolved))) throw new SessionPromptError('not-found', `${resolved} is not a file.`);
  checked(await promptTextOf(resolved));
  return withRegistry(async () => {
    const prompts = await readRegistry(places);
    const existing = prompts.find((item) => item.path === resolved);
    if (existing) return { id: idOf(resolved), label: existing.label, source: resolved };
    const label = await defaultLabel(resolved);
    await writeRegistry(places, [...prompts, { path: resolved, label }]);
    return { id: idOf(resolved), label, source: resolved };
  });
}

/** Takes a file off the list; the file itself stays where it is. */
export async function unregisterSessionPrompt(id, places = sessionPromptPlaces()) {
  await withRegistry(async () => {
    const prompts = await readRegistry(places);
    const next = prompts.filter((item) => idOf(item.path) !== id);
    if (next.length === prompts.length) throw new SessionPromptError('not-found', 'That prompt is not registered.');
    await writeRegistry(places, next);
  });
  return listSessionPrompts(places);
}

/** The name the app shows for a registered file. */
export async function renameSessionPrompt(id, label, places = sessionPromptPlaces()) {
  const name = cleanLabel(label);
  if (!name) throw new SessionPromptError('invalid', 'The name is empty.');
  await withRegistry(async () => {
    const prompts = await readRegistry(places);
    const index = prompts.findIndex((item) => idOf(item.path) === id);
    if (index < 0) throw new SessionPromptError('not-found', 'That prompt is not registered.');
    await writeRegistry(places, prompts.map((item, at) => (at === index ? { ...item, label: name } : item)));
  });
  return listSessionPrompts(places);
}

/**
 * The text a new session opens with. `{ id }` names a registered file and is read now, so later
 * edits to the file never reach the session; `{ text, label? }` is text handed over whole (a
 * legacy AGY thread's saved prompt). Answers `{ text, label, source? }`, pi-server's create
 * `systemPrompt`.
 */
export async function resolveSessionPrompt(choice, places = sessionPromptPlaces(), options) {
  if (typeof choice?.id === 'string') {
    const entry = (await listSessionPrompts(places, options)).find((item) => item.id === choice.id);
    if (!entry) throw new SessionPromptError('not-found', 'That prompt is no longer registered.');
    if (entry.missing) throw new SessionPromptError('not-found', `${entry.source} is no longer there.`);
    return { text: checked(await promptTextOf(entry.source)), label: entry.label, source: entry.source };
  }
  const text = checked(choice?.text);
  return { text, label: cleanLabel(choice?.label) ?? INLINE_PROMPT_LABEL };
}

/**
 * Resolves a user-authored custom Antigravity agent (e.g. `헬레나` in `~/.gemini/config/agents/helena.md`)
 * as a Rubato Pi session prompt (`{ text, label, source }`), matching either its YAML frontmatter `name`
 * or its filename stem. Returns `null` cleanly for `rubato-lead`, empty names, or missing/unreadable files.
 * Reads the agents folder itself, registered or not: a legacy AGY thread keeps the agent it ran on.
 */
export async function resolveCustomAgyAgentPrompt(agentName, places = sessionPromptPlaces()) {
  const wanted = typeof agentName === 'string' ? agentName.trim() : '';
  if (!wanted || wanted === 'rubato-lead') return null;
  try {
    const agents = [];
    for (const file of await userAgyAgentFiles(places?.agyAgentsDir))
      agents.push({ file, label: await defaultLabel(file), stem: stemOf(file) });
    const lower = wanted.toLowerCase();
    const match =
      agents.find((agent) => agent.label === wanted || agent.stem === wanted) ??
      agents.find((agent) => agent.label.toLowerCase() === lower || agent.stem.toLowerCase() === lower);
    if (!match) return null;
    return { text: checked(await promptTextOf(match.file)), label: match.label, source: match.file };
  } catch {
    return null;
  }
}
