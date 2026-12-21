import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinCandidateProfile } from "./candidate-main.mjs";

const KEYS = [
  "PI_PACKAGE_DIR",
  "PI_MANAGED_INSTALL_ROOT",
  "PI_CODING_AGENT_DIR",
  "RUBATO_PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
];

test("the CLI still checks for an isolated profile through a symlinked directory", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const alias = join(root, "alias");
  symlinkSync(import.meta.dirname, alias, "junction");
  const result = spawnSync(process.execPath, [join(alias, "candidate-main.mjs")], {
    encoding: "utf8", env: { ...process.env, RUBATO_CANDIDATE_AGENT_DIR: "" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /explicit absolute RUBATO_CANDIDATE_AGENT_DIR/);
});

test("candidate profile pin does not flatten sessions onto the parent folder", () => {
  const previous = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  try {
    process.env.PI_MANAGED_INSTALL_ROOT = "/poison/managed";
    process.env.PI_CODING_AGENT_SESSION_DIR = "/poison/sessions";
    pinCandidateProfile("/abs/agent");
    assert.equal(process.env.PI_CODING_AGENT_DIR, "/abs/agent");
    assert.equal(process.env.RUBATO_PI_CODING_AGENT_DIR, "/abs/agent");
    assert.equal(process.env.PI_MANAGED_INSTALL_ROOT, undefined);
    assert.equal(process.env.PI_CODING_AGENT_SESSION_DIR, undefined);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
