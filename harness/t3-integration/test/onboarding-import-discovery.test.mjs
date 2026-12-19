import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { discoverImports } from '../src/onboarding/import-discovery.mjs';

function fixture(t, platform = 'darwin') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rubato-import-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const at = (...parts) => join(home, ...parts);
  const env = platform === 'win32' ? { USERPROFILE: home, APPDATA: at('roaming') } : { HOME: home };
  const scan = (registeredPaths = []) => discoverImports({ env, platform, harnessDir: at('bundle'), registeredPaths });
  function put(file, data) {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), typeof data === 'string' ? data : JSON.stringify(data));
  }
  function database(file, sql, params) {
    mkdirSync(dirname(at(file)), { recursive: true });
    const db = new DatabaseSync(at(file));
    try {
      db.exec('PRAGMA journal_mode=WAL; ' + sql);
      db.prepare('INSERT INTO ' + params[0] + ' VALUES (?, ?)').run(...params.slice(1));
    } finally { db.close(); }
  }
  const snapshot = () => readdirSync(home, { recursive: true }).sort().map(file => {
    const info = statSync(at(file));
    return [file, info.mtimeMs, info.isFile() && createHash('sha256').update(readFileSync(at(file))).digest('hex')];
  });
  return { at, env, scan, put, database, snapshot };
}

