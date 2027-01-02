import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGY_SKILLS, GENERATED_MARK, LEAD_AGENT, LEAD_INSTANCE_ID, LEAD_PIECES, MCP_SERVER_NAME,
  agyHome, findAgy, installLeadAgent, installLeadMcp, installLeadSkills, leadInstance, renderLeadAgent, renderTeammateAgent, renderWorkerAgent, renderLeadSkills, resolvePlainNodeExecutable,
} from '../agy-lead.mjs';
import { eligibleAgyInstances, resolveAgyBinaryPath, resolveManagedAgyBinary } from '../../../packages/model-core/src/agy-accounts.mjs';

const writer = fileURLToPath(new URL('../write-gui-settings.mjs', import.meta.url));
const scratch = (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-agy-lead-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const fakeAgy = (directory) => {
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'agy');
  writeFileSync(file, '#!/bin/sh\nexit 0\n');
  chmodSync(file, 0o755);
  return file;
};
const agentFile = (home, name = LEAD_AGENT) => path.join(home, '.gemini', 'config', 'agents', `${name}.md`);
const selectAside = (home) => {
  mkdirSync(path.join(home, '.rubato'), { recursive: true });
  writeFileSync(path.join(home, '.rubato', 'browser-agent.json'), JSON.stringify({ backend: 'aside' }));
};

test('the lead agent comes from the canonical lead prompt and inherits the installed MCP registry', async () => {
  const text = await renderLeadAgent();
  assert.match(text, new RegExp(`^---\\nname: ${LEAD_AGENT}\\n[\\s\\S]*?mainAgent: true\\n[\\s\\S]*?\\n---\\n\\n`));
  assert.ok(text.includes('tools:\n  - read_file\n'));
  assert.ok(text.includes('videos (both frames and audio tracks)'));
  assert.ok(text.includes('media_plan') && text.includes('prepareVideo'));
  const frontmatter = text.split('---\n')[1];
  assert.match(frontmatter, /^inheritMcp: true$/m);
  assert.match(frontmatter, /^mcpServers:\n  - name: rubato-tools$/m);
  assert.ok(text.includes(GENERATED_MARK));
  const prompts = fileURLToPath(new URL('../../prompts/', import.meta.url));
  for (const piece of LEAD_PIECES) {
    for (const paragraph of readFileSync(path.join(prompts, piece), 'utf8').split(/\n{2,}/)) {
      assert.ok(text.includes(paragraph.trim()), `drops a ${piece} paragraph: ${paragraph.slice(0, 60)}`);
    }
  }
  assert.ok(text.includes('I run inside the official agy CLI.'));
  const voice = readFileSync(path.join(prompts, 'voice.md'), 'utf8').trim();
  assert.ok(text.trimEnd().endsWith(voice), 'the voice stays last, as in the canonical build');
});

test('all AGY roles close with calm and their role voice even with user instructions', async () => {
  const leadTail = ['calm.pi.md', 'voice.md'].map(file => readFileSync(new URL(`../../prompts/${file}`, import.meta.url), 'utf8').trim()).join('\n\n');
  const workerTail = ['calm.pi.md', 'worker-voice.md'].map(file => readFileSync(new URL(`../../prompts/${file}`, import.meta.url), 'utf8').trim()).join('\n\n');
  for (const [render, tail] of [
    [renderLeadAgent, leadTail],
    [renderTeammateAgent, workerTail],
    [renderWorkerAgent, workerTail],
  ]) {
    const text = await render(undefined, { userAgents: 'USER-RULE' });
    assert.ok(text.includes('USER-RULE') && text.trimEnd().endsWith(tail));
  }
});

test('the agy lead names the Rubato route for browser, delegation and computer use', async () => {
  const text = await renderLeadAgent();
  const here = text.slice(text.indexOf('# Here'));
  for (const name of ['`browser_agent`', '`Agent`', '`cua-computer-use`', '`t3-code`', '`tool_search`', '`call_mcp_tool`', '`![](path)`']) {
    assert.ok(here.includes(name), `the agy paragraph names ${name}`);
  }
  for (const skill of ['dispatching', 'dispatched', 'return', 'model-guide', 'agent-taskforce', 'visual-delivery', 'cua-computer-use', 'rubato-onboarding', 'harness-engineering']) {
    assert.ok(AGY_SKILLS.includes(skill), `${skill} is linked into agy`);
  }
});

