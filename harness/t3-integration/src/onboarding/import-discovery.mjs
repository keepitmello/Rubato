// Local inventory only. Callers must project public metadata, not serialize
// entire items: MCP definitions in particular can contain credentials.
import { createHash } from 'node:crypto';
import { constants, lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseSkillFrontmatter } from '../../../rubato-pi/src/skills-section.mjs';
import { codexConfig } from './import-discovery-codex.mjs';

const jsonc = createRequire(new URL('../../../../packages/rubato-config-core/package.json', import.meta.url))('jsonc-parser');
const CLAUDE = 'Claude Code';
const CODEX = 'Codex';
const AGY = 'Antigravity';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const entries = (value) => object(value) ? Object.entries(value) : [];
const list = (value) => Array.isArray(value) ? value : [];
const once = (...dirs) => [...new Set(dirs.filter(local).map(p => resolve(p)))];

function local(p) {
  return typeof p === 'string' && isAbsolute(p) && !/^[\\/]{2}|[\0\r\n]/.test(p);
}

// Test each component, not just the leaf (a skills directory may be a
// junction). The supplied home and harness roots are trusted by the caller.
function reader(roots) {
  const directories = new Map(roots.map(dir => [dir, true]));
  async function directory(dir) {
    if (!directories.has(dir)) {
      const parent = dirname(dir);
      const ok = (parent === dir || await directory(parent)) &&
        await lstat(dir).then(s => s.isDirectory(), () => false);
      directories.set(dir, ok);
    }
    return directories.get(dir);
  }
  async function file(path) {
    return await directory(dirname(path)) && lstat(path).then(s => s.isFile() && s.nlink === 1, () => false);
  }
  async function text(path) {
    if (!await file(path)) return '';
    let handle;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const info = await handle.stat();
      if (!info.isFile() || info.size > 8 * 1024 * 1024) return '';
      return (await handle.readFile('utf8')).replace(/^\uFEFF/, '');
    } catch { return ''; } finally { await handle?.close(); }
  }
  async function children(dir, directoriesOnly = false) {
    if (!await directory(dir)) return [];
    return (await readdir(dir, { withFileTypes: true }).catch(() => []))
      .filter(entry => !entry.name.startsWith('.') && (!directoriesOnly || entry.isDirectory()))
      .map(entry => entry.name).sort();
  }
  async function json(path) {
    const raw = await text(path);
    if (!raw) return {};
    try { return JSON.parse(raw) ?? {}; } catch {
      const errors = [];
      try {
        const value = jsonc.parse(raw, errors, { allowTrailingComma: true });
        if (!errors.length && object(value)) return value;
      } catch { /* Optional metadata, not a reason to stop the scan. */ }
      return {};
    }
  }
  async function query(path, sql) {
    if (!await file(path)) return [];
    let db;
    try {
      const { DatabaseSync } = await import('node:sqlite');
      // Even a read-only connection can create -shm/-wal sidecars. Read
      // only the checkpointed database; never open a live writable handle.
      db = new DatabaseSync(`${pathToFileURL(path).href}?immutable=1&mode=ro`, { readOnly: true });
      db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON');
      return db.prepare(sql).all();
    } catch { return []; } finally { db?.close(); }
  }
  return { text, children, json, query };
}

function timestamp(value) {
  if (!value || !['number', 'string'].includes(typeof value)) return;
  const n = Number(value);
  const date = new Date(Number.isFinite(n) ? n * (n < 1e11 ? 1000 : 1) : value);
  if (Number.isFinite(+date)) return date.toISOString();
}

function skillMetadata(content, fallback) {
  const data = parseSkillFrontmatter(content);
  const name = data.name && /^[\p{L}\p{N}_. -]{1,120}$/u.test(data.name)
    ? data.name.trim() || fallback : fallback;
  const description = /^[>|][-+]?$/.test(data.description)
    ? /^description:[ \t]*[>|][-+]?[ \t]*((?:\r?\n[ \t]+[^\n]*)+)/m.exec(content)?.[1] ?? ''
    : data.description ?? '';
  return { name, summary: description.replace(/\s+/g, ' ').trim().slice(0, 180) || name };
}

