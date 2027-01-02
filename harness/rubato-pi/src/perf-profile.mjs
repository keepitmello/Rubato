import { availableParallelism, totalmem } from 'node:os';

/**
 * @param {{env?: NodeJS.ProcessEnv, memoryBytes?: number, cores?: number, platform?: NodeJS.Platform}} [options]
 * @returns {Readonly<{mode: 'normal' | 'constrained', reason: 'override' | 'memory' | 'cores' | 'capacity',
 *   ioConcurrency: number, workerLimit: number, pollMultiplier: number, gardenerDelayMs: number,
 *   ownerStaleMs: number, socketTimeoutMs: number, residentHeapMb: number,
 *   residentInitialDelayMs: number, residentStaggerMs: number}>}
 */
export function perfProfile({ env = process.env, memoryBytes = totalmem(), cores = availableParallelism(), platform = process.platform } = {}) {
  const override = env.RUBATO_PERF_PROFILE;
  const explicit = override === 'normal' || override === 'constrained';
  const reason = explicit ? 'override' : memoryBytes <= 8 * 1024 ** 3 ? 'memory' : cores <= 4 ? 'cores' : 'capacity';
  const constrained = explicit ? override === 'constrained' : reason !== 'capacity';
  const slowBoot = platform === 'win32' || constrained;
  return Object.freeze({ mode: constrained ? 'constrained' : 'normal', reason,
    ownerStaleMs: slowBoot ? 60_000 : 30_000, socketTimeoutMs: slowBoot ? 5000 : 3000,
    ioConcurrency: constrained ? 2 : 8, workerLimit: constrained ? 1 : 4,
    pollMultiplier: constrained ? 2 : 1, gardenerDelayMs: constrained ? 300_000 : 120_000,
    residentHeapMb: constrained ? 192 : 512,
    residentInitialDelayMs: constrained && platform === 'win32' ? 5_000 : 0,
    residentStaggerMs: constrained ? 4_000 : (platform === 'win32' ? 1_000 : 0) });
}
