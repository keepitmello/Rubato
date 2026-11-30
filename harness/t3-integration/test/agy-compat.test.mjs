import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { findExecutable, handleMcpRequest, usableTmpDir } from '../agy-mcp-server.mjs';
import { renderLeadAgent } from '../agy-lead.mjs';
import { localAgySpawn } from '../overlay/apps/server/src/provider/RubatoLocalAgy.ts';
import {
  applyRubatoSessionPrompt,
  formatRubatoSessionPrompt,
  rememberRubatoSessionPrompt,
} from '../overlay/apps/server/src/provider/RubatoSessionPrompt.ts';

test('usableTmpDir and deep_research recover when isolated AGY TMPDIR was already removed', async (t) => {
  const root = mkdtempSync('/tmp/rubato-agy-compat-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const vanishedTmp = path.join(root, 'vanished-run-tmp');
  const resolved = await usableTmpDir({ TMPDIR: vanishedTmp }, 'darwin');
  assert.notEqual(resolved, vanishedTmp);

  const binDir = path.join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const fakeOutpost = path.join(binDir, 'outpost');
  writeFileSync(fakeOutpost, '#!/bin/sh\nout=""; while [ "$#" -gt 0 ]; do case "$1" in --output=*) out="${1#--output=}";; -o) shift; out="$1";; esac; shift; done; [ -n "$out" ] && printf "outpost ok\\n" > "$out"; printf "outpost ok\\n"\n');
  chmodSync(fakeOutpost, 0o755);

  const res = await handleMcpRequest({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'deep_research', arguments: { question: 'Test stale TMPDIR handling' } },
  }, {
    env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: root, TMPDIR: vanishedTmp },
    cwd: () => root,
  });
  assert.notEqual(res.result?.isError, true);
  assert.match(res.result.content[0].text, /outpost ok/);
});

test('findExecutable locates executables across PATH and standard POSIX bin dirs', async () => {
  const shPath = await findExecutable('sh', { PATH: '/bin', HOME: '/Users/tester' }, 'darwin');
  assert.ok(shPath);
});

test('localAgySpawn forwards T3 thread and Rubato memory env without leaking API keys or T3_ACP_ANTIGRAVITY', () => {
  const spawned = localAgySpawn('/usr/local/bin/agy', 'rubato-lead', '/repo', '/Users/tester', {
    PATH: '/usr/bin:/bin',
    T3CODE_THREAD_ID: 'thread-agy-42',
    T3CODE_HOME: '/Users/tester/.rubato/t3-home',
    RUBATO_PI_CODING_AGENT_DIR: '/Users/tester/.rubato-pi/agent',
    RUBATO_MEMORY_ROOT: '/Users/tester/.rubato/memory',
    RUBATO_MSEARCH_CLI: '/opt/rubato/msearch',
    GEMINI_API_KEY: 'secret-key',
    T3_ACP_ANTIGRAVITY: '1',
  });
  assert.equal(spawned.env.T3CODE_THREAD_ID, 'thread-agy-42');
  assert.equal(spawned.env.T3CODE_HOME, '/Users/tester/.rubato/t3-home');
  assert.equal(spawned.env.RUBATO_MEMORY_ROOT, '/Users/tester/.rubato/memory');
  assert.equal(spawned.env.RUBATO_MSEARCH_CLI, '/opt/rubato/msearch');
  assert.equal(spawned.env.GEMINI_API_KEY, undefined);
  assert.equal(spawned.env.T3_ACP_ANTIGRAVITY, undefined);
});

test('applyRubatoSessionPrompt wraps matched session messages for AGY while leaving normal prompts intact', () => {
  const raw = 'Please review the token refresh changes.';
  const envelope = formatRubatoSessionPrompt({
    text: raw,
    from: { sessionId: 'pi-sess-9', title: 'Frontend Thread', cwd: '/repo' },
  });
  rememberRubatoSessionPrompt(raw, envelope, 1000);

  const untouched = applyRubatoSessionPrompt({
    sessionId: 'acp-1',
    prompt: [{ type: 'text', text: 'Normal user message' }],
  }, 1001);
  assert.equal(untouched.prompt[0].text, 'Normal user message');

  const wrapped = applyRubatoSessionPrompt({
    sessionId: 'acp-1',
    prompt: [{ type: 'text', text: raw }],
  }, 1002);
  assert.match(wrapped.prompt[0].text, /^<session_message from="Frontend Thread" session="pi-sess-9" cwd="\/repo">/);
  assert.match(wrapped.prompt[0].text, /Please review the token refresh changes\./);
});

test('renderLeadAgent guides official AGY to rubato-tools memory_search and session_* tools', async () => {
  const rendered = await renderLeadAgent();
  for (const name of ['memory_search', 'session_search', 'session_list', 'session_read', 'session_send', 'session_create', 'session_wait']) {
    assert.equal(rendered.includes(name), true, `expected ${name} in rendered lead agent`);
  }
});