test('the agent file is ours only while it carries the generated mark', async (t) => {
  const home = scratch(t);
  assert.equal(await installLeadAgent(home), 'written');
  assert.equal(readFileSync(agentFile(home), 'utf8'), await renderLeadAgent(undefined, { home }));
  assert.equal(await installLeadAgent(home), 'unchanged');
  writeFileSync(agentFile(home, 'my-agent'), 'mine\n');
  writeFileSync(agentFile(home), '---\nname: rubato-lead\n---\nmy own lead\n');
  assert.equal(await installLeadAgent(home), 'kept');
  assert.equal(readFileSync(agentFile(home), 'utf8'), '---\nname: rubato-lead\n---\nmy own lead\n');
  assert.equal(readFileSync(agentFile(home, 'my-agent'), 'utf8'), 'mine\n');
});

test('a generated lead with the old MCP name list is repaired at install time', async (t) => {
  const home = scratch(t);
  const file = agentFile(home);
  const current = await renderLeadAgent(undefined, { home });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, current.replace('inheritMcp: true', `mcpServers: [${MCP_SERVER_NAME}]`));

  assert.equal(await installLeadAgent(home), 'written');
  assert.equal(readFileSync(file, 'utf8'), current);
});

test('agy is found on PATH, then in ~/.local/bin, and only as an executable', async (t) => {
  const root = scratch(t);
  const home = path.join(root, 'home');
  assert.equal(await findAgy({ PATH: path.join(root, 'none'), HOME: home }), null);
  const local = fakeAgy(path.join(home, '.local', 'bin'));
  assert.equal(await findAgy({ PATH: '/usr/bin', HOME: home }), local);
  const onPath = fakeAgy(path.join(root, 'bin'));
  assert.equal(await findAgy({ PATH: `relative:${path.join(root, 'bin')}`, HOME: home }), onPath);
  chmodSync(onPath, 0o644);
  assert.equal(await findAgy({ PATH: path.join(root, 'bin'), HOME: home }), local);
});

const runWriter = (env) => {
  const result = spawnSync(process.execPath, [writer], { encoding: 'utf8', env: {
    RUBATO_GUI_BRIDGE: '/repo/bridge.mjs', RUBATO_GUI_DESCRIPTOR: '/agent/connection.json', RUBATO_GUI_CATALOGUE: '/home',
    ...env,
  } });
  assert.equal(result.status, 0, result.stderr);
  return result;
};
const readSettings = (t3Home) => JSON.parse(readFileSync(path.join(t3Home, 'userdata', 'settings.json'), 'utf8'));
const writeSettings = (t3Home, settings) => {
  mkdirSync(path.join(t3Home, 'userdata'), { recursive: true });
  writeFileSync(path.join(t3Home, 'userdata', 'settings.json'), JSON.stringify(settings));
};

