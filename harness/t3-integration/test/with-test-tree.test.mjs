import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("T3 checks use the pin and remove the isolated checkout on success and failure", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-t3-runner-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const source = join(root, "source");
  const scratch = join(root, "scratch");
  mkdirSync(source);
  mkdirSync(scratch);
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(source, "marker"), "pinned");
  git("add", "marker");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "pin");
  writeFileSync(join(root, "upstream.json"), JSON.stringify({ upstreamCommit: git("rev-parse", "HEAD") }));
  writeFileSync(join(source, "marker"), "running desktop");
  mkdirSync(join(source, "node_modules"));
  const runner = join(root, "with-test-tree.sh");
  copyFileSync(new URL("../with-test-tree.sh", import.meta.url), runner);
  writeFileSync(join(root, "apply.mjs"), `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    writeFileSync(join(process.argv[3], "overlay"), "applied");
  `);
  const before = git("worktree", "list", "--porcelain");
  for (const exit of [0, 19]) {
    const result = spawnSync("bash", [runner, "--", "bash", "-ec", `
      test "$(cat marker)" = pinned
      test "$(cat overlay)" = applied
      test ! -e node_modules
      mkdir node_modules
      exit "$1"
    `, "test", String(exit)], { env: { ...process.env, TMPDIR: scratch, RUBATO_T3_SOURCE: source }, encoding: "utf8" });
    assert.equal(result.status, exit, result.stderr);
    assert.deepEqual(readdirSync(scratch), []);
    assert.equal(git("worktree", "list", "--porcelain"), before);
    assert.equal(readFileSync(join(source, "marker"), "utf8"), "running desktop");
  }
});

test("with-test-tree.sh blocks unscoped vp/vitest/pnpm test sweeps unless RUBATO_ALLOW_FULL_TEST=1", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-t3-guard-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const source = join(root, "source");
  const scratch = join(root, "scratch");
  const fakeBin = join(root, "bin");
  mkdirSync(source);
  mkdirSync(scratch);
  mkdirSync(fakeBin);
  for (const name of ["vp", "vitest", "pnpm"]) {
    const p = join(fakeBin, name);
    writeFileSync(p, `#!/usr/bin/env bash\necho "RAN:${name}:$*"\n`);
    chmodSync(p, 0o755);
  }
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(source, "marker"), "pinned");
  git("add", "marker");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "pin");
  writeFileSync(join(root, "upstream.json"), JSON.stringify({ upstreamCommit: git("rev-parse", "HEAD") }));
  const runner = join(root, "with-test-tree.sh");
  copyFileSync(new URL("../with-test-tree.sh", import.meta.url), runner);
  writeFileSync(join(root, "apply.mjs"), "export {};\n");

  const run = (cmdArgs, extraEnv = {}) =>
    spawnSync("bash", [runner, "--", ...cmdArgs], {
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        TMPDIR: scratch,
        RUBATO_T3_SOURCE: source,
        RUBATO_ALLOW_FULL_TEST: "",
        ...extraEnv,
      },
      encoding: "utf8",
    });

  // Blocked unscoped sweeps (direct and inside bash -c subshells)
  for (const blocked of [
    ["vp", "test", "run"],
    ["vp", "test", "run", "--dir", "apps/server"],
    ["vitest", "run"],
    ["pnpm", "--filter", "t3", "test"],
    ["pnpm", "--filter", "@t3tools/mobile", "test", "--", "src/foo.test.ts"],
    ["pnpm", "--filter", "t3", "exec", "vp", "test", "run", "--dir", "."],
    ["bash", "-c", "vp test run --dir packages/shared"],
  ]) {
    const res = run(blocked);
    assert.equal(res.status, 2, `expected block for ${blocked.join(" ")}, got ${res.status}: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /blocked unscoped test command/);
    assert.deepEqual(readdirSync(scratch), []);
  }

  // Allowed scoped runs and non-test commands
  for (const [allowed, expected] of [
    [["vp", "test", "run", "apps/server/src/RubatoStateRetention.test.ts"], "RAN:vp:test run apps/server/src/RubatoStateRetention.test.ts"],
    [["pnpm", "--filter", "t3", "exec", "vp", "test", "run", "src/RubatoStateRetention.test.ts"], "RAN:pnpm:--filter t3 exec vp test run src/RubatoStateRetention.test.ts"],
    [["pnpm", "--filter", "t3", "exec", "effect-tsgo", "tsrs", "--noEmit"], "RAN:pnpm:--filter t3 exec effect-tsgo tsrs --noEmit"],
    [["pnpm", "--filter", "t3", "build:bundle"], "RAN:pnpm:--filter t3 build:bundle"],
    [["vp", "test", "run", "-t", "specific test"], "RAN:vp:test run -t specific test"],
  ]) {
    const res = run(allowed);
    assert.equal(res.status, 0, `expected allow for ${allowed.join(" ")}, got ${res.status}: ${res.stderr}`);
    assert.match(res.stdout, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }

  // Explicit opt-in bypasses guard
  const bypassed = run(["pnpm", "--filter", "@t3tools/mobile", "test"], { RUBATO_ALLOW_FULL_TEST: "1" });
  assert.equal(bypassed.status, 0, bypassed.stderr);
  assert.match(bypassed.stdout, /RAN:pnpm:--filter @t3tools\/mobile test/);
});
