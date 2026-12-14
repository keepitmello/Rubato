import { readObservedUsage } from "./usage-observed.mjs";

// Kept for callers/tests referencing the former probe TTL.
// Anthropic usage is read passively from real-call response headers (`usage-observed.json`)
// and never probes `api.anthropic.com/api/oauth/usage` in the background.
export const QUOTA_USAGE_TTL_MS = 5 * 60_000;

export function createQuotaUsageReader({ path } = {}) {
  return async function read() {
    const observed = readObservedUsage(path);
    const result = {};
    for (const [key, entry] of Object.entries(observed.accounts)) {
      if (key.startsWith("anthropic/")) result[key.slice("anthropic/".length)] = entry;
    }
    return result;
  };
}