test('the installer offers the lead once and only adds the local AGY approval adapter to existing instances', { skip: process.platform === 'win32' }, async (t) => {
  const root = scratch(t);
  const home = path.join(root, 'home');
  const t3Home = path.join(home, '.rubato', 't3-home');
  const agy = fakeAgy(path.join(root, 'bin'));
  const mine = {
    driver: 'antigravity', displayName: 'Mine', enabled: true,
    environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'my-agent', sensitive: false }],
    config: { authMethod: 'oauth-personal', binaryPath: agy },
  };
  writeSettings(t3Home, { providerInstances: { 'agy-mine': mine } });
  mkdirSync(path.dirname(agentFile(home)), { recursive: true });
  writeFileSync(agentFile(home, 'my-agent'), 'mine\n');
  const env = { HOME: home, PATH: path.join(root, 'bin'), RUBATO_GUI_T3_HOME: t3Home };

  runWriter(env);
  let instances = readSettings(t3Home).providerInstances;
  const withApproval = (instance) => ({
    ...instance,
    environment: [...instance.environment, {
      name: 'RUBATO_LOCAL_AGY_APPROVAL_BRIDGE',
      value: fileURLToPath(new URL('../agy-acp-approval.mjs', import.meta.url)),
      sensitive: false,
    }],
  });
  assert.equal(leadInstance(agy).displayName, 'Antigravity');
  assert.equal(Object.keys(instances)[0], 'rubato');
  assert.deepEqual(instances[LEAD_INSTANCE_ID], withApproval(leadInstance(agy)));
  assert.deepEqual(instances['agy-mine'], withApproval(mine));
  assert.equal(readFileSync(agentFile(home), 'utf8'), await renderLeadAgent(undefined, { home }));
  assert.equal(readFileSync(agentFile(home, 'my-agent'), 'utf8'), 'mine\n');
  assert.equal(lstatSync(path.join(home, '.gemini', 'config', 'skills', 'laws')).isSymbolicLink(), true);
  assert.equal(existsSync(path.join(home, '.gemini', 'config', 'skills', 'aside')), false);
  const mcp = JSON.parse(readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
  assert.equal(mcp.mcpServers[MCP_SERVER_NAME].disabled, false);

  // Removed by the user: an update does not bring it back.
  const settings = readSettings(t3Home);
  delete settings.providerInstances[LEAD_INSTANCE_ID];
  writeSettings(t3Home, settings);
  runWriter(env);
  instances = readSettings(t3Home).providerInstances;
  assert.equal(instances[LEAD_INSTANCE_ID], undefined);
  assert.deepEqual(instances['agy-mine'], withApproval(mine));
  const empty = readSettings(t3Home);
  delete empty.providerInstances['agy-mine'];
  delete empty.providerInstances.rubato.config.agyBinaryPath;
  writeSettings(t3Home, empty);
  runWriter(env);
  const afterRemoval = readSettings(t3Home).providerInstances;
  assert.deepEqual(Object.keys(afterRemoval), ['rubato']);
  assert.equal(afterRemoval.rubato.config.agyBinaryPath, agy);
  runWriter({ ...env, PATH: '' });
  assert.equal(readSettings(t3Home).providerInstances.rubato.config.agyBinaryPath, undefined);
});

test('an existing lead instance is never overwritten', { skip: process.platform === 'win32' }, (t) => {
  const root = scratch(t);
  const home = path.join(root, 'home');
  const t3Home = path.join(home, '.rubato', 't3-home');
  fakeAgy(path.join(root, 'bin'));
  const custom = { ...leadInstance('/opt/agy'), displayName: 'My lead', enabled: false };
  writeSettings(t3Home, { providerInstances: { [LEAD_INSTANCE_ID]: custom } });
  runWriter({ HOME: home, PATH: path.join(root, 'bin'), RUBATO_GUI_T3_HOME: t3Home });
  assert.deepEqual(readSettings(t3Home).providerInstances[LEAD_INSTANCE_ID], custom);
});

test('without agy, or for a T3 home outside HOME, nothing agy-related is written', { skip: process.platform === 'win32' }, (t) => {
  const root = scratch(t);
  const home = path.join(root, 'home');
  const t3Home = path.join(home, '.rubato', 't3-home');
  runWriter({ HOME: home, PATH: path.join(root, 'none'), RUBATO_GUI_T3_HOME: t3Home });
  assert.equal(readSettings(t3Home).providerInstances[LEAD_INSTANCE_ID], undefined);
  assert.equal(existsSync(path.join(home, '.gemini')), false);

  fakeAgy(path.join(home, '.local', 'bin'));
  const elsewhere = path.join(root, 'other-t3-home');
  runWriter({ HOME: home, PATH: path.join(root, 'none'), RUBATO_GUI_T3_HOME: elsewhere });
  assert.equal(readSettings(elsewhere).providerInstances[LEAD_INSTANCE_ID], undefined);
  assert.equal(existsSync(path.join(home, '.gemini')), false);
});

