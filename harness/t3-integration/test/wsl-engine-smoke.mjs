// Run in a fresh HOME, using an actual staged bundle (not an npm checkout).
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startBackend } from './wsl-backend.mjs';
import { startWslEngine } from '../packaging/wsl-engine.mjs';

const home = await realpath(process.env.HOME);
assert.equal(process.env.RUBATO_SMOKE_HOME, home);
const selected = path.join(home, 'selected repo');
await mkdir(selected);
execFileSync('git', ['init', '-q', selected]);
await writeFile(path.join(selected, 'build.mjs'), `import fs from 'node:fs'; fs.writeFileSync('built', process.cwd());`);
const agentDir = path.join(home, '.rubato-pi/agent');
await mkdir(agentDir, { recursive: true });
let output;
const model = createServer(async (req, res) => {
  let data = '';
  for await (const chunk of req) data += chunk;
  const body = JSON.parse(data);
  const tool = body.messages.findLast(m => m.role === 'tool');
  if (tool) output = JSON.stringify(tool.content);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  send({ role: 'assistant' });
  if (!tool) send({ tool_calls: [{ index: 0, id: 'build', type: 'function', function: {
    name: 'bash', arguments: JSON.stringify({ command: 'git rev-parse --show-toplevel && node build.mjs' }),
  } }] });
  else send({ content: 'Done.' });
  send({}, tool ? 'stop' : 'tool_calls');
  res.end('data: [DONE]\n\n');
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
model.unref();
await writeFile(path.join(agentDir, 'models.json'), JSON.stringify({ providers: { fixture: {
  baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: 'openai-completions', apiKey: 'unused',
  models: [{ id: 'local', contextWindow: 128000, maxTokens: 2048 }],
} } }));
const engine = process.argv[4] ? await startBackend(process.argv[4], process.argv[2], home, process.argv[3]) : await startWslEngine(process.argv[2]);
try {
  const { createBridge } = await import(pathToFileURL(process.env.RUBATO_BRIDGE_MODULE));
  const bridge = createBridge({ instanceId: 'rubato', descriptorPath: process.env.RUBATO_WSL_DESCRIPTOR });
  try {
    const rpc = await bridge.openRpc({ threadId: 'wsl-smoke', cwd: selected, onRecord() {} });
    await rpc.request({ type: 'new_session' });
    await rpc.request({ type: 'set_model', provider: 'fixture', modelId: 'local' });
    await rpc.request({ type: 'prompt', message: 'Build the selected repository.' });
    for (let i = 0; i < 300 && !output; i++) await delay(100);
    assert.ok(output?.includes(selected), output ?? 'no tool response');
    assert.equal(await readFile(path.join(selected, 'built'), 'utf8'), selected);
    assert.equal(existsSync(path.join(home, 'built')), false);
    const missing = await bridge.openRpc({ threadId: 'missing', cwd: path.join(home, 'missing'), onRecord() {} });
    await assert.rejects(missing.request({ type: 'new_session' }), /ENOENT|not exist|no such file/i);
    await missing.close();
    await rpc.close();
    await assert.rejects(rpc.request({ type: 'prompt', message: 'Build again.' }));

    if (process.argv[3]) {
      const server = path.join(process.argv[3], 'apps/server');
      await unlink(path.join(selected, 'built'));
      output = undefined;
      const result = await promisify(execFile)(path.join(server, 'node_modules/.bin/vp'),
        ['test', 'run', 'src/provider/Drivers/RubatoPiDriver.test.ts', '-t', 'runs a build through the packaged WSL adapter'],
        { cwd: server, env: { ...process.env, RUBATO_WSL_SMOKE_CWD: selected }, timeout: 90_000 });
      console.log(result.stdout);
      assert.equal(await readFile(path.join(selected, 'built'), 'utf8'), selected);
    }
    if (engine.checkClients) {
      await engine.checkClients();
      console.log('Desktop and paired credentials both active on the same backend before and after the builds');
    }
    console.log(`Rubato ${process.platform}-${process.arch}: real engine, bridge RPC, git and build OK`);
  } finally { await bridge.close(); }
} finally { model.close(); engine.stop(); await engine.exited; }
