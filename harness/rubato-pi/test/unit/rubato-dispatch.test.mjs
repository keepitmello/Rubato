import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ANTHROPIC_PICKER_IDS } from "../../src/picker-catalog.mjs";
import { OPENGATEWAY_FLASH_ECO_MODEL_ID } from "../../src/session-defaults.mjs";

const dispatchSource = fileURLToPath(new URL("../../../scripts/rubato-dispatch.sh", import.meta.url));

function harness(t) {
  const root = mkdtempSync(join(tmpdir(), "rubato-dispatch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  mkdirSync(scripts);
  writeFileSync(join(scripts, "rubato-dispatch.sh"), readFileSync(dispatchSource));
  chmodSync(join(scripts, "rubato-dispatch.sh"), 0o755);
  const argsPath = join(root, "args.txt");
  const stdinPath = join(root, "stdin.txt");
  const cwdPath = join(root, "cwd.txt");
  writeFileSync(
    join(scripts, "rubato-pi.sh"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > "$RUBATO_TEST_ARGS"\npwd > "$RUBATO_TEST_CWD"\ncat > "$RUBATO_TEST_STDIN"\nprintf 'worker-ok\\n'\n`,
  );
  chmodSync(join(scripts, "rubato-pi.sh"), 0o755);
  const home = join(root, "home");
  mkdirSync(home);
  return {
    root,
    home,
    run(args, input = "", extraEnv = {}) {
      return spawnSync(join(scripts, "rubato-dispatch.sh"), args, {
        cwd: root,
        env: {
          ...process.env,
          HOME: home,
          RUBATO_TEST_ARGS: argsPath,
          RUBATO_TEST_STDIN: stdinPath,
          RUBATO_TEST_CWD: cwdPath,
          RUBATO_PI_CODING_AGENT_DIR: "",
          SENPI_CODING_AGENT_DIR: "",
          ...extraEnv,
        },
        input,
        encoding: "utf8",
      });
    },
    args() {
      return readFileSync(argsPath, "utf8").trimEnd().split("\n");
    },
    stdin() {
      return readFileSync(stdinPath, "utf8");
    },
    cwd() {
      return readFileSync(cwdPath, "utf8").trim();
    },
  };
}

test("no alias runs the ultrafast lane and stdout is the worker's final answer", (t) => {
  const box = harness(t);
  const explicit = box.run(["job-a", "ultrafast"], "find the leak\n");
  assert.equal(explicit.status, 0, explicit.stderr);
  const ultrafastArgs = box.args();
  const result = box.run(["job-a"], "find the leak\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "worker-ok\n");
  assert.deepEqual(box.args(), ultrafastArgs);
  assert.deepEqual(box.args().slice(0, 5), [
    "--print",
    "--session-dir",
    join(box.home, ".rubato-pi", "agent", "dispatch", "job-a"),
    "--name",
    "job-a",
  ]);
  assert.equal(box.stdin(), "find the leak\n");
});

test("eco runs the cheap OpenGateway lane of the same DeepSeek model", (t) => {
  const box = harness(t);
  const result = box.run(["job-a", "eco"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(box.args().at(-1), `opengateway/${OPENGATEWAY_FLASH_ECO_MODEL_ID}:high`);
});

test("--effort replaces an alias's default level", (t) => {
  const box = harness(t);
  const result = box.run(["job-a", "astra", "--effort", "low"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(box.args().at(-1), /^openai-codex\/[^:]+:low$/);
});

for (const family of ["opus", "sonnet"]) {
  test(`${family} and ${family}sub dispatch the current model on the requested account`, (t) => {
    const box = harness(t);
    const model = ANTHROPIC_PICKER_IDS.find((id) => id.startsWith(`claude-${family}-`));
    for (const [alias, suffix] of [[family, ""], [`${family}sub`, "-sub"]]) {
      const result = box.run(["job-a", alias]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(box.args().at(-1), `anthropic/${model}${suffix}:high`);
    }
  });
}

test("the caller's Pi session env does not reach the worker", (t) => {
  const box = harness(t);
  const scripts = join(box.root, "scripts");
  const envPath = join(box.root, "env.txt");
  writeFileSync(join(scripts, "rubato-pi.sh"), `#!/bin/sh\nenv > "${envPath}"\n`);
  chmodSync(join(scripts, "rubato-pi.sh"), 0o755);
  const caller = join(box.root, "caller-pi-agent");
  const result = box.run(["job-a"], "hi\n", {
    PI_CODING_AGENT_DIR: caller,
    PI_CODING_AGENT_SESSION_DIR: join(caller, "sessions"),
    PI_MODEL: "claude-opus-5-5",
    PI_PROVIDER: "anthropic",
  });
  assert.equal(result.status, 0, result.stderr);
  const env = Object.fromEntries(
    readFileSync(envPath, "utf8").split("\n").filter(Boolean).map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }),
  );
  for (const key of ["PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_MODEL", "PI_PROVIDER"]) {
    assert.equal(env[key], undefined, key);
  }
  assert.equal(env.RUBATO_PI_CODING_AGENT_DIR, join(box.home, ".rubato-pi", "agent"));
});

test("--continue resumes the named session without changing the model", (t) => {
  const box = harness(t);
  const result = box.run(["job-a", "--continue"], "one more thing\n");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(box.args(), [
    "--print",
    "--session-dir",
    join(box.home, ".rubato-pi", "agent", "dispatch", "job-a"),
    "--name",
    "job-a",
    "--continue",
  ]);
});

test("--cwd is the worker process directory", (t) => {
  const box = harness(t);
  const work = join(box.root, "work");
  mkdirSync(work);
  const result = box.run(["job-a", "--cwd", work]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(box.cwd(), work);
});

test("agent dir env owns the session folder", (t) => {
  const box = harness(t);
  const agent = join(box.root, "custom-agent");
  const result = box.run(["job-a"], "hi\n", { RUBATO_PI_CODING_AGENT_DIR: agent });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(box.args()[2], join(agent, "dispatch", "job-a"));
});

test("invalid names and unknown lanes fail before launch", (t) => {
  const box = harness(t);
  assert.equal(box.run(["../escape"]).status, 2);
  assert.equal(box.run(["job-a", "unknown-lane"]).status, 2);
  assert.throws(() => box.args(), /ENOENT/);
});

test("oversized worker stdout is truncated and the full file stays on disk", (t) => {
  const box = harness(t);
  const scripts = join(box.root, "scripts");
  writeFileSync(join(scripts, "rubato-pi.sh"), `#!/bin/sh\npython3 -c "print('x'*200)"\n`);
  chmodSync(join(scripts, "rubato-pi.sh"), 0o755);
  const result = box.run(["job-a"], "hi\n", { RUBATO_DISPATCH_STDOUT_MAX: "32" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /truncated 201 bytes to 32/);
  assert.match(result.stdout, /last\.stdout/);
  assert.match(result.stdout, /last\.log/);
  assert.ok(!result.stdout.includes("x".repeat(200)));
  assert.ok(result.stdout.startsWith("x".repeat(32)));
  const full = readFileSync(join(box.home, ".rubato-pi", "agent", "dispatch", "job-a", "last.stdout"), "utf8");
  assert.equal(full.trimEnd(), "x".repeat(200));
});
