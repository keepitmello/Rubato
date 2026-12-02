import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { goatPerfEdits } from '../goat-perf-edits.mjs';
import { integrationEdits } from '../apply.mjs';

test('goatPerfEdits registers all 6 target files into integrationEdits', () => {
  const expected = [
    'packages/client-runtime/src/connection/wakeups.ts',
    'apps/web/src/connection/platform.ts',
    'apps/web/src/state/threads.ts',
    'apps/web/src/lib/backgroundActivityReporter.ts',
    'apps/server/src/orchestration-v2/threadHistoryPaging.ts',
    'apps/web/src/components/chat/MessagesTimeline.tsx',
  ];
  assert.deepEqual(Object.keys(goatPerfEdits), expected);
  for (const rel of expected) {
    assert.ok(Array.isArray(integrationEdits[rel]) && integrationEdits[rel].length > 0, `missing edits for ${rel}`);
  }
});

test('goatPerfEdits encodes expected wakeup, keep-alive, paging, and timeline invariants', () => {
  const wakeupsPatch = goatPerfEdits['packages/client-runtime/src/connection/wakeups.ts'][0][1];
  assert.match(wakeupsPatch, /reason === "application-active" \|\| reason === "application-active-long"/);
  assert.doesNotMatch(wakeupsPatch, /isApplicationActiveWakeup/);

  const threadsPatch = goatPerfEdits['apps/web/src/state/threads.ts'].map((e) => e[1]).join('\n');
  assert.match(threadsPatch, /DEFAULT_MAX_KEPT_RUNNING_THREADS = 4/);
  assert.match(threadsPatch, /relationshipToParent === "subagent"/);
  assert.match(threadsPatch, /delegatedFrom != null/);

  const pagingPatch = goatPerfEdits['apps/server/src/orchestration-v2/threadHistoryPaging.ts'][0][1];
  assert.match(pagingPatch, /maxUserTurns: 6/);
  assert.match(pagingPatch, /maxTurnItems: 250/);
  assert.match(pagingPatch, /maxEncodedBytes: 393_216/);
  assert.match(pagingPatch, /THREAD_HISTORY_INLINE_WORK_ITEM_LIMIT = 24/);

  const timelinePatch = goatPerfEdits['apps/web/src/components/chat/MessagesTimeline.tsx'].map((e) => e[1]).join('\n');
  assert.match(timelinePatch, /historyLoadSettling/);
  assert.match(timelinePatch, /navigateTimeline\(\)/);
});

test('Rubato server overlay callers scope getShellSnapshot to active threads', async () => {
  const files = [
    '../overlay/apps/server/src/RubatoPush.ts',
    '../overlay/apps/server/src/RubatoVoice.ts',
    '../overlay/apps/server/src/RubatoDeviceRoute.ts',
  ];
  for (const rel of files) {
    const src = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /getShellSnapshot\(\{\s*location:\s*"active"\s*\}\)/, `expected active-scoped getShellSnapshot in ${rel}`);
    assert.doesNotMatch(src, /getShellSnapshot\(\s*\)/, `unexpected unscoped getShellSnapshot() in ${rel}`);
  }
});
