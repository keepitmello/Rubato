import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { resolvePrintAgentDir, runPrint, stockEngineLaunch, summarizePrintStderr } from '../src/stats/stories.mjs';

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const storiesUrl = new URL('../src/stats/stories.mjs', import.meta.url).href;

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-stats-runtime-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = path.join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js');
  const providers = path.join(root, 'rubato-features/child-runtime/provider-extension.mjs');
  await mkdir(path.dirname(cli), { recursive: true });
  await mkdir(path.dirname(providers), { recursive: true });
  await writeFile(providers, '');
  // No model calls or native modules: observe the actual runtime of the child.
  await writeFile(cli, `process.stdin.resume(); process.stdin.on('end', () => {
    console.log(JSON.stringify({ electron: process.versions.electron ?? null,
      node: process.versions.node, execPath: process.execPath,
      contextMode: process.env.RUBATO_CONTEXT_MODE,
      piAgentDir: process.env.PI_CODING_AGENT_DIR ?? null,
      rubatoAgentDir: process.env.RUBATO_PI_CODING_AGENT_DIR ?? null }));
  });`);
  return { ...process.env, RUBATO_PI_ENGINE_DIR: root };
}

test('stats print jobs keep the standalone Node runtime and child profile', async (t) => {
  const env = await fixture(t);
  const launch = await stockEngineLaunch(repoRoot, env);
  const result = JSON.parse(await runPrint({ launch, env, model: 'test/model', systemPrompt: '', prompt: 'probe' }));
  assert.equal(result.electron, null);
  assert.equal(result.execPath, process.execPath);
  assert.equal(result.contextMode, 'summary');
});

test('an Electron backend launches stats jobs in standalone Node, not another app executable', {
  skip: !process.env.RUBATO_TEST_ELECTRON,
}, async (t) => {
  const env = await fixture(t);
  const script = `
    import { stockEngineLaunch, runPrint } from ${JSON.stringify(storiesUrl)};
    if (!process.versions.electron) throw new Error('Expected an Electron backend');
    const launch = await stockEngineLaunch(${JSON.stringify(repoRoot)}, process.env);
    console.log(await runPrint({ launch, env: process.env, model: 'test/model', systemPrompt: '', prompt: 'probe' }));
  `;
  const { stdout } = await exec(process.env.RUBATO_TEST_ELECTRON, ['--input-type=module', '-e', script], {
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20_000,
  });
  const result = JSON.parse(stdout);
  assert.equal(result.electron, null, 'ELECTRON_RUN_AS_NODE alone does not make Electron a standalone Node');
  assert.notEqual(result.execPath, process.env.RUBATO_TEST_ELECTRON);
  assert.equal(result.contextMode, 'summary');
});

test('the Electron branch never inherits the backend executable, even without Electron installed', async (t) => {
  const env = await fixture(t);
  const script = `
    import { stockEngineLaunch, runPrint } from ${JSON.stringify(storiesUrl)};
    Object.defineProperty(process.versions, 'electron', { value: 'test' });
    Object.defineProperty(process, 'execPath', { value: '/not-a-node/Rubato' });
    const launch = await stockEngineLaunch(${JSON.stringify(repoRoot)}, process.env);
    console.log(await runPrint({ launch, env: process.env, model: 'test/model', systemPrompt: '', prompt: 'probe' }));
  `;
  // Record the test runner's Node like the CLI does, so CI needs no system install.
  await mkdir(path.join(env.RUBATO_PI_ENGINE_DIR, '.rubato-pi'));
  await writeFile(path.join(env.RUBATO_PI_ENGINE_DIR, '.rubato-pi/node-path'), process.execPath);
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...env, HOME: env.RUBATO_PI_ENGINE_DIR }, timeout: 20_000,
  });
  const result = JSON.parse(stdout);
  assert.equal(result.electron, null);
  assert.notEqual(result.execPath, '/not-a-node/Rubato');
  assert.equal(result.contextMode, 'summary');
});

