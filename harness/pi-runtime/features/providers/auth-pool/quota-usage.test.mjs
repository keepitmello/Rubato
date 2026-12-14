import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createQuotaUsageReader, QUOTA_USAGE_TTL_MS } from "./quota-usage.mjs";

test("Anthropic OAuth and setup-token usage come strictly from real-call observations without probing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quota-usage-"));
  try {
    const path = join(dir, "usage.json");
    let now = Date.parse("2026-10-18T12:00:00Z");
    const windows = [{ id: "seven_day", usedPercent: 100, resetsAt: "2026-10-19T10:00:00Z", windowDurationMins: 10080 }];
    const defaultWindows = [{ id: "five_hour", usedPercent: 10, resetsAt: "2026-10-18T14:00:00Z", windowDurationMins: 300 }];
    const observed = {
      accounts: {
        "anthropic/default": { observedAt: new Date(now).toISOString(), windows: defaultWindows },
        "anthropic/setup-token": { observedAt: new Date(now).toISOString(), windows },
      },
    };
    writeFileSync(path, JSON.stringify(observed));
    let calls = 0;
    const read = createQuotaUsageReader({ path, now: () => now, fetchImpl: async () => {
      calls++;
      throw new Error("must never probe api.anthropic.com/api/oauth/usage");
    } });
    const credential = { type: "oauth", access: "oauth", refresh: "refresh", expires: now + 999_999 };
    const usage = await read(credential);
    assert.equal(usage.default.windows[0].usedPercent, 10);
    assert.deepEqual(usage["setup-token"].windows, windows);
    await Promise.all([read(credential), read(credential)]);
    assert.equal(calls, 0);
    now += QUOTA_USAGE_TTL_MS + 1;
    observed.accounts["anthropic/setup-token"].windows[0].usedPercent = 99;
    writeFileSync(path, JSON.stringify(observed));
    assert.equal((await read(credential))["setup-token"].windows[0].usedPercent, 99);
    assert.equal(calls, 0, "stale observations must still never trigger a background OAuth usage probe");
    await read({ type: "api_key", key: "setup-key" });
    assert.equal(calls, 0, "no Anthropic credential type may hit the OAuth usage endpoint");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stale observations are returned as-is and never probe or refresh OAuth credentials", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quota-failure-"));
  try {
    const path = join(dir, "usage.json");
    const seen = { observedAt: new Date(Date.now() - QUOTA_USAGE_TTL_MS - 60_000).toISOString(), windows: [{ id: "five_hour", usedPercent: 20 }] };
    writeFileSync(path, JSON.stringify({ accounts: { "anthropic/default": seen } }));
    let calls = 0;
    const read = createQuotaUsageReader({ path, fetchImpl: async () => { calls++; return new Response(null, { status: 429 }); } });
    const credential = { type: "oauth", access: "oauth", refresh: "unused-refresh", expires: Date.now() + 60_000 };
    assert.deepEqual((await read(credential)).default, seen);
    await read(credential);
    assert.equal(calls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unobserved accounts return empty without probing OAuth", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quota-shared-"));
  try {
    const path = join(dir, "usage.json");
    writeFileSync(path, JSON.stringify({ accounts: {} }));
    let calls = 0;
    const read = createQuotaUsageReader({ path, fetchImpl: async () => { calls++; throw new Error("must not probe"); } });
    const credential = { type: "oauth", access: "oauth", expires: Date.now() + 60_000 };
    assert.deepEqual(await read(credential), {});
    assert.equal(calls, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
