import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  hasLocalAgyAgent,
  linkLocalAgyProfileConfig,
  localAgyAgent,
  localAgyApprovalSpawn,
  localAgyIsolated,
  localAgyLoginOwner,
  localAgyModels,
  localAgySpawn,
  localAgyWithAgentArgs,
  resolveApprovalBridgeNode,
} from '../overlay/apps/server/src/provider/RubatoLocalAgy.ts';

test('local agy is opt-in and uses only the native agent selector', () => {
  assert.equal(localAgyAgent([]), undefined);
  const agent = localAgyAgent([{ name: 'RUBATO_LOCAL_AGY_AGENT', value: '내 에이전트' }]);
  const command = localAgySpawn('/usr/bin/agy', agent, '/project', '/home/me', {
    PATH: '/usr/bin',
    HOME: '/isolated',
    CLOUD_CODE_URL: 'https://example.invalid',
    GEMINI_API_KEY: 'must-not-forward',
  });
  assert.deepEqual(command, {
    command: '/usr/bin/agy',
    args: ['acp', '--sandbox', '--agent', '내 에이전트'],
    cwd: '/project',
    env: { HOME: '/home/me', PATH: '/usr/bin', RUBATO_AGY_WORKSPACE: '/project' },
    shell: false,
    extendEnv: false,
  });
});

test('do not accept missing profiles that agy itself silently falls back for', () => {
  const listing = 'Available agents:\nlead-alt\n내 에이전트\n';
  assert.equal(hasLocalAgyAgent(listing, 'lead'), false);
  assert.equal(hasLocalAgyAgent(listing, '내 에이전트'), true);
});

