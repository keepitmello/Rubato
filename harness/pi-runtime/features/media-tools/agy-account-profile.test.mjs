import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { files } from "./patches.mjs";
import { isZeroTurnFailoverError, resolveMainAgyProfile } from "./src/research/worker-models.mjs";

test("research profile handles missing, invalid, ineligible and live-shaped settings", t => {
  const state = mkdtempSync(path.join(tmpdir(), "rb-research-account-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const env = { HOME: state, RUBATO_T3_STATE_DIR: state };
  assert.deepEqual(resolveMainAgyProfile(env), { ready: true, args: [] });
  for (const raw of ["{ secret", "{}", JSON.stringify({ providerInstances: {
    agy: { driver: "antigravity", enabled: true, config: { binaryPath: "agy" },
      environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }] },
  } })]) {
    writeFileSync(path.join(state, "settings.json"), raw);
    const result = resolveMainAgyProfile(env);
    assert.equal(result.ready, false);
    assert.doesNotMatch(result.reason, /secret/);
  }
  assert.equal(isZeroTurnFailoverError(resolveMainAgyProfile(env).reason), true);
  writeFileSync(path.join(state, "settings.json"), JSON.stringify({ providerInstances: {
    cli: { driver: "antigravity", enabled: true, displayName: "루바토 리드",
      config: { binaryPath: path.resolve("agy") },
      environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }] },
  } }));
  assert.deepEqual(resolveMainAgyProfile(env), { ready: true, args: [] });
});

test("staged account module is standalone rather than a checkout-relative shim", async t => {
  const stage = mkdtempSync(path.join(tmpdir(), "rb-staged-agy-account-"));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  const entry = files.find(item => item.path.endsWith("src/model-core/agy-accounts.mjs"));
  assert.ok(entry);
  const target = path.join(stage, "src", "model-core", "agy-accounts.mjs");
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, readFileSync(entry.sourcePath));
  const staged = await import(pathToFileURL(target).href);
  assert.equal(staged.primaryAgyInstance({}), undefined);
  assert.throws(() => staged.primaryAgyProfileArgs({}, stage, stage), /No eligible/);
});