test('runPrint populates agentDir env vars when the host server omits them', async (t) => {
  const env = await fixture(t);
  const fakeHome = await mkdtemp(path.join(tmpdir(), 'rb-stats-home-'));
  t.after(() => rm(fakeHome, { recursive: true, force: true }));
  const cleanEnv = { ...env, HOME: fakeHome };
  delete cleanEnv.PI_CODING_AGENT_DIR;
  delete cleanEnv.RUBATO_PI_CODING_AGENT_DIR;
  delete cleanEnv.RUBATO_PI_AGENT_DIR;

  const launch = await stockEngineLaunch(repoRoot, cleanEnv);
  const result = JSON.parse(await runPrint({ launch, env: cleanEnv, model: 'test/model', systemPrompt: '', prompt: 'probe' }));
  const expected = path.join(fakeHome, '.rubato-pi', 'agent');
  assert.equal(result.piAgentDir, expected);
  assert.equal(result.rubatoAgentDir, expected);
  assert.equal(resolvePrintAgentDir(cleanEnv), expected);
});

test('runPrint preserves explicit agentDir env vars and drops trailing Hint lines from stderr', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-stats-err-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = path.join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js');
  const providers = path.join(root, 'rubato-features/child-runtime/provider-extension.mjs');
  await mkdir(path.dirname(cli), { recursive: true });
  await mkdir(path.dirname(providers), { recursive: true });
  await writeFile(providers, '');
  await writeFile(cli, `process.stderr.write('Error: Failed to load extension: providers: agentDir is required\\nHint: Start without extensions using "pi -ne".\\n'); process.exit(1);`);

  const env = { ...process.env, RUBATO_PI_ENGINE_DIR: root, RUBATO_PI_CODING_AGENT_DIR: '/custom/agent-dir' };
  delete env.PI_CODING_AGENT_DIR;
  assert.equal(resolvePrintAgentDir(env), path.resolve('/custom/agent-dir'));
  assert.equal(
    summarizePrintStderr('Error: real cause\nHint: Start without extensions using "pi -ne".\n'),
    'Error: real cause',
  );

  const launch = await stockEngineLaunch(repoRoot, env);
  await assert.rejects(
    () => runPrint({ launch, env, model: 'test/model', systemPrompt: '', prompt: 'probe' }),
    /providers: agentDir is required/,
  );
});

test('runPrint routes agy/* models through Antigravity ACP without requiring stock Pi launch', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-stats-agy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const binaryPath = path.join(dir, 'agy');
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify({
    providerInstances: {
      primary: {
        enabled: true,
        driver: 'antigravity',
        displayName: 'main',
        config: { binaryPath, authMethod: 'oauth-personal' },
        environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }],
      },
    },
  }));

  let seenCommand = '';
  let seenModel = '';
  const spawnAgy = (command) => {
    seenCommand = command;
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    const send = (payload) => child.stdout.write(`${JSON.stringify(payload)}\n`);
    let buf = '';
    child.stdin.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx = buf.indexOf('\n');
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        idx = buf.indexOf('\n');
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [{ id: 'model' }] } });
        else if (msg.method === 'session/set_config_option') {
          if (msg.params?.configId === 'model') seenModel = msg.params.value;
          send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [{ id: 'model', currentValue: seenModel }] } });
        } else if (msg.method === 'session/prompt') {
          send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"title":"AGY 제목"}' } } } });
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        }
      }
    });
    return child;
  };

  const out = await runPrint({
    env: { HOME: dir, RUBATO_T3_STATE_DIR: dir },
    model: 'agy/main/gemini-4-neon',
    reasoning: 'low',
    systemPrompt: 'Return JSON',
    prompt: 'hello',
    spawnAgy,
  });
  assert.equal(seenCommand, binaryPath);
  assert.equal(seenModel, 'gemini-4-neon');
  assert.equal(out, '{"title":"AGY 제목"}');
});