const skill = (name, description) => `---\nname: ${name}\ndescription: >\n  ${description}\n  on demand\n---\nBody`;
for (const platform of ['darwin', 'win32']) {
  test(`${platform}: all tools, source merging, conflict badges, privacy and immutable rescan`, async t => {
    const { at, env, scan, put, database, snapshot } = fixture(t, platform);
    const repo = at('work', '한글 #1');
    const uri = pathToFileURL(repo).href;
    mkdirSync(repo, { recursive: true });
    symlinkSync(repo, at('alias'), 'junction');
    put('file', 'not a directory');
    put('.claude.json', {
      projects: { [repo]: { lastActiveAt: 1700000000000 }, [at('file')]: {}, [at('missing')]: {}, relative: {} },
      mcpServers: { docs: { command: 'docs', args: ['SECRET'], env: { TOKEN: 'SECRET' } } },
    });
    put('.claude/CLAUDE.md', 'Global Claude rules');
    put('.claude/settings.json', { language: 'Korean', env: { SECRET: 'SECRET' }, hooks: { enabled: 'SECRET' } });
    put('.claude/skills/folder/SKILL.md', skill('format', 'Format'));
    put('.codex/skills/format/SKILL.md', skill('format', 'Format'));
    put('.codex/skills/.system/hidden/SKILL.md', 'SECRET');
    put('.codex/AGENTS.md', 'Global Codex rules');
    put('.codex/config.toml', `
model_reasoning_effort = "high" # global
api_key = "SECRET"
developer_instructions = """
[mcp_servers.fake]
command = "SECRET"
"""
[projects.${JSON.stringify(at('alias'))}]
trust_level = 'trusted'
[mcp_servers."docs.local"]
command = 'local'
args = [
  '--url', # keep comma
  "https://example.org/#hash",
]
env = { TOKEN = 'SECRET', SIZE = "10" }
[mcp_servers.remote]
url = 'https://example.org/SECRET'
[mcp_servers.remote.http_headers]
Authorization = 'SECRET'
`);
    put('.gemini/GEMINI.md', 'Global Gemini rules');
    put('.gemini/config/mcp_config.json', { mcpServers: { docs: { command: 'other' }, 'rubato-tools': { command: 'own' } } });
    put('.gemini/antigravity/skills/another/SKILL.md', skill('format', 'Different'));
    put('bundle/skills/builtin/SKILL.md', skill('builtin', 'Bundled'));
    put('.agents/skills/renamed/SKILL.md', skill('builtin', 'Bundled'));
    put('.agents/skills/builtin/SKILL.md', skill('builtin', 'Customized'));
    const ide = (env.APPDATA ? 'roaming' : 'Library/Application Support') + '/Antigravity/User';
    put(ide + '/workspaceStorage/hash/workspace.json', { folder: uri });
    put(ide + '/settings.json', '{// comment\n "editor.tabSize": 2, "auth": "SECRET",}');
    database('.codex/state_5.sqlite', 'CREATE TABLE threads(cwd TEXT, updated_at INTEGER)', ['threads', repo, 1710000000]);
    const original = snapshot();
    const found = await scan([platform === 'win32' ? repo.toUpperCase() : at('alias')]);
    assert.deepEqual(await scan([repo]), found);
    assert.deepEqual(snapshot(), original);
    const byKind = kind => found.filter(x => x.kind === kind);
    const [project] = byKind('project');
    assert.equal(byKind('project').length, 1);
    assert.equal(project.path, repo);
    assert.deepEqual(project.sources, ['Claude Code', 'Codex', 'Antigravity']);
    assert.equal(project.registered, true);
    assert.equal(project.recentAt, new Date(1710000000000).toISOString());
    assert.deepEqual(byKind('instruction').map(x => x.name), ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']);
    assert.deepEqual(byKind('preference').map(x => x.content), ['language: Korean', 'model_reasoning_effort: high', 'editor.tabSize: 2']);
    assert.equal(byKind('skill').length, 3);
    assert.ok(byKind('skill').every(x => x.conflict));
    assert.deepEqual(byKind('skill').find(x => x.summary === 'Format on demand').sources, ['Claude Code', 'Codex']);
    assert.equal(byKind('mcp').length, 4);
    assert.ok(byKind('mcp').filter(x => x.name === 'docs').every(x => x.conflict));
    const local = byKind('mcp').find(x => x.name === 'docs.local');
    assert.deepEqual(local.mcp.args, ['--url', 'https://example.org/#hash']);
    assert.equal(local.mcp.env.TOKEN, 'SECRET');
    assert.equal(byKind('mcp').find(x => x.name === 'remote').mcp.http_headers.Authorization, 'SECRET');
    assert.doesNotMatch(JSON.stringify(found.map(({ mcp, ...publicAndModel }) => publicAndModel)), /SECRET/);
    put('.gemini/GEMINI.md', 'Changed Gemini rules');
    put('.gemini/config/mcp_config.json', { mcpServers: { docs: { command: 'changed' } } });
    const next = await scan([repo]);
    const stale = found.filter(x => !next.some(y => y.id === x.id));
    assert.deepEqual(stale.map(x => x.name), ['GEMINI.md', 'docs']);
  });
}

test('overrides, metadata-only projects and shared skills without chat transcripts', async t => {
  const { at, env, scan, put, database } = fixture(t);
  Object.assign(env, { CODEX_HOME: at('cx'), CLAUDE_CONFIG_DIR: at('cc'), GEMINI_HOME: at('gm'),
    ANTIGRAVITY_USER_DATA_DIR: at('ide') });
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'ignored']) mkdirSync(at(name));
  put('cc/projects/-a/sessions-index.json', { originalPath: at('a'), entries: [{ modified: '2026-01-01T00:00:00Z' }] });
  put('cc/projects/-ignored/chat.jsonl', { cwd: at('ignored') });
  put('cx/sessions/chat.jsonl', { cwd: at('ignored') });
  put('cx/.codex-global-state.json', { 'electron-saved-workspace-roots': [at('b')] });
  put('gm/projects.json', { projects: { [at('c')]: 'alias' } });
  put('gm/trustedFolders.json', { [at('d')]: 'TRUST_FOLDER' });
  put('ide/User/globalStorage/storage.json', { backupWorkspaces: { folders: [{ folderUri: pathToFileURL(at('e')).href }] } });
  database('ide/User/globalStorage/state.vscdb', 'CREATE TABLE ItemTable(key TEXT, value TEXT)',
    ['ItemTable', 'history.recentlyOpenedPathsList', JSON.stringify({ entries: [{ folderUri: pathToFileURL(at('f')).href }] })]);
  put('.agents/skills/test/SKILL.md', skill('test', 'Test'));
  const found = await scan();
  assert.deepEqual(found.filter(x => x.kind === 'project').map(x => x.name).sort(), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(found.find(x => x.name === 'a').recentAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(found.find(x => x.name === 'test').sources, ['Agents']);
});

test('empty, broken and linked sources are skipped without following file or directory links', async t => {
  const { at, put, scan } = fixture(t);
  assert.deepEqual(await scan(), []);
  put('private/SKILL.md', 'SECRET');
  put('private/AGENTS.md', 'SECRET');
  put('.claude/settings.json', '{');
  put('.gemini/settings.json', { language: 'SECRET', auth: { key: 'SECRET' } });
  put('.gemini/mcp_config.json', { mcpServers: { x: null } });
  put('.gemini/skills/test/SKILL.md', '');
  symlinkSync(at('private'), at('.codex'), 'junction');
  mkdirSync(at('.claude', 'skills'));
  symlinkSync(at('private'), at('.claude', 'skills', 'forbidden'), 'junction');
  if (process.platform !== 'win32') symlinkSync(at('private/SKILL.md'), at('.claude/CLAUDE.md'));
  assert.deepEqual(await scan(), []);
});

test('only changed source items go stale; broken Codex TOML does not mask other locations', async t => {
  const { put, scan } = fixture(t);
  put('.codex/config.toml', `[mcp_servers.first]
command = 'local'
[mcp_servers.first.env]
KEY = 'before'
[mcp_servers.second]
command = 'unchanged'
`);
  put('.claude/skills/write/SKILL.md', skill('write', 'One'));
  const before = await scan();
  put('.codex/config.toml', `mcp_servers.first = { command = "local", env = { KEY = 'after' } }
mcp_servers.second.command = 'unchanged'
`);
  put('.claude/skills/write/SKILL.md', skill('write', 'Two'));
  const after = await scan();
  assert.equal(after.length, 3);
  assert.deepEqual(before.filter(x => after.some(y => x.id === y.id)).map(x => x.name), ['second']);
  put('.codex/config.toml', `x = """unclosed\n[mcp_servers.fake]\ncommand = "fake"`);
  assert.deepEqual((await scan()).map(x => x.name), ['write']);
});

test('project skills and global rules stay in their scopes; installed Rubato entries only flag conflicts', async t => {
  const { at, put, scan } = fixture(t);
  put('.claude/rules/typescript/format.md', 'Format TypeScript');
  put('.claude.json', { projects: { [at('repo')]: {}, [at('redirect')]: {} } });
  put('repo/.agent/skills/team/ship/SKILL.md', skill('ship', 'Deploy'));
  put('repo/.claude/skills/report/SKILL.md', skill('report', 'Report'));
  put('repo/.agents/skills/task/SKILL.md', skill('task', 'Task'));
  put('repo/.claude/CLAUDE.md', 'Project-only instructions');
  put('other/.agents/skills/hidden/SKILL.md', skill('hidden', 'SECRET'));
  symlinkSync(at('other'), at('redirect'), 'junction');
  put('.rubato-pi/agent/skills/ship/SKILL.md', skill('ship', 'Already installed'));
  put('.rubato/mcp.json', { mcpServers: { dev: { command: 'SECRET' } } });
  put('.gemini/config/mcp_config.json', { mcpServers: { dev: { command: 'local' } } });
  const found = await scan();
  assert.deepEqual(found.filter(x => x.kind === 'instruction').map(x => x.name), ['format.md']);
  assert.deepEqual(found.filter(x => x.kind === 'skill').map(x => x.name).sort(), ['report', 'ship', 'task']);
  assert.deepEqual(found.filter(x => x.conflict).map(x => x.name).sort(), ['dev', 'ship']);
  assert.doesNotMatch(JSON.stringify(found), /SECRET|Already installed|Project-only/);
});
