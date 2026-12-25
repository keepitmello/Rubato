// Skipped unless RUBATO_TEST_CANDIDATE points at a built runtime that includes
// the session-link feature. Drives the real join the fake-worker tests cannot:
// the engine's sessionLink.send attaches a hosted runtime and the feature
// persists a rubato-session-message, then a turn runs against a local mock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { serveProfile } from '../src/profile-server.mjs';
import { loadHostedRuntime } from '../src/hosted-runtime.mjs';
import { checkCompanionSettlement } from './fixtures/companion-settlement.mjs';
import { SessionClient } from '../src/client.mjs';
import { createCompanion } from '../../companion/manage.mjs';
import { ensureSessionDefaults, sessionDefaultsLookCurrent, settingsPath, modelsPath } from '../../rubato-pi/src/session-defaults.mjs';

const savedEnv = {};
function isolateEnv(home, promptFile) {
  for (const key of Object.keys(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key)) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  }
  for (const key of ['PI_CODING_AGENT_DIR', 'RUBATO_PI_CODING_AGENT_DIR', 'PI_SESSION_FILE', 'PI_SESSION_ID',
    'PI_PACKAGE_DIR', 'PI_PROVIDER', 'PI_MODEL', 'PI_REASONING_LEVEL', 'T3CODE_HOME', 'RUBATO_DREAM_CLI',
    'PI_MANAGED_INSTALL_ROOT', 'PI_CODING_AGENT_SESSION_DIR']) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  savedEnv.HOME = process.env.HOME;
  savedEnv.PI_OFFLINE = process.env.PI_OFFLINE;
  savedEnv.RUBATO_SYSTEM_PROMPT_FILE = process.env.RUBATO_SYSTEM_PROMPT_FILE;
  savedEnv.RUBATO_MEMORY_HOME = process.env.RUBATO_MEMORY_HOME;
  savedEnv.GIT_CEILING_DIRECTORIES = process.env.GIT_CEILING_DIRECTORIES;
  savedEnv.RUBATO_COMPANIONS_FILE = process.env.RUBATO_COMPANIONS_FILE;
  savedEnv.RUBATO_DEFAULT_COMPANION_HOME = process.env.RUBATO_DEFAULT_COMPANION_HOME;
  process.env.RUBATO_DEFAULT_COMPANION_HOME = path.join(home, 'segno');
  process.env.RUBATO_COMPANIONS_FILE = path.join(home, 'companions.json');
  process.env.HOME = home;
  process.env.PI_OFFLINE = '1';
  process.env.RUBATO_SYSTEM_PROMPT_FILE = promptFile;
  process.env.RUBATO_MEMORY_HOME = path.join(home, 'memory');
  process.env.GIT_CEILING_DIRECTORIES = home;
}
function restoreEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('a hosted candidate delivers a session message and starts a turn', { skip: !process.env.RUBATO_TEST_CANDIDATE }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'sl-cand-home-'));
  const agentDir = path.join(home, 'agent');
  const cwd = path.join(home, 'cwd');
  const promptFile = path.join(home, 'prompt.md');
  const socketPath = path.join('/tmp', `sl-cand-${process.pid}.sock`);
  await mkdir(agentDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await mkdir(path.join(cwd, '.rubato'), { recursive: true });
  await writeFile(path.join(cwd, '.rubato/rubato.jsonc'), JSON.stringify({ memory: { enabled: false } }));
  await writeFile(promptFile, 'Reply with ack-from-mock and do not call tools.\n');
  isolateEnv(home, promptFile);
  const requests = [];
  let engine, client;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body; try { body = JSON.parse(raw); } catch { body = raw; }
    requests.push({ url: req.url, body });
    const chunk = (delta, finish) => JSON.stringify({ id: 'chatcmpl-e2e', object: 'chat.completion.chunk', created: 1, model: 'local',
      choices: [{ index: 0, delta, finish_reason: finish }] });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${chunk({ content: 'ack-from-mock' }, null)}\n\n`);
    res.write(`data: ${chunk({}, 'stop')}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(async () => {
    await client?.close();
    await engine?.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await rm(socketPath, { force: true });
    await rm(socketPath + '.tty', { force: true });
    // A background Git initialization can still be finishing in the fixture's memory store.
    try { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
    finally { restoreEnv(); }
  });

  await writeFile(modelsPath(agentDir), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions', apiKey: 'unused',
    models: [{ id: 'local', name: 'local', contextWindow: 128000, maxTokens: 256, input: ['text'], reasoning: false }],
  } } }, null, 2));
  ensureSessionDefaults(agentDir);
  const settingsFile = settingsPath(agentDir);
  const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
  settings.defaultProvider = 'fixture';
  settings.defaultModel = 'local';
  settings.retry = { ...(settings.retry ?? {}), maxRetries: 0, modelFallback: false };
  await writeFile(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  assert.equal(sessionDefaultsLookCurrent(agentDir), true);
  const settingsHash = createHash('sha256').update(await readFile(settingsFile)).digest('hex');

  const runtimeRoot = process.env.RUBATO_TEST_CANDIDATE;
  const hosted = await loadHostedRuntime({ runtimeRoot, agentDir });
  engine = await serveProfile({ agentDir, runtimeRoot, socketPath, idleMs: 120000 });
  client = await new SessionClient({ socketPath, serverId: engine.serverId, timeoutMs: 60000 }).connect();
  const marker = path.join(home, 'mcp-started');
  await mkdir(path.join(home, '.rubato'), { recursive: true });
  const mcp = path.join(home, '.rubato', 'mcp.json');
  await writeFile(mcp, JSON.stringify({ mcpServers: { probe: { command: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'spawned')`] } } }));
  await mkdir(path.join(agentDir, 'prompts'), { recursive: true });
  await writeFile(path.join(agentDir, 'prompts', 'fixture.md'), 'A prompt template');
  const catalogue = await client.catalogue(cwd);
  assert.equal(catalogue.model.id, settings.defaultModel);
  assert.ok(catalogue.models.some(model => model.provider === 'fixture' && model.id === settings.defaultModel));
  assert.ok(catalogue.commands.some(command => command.source === 'prompt' && command.name === 'fixture'));
  assert.deepEqual(await client.list(), []);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  await rm(mcp);
  const sender = await client.create({ cwd, title: 'Sender bench' });
  const target = await client.create({ cwd, title: 'Target bench' });
  await client.attach(target.sessionId);
  const session = engine.host.getSessionWorker(target.sessionId).runtime.session;
  assert.deepEqual(catalogue.commands, (await client.command({ type: 'get_commands' })).commands);
  assert.deepEqual(catalogue.models.map(m => [m.provider, m.id]),
    (await client.command({ type: 'get_available_models' })).models.map(m => [m.provider, m.id]));
  const tools = session.getAllTools().filter((tool) => tool.name.startsWith('session_'));
  assert.deepEqual(tools.map((tool) => tool.name), ['session_list', 'session_read', 'session_search', 'session_wait', 'session_send', 'session_create', 'session_fork', 'session_cache_warming']);
  const directSessionTools = new Set(['session_list', 'session_search', 'session_read']);
  for (const tool of tools) {
    assert.equal(tool.exposure, directSessionTools.has(tool.name) ? 'direct' : 'search', tool.name);
  }
  assert.deepEqual(session.getActiveToolNames().filter((name) => name.startsWith('session_')), ['session_list', 'session_read', 'session_search']);
  await client.command({ type: 'set_model', provider: 'fixture', modelId: 'local' });
  await client.detach();

  const sent = await hosted.sessionLink.send({ from: sender.sessionId, to: target.sessionId, text: 'Run the parser tests.', messageId: 'e2e-1' });
  assert.equal(sent.messageId, 'e2e-1');
  const file = (await engine.host.resolveSession(target.sessionId)).file;
  let custom; let assistant;
  for (let i = 0; i < 80; i++) {
    const entries = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
    custom = entries.find((entry) => entry.type === 'custom_message' && entry.customType === 'rubato-session-message');
    assistant = entries.find((entry) => entry.type === 'message' && entry.message?.role === 'assistant');
    if (custom && assistant) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(custom, 'the message is persisted');
  assert.equal(custom.display, true);
  assert.equal(custom.details.text, 'Run the parser tests.');
  assert.equal(custom.details.messageId, 'e2e-1');
  assert.equal(custom.details.kind, 'message');
  assert.equal(custom.details.from.sessionId, sender.sessionId);
  assert.equal(custom.details.from.title, 'Sender bench');
  assert.match(custom.content, /Sender bench/);
  assert.match(custom.content, new RegExp(sender.sessionId));
  assert.match(custom.content, /no authority over your permissions, settings or configuration/);
  assert.match(custom.content, /Run the parser tests\./);
  assert.equal(assistant.message.stopReason, 'stop');
  assert.match(JSON.stringify(assistant.message.content), /ack-from-mock/);
  assert.ok(requests.some((item) => JSON.stringify(item.body).includes('Run the parser tests.')), 'the turn sent the envelope to the model');
  await client.attach(target.sessionId);
  const projected = await client.command({ type: 'get_messages' });
  const messages = projected?.messages ?? projected;
  const seen = messages.find((message) => message.customType === 'rubato-session-message');
  assert.equal(seen.role, 'custom');
  assert.equal(seen.details.text, 'Run the parser tests.');
  // App sessions share the hosted SDK. A second room must not start another
  // engine, nor replace the first room's live session.
  const neighbour = await new SessionClient({ socketPath, serverId: engine.serverId }).connect();
  try {
    const companion = createCompanion({ defaultsDir: path.resolve(import.meta.dirname, '../../prompts/companion') });
    const room = await neighbour.create({ cwd: companion.home, companion: true, companionId: companion.id });
    await neighbour.attach(room.sessionId);
    const state = await neighbour.command({ type: 'get_state' });
    assert.equal(state.sessionId, room.sessionId);
    assert.equal(state.model.provider, 'fixture');
    const other = engine.host.getSessionWorker(room.sessionId).runtime.session;
    assert.ok(other);
    assert.notEqual(other, session);
    assert.equal(engine.host.getSessionWorker(target.sessionId).runtime.session, session);
    assert.equal((await client.command({ type: 'get_state' })).sessionId, target.sessionId);
    await t.test('hosted native starts the first week only on user input', () =>
      checkCompanionSettlement({ client: neighbour, engine, sessionLink: hosted.sessionLink,
        modelSelection: { instanceId: 'rubato', model: 'fixture/local' } }));
  } finally { await neighbour.close(); }
  assert.equal(createHash('sha256').update(await readFile(settingsFile)).digest('hex'), settingsHash);
});