// Never copy free-form configuration, commands, environment variables,
// headers, allow-lists or model endpoint settings into preference prompts.
function preferences(data) {
  const result = [];
  for (const [key, pattern] of [
    ['language', /^(?:[a-z]{2,3}(?:[-_][a-z]{2,4})?|한국어|한국말|영어|Korean|English|Japanese|日本語|Chinese|中文|简体中文|繁體中文|Spanish|Español|French|Français|German|Deutsch|Italian|Italiano|Portuguese|Português|Russian|Русский|Hindi|Arabic|Vietnamese|Thai|Turkish|Indonesian|Dutch|Polish)$/iu],
    ['locale', /^[a-z]{2,3}(?:[-_][a-z]{2,4})?$/i],
    ['outputStyle', /^(?:default|explanatory|learning|concise|verbose)$/i],
    ['personality', /^(?:friendly|pragmatic|none)$/],
    ['model_verbosity', /^(?:low|medium|high)$/],
    ['model_reasoning_effort', /^(?:none|minimal|low|medium|high|xhigh)$/],
    ['editor.tabSize', /^(?:[1-9]|1[0-6])$/],
    ['editor.insertSpaces', /^(?:true|false)$/],
    ['editor.formatOnSave', /^(?:true|false)$/],
  ]) {
    const value = data[key];
    if (['string', 'boolean', 'number'].includes(typeof value) && pattern.test(String(value))) {
      result.push(`${key}: ${value}`);
    }
  }
  return result.join('\n');
}