test('on Windows agy.exe is found through Path (any case, ";"-separated) or USERPROFILE', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'agy-win-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'agy'), '');
  writeFileSync(path.join(bin, 'agy.cmd'), '');
  // A shim without the .exe is not spawnable without a shell, so it is not taken.
  assert.equal(await findAgy({ Path: `relative;${bin}` }, 'win32'), null);
  writeFileSync(path.join(bin, 'agy.exe'), '');
  assert.equal(await findAgy({ Path: `relative;${bin}` }, 'win32'), path.join(bin, 'agy.exe'));
  const profile = path.join(root, 'profile');
  mkdirSync(path.join(profile, '.local', 'bin'), { recursive: true });
  writeFileSync(path.join(profile, '.local', 'bin', 'agy.exe'), '');
  assert.equal(await findAgy({ PATH: '', USERPROFILE: profile }, 'win32'), path.join(profile, '.local', 'bin', 'agy.exe'));
  // Official Windows installer places agy.exe under %LOCALAPPDATA%\agy\bin\agy.exe.
  const localAppData = path.join(root, 'local-appdata');
  mkdirSync(path.join(localAppData, 'agy', 'bin'), { recursive: true });
  writeFileSync(path.join(localAppData, 'agy', 'bin', 'agy.exe'), '');
  assert.equal(
    await findAgy({ PATH: '', LOCALAPPDATA: localAppData, USERPROFILE: profile }, 'win32'),
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
  );
  // Fallback to %USERPROFILE%\AppData\Local\agy\bin\agy.exe when LOCALAPPDATA is unset.
  const profile2 = path.join(root, 'profile2');
  mkdirSync(path.join(profile2, 'AppData', 'Local', 'agy', 'bin'), { recursive: true });
  writeFileSync(path.join(profile2, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'), '');
  assert.equal(
    await findAgy({ PATH: '', USERPROFILE: profile2 }, 'win32'),
    path.join(profile2, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
  );
  assert.equal(agyHome({ USERPROFILE: profile }, 'win32'), profile);
  assert.equal(agyHome({ USERPROFILE: profile }, 'darwin'), undefined);
});

test('findAgy and model-core resolve T3 managed Windows agy.exe runtime when binaryPath is blank', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'agy-managed-win-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const t3Home = path.join(root, 't3-home');
  const stateDir = path.join(t3Home, 'userdata');
  const releaseId = 'a'.repeat(64);
  const managedRoot = path.join(t3Home, 'tools', 'antigravity-acp', 'win32-x64');
  const versionDir = path.join(managedRoot, 'versions', releaseId);
  mkdirSync(versionDir, { recursive: true });
  const managedExe = path.join(versionDir, 'agy.exe');
  writeFileSync(managedExe, 'MZ-fake-agy');
  writeFileSync(path.join(managedRoot, 'active.json'), JSON.stringify({ releaseId }));
  writeFileSync(
    path.join(versionDir, 'release.json'),
    JSON.stringify({ releaseId, version: '1.5.31', executable: { name: 'agy.exe', bytes: 11 } }),
  );

  assert.equal(
    resolveManagedAgyBinary({ t3Home, platform: 'win32', arch: 'x64' }),
    managedExe,
  );
  assert.equal(
    await findAgy({ PATH: '', RUBATO_GUI_T3_HOME: t3Home }, 'win32', { arch: 'x64' }),
    managedExe,
  );

  const managedInstance = {
    driver: 'antigravity',
    enabled: true,
    environment: [
      { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
      { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
    ],
    config: { authMethod: 'oauth-personal', binaryPath: '' },
  };
  assert.equal(eligibleAgyInstances({ 'agy-rubato-lead-main': managedInstance }).length, 1);
  assert.equal(
    resolveAgyBinaryPath(managedInstance, { env: {}, stateDir, platform: 'win32', arch: 'x64' }),
    managedExe,
  );
  // Missing (undefined) binaryPath must not fall back to managed runtime.
  assert.equal(
    resolveAgyBinaryPath(
      { ...managedInstance, config: { authMethod: 'oauth-personal' } },
      { env: {}, stateDir, platform: 'win32', arch: 'x64' },
    ),
    null,
  );
  // Relative non-empty paths remain rejected.
  assert.equal(
    eligibleAgyInstances({
      bad: { ...managedInstance, config: { authMethod: 'oauth-personal', binaryPath: 'agy' } },
    }).length,
    0,
  );
  // Corrupted byte size or symlinked executable must be rejected.
  writeFileSync(managedExe, 'changed');
  assert.equal(resolveManagedAgyBinary({ t3Home, platform: 'win32', arch: 'x64' }), null);
});

test('installLeadSkills symlinks Rubato skills and never overwrites user-owned entries', { skip: process.platform === 'win32' }, async (t) => {
  const root = scratch(t);
  const home = path.join(root, 'home');
  selectAside(home);
  const destSkills = path.join(home, '.gemini', 'config', 'skills');
  mkdirSync(destSkills, { recursive: true });
  // User-owned directory and external symlink must be kept untouched.
  mkdirSync(path.join(destSkills, 'laws'), { recursive: true });
  writeFileSync(path.join(destSkills, 'laws', 'SKILL.md'), 'user laws\n');
  const external = path.join(root, 'external-aside');
  mkdirSync(external, { recursive: true });
  symlinkSync(external, path.join(destSkills, 'aside'));
  // Moved Rubato checkout link should be updated to the current checkout.
  const staleRubato = path.join(root, 'old', 'harness', 'skills', 'outpost');
  symlinkSync(staleRubato, path.join(destSkills, 'outpost'));

  const first = await installLeadSkills(home);
  assert.deepEqual(first.kept.sort(), ['aside', 'laws']);
  assert.deepEqual(first.updated, ['outpost']);
  assert.equal(first.missing.length, 0);
  assert.equal(first.linked.length, AGY_SKILLS.length - 3);
  assert.equal(readlinkSync(path.join(destSkills, 'aside')), external);
  assert.equal(readFileSync(path.join(destSkills, 'laws', 'SKILL.md'), 'utf8'), 'user laws\n');

  const second = await installLeadSkills(home);
  assert.equal(second.linked.length, 0);
  assert.equal(second.updated.length, 0);
  assert.deepEqual(second.kept.sort(), ['aside', 'laws']);
  assert.equal(second.unchanged.length, AGY_SKILLS.length - 2);
});

test('the agy lead reads the user\'s ~/.agents/skills copy first, like the Pi lead', { skip: process.platform === 'win32' }, async (t) => {
  const root = scratch(t);
  const home = path.join(root, 'home');
  selectAside(home);
  const userSkills = path.join(home, '.agents', 'skills');
  const writeSkill = (name, description) => {
    mkdirSync(path.join(userSkills, name), { recursive: true });
    writeFileSync(path.join(userSkills, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n`);
  };
  writeSkill('interview-me', 'Ask one question at a time.');
  writeSkill('aside', 'User copy of a skill Rubato ships.');
  writeSkill('metaFrame', 'User copy under a different letter case.');
  mkdirSync(path.join(userSkills, 'not-a-skill'), { recursive: true });
  const destSkills = path.join(home, '.gemini', 'config', 'skills');
  mkdirSync(destSkills, { recursive: true });
  // A link an older install pointed at Rubato's own copy moves to the user's copy.
  symlinkSync(path.join(root, 'old', 'harness', 'skills', 'aside'), path.join(destSkills, 'aside'));

  const result = await installLeadSkills(home);
  assert.ok(result.linked.includes('interview-me'));
  assert.deepEqual(result.updated, ['aside']);
  assert.equal(readlinkSync(path.join(destSkills, 'interview-me')), path.join(userSkills, 'interview-me'));
  assert.equal(readlinkSync(path.join(destSkills, 'aside')), path.join(userSkills, 'aside'));
  assert.equal(readlinkSync(path.join(destSkills, 'metaframe')), path.join(userSkills, 'metaFrame'));
  assert.ok(readlinkSync(path.join(destSkills, 'laws')).endsWith(path.join('harness', 'skills', 'laws')));
  assert.equal(existsSync(path.join(destSkills, 'not-a-skill')), false);
  const again = await installLeadSkills(home);
  assert.deepEqual([again.linked, again.updated, again.kept], [[], [], []]);

  assert.equal(await installLeadAgent(home), 'written');
  const text = readFileSync(agentFile(home), 'utf8');
  assert.ok(text.includes('- interview-me: Ask one question at a time.'));
  assert.ok(text.includes('- aside: User copy of a skill Rubato ships.'));
  assert.ok(text.includes('- metaframe: User copy under a different letter case.'));
  assert.equal(text.includes('- metaFrame'), false);
});

test('installLeadMcp preserves other servers, user disabled state, and invalid JSON files', async (t) => {
  const home = scratch(t);
  const configPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({
    mcpServers: { other: { command: '/usr/bin/other', args: [], disabled: false } },
  }, null, 2));

  assert.equal(await installLeadMcp(home, { serverPath: '/repo/agy-mcp-server.mjs', nodePath: '/usr/bin/node' }), 'written');
  let parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.deepEqual(parsed.mcpServers.other, { command: '/usr/bin/other', args: [], disabled: false });
  assert.deepEqual(parsed.mcpServers[MCP_SERVER_NAME], {
    command: '/usr/bin/node',
    args: ['/repo/agy-mcp-server.mjs'],
    disabled: false,
  });
  assert.equal(await installLeadMcp(home, { serverPath: '/repo/agy-mcp-server.mjs', nodePath: '/usr/bin/node' }), 'unchanged');

  // If the user disabled rubato-tools, keep it disabled even when updating paths.
  parsed.mcpServers[MCP_SERVER_NAME].disabled = true;
  writeFileSync(configPath, JSON.stringify(parsed, null, 2));
  assert.equal(await installLeadMcp(home, { serverPath: '/new/agy-mcp-server.mjs', nodePath: '/usr/bin/node' }), 'written');
  parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.equal(parsed.mcpServers[MCP_SERVER_NAME].disabled, true);
  assert.deepEqual(parsed.mcpServers[MCP_SERVER_NAME].args, ['/new/agy-mcp-server.mjs']);

  // Malformed JSON is never clobbered.
  writeFileSync(configPath, '{ broken json');
  assert.equal(await installLeadMcp(home), 'invalid');
  assert.equal(readFileSync(configPath, 'utf8'), '{ broken json');

  // Electron app binary requires ELECTRON_RUN_AS_NODE=1 explicitly in mcp_config.json.
  writeFileSync(configPath, '{}');
  assert.equal(
    await installLeadMcp(home, {
      serverPath: '/Applications/Rubato.app/Contents/Resources/rubato/harness/t3-integration/agy-mcp-server.mjs',
      nodePath: '/Applications/Rubato.app/Contents/MacOS/Rubato',
    }),
    'written',
  );
  parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.equal(parsed.mcpServers[MCP_SERVER_NAME].env?.ELECTRON_RUN_AS_NODE, '1');

  // Switching back to plain node strips stale ELECTRON_RUN_AS_NODE.
  assert.equal(
    await installLeadMcp(home, { serverPath: '/repo/agy-mcp-server.mjs', nodePath: '/usr/bin/node' }),
    'written',
  );
  parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.equal(parsed.mcpServers[MCP_SERVER_NAME].env, undefined);

  // Migration cleanup: legacy `agy_fast` entries from older installs are removed without touching other servers.
  writeFileSync(configPath, JSON.stringify({
    mcpServers: {
      agy_fast: { command: '/usr/bin/node', args: ['/old/fast.mjs'], disabled: false },
      other: { command: '/usr/bin/other', args: [], disabled: false },
    },
  }, null, 2));
  assert.equal(await installLeadMcp(home, { serverPath: '/repo/agy-mcp-server.mjs', nodePath: '/usr/bin/node' }), 'written');
  parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.equal(parsed.mcpServers.agy_fast, undefined);
  assert.deepEqual(parsed.mcpServers.other, { command: '/usr/bin/other', args: [], disabled: false });
});

test('resolvePlainNodeExecutable skips Node versions below Pi requirement (^24.15 || >=26)', { skip: process.platform === 'win32' }, (t) => {
  const root = scratch(t);
  const oldDir = path.join(root, 'v22');
  const newDir = path.join(root, 'v26');
  mkdirSync(oldDir, { recursive: true });
  mkdirSync(newDir, { recursive: true });
  const oldBin = path.join(oldDir, 'node');
  const newBin = path.join(newDir, 'node');
  writeFileSync(oldBin, '#!/bin/sh\necho v22.13.1\n', { mode: 0o755 });
  writeFileSync(newBin, '#!/bin/sh\necho v26.13.0\n', { mode: 0o755 });
  assert.equal(resolvePlainNodeExecutable(`${oldDir}:${newDir}`), newBin);
  assert.equal(resolvePlainNodeExecutable(oldDir), undefined);
});

test('renderLeadAgent includes the active skill catalog with paths and descriptions before voice', async (t) => {
  const text = await renderLeadAgent(undefined, { home: scratch(t) });
  const skillsIdx = text.indexOf('# Skills');
  assert.ok(skillsIdx > text.indexOf('# Here'), '# Skills follows # Here');
  const hiddenFromModel = new Set(['aside', 'outpost', 'wrapping-sessions']);
  for (const name of AGY_SKILLS.filter((name) => !hiddenFromModel.has(name))) {
    const entry = `- ${name}: `;
    assert.ok(text.includes(entry), `missing skill catalog entry for ${name}`);
  }
  for (const name of hiddenFromModel) {
    assert.ok(!text.includes(`- ${name}: `), `${name} must stay hidden from the model catalog`);
  }
  assert.ok(text.includes('with `read_file`'));
  assert.equal(text.split('~/.gemini/config/skills/').length, 2);
  assert.ok(text.includes('Default path: `~/.gemini/config/skills/<name>/SKILL.md`'));
  for (const name of ['work-intent', 'agent-taskforce']) {
    const raw = readFileSync(new URL(`../../skills/${name}/SKILL.md`, import.meta.url), 'utf8');
    assert.ok(text.includes(`- ${name}: ${JSON.parse(raw.match(/^description: (.*)$/m)[1])}`));
  }
});

test('a fresh install offers Clarity alongside the Korean writing skill', async (t) => {
  const home = scratch(t);
  const catalog = await renderLeadAgent(undefined, { home });
  for (const name of ['clarity', 'write-korean']) {
    assert.ok(catalog.includes(`- ${name}: `));
  }
});

test('renderLeadSkills parses folded descriptions and skips missing skills', async (t) => {
  const root = scratch(t);
  mkdirSync(path.join(root, 'folded'), { recursive: true });
  writeFileSync(path.join(root, 'folded', 'SKILL.md'), [
    '---',
    'name: folded',
    'description: >',
    '  First line',
    '  second line.',
    '---',
    '# Folded',
  ].join('\n'));
  const rendered = await renderLeadSkills(root, ['folded', 'missing']);
  assert.ok(rendered.includes('- folded: First line second line.'));
  assert.equal(rendered.includes('missing'), false);
  assert.equal(await renderLeadSkills(root, ['missing']), '');
});

test('renderLeadAgent supports custom lead override and appends user AGENTS.md', async () => {
  const text = await renderLeadAgent(undefined, {
    leadOverride: '# My Custom Lead\nBe direct.',
    userAgents: 'Always run tests before replying.',
  });
  assert.ok(text.includes('# My Custom Lead\nBe direct.'));
  assert.ok(text.includes('# Here'));
  assert.ok(text.includes('# Skills'));
  assert.ok(text.includes('<user_instructions source="~/.rubato/AGENTS.md">\nAlways run tests before replying.\n</user_instructions>'));
  const baseText = readFileSync(new URL('../../prompts/base.pi.md', import.meta.url), 'utf8').trim();
  assert.equal(text.includes(baseText), false);
});

test('installLeadAgent picks up ~/.rubato/AGENTS.md and ~/.rubato/lead-system-prompt.md', async (t) => {
  const home = scratch(t);
  const rubatoHome = path.join(home, '.rubato');
  mkdirSync(rubatoHome, { recursive: true });
  writeFileSync(path.join(rubatoHome, 'AGENTS.md'), 'Personal rule 42');
  writeFileSync(path.join(rubatoHome, 'lead-system-prompt.md'), '# Override Lead');
  assert.equal(await installLeadAgent(home, undefined, { env: {}, rubatoHome }), 'written');
  const installed = readFileSync(path.join(home, '.gemini', 'config', 'agents', 'rubato-lead.md'), 'utf8');
  assert.ok(installed.includes('# Override Lead'));
  assert.ok(installed.includes('<user_instructions source="~/.rubato/AGENTS.md">\nPersonal rule 42\n</user_instructions>'));
});

test('installLeadAgent also installs non-lead rubato-teammate and rubato-agent files', async (t) => {
  const home = scratch(t);
  assert.equal(await installLeadAgent(home), 'written');
  const teammate = readFileSync(path.join(home, '.gemini', 'config', 'agents', 'rubato-teammate.md'), 'utf8');
  const worker = readFileSync(path.join(home, '.gemini', 'config', 'agents', 'rubato-agent.md'), 'utf8');
  const fragment = (name) => readFileSync(new URL(`../../prompts/${name}`, import.meta.url), 'utf8').trim();
  for (const prompt of [teammate, worker]) {
    assert.ok(prompt.includes(fragment('brief-exchange.pi.md')));
    assert.ok(prompt.trimEnd().endsWith(fragment('worker-voice.md')));
    assert.ok(!prompt.includes(fragment('voice.md')));
    assert.ok(!prompt.includes(fragment('delivery.pi.md')));
    for (const skill of ['dispatched', 'return']) assert.ok(prompt.includes(`- ${skill}: `));
  }
  assert.ok(teammate.includes('name: rubato-teammate'));
  assert.ok(teammate.includes('team_send'));
  assert.ok(teammate.includes('team_task_create'));
  assert.equal(teammate.includes('<Lead>'), false);
  assert.ok(worker.includes('name: rubato-agent'));
  assert.equal(worker.includes('<Lead>'), false);
});

test('AGY applies role and invocation settings to bundled, user and Pi-only skills', async t => {
  const home = scratch(t);
  const skillsDir = path.join(home, 'bundle');
  const user = path.join(home, '.agents', 'skills');
  const imported = path.join(home, '.rubato-pi', 'agent', 'skills');
  function skill(root, name, disabled = false) {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: desc\ndisable-model-invocation: ${disabled}\n---\n`);
    if (root === imported) writeFileSync(path.join(dir, '.rubato-import'), '');
  }
  for (const name of ['agent-taskforce', 'work-intent', 'dispatched', 'dispatching', 'return', 'visual-delivery']) skill(skillsDir, name);
  skill(skillsDir, 'laws', true);
  skill(user, 'hidden-user', true);
  skill(user, 'ouroboros-interview');
  skill(imported, 'hidden-import', true);
  skill(imported, 'gemini-task');
  skill(imported, 'visible-import');
  for (const render of [renderLeadAgent, renderTeammateAgent, renderWorkerAgent]) {
    const text = await render(undefined, { skillsDir, home });
    assert.doesNotMatch(text, /^- (laws|hidden-user|hidden-import)\b/m);
    assert.ok(text.includes(path.join(imported, 'visible-import', 'SKILL.md')));
    for (const name of ['work-intent', 'ouroboros-interview']) assert.equal(text.includes(`- ${name}: desc`), render === renderLeadAgent);
    for (const name of ['agent-taskforce', 'gemini-task']) assert.equal(text.includes(`- ${name}`), render !== renderWorkerAgent);
    for (const name of ['dispatching', 'dispatched', 'return', 'visual-delivery']) assert.ok(text.includes(`- ${name}: desc`));
  }
});

test('installLeadAgent and installLeadMcp write atomically without leaving temp files behind', async (t) => {
  const home = scratch(t);
  assert.equal(await installLeadAgent(home), 'written');
  assert.equal(await installLeadMcp(home), 'written');
  const agentsDir = path.join(home, '.gemini', 'config', 'agents');
  const configDir = path.join(home, '.gemini', 'config');
  const { readdirSync } = await import('node:fs');
  assert.deepEqual(readdirSync(agentsDir).filter((name) => name.endsWith('.tmp')), []);
  assert.deepEqual(readdirSync(configDir).filter((name) => name.endsWith('.tmp')), []);
  assert.ok(readFileSync(path.join(agentsDir, 'rubato-teammate.md'), 'utf8').includes('name: rubato-teammate'));
  assert.ok(readFileSync(path.join(configDir, 'mcp_config.json'), 'utf8').includes('rubato-tools'));
});
