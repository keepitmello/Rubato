import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuotaReader } from '../quota.mjs';
import { heartbeatText } from '../control-tower.mjs';

test('createQuotaReader caches within TTL and falls back to stale cache on failure', async () => {
  let clock = 1_000_000;
  let calls = 0;
  let fail = false;
  const reader = createQuotaReader({
    ttlMs: 5_000,
    staleMs: 20_000,
    now: () => clock,
    timeZone: 'Asia/Seoul',
    fetchUsage: async () => {
      calls += 1;
      if (fail) throw new Error('offline');
      return {
        accounts: [
          { provider: 'anthropic', account: 'main', modelSuffix: '', usageLimits: { windows: [{ label: 'Weekly', kind: 'weekly', usedPercent: 40 }] } },
        ],
      };
    },
  });

  assert.equal(reader.lastUsage(), null, 'no usage before the first line');
  const first = await reader();
  assert.equal(first, 'Recommend: Claude (60%) | Claude 60%');
  assert.equal(calls, 1);
  // The lead seats beside the line are ordered from the same reading (session-link.mjs).
  assert.equal(reader.lastUsage().accounts[0].provider, 'anthropic');

  clock += 2_000;
  assert.equal(await reader(), 'Recommend: Claude (60%) | Claude 60%');
  assert.equal(calls, 1, 'cached within TTL');

  clock += 4_000;
  fail = true;
  assert.equal(await reader(), 'Recommend: Claude (60%) | Claude 60%', 'falls back to stale cache within staleMs');
  assert.equal(calls, 2);

  clock += 25_000;
  assert.equal(await reader(), '', 'returns empty once past staleMs');
  assert.equal(reader.lastUsage(), null, 'and so does the usage behind it');
});

test('heartbeatText does not include a QUOTA line', () => {
  const line = heartbeatText({
    tick: 1,
    at: Date.UTC(2026, 10, 26, 9, 0, 0),
  });
  assert.doesNotMatch(line, /^QUOTA /m);
});
