import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { threadArchiveEdits } from '../thread-archive-edits.mjs';

const source = process.env.T3_SOURCE;
const pin = JSON.parse(readFileSync(new URL('../upstream.json', import.meta.url)));

test('agent edits apply unambiguously to the pinned CLI and MCP sources', { skip: !source }, () => {
  for (const [file, edits] of Object.entries(threadArchiveEdits)) {
    let text = execFileSync('git', ['-C', source, 'show', `${pin.upstreamCommit}:${file}`], { encoding: 'utf8' });
    assert.equal(createHash('sha256').update(text).digest('hex'), pin.targets[file], file);
    for (const [anchor, addition, mode] of edits) {
      assert.equal(text.split(anchor).length, 2, `${file}: ${anchor}`);
      text = text.replace(anchor, mode === 'replace' ? addition : addition + anchor);
    }
  }
});

const edits = (file) => threadArchiveEdits[`apps/server/src/mcp/${file}.ts`];

test('both organize actions dispatch an explicit boolean without changing the caller or target', () => {
  const code = edits('toolkits/thread/handlers').find(([anchor]) => anchor.includes('case "snooze"'))[1];
  const command = new Function('input', 'common', `let command; switch (input.action) { ${code} } return command;`);
  const common = { commandId: 'id', threadId: 'target' };
  for (const [action, watchLater] of [['watch_later', true], ['unwatch_later', false]]) {
    assert.deepEqual(command({ action }, common), { ...common, type: 'thread.metadata.update', watchLater });
  }
  assert.equal(command({ action: 'unsettle' }, common), undefined);
});

test('MCP list and read return booleans for saved, removed and legacy threads', () => {
  const fields = edits('OrchestratorMcpService').map(([, code]) => code);
  assert.equal(fields.length, 2);
  for (const field of fields) {
    const read = new Function('shell', 'projection', `return ({${field}}).watchLater;`);
    for (const thread of [{ watchLater: true }, { watchLater: false }, {}]) {
      assert.equal(read(thread, { thread }), thread.watchLater ?? false);
    }
  }
});
