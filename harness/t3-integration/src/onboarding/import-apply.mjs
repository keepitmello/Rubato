import { createHash, randomUUID } from 'node:crypto';
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { loadSkillEntries, parseSkillFrontmatter } from '../../../rubato-pi/src/skills-section.mjs';
import { normalizeMcpServerDeclaration, validateNodeEntryAsset } from '../../../pi-runtime/features/mcp-producers/registry.mjs';

const skip = reason => ({ status: 'skipped', reason });
const imported = name => ({ status: 'imported', name });
const stat = file => lstatSync(file, { throwIfNoEntry: false });
const privateFile = { flag: 'wx', mode: 0o600 };
const record = value => value && typeof value === 'object' && !Array.isArray(value);

// Walk from the supplied home, never mkdir -p through a pre-existing link/junction.
function directory(home, ...parts) {
  let dir = home;
  for (const part of parts) {
    dir = path.join(dir, part);
    if (!stat(dir)) mkdirSync(dir, { mode: 0o700 });
    if (!stat(dir).isDirectory()) throw new Error('Unsafe directory');
  }
  return dir;
}

function update(file, item, merge) {
  const before = stat(file);
  if (before && (!before.isFile() || before.nlink !== 1 ||
      (stat(item.path) && realpathSync(item.path) === realpathSync(file)))) return skip('unsafe-target');
  const raw = before ? readFileSync(file) : Buffer.alloc(0);
  const text = raw.toString('utf8');
  if (!Buffer.from(text).equals(raw)) return skip('invalid-target');
  const next = merge(text, !!before);
  if (typeof next !== 'string') return next;
  if (!before) {
    writeFileSync(file, next, privateFile);
  } else {
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, next, privateFile);
    try {
      if (!stat(file)?.isFile() || !readFileSync(file).equals(raw)) return skip('target-changed');
      writeFileSync(`${file}.${randomUUID()}.bak`, raw, privateFile);
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
  return imported(item.name);
}

function appendRule(file, item, content) {
  const digest = createHash('sha256').update(item.id).digest('hex');
  const marker = `<!-- rubato-import:${digest} -->`;
  return update(file, item, text => {
    const normalized = text.replace(/\r\n/g, '\n');
    if (text.includes(marker) || `\n${normalized}\n`.includes(`\n${content}\n`)) return skip('already-present');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const next = text + (text ? eol + eol : '') + marker + eol + content.replaceAll('\n', eol) + eol;
    return Buffer.byteLength(next) > 512 * 1024 ? skip('too-large') : next;
  });
}

// Same stdio-only contract as scripts/control/workflow-mcp.mjs. Unsupported
// options must not be silently discarded (in particular tool restrictions).
export function mcpDeclaration(item, home) {
  const { name, mcp } = item;
  if (!/^[\w-]+$/.test(name) ||
      ['__proto__', 'constructor', 'prototype', '_ast_grep', 'rubato-memory', 'rubato-tools'].includes(name) ||
      !record(mcp)) return skip('unsupported-mcp');
  const config = { ...mcp };
  if (typeof config.disabled === 'boolean') {
    config.enabled = !config.disabled && (config.enabled ?? true);
    delete config.disabled;
  }
  for (const [source, target] of [['enabled_tools', 'includeTools'], ['disabled_tools', 'excludeTools']]) {
    if (Object.hasOwn(config, source) && !Object.hasOwn(config, target)) {
      config[target] = config[source];
      delete config[source];
    }
  }
  // Codex expresses each limit in seconds. Never drop a restriction or
  // silently replace a conflicting native timeout on a mixed declaration.
  for (const [source, target] of [['startup_timeout_sec', 'startupTimeoutMs'], ['tool_timeout_sec', 'requestTimeoutMs']]) {
    if (!Object.hasOwn(config, source)) continue;
    const seconds = config[source];
    if (Object.hasOwn(config, target) || typeof seconds !== 'number' || !Number.isSafeInteger(seconds * 1000)) {
      return skip('unsupported-mcp');
    }
    config[target] = seconds * 1000;
    delete config[source];
  }
  try {
    const server = normalizeMcpServerDeclaration(name, config, { registrationCwd: home });
    if (server.type !== 'stdio' || server.exposure === 'proxy' || !server.command) return skip('unsupported-mcp');
    return { server, config };
  } catch {
    return skip('unsupported-mcp');
  }
}

function addMcp(file, item, home) {
  const { name } = item;
  const { server, config } = mcpDeclaration(item, home);
  if (!server) return skip('unsupported-mcp');
  try { validateNodeEntryAsset(server); } catch { return skip('unsupported-mcp'); }
  return update(file, item, (text, exists) => {
    const current = exists ? JSON.parse(text) : { mcpServers: {} };
    if (!record(current?.mcpServers)) return skip('invalid-target');
    if (Object.hasOwn(current.mcpServers, name)) return skip('already-present');
    current.mcpServers[name] = config;
    return `${JSON.stringify(current, null, 2)}\n`;
  });
}

function copyResources(source, dest, markdown) {
  let remaining = 32 * 1024 * 1024;
  let entries = 2048;
  function visit(from, to, depth) {
    if (depth > 16) throw new Error('Resource limit');
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const { name } = entry;
      if (--entries < 0) throw new Error('Resource limit');
      if (name.startsWith('.') || /^(skill\.md|node_modules|__pycache__|credentials\.json|id_rsa)$/i.test(name) ||
          /\.(pem|key|pfx|p12)$/i.test(name) || entry.isSymbolicLink()) continue;
      if (!depth && !['scripts', 'references', 'assets', 'templates'].includes(name) && !markdown.includes(name)) continue;
      const input = path.join(from, name);
      const output = path.join(to, name);
      const info = stat(input);
      if (info.isDirectory()) {
        mkdirSync(output, { mode: 0o700 });
        visit(input, output, depth + 1);
      } else if (info.isFile() && info.nlink === 1) {
        remaining -= info.size;
        if (remaining < 0) throw new Error('Resource limit');
        copyFileSync(input, output, constants.COPYFILE_EXCL);
      }
    }
  }
  visit(source, dest, 0);
}