export async function discoverImports({ env, platform, harnessDir, registeredPaths = [] }) {
  const windows = platform === 'win32';
  const home = windows ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE;
  if (!local(home)) return [];
  const read = reader(once(home, harnessDir));
  const pathKey = p => windows ? normalize(p).toLowerCase() : normalize(p);
  const items = new Map();
  const names = new Map();
  const builtin = new Set();
  const registered = new Set();
  const skillRoots = [];
  const projectPaths = new Map();
  for (const path of registeredPaths) {
    if (local(path)) registered.add(pathKey(await realpath(path).catch(() => resolve(path))));
  }

  function add(source, item) {
    const { kind, path, name, content, mcp } = item;
    const fingerprint = kind === 'project' ? pathKey(path) : hash(JSON.stringify([content, mcp]));
    if (kind === 'skill' && builtin.has(hash(content))) return;
    const id = hash(JSON.stringify([kind, kind === 'project' ? '' : name, fingerprint]));
    const prev = items.get(id);
    if (prev) {
      if (!prev.sources.includes(source)) prev.sources.push(source);
      if (item.recentAt && item.recentAt > (prev.recentAt ?? '')) prev.recentAt = item.recentAt;
      return;
    }
    const found = { ...item, id, sources: [source] };
    if (kind === 'skill' || kind === 'mcp') {
      const key = `${kind}:${name.toLowerCase()}`;
      if (names.has(key)) {
        found.conflict = true;
        const other = names.get(key);
        if (other) other.conflict = true;
      }
      names.set(key, found);
    }
    items.set(id, found);
  }

  // Project locations are hints, not permission to read arbitrary files.
  // Check only standard skill subdirectories, never chat files or lossy slugs.
  function project(source, hint, date) {
    if (typeof hint !== 'string') return;
    let path = hint;
    if (hint.startsWith('file:')) {
      try {
        const url = new URL(hint);
        if (url.host) return;
        path = fileURLToPath(url);
      } catch { return; }
    }
    // Rust on Windows can persist the extended-length drive prefix.
    if (windows && /^\\\\\?\\[a-z]:\\/i.test(path)) path = path.slice(4);
    if (!local(path)) return;
    const key = JSON.stringify([source, path]);
    const recentAt = timestamp(date);
    if (!projectPaths.has(key) || recentAt > (projectPaths.get(key).recentAt ?? '')) {
      projectPaths.set(key, { source, path, recentAt });
    }
  }
  function projects(source, data) {
    for (const [key, value] of entries(data)) {
      const date = value?.lastActiveAt ?? value?.lastUsed ?? value?.lastOpened ?? value?.updatedAt ?? value?.lastUsedAt;
      project(source, key, date);
      project(source, typeof value === 'string' ? value : value?.path, date);
    }
    for (const row of list(data)) {
      project(source, typeof row === 'string' ? row : row?.folderUri ?? row?.path ?? row?.folder ?? row?.uri,
        row?.lastOpened ?? row?.updatedAt);
    }
  }
  async function instruction(source, path) {
    const content = await read.text(path);
    if (content.trim()) add(source, { kind: 'instruction', path, name: basename(path), content,
      summary: `${content.trim().split('\n').length} lines` });
  }
  function settings(source, path, data) {
    const content = preferences(data);
    if (content) add(source, { kind: 'preference', path, name: basename(path), content,
      summary: content.replaceAll('\n', ' · ') });
    for (const [name, mcp] of entries(data.mcpServers ?? data.mcp_servers)) {
      if (!object(mcp) || !/^[\p{L}\p{N}_.@/ -]{1,128}$/u.test(name) ||
          ![mcp.command, mcp.url, mcp.serverUrl].some(v => typeof v === 'string' && v.trim())) continue;
      if (name === 'rubato-tools') continue;
      add(source, { kind: 'mcp', name, path, mcp, summary: mcp.command ? 'MCP · stdio' : 'MCP · HTTP' });
    }
  }
  async function config(source, path) {
    const data = await read.json(path);
    settings(source, path, data);
    projects(source, data.projects);
    projects(source, data.recentProjects);
    return data;
  }
  async function skills(source, dir, depth = 0) {
    for (const folder of await read.children(dir, true)) {
      if (['node_modules', '__pycache__'].includes(folder)) continue;
      const path = join(dir, folder, 'SKILL.md');
      const content = await read.text(path);
      if (!content.trim()) {
        if (depth < 4) await skills(source, dirname(path), depth + 1);
        continue;
      }
      const meta = skillMetadata(content, folder);
      if (source !== 'bundled' && source !== 'installed') add(source, { kind: 'skill', path, content, ...meta });
      else {
        if (source === 'bundled') builtin.add(hash(content));
        names.set(`skill:${meta.name.toLowerCase()}`, null);
        names.set(`skill:${folder.toLowerCase()}`, null);
      }
    }
  }
  async function claudeRules(dir, depth = 0) {
    for (const name of await read.children(dir)) {
      if (/\.md$/i.test(name)) await instruction(CLAUDE, join(dir, name));
      else if (depth < 4) await claudeRules(join(dir, name), depth + 1);
    }
  }

  if (local(harnessDir)) await skills('bundled', join(harnessDir, 'skills'));
  await skills('installed', join(home, '.rubato-pi', 'agent', 'skills'));
  for (const [name] of entries((await read.json(join(home, '.rubato', 'mcp.json'))).mcpServers)) {
    names.set(`mcp:${name.toLowerCase()}`, null);
  }
  await config(CLAUDE, join(home, '.claude.json'));
  for (const dir of once(env.CLAUDE_CONFIG_DIR, join(home, '.claude'))) {
    skillRoots.push([CLAUDE, join(dir, 'skills')]);
    await instruction(CLAUDE, join(dir, 'CLAUDE.md'));
    await claudeRules(join(dir, 'rules'));
    for (const name of ['.claude.json', 'config.json', 'settings.json', 'settings.local.json', '.mcp.json']) {
      await config(CLAUDE, join(dir, name));
    }
    for (const folder of await read.children(join(dir, 'projects'), true)) {
      const meta = await read.json(join(dir, 'projects', folder, 'sessions-index.json'));
      project(CLAUDE, meta.originalPath);
      for (const row of list(meta.entries)) project(CLAUDE, row?.projectPath ?? meta.originalPath, row?.modified);
    }
  }
  for (const dir of once(env.CODEX_HOME, join(home, '.codex'))) {
    skillRoots.push([CODEX, join(dir, 'skills')]);
    for (const name of ['AGENTS.md', 'AGENTS.override.md']) await instruction(CODEX, join(dir, name));
    const path = join(dir, 'config.toml');
    let data;
    try { data = codexConfig(await read.text(path)); } catch { data = {}; }
    settings(CODEX, path, data);
    projects(CODEX, data.projects);
    const state = await read.json(join(dir, '.codex-global-state.json'));
    for (const key of ['electron-saved-workspace-roots', 'active-workspace-roots', 'project-order']) {
      projects(CODEX, state[key]);
    }
    for (const file of await read.children(dir)) {
      if (!/^state_\d+\.sqlite$/.test(file)) continue;
      const rows = await read.query(join(dir, file), 'SELECT cwd, MAX(updated_at) AS recent FROM threads GROUP BY cwd');
      for (const row of rows) project(CODEX, row.cwd, row.recent);
    }
  }
  const agyRoots = new Set(once(env.ANTIGRAVITY_HOME, join(home, '.antigravity')));
  for (const dir of once(env.GEMINI_HOME, join(home, '.gemini'))) {
    agyRoots.add(dir);
    for (const child of ['config', 'antigravity', 'antigravity-ide']) agyRoots.add(join(dir, child));
  }
  for (const dir of agyRoots) {
    skillRoots.push([AGY, join(dir, 'skills')]);
    await instruction(AGY, join(dir, 'GEMINI.md'));
    await config(AGY, join(dir, 'settings.json'));
    await config(AGY, join(dir, 'mcp_config.json'));
    for (const file of ['projects.json', 'trustedFolders.json', 'workspaces.json']) {
      const data = await read.json(join(dir, file));
      projects(AGY, data.projects ?? data.workspaces ?? data);
    }
  }
  const support = windows ? env.APPDATA || join(home, 'AppData', 'Roaming') : join(home, 'Library', 'Application Support');
  for (const root of once(env.ANTIGRAVITY_USER_DATA_DIR, ...['Antigravity', 'Antigravity - Insiders', 'Antigravity IDE']
    .map(name => join(support, name)))) {
    const dir = join(root, 'User');
    await config(AGY, join(dir, 'settings.json'));
    const global = join(dir, 'globalStorage');
    const storage = await read.json(join(global, 'storage.json'));
    projects(AGY, storage.backupWorkspaces?.folders);
    projects(AGY, storage.openedPathsList?.workspaces3);
    projects(AGY, storage.recentlyOpened?.entries);
    const recent = await read.query(join(global, 'state.vscdb'),
      "SELECT value FROM ItemTable WHERE key = 'history.recentlyOpenedPathsList'");
    for (const row of recent) {
      try { projects(AGY, JSON.parse(row.value).entries); } catch { /* invalid IDE cache */ }
    }
    for (const folder of await read.children(join(dir, 'workspaceStorage'), true)) {
      const meta = await read.json(join(dir, 'workspaceStorage', folder, 'workspace.json'));
      project(AGY, meta.folder, meta.lastOpened);
    }
  }

  const skillProjects = new Set();
  for (const hint of projectPaths.values()) {
    const path = await realpath(hint.path).catch(() => null);
    if (!path || !await stat(path).then(s => s.isDirectory(), () => false)) continue;
    add(hint.source, { kind: 'project', path, name: basename(path) || path, summary: path,
      registered: registered.has(pathKey(path)), ...(hint.recentAt && { recentAt: hint.recentAt }) });
    // Don't use a resolved alias to bypass the reader's component checks.
    if (pathKey(path) === pathKey(resolve(hint.path))) skillProjects.add(path);
  }
  skillRoots.push(['Agents', join(home, '.agents', 'skills')]);
  for (const path of skillProjects) {
    for (const [source, folder] of [[CLAUDE, '.claude'], [CODEX, '.codex'], [AGY, '.agent'],
      [AGY, '.antigravity'], ['Agents', '.agents']]) {
      skillRoots.push([source, join(path, folder, 'skills')]);
    }
  }
  for (const [source, dir] of skillRoots) await skills(source, dir);
  return [...items.values()];
}
