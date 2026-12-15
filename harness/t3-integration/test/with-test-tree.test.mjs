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
  for (const name of ["vp", "vitest", "pnpm", "tsc", "effect-tsgo"]) {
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
    ["vp", "test", "run", "--watch", "apps/web/src/foo.test.ts"],
    ["vitest", "watch", "apps/web/src/foo.test.ts"],
    ["vitest", "run"],
    ["pnpm", "--filter", "t3", "test"],
    ["pnpm", "--filter", "@t3tools/mobile", "test", "--", "src/foo.test.ts"],
    ["pnpm", "--filter", "t3", "exec", "vp", "test", "run", "--dir", "."],
    ["bash", "-c", "vp test run --dir packages/shared"],
    ["vp", "install", "--frozen-lockfile"],
    ["pnpm", "install", "--frozen-lockfile"],
    ["pnpm", "typecheck"],
    ["pnpm", "run", "typecheck"],
    ["vp", "check"],
    ["tsc", "--noEmit"],
    ["tsc", "-p", "apps/server/tsconfig.json", "--noEmit"],
    ["pnpm", "--filter", "t3", "exec", "tsc", "--noEmit"],
    ["vp", "exec", "tsc", "-p", "apps/web/tsconfig.json", "--noEmit"],
    ["effect-tsgo", "--noEmit"],
    ["bash", "-c", "vp install && tsc --noEmit"],
    ["bash", "-c", "mkdir -p apps/web && cd apps/web && tsc --watch"],
    ["bash", "-c", "mkdir -p apps/web && cd apps/web && pnpm install"],
  ]) {
    const res = run(blocked);
    assert.equal(res.status, 2, `expected block for ${blocked.join(" ")}, got ${res.status}: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /blocked command/);
    assert.deepEqual(readdirSync(scratch), []);
  }

  // Allowed scoped runs and non-test commands
  for (const [allowed, expected] of [
    [["vp", "test", "run", "apps/server/src/RubatoStateRetention.test.ts"], "RAN:vp:test run apps/server/src/RubatoStateRetention.test.ts"],
    [["pnpm", "--filter", "t3", "exec", "vp", "test", "run", "src/RubatoStateRetention.test.ts"], "RAN:pnpm:--filter t3 exec vp test run src/RubatoStateRetention.test.ts"],
    [["pnpm", "--filter", "t3", "exec", "effect-tsgo", "tsrs", "--noEmit"], "RAN:pnpm:--filter t3 exec effect-tsgo tsrs --noEmit"],
    [["effect-tsgo", "tsc", "-p", "apps/web/tsconfig.json", "--noEmit"], "RAN:effect-tsgo:tsc -p apps/web/tsconfig.json --noEmit"],
    [["pnpm", "--filter", "@t3tools/web", "run", "typecheck"], "RAN:pnpm:--filter @t3tools/web run typecheck"],
    [["pnpm", "--filter", "@t3tools/web...", "install", "--prefer-offline", "--ignore-scripts"], "RAN:pnpm:--filter @t3tools/web... install --prefer-offline --ignore-scripts"],
    [["bash", "-c", "mkdir -p apps/mobile && cd apps/mobile && pnpm run typecheck"], "RAN:pnpm:run typecheck"],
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

  // Default to non-interactive mode without overwriting the CI runner's own value.
  for (const [CI, expected] of [[undefined, "1"], ["true", "true"]]) {
    const envCheck = run(["bash", "-c", 'printf "CI=%s TTY=%s" "$CI" "$(test -t 0 && echo yes || echo no)"'], { CI });
    assert.equal(envCheck.status, 0, envCheck.stderr);
    assert.equal(envCheck.stdout, `CI=${expected} TTY=no`);
  }

  const started = Date.now();
  const hung = run(["bash", "-c", "sleep 30"], { RUBATO_TEST_TIMEOUT: "1" });
  const elapsedMs = Date.now() - started;
  assert.equal(hung.status, 124, `expected timeout exit 124, got ${hung.status}: ${hung.stderr}`);
  assert.match(hung.stderr, /timed out after 1s/);
  assert.ok(elapsedMs < 8000, `timeout should kill quickly, took ${elapsedMs}ms`);
  assert.deepEqual(readdirSync(scratch), []);
});

test("with-test-tree.sh shims strip guard-bin from PATH so wrapper binaries like Vite+ do not recurse infinitely", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-t3-shim-loop-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const source = join(root, "source");
  const scratch = join(root, "scratch");
  const wrapperBin = join(root, "wrapper-bin");
  const realBin = join(root, "real-bin");
  mkdirSync(source);
  mkdirSync(scratch);
  mkdirSync(wrapperBin);
  mkdirSync(realBin);
  // Simulate Vite+ wrapper: removes its own dir from PATH and re-execs `pnpm` from PATH
  writeFileSync(join(wrapperBin, "pnpm"), `#!/usr/bin/env bash
set -euo pipefail
self="${wrapperBin}"
next=""
IFS=: read -r -a dirs <<< "$PATH"
for d in "\${dirs[@]}"; do
  [ "$d" = "$self" ] && continue
  next="\${next:+\$next:}$d"
done
PATH="$next" exec pnpm "$@"
`);
  chmodSync(join(wrapperBin, "pnpm"), 0o755);
  writeFileSync(join(realBin, "pnpm"), `#!/usr/bin/env bash\necho "REAL_PNPM:$*"\n`);
  chmodSync(join(realBin, "pnpm"), 0o755);
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(source, "marker"), "pinned");
  git("add", "marker");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "pin");
  writeFileSync(join(root, "upstream.json"), JSON.stringify({ upstreamCommit: git("rev-parse", "HEAD") }));
  const runner = join(root, "with-test-tree.sh");
  copyFileSync(new URL("../with-test-tree.sh", import.meta.url), runner);
  writeFileSync(join(root, "apply.mjs"), "export {};\n");

  const res = spawnSync("bash", [runner, "--", "pnpm", "--version"], {
    env: {
      ...process.env,
      PATH: `${wrapperBin}:${realBin}:${process.env.PATH}`,
      TMPDIR: scratch,
      RUBATO_T3_SOURCE: source,
      RUBATO_TEST_TIMEOUT: "5",
    },
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `wrapper shim should not recurse infinitely: ${res.stderr}`);
  assert.match(res.stdout, /REAL_PNPM:--version/);
  assert.deepEqual(readdirSync(scratch), []);
});