function addSkill(home, item, content, { harnessDir, env }) {
  const header = /^---\n([\s\S]*?)\n---[ \t]*\n([\s\S]+)$/.exec(content);
  const fields = parseSkillFrontmatter(content);
  if (!header || !header[2].trim() || !fields.name || !fields.description || Buffer.byteLength(content) > 256 * 1024 ||
      header[1].match(/^name:/gm)?.length !== 1) return skip('invalid-skill');
  const original = fields.name;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(original) ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(original) || path.basename(item.path).toLowerCase() !== 'skill.md') {
    return skip('invalid-skill');
  }
  if (!stat(item.path)?.isFile()) return skip('unsafe-source');
  const source = path.dirname(realpathSync(item.path));
  const target = directory(home, '.rubato-pi', 'agent', 'skills');
  const roots = [path.join(home, '.agents', 'skills'), path.join(harnessDir, 'skills'), target];
  for (const root of roots.slice(0, 2)) {
    if (stat(root) && realpathSync(root) === realpathSync(target)) return skip('unsafe-target');
  }
  if (realpathSync(target).startsWith(source + path.sep) || realpathSync(target) === source) return skip('unsafe-target');
  // The editor may suggest a different slug on a retry. Bind the copy to the
  // discovery fingerprint without persisting private source paths or text.
  const digest = createHash('sha256').update(item.id).digest('hex');
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const marker = path.join(target, entry.name, '.rubato-import');
    const info = stat(marker);
    if (info?.isFile() && info.size === digest.length && readFileSync(marker, 'utf8') === digest) {
      return skip('already-present');
    }
  }
  const taken = new Set(loadSkillEntries(roots.map(dir => ({ dir, source: 'user' })), { env })
    .map(skill => skill.name.toLowerCase()));
  const exists = name => taken.has(name.toLowerCase()) || roots.some(dir => stat(path.join(dir, name)));
  // A shared skill is already visible to Pi. Give the optimized copy its own
  // stable invocation name rather than shadowing or replacing the original.
  if (stat(path.join(target, original))) return skip('already-present');
  const name = exists(original) ? `${original}-rubato` : original;
  if (exists(name)) return skip('already-present');
  const body = content.replace(/^name:.*$/m, `name: ${name}`);
  const dest = path.join(target, name);
  const stage = mkdtempSync(path.join(target, '.import-'));
  try {
    copyResources(source, stage, `${item.content ?? ''}\n${content}`);
    writeFileSync(path.join(stage, 'SKILL.md'), `${body}\n`, privateFile);
    writeFileSync(path.join(stage, '.rubato-import'), digest, privateFile);
    if (stat(dest)) return skip('already-present');
    renameSync(stage, dest);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return imported(name);
}

export async function applyImport(item, optimized, ctx) {
  if (!item?.id || item.id !== optimized?.id || optimized.skip) return skip('not-selected');
  const { env } = ctx;
  const home = ctx.platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE;
  try {
    if (!home || !path.isAbsolute(home) || !stat(home)?.isDirectory()) return skip('unsafe-target');
    const content = typeof optimized.content === 'string' ? optimized.content.trim().replace(/\r\n?/g, '\n') : '';
    if (item.kind !== 'mcp' && (!content || content.includes('\0'))) return skip('empty-content');
    if (item.kind === 'skill') return addSkill(home, item, content, ctx);
    const root = path.join(home, '.rubato');
    if (env.RUBATO_HOME && path.resolve(env.RUBATO_HOME) !== root) return skip('custom-target');
    if (item.kind === 'mcp') return addMcp(path.join(directory(home, '.rubato'), 'mcp.json'), item, home);
    if (item.kind !== 'instruction' && item.kind !== 'preference') return skip('unsupported-kind');
    const file = path.join(root, 'AGENTS.md');
    if (env.RUBATO_USER_AGENTS_FILE && path.resolve(env.RUBATO_USER_AGENTS_FILE) !== file) return skip('custom-target');
    directory(home, '.rubato');
    return appendRule(file, item, content);
  } catch {
    // Filesystem and JSON diagnostics can contain private paths and MCP values.
    return skip('apply-failed');
  }
}
