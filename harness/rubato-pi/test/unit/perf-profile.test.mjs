import test from 'node:test';
import assert from 'node:assert/strict';
import { perfProfile } from '../../src/perf-profile.mjs';

test('performance profile: either bottleneck constrains; explicit choices take precedence', () => {
  const profile = (gb, cores, mode = 'auto') => perfProfile({ memoryBytes: gb * 1024 ** 3, cores, env: { RUBATO_PERF_PROFILE: mode } });
  const normal = profile(16, 8), slow = profile(8, 8);
  assert.equal(normal.mode, 'normal');
  assert.equal(slow.reason, 'memory');
  assert.equal(profile(16, 4).reason, 'cores');
  assert.equal(profile(16, 8, 'constrained').mode, 'constrained');
  assert.equal(profile(4, 2, 'normal').mode, 'normal');
  assert.equal(profile(4, 2, 'invalid').mode, 'constrained');
  assert.ok(slow.ioConcurrency < normal.ioConcurrency && slow.workerLimit < normal.workerLimit);
  assert.ok(slow.gardenerDelayMs > normal.gardenerDelayMs && slow.pollMultiplier > normal.pollMultiplier);
});
