#!/usr/bin/env node
// Agent-accessible CLI for managing which Rubato environment hosts companions (Option A:
// live companion data stays on the chosen host; switching never deletes data on the old host).
// Personal automations (e.g. local Telegram clients) are intentionally outside this tool's scope.
//
// Usage:
//   node rubato-companion-host.mjs status [--settings <path>]
//   node rubato-companion-host.mjs set <environmentId|local> [--settings <path>]
//   node rubato-companion-host.mjs sync --to <ssh-host> [--companion-id <id>] [--dry-run] [--source <dir>]
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEFAULT_COMPANION_ID = 'segno';
const ID_PATTERN = /^[a-z][a-z0-9-]{0,47}$/;
const SSH_HOST_PATTERN = /^[a-zA-Z0-9._@-]{1,128}$/;

export function defaultClientSettingsPath(env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  return env.RUBATO_CLIENT_SETTINGS_PATH || path.join(home, '.rubato', 't3-home', 'userdata', 'client-settings.json');
}

export function companionDataPaths(companionId = DEFAULT_COMPANION_ID, env = process.env) {
  if (!ID_PATTERN.test(companionId)) throw new Error(`Invalid companion id: ${companionId}`);
  const home = env.HOME || env.USERPROFILE || homedir();
  const rubatoDir = path.join(home, '.rubato');
  const homeDir = companionId === DEFAULT_COMPANION_ID
    ? path.join(rubatoDir, 'companion')
    : path.join(rubatoDir, 'companions', companionId);
  const appDir = path.join(rubatoDir, 'companion-app', companionId);
  return { homeDir, appDir, companionId };
}

export function readHostSetting(settingsPath) {
  if (!existsSync(settingsPath)) return { settingsPath, exists: false, configuredHostId: null };
  const raw = JSON.parse(readFileSync(settingsPath, 'utf8'));
  const val = typeof raw?.rubatoCompanionHostEnvironmentId === 'string'
    ? raw.rubatoCompanionHostEnvironmentId.trim()
    : '';
  return { settingsPath, exists: true, configuredHostId: val || null };
}

export function writeHostSetting(settingsPath, target) {
  const trimmed = typeof target === 'string' ? target.trim() : '';
  if (!trimmed) throw new Error('Target environment id (or "local") is required');
  const current = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
  if (trimmed === 'local' || trimmed === 'primary') {
    delete current.rubatoCompanionHostEnvironmentId;
  } else {
    current.rubatoCompanionHostEnvironmentId = trimmed;
  }
  mkdirSync(path.dirname(settingsPath), { recursive: true });
  const tmp = `${settingsPath}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
  renameSync(tmp, settingsPath);
  return readHostSetting(settingsPath);
}

export function buildRsyncArgs({ sourceDir, remoteDir, sshHost, dryRun = false }) {
  if (!SSH_HOST_PATTERN.test(sshHost)) throw new Error(`Invalid SSH host: ${sshHost}`);
  const args = ['-az', '--partial'];
  if (dryRun) args.push('--dry-run', '--itemize-changes');
  args.push(`${sourceDir.replace(/\/+$/, '')}/`, `${sshHost}:${remoteDir.replace(/\/+$/, '')}/`);
  return args;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token === '--dry-run') { flags.dryRun = true; continue; }
    if (token === '--settings' || token === '--to' || token === '--companion-id' || token === '--source') {
      const value = rest[++i];
      if (!value) throw new Error(`Missing value for ${token}`);
      flags[token.slice(2)] = value;
      continue;
    }
    positional.push(token);
  }
  return { command, positional, flags };
}

export function runCli(argv = process.argv.slice(2), { env = process.env, spawn = spawnSync } = {}) {
  const { command, positional, flags } = parseArgs(argv);
  const settingsPath = flags.settings || defaultClientSettingsPath(env);

  if (command === 'status') {
    const host = readHostSetting(settingsPath);
    return {
      ok: true,
      mode: host.configuredHostId ? 'remote' : 'local',
      rubatoCompanionHostEnvironmentId: host.configuredHostId,
      settingsPath: host.settingsPath,
      settingsExists: host.exists,
    };
  }

  if (command === 'set') {
    const target = positional[0];
    if (!target) throw new Error('Usage: rubato-companion-host.mjs set <environmentId|local>');
    const next = writeHostSetting(settingsPath, target);
    return {
      ok: true,
      mode: next.configuredHostId ? 'remote' : 'local',
      rubatoCompanionHostEnvironmentId: next.configuredHostId,
      settingsPath: next.settingsPath,
      note: 'Previous host data is preserved. Reload/reconnect desktop client to apply immediately.',
    };
  }

  if (command === 'sync') {
    const sshHost = flags.to;
    if (!sshHost) throw new Error('Usage: rubato-companion-host.mjs sync --to <ssh-host> [--companion-id <id>] [--dry-run]');
    const companionId = flags['companion-id'] || DEFAULT_COMPANION_ID;
    const { homeDir, appDir } = companionDataPaths(companionId, env);
    const sourceDir = flags.source || homeDir;
    if (!existsSync(sourceDir)) throw new Error(`Companion home not found: ${sourceDir}`);
    const remoteHome = companionId === DEFAULT_COMPANION_ID
      ? '~/.rubato/companion'
      : `~/.rubato/companions/${companionId}`;
    const mkdirRes = flags.dryRun
      ? { status: 0 }
      : spawn('ssh', ['-o', 'BatchMode=yes', sshHost, `mkdir -p ${remoteHome}`], { encoding: 'utf8' });
    if (mkdirRes.status !== 0) throw new Error(mkdirRes.stderr || `ssh mkdir failed for ${sshHost}`);

    const rsyncArgs = buildRsyncArgs({ sourceDir, remoteDir: remoteHome, sshHost, dryRun: !!flags.dryRun });
    const res = spawn('rsync', rsyncArgs, { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(res.stderr || `rsync failed (${res.status})`);

    const appSynced = !flags.source && existsSync(appDir);
    let appOutput = '';
    if (appSynced) {
      const remoteApp = `~/.rubato/companion-app/${companionId}`;
      if (!flags.dryRun) {
        const mkApp = spawn('ssh', ['-o', 'BatchMode=yes', sshHost, `mkdir -p ${remoteApp}`], { encoding: 'utf8' });
        if (mkApp.status !== 0) throw new Error(mkApp.stderr || `ssh mkdir failed for ${remoteApp}`);
      }
      const appRes = spawn('rsync', buildRsyncArgs({ sourceDir: appDir, remoteDir: remoteApp, sshHost, dryRun: !!flags.dryRun }), { encoding: 'utf8' });
      if (appRes.status !== 0) throw new Error(appRes.stderr || `rsync app dir failed (${appRes.status})`);
      appOutput = appRes.stdout || '';
    }

    return {
      ok: true,
      companionId,
      sshHost,
      dryRun: !!flags.dryRun,
      sourceDir,
      remoteHome,
      appSynced,
      output: `${res.stdout || ''}${appOutput}`.trim(),
    };
  }

  throw new Error('Usage: rubato-companion-host.mjs <status|set|sync> ...');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const result = runCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