test('picker preserves native Gemini names, labels Antigravity Claude 5.5 models, and filters out unsupported slugs', () => {
  const neon = { slug: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', isDefault: true };
  const helium = { slug: 'gemini-helium-high', name: 'Gemini Helium (High)' };
  const flash38 = { slug: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' };
  const opus = { slug: 'claude-opus-5-5', name: 'Claude Opus 5.5' };
  const sonnet = { slug: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' };
  const other = { slug: 'claude-opus-4-6', name: 'Claude Opus 4.6' };
  assert.deepEqual(localAgyModels([neon, helium, flash38, opus, sonnet, other], 'Antigravity'), [
    neon,
    helium,
    { slug: 'claude-opus-5-5', name: 'Opus 5.5 (Antigravity)' },
    { slug: 'claude-sonnet-5-5', name: 'Sonnet 5.5 (Antigravity)' },
  ]);
  assert.deepEqual(localAgyModels([], 'Antigravity'), []);
});

test('on Windows agy keeps its profile, temp and system folders, whatever the variable case', () => {
  const command = localAgySpawn('C:\\Users\\me\\.local\\bin\\agy.exe', 'rubato-lead', 'C:\\work', 'C:\\Users\\me', {
    Path: 'C:\\Windows\\System32',
    USERPROFILE: 'C:\\Users\\me',
    APPDATA: 'C:\\Users\\me\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    SystemRoot: 'C:\\Windows',
    TEMP: 'C:\\Temp',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    RUBATO_AGY_WORKSPACE: 'C:\\untrusted',
    GEMINI_API_KEY: 'must-not-forward',
  });
  assert.deepEqual(command.env, {
    HOME: 'C:\\Users\\me',
    Path: 'C:\\Windows\\System32',
    USERPROFILE: 'C:\\Users\\me',
    APPDATA: 'C:\\Users\\me\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    SystemRoot: 'C:\\Windows',
    TEMP: 'C:\\Temp',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    RUBATO_AGY_WORKSPACE: 'C:\\work',
  });
});

test('isolated local agy flag, agent args, and user config symlinks work for extra Google accounts', { skip: process.platform === 'win32' }, async (t) => {
  assert.equal(localAgyIsolated([]), false);
  assert.equal(localAgyIsolated([{ name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' }]), true);
  assert.equal(localAgyIsolated([{ name: 'RUBATO_LOCAL_AGY_ISOLATED', value: 'true' }]), true);
  // Another agent on an isolated login names the instance that holds the sign-in.
  assert.equal(localAgyLoginOwner([]), undefined);
  assert.equal(localAgyLoginOwner([{ name: 'RUBATO_LOCAL_AGY_LOGIN', value: ' agy-rubato-lead-sub ' }]), 'agy-rubato-lead-sub');
  assert.equal(localAgyLoginOwner([{ name: 'RUBATO_LOCAL_AGY_LOGIN', value: { secret: 'x' } }]), undefined);

  const spawn = localAgyWithAgentArgs(
    { command: '/usr/bin/agy', args: ['acp', '--gemini-dir', '/tmp/p', '--app-data-dir', 'antigravity-acp'] },
    'rubato-lead',
  );
  assert.deepEqual(spawn.args, [
    'acp', '--gemini-dir', '/tmp/p', '--app-data-dir', 'antigravity-acp', '--sandbox', '--agent', 'rubato-lead',
  ]);

  const root = mkdtempSync(path.join(tmpdir(), 'rb-local-agy-iso-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const userHome = path.join(root, 'home');
  const profileDir = path.join(root, 'profile');
  mkdirSync(path.join(userHome, '.gemini', 'config', 'agents'), { recursive: true });
  writeFileSync(path.join(userHome, '.gemini', 'config', 'agents', 'rubato-lead.md'), '# lead\n');
  writeFileSync(path.join(userHome, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{}}\n');

  await linkLocalAgyProfileConfig(profileDir, userHome);
  const agentsLink = path.join(profileDir, 'config', 'agents');
  const mcpLink = path.join(profileDir, 'config', 'mcp_config.json');
  assert.equal(lstatSync(agentsLink).isSymbolicLink(), true);
  assert.equal(readlinkSync(agentsLink), path.join(userHome, '.gemini', 'config', 'agents'));
  assert.equal(lstatSync(mcpLink).isSymbolicLink(), true);
  assert.equal(readlinkSync(mcpLink), path.join(userHome, '.gemini', 'config', 'mcp_config.json'));
});

test('resolveApprovalBridgeNode finds an executable node in PATH and returns undefined when absent', { skip: process.platform === 'win32' }, (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-node-resolve-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const emptyDir = path.join(root, 'empty');
  const binDir = path.join(root, 'bin');
  mkdirSync(emptyDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  assert.equal(resolveApprovalBridgeNode(emptyDir), undefined);
  assert.equal(resolveApprovalBridgeNode(undefined), undefined);

  const fakeNode = path.join(binDir, 'node');
  writeFileSync(fakeNode, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(resolveApprovalBridgeNode(`${emptyDir}:${binDir}`), fakeNode);

  const wrapped = localAgyApprovalSpawn(
    { command: '/usr/bin/agy', args: ['acp'], env: { PATH: binDir } },
    [{ name: 'RUBATO_LOCAL_AGY_APPROVAL_BRIDGE', value: '/opt/bridge.mjs' }],
  );
  assert.equal(wrapped.env?.ELECTRON_RUN_AS_NODE, '1');
});

test('agy update stays out of constrained cold starts without changing the regular cadence', async () => {
  const { agyUpdateDelayMs, keepLocalAgyUpdated } = await import('../overlay/apps/server/src/provider/RubatoLocalAgy.ts');
  const delays = [];
  for (const [gb, cores, mode, minutes] of [[8, 8, 'auto', 15], [16, 4, undefined, 15], [16, 8, 'auto', 2],
    [4, 2, 'normal', 2], [16, 8, 'constrained', 15]]) {
    assert.equal(agyUpdateDelayMs(mode, gb * 1024 ** 3, cores), minutes * 60_000);
  }
  keepLocalAgyUpdated('/opt/agy-slow', '/home/me', { RUBATO_PERF_PROFILE: 'constrained' },
    { schedule: (_, delay) => delays.push(delay) });
  assert.deepEqual(delays, [15 * 60_000]);
});

test('agy update runs on the shared binary with only the system environment, once per binary', async () => {
  const { AGY_UPDATE_FIRST_DELAY_MS, AGY_UPDATE_INTERVAL_MS, keepLocalAgyUpdated } = await import('../overlay/apps/server/src/provider/RubatoLocalAgy.ts');
  const runs = [];
  const timers = [];
  const deps = {
    run: async (spawn) => { runs.push(spawn); },
    schedule: (run, delayMs) => { timers.push({ run, delayMs }); },
  };
  const env = { PATH: '/usr/bin', HOME: '/isolated', RUBATO_PERF_PROFILE: 'normal', T3_ACP_MCP_TOKEN: 'thread-only', GEMINI_API_KEY: 'secret' };
  assert.equal(keepLocalAgyUpdated('/opt/agy-update-test', '/home/me', env, deps), true);
  assert.equal(keepLocalAgyUpdated('/opt/agy-update-test', '/home/me', env, deps), false);
  assert.deepEqual(timers.map((timer) => timer.delayMs), [AGY_UPDATE_FIRST_DELAY_MS]);
  assert.equal(runs.length, 0);

  timers.shift().run();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, [{ command: '/opt/agy-update-test', args: ['update'], env: { HOME: '/home/me', PATH: '/usr/bin' } }]);
  assert.deepEqual(timers.map((timer) => timer.delayMs), [AGY_UPDATE_INTERVAL_MS]);

  // A failed check still schedules the next one.
  const failing = [];
  keepLocalAgyUpdated('/opt/agy-update-failing', '/home/me', env, {
    run: async () => { throw new Error('offline'); },
    schedule: (run, delayMs) => failing.push({ run, delayMs }),
  });
  failing.shift().run();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(failing.map((timer) => timer.delayMs), [AGY_UPDATE_INTERVAL_MS]);
});
