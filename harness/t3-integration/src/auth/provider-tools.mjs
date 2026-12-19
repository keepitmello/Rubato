// First-run tools are independent of login state: Rubato's own OAuth can still work
// without a CLI. Only run a vendor installer on an explicit install-provider request.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { findAgy } from '../../agy-lead.mjs';
import { CLAUDE_CODE_LATEST_URL, compareSemver } from '../../../rubato-pi/src/claude-code-identity.mjs';
import { buildToolSearchPath, withStandardToolEnv } from '../../../rubato-pi/src/runtime-paths.mjs';

const execute = promisify(execFile);
function runFile(...args) {
  const result = execute(...args);
  result.child.stdin?.end();
  return result;
}
const tools = {
  anthropic: {
    name: 'claude', installer: 'https://claude.ai/install',
    latest: CLAUDE_CODE_LATEST_URL,
  },
  'openai-codex': {
    name: 'codex', installer: 'https://chatgpt.com/codex/install',
    latest: 'https://releases.openai.com/codex/channels/latest',
  },
  'antigravity-acp': {
    name: 'agy', installer: 'https://antigravity.google/cli/install',
    latest: 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/',
  },
};
export const providerToolIds = Object.keys(tools);

function version(text) {
  return text.match(/\b(?:v)?(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/)?.[1] ?? null;
}

function behind(current, latest) {
  const order = compareSemver(current, latest);
  return order < 0 || (order === 0 && current.includes('-') && !latest.includes('-'));
}

export function createProviderTools({ env = process.env, platform = process.platform, arch = process.arch,
  fetch = globalThis.fetch, run = runFile, exists = existsSync, findManaged = findAgy,
  renameBinary = rename, removeBackup = unlink } = {}) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const home = (win && env.USERPROFILE) || env.HOME;
  const local = win && (env.LOCALAPPDATA || (home && p.join(home, 'AppData', 'Local')));
  const supported = (win || platform === 'darwin') && ['x64', 'arm64'].includes(arch);
  const operations = new Map();
  const standard = withStandardToolEnv(env, { platform, home });
  const search = buildToolSearchPath(env, { platform, home }).value.split(p.delimiter);

  function installDir(name) {
    if (name === 'codex' && env.CODEX_INSTALL_DIR) return env.CODEX_INSTALL_DIR;
    if (win && local && name === 'codex') return p.join(local, 'Programs', 'OpenAI', 'Codex', 'bin');
    if (win && local && name === 'agy') return p.join(local, 'agy', 'bin');
    return home && p.join(home, '.local', 'bin');
  }

  async function locate(name) {
    const dirs = [installDir(name), ...search];
    if (win && env.APPDATA) dirs.push(p.join(env.APPDATA, 'npm'));
    for (const dir of dirs) {
      if (!dir || !p.isAbsolute(dir)) continue;
      const file = p.join(dir, win ? `${name}.exe` : name);
      if (exists(file)) return file;
      // npm on Windows puts a .cmd shim on PATH. Execute its known JS entrypoint
      // directly under Node/Electron rather than interpreting a shell command.
      if (win && name !== 'agy' && exists(p.join(dir, `${name}.cmd`))) {
        const entry = name === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js';
        const js = p.join(dir, 'node_modules', entry);
        if (exists(js)) return js;
      }
    }
    return name === 'agy' ? (await findManaged(env, platform, { arch })) ?? null : null;
  }

  async function read(url, timeout) {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok || (response.url && !response.url.startsWith('https://'))) {
      throw new Error(`Could not download ${url} (HTTP ${response.status}).`);
    }
    return response.text();
  }

  async function release(tool) {
    const target = `${win ? 'windows' : 'darwin'}_${arch === 'x64' ? 'amd64' : 'arm64'}`;
    const text = await read(tool.name === 'agy' ? `${tool.latest}${target}.json` : tool.latest, 6000);
    if (tool.name === 'claude') return version(text.trim());
    const data = JSON.parse(text);
    return version(tool.name === 'agy' ? data.version : data.tag_name);
  }

  async function probe(name) {
    const binaryPath = await locate(name);
    if (!binaryPath) return { binaryPath, installedVersion: null };
    try {
      const js = binaryPath.endsWith('.js');
      const { stdout, stderr } = await run(js ? process.execPath : binaryPath, js ? [binaryPath, '--version'] : ['--version'], {
        env: js ? { ...standard, ELECTRON_RUN_AS_NODE: '1' } : standard, timeout: 10_000, windowsHide: true,
      });
      return { binaryPath, installedVersion: version(stdout || stderr || '') };
    } catch {
      return { binaryPath, installedVersion: null };
    }
  }

  async function status(provider) {
    if (!providerToolIds.includes(provider)) throw new Error('Unknown provider tool.');
    const tool = tools[provider];
    const [localTool, latestVersion] = await Promise.all([
      probe(tool.name), supported ? release(tool).catch(() => null) : null,
    ]);
    const state = !localTool.binaryPath ? 'missing' : !localTool.installedVersion ? 'broken'
      : !latestVersion ? 'unknown' : behind(localTool.installedVersion, latestVersion) ? 'outdated' : 'current';
    return { provider, ...localTool, latestVersion, state, supported };
  }

  async function install(provider) {
    const before = await status(provider);
    if (!supported) throw new Error(`Unsupported platform: ${platform}-${arch}`);
    if (before.state === 'current') return before;
    const tool = tools[provider];
    const ext = win ? 'ps1' : 'sh';
    const script = await read(`${tool.installer}.${ext}`, 30_000);
    if (!script.trim() || /^\s*</.test(script)) throw new Error(`Invalid ${tool.name} installer.`);
    const dir = await mkdtemp(path.join(tmpdir(), 'rubato-provider-'));
    let backup;
    try {
      const file = path.join(dir, `install.${ext}`);
      // Windows PowerShell 5 otherwise interprets UTF-8 punctuation as the local ANSI codepage.
      await writeFile(file, win ? `\uFEFF${script}` : script, { mode: 0o600 });
      const executable = win ? p.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/bash';
      const args = win ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file] : [file];
      if (tool.name === 'claude') args.push('latest');
      // Both Google installers exit successfully without replacing an existing file.
      // Never move a managed runtime or a custom binary found elsewhere on PATH.
      if (tool.name === 'agy' && (before.state === 'broken' || before.state === 'outdated') &&
          installDir('agy') && before.binaryPath === p.join(installDir('agy'), win ? 'agy.exe' : 'agy')) {
        const sibling = before.binaryPath + '.' + randomUUID() + '.bak';
        await renameBinary(before.binaryPath, sibling);
        backup = sibling;
      }
      try {
        await run(executable, args, {
          cwd: dir, windowsHide: true, timeout: 600_000, maxBuffer: 8 * 1024 * 1024,
          env: { ...standard, CODEX_NON_INTERACTIVE: '1', CODEX_RELEASE: 'latest' },
        });
      } catch (error) {
        throw new Error(`${tool.name} installation failed: ${String(error.stderr || error.message).trim().slice(-600)}`);
      }
      // A working PATH fallback isn't proof that the displaced binary was replaced.
      const result = await probe(tool.name);
      if ((backup && result.binaryPath !== before.binaryPath) || !result.installedVersion ||
          (before.latestVersion && behind(result.installedVersion, before.latestVersion))) {
        throw new Error(`Could not verify ${tool.name} after installation (found ${result.installedVersion ?? 'no working binary'}, expected ${before.latestVersion ?? 'a version'}).`);
      }
      if (backup) await removeBackup(backup);
      return { ...before, ...result, state: before.latestVersion ? 'current' : 'unknown' };
    } catch (error) {
      if (backup) await renameBinary(backup, before.binaryPath);
      throw error;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  function ensure(provider) {
    if (!operations.has(provider)) operations.set(provider, install(provider).finally(() => operations.delete(provider)));
    return operations.get(provider);
  }
  return { status, ensure, locateAgy: () => locate('agy') };
}
