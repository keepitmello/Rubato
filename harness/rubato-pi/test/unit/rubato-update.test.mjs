import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_SRC = join(dirname(fileURLToPath(import.meta.url)), "../../../scripts/rubato-update.sh");

test("updater entrypoint stays executable", () => {
  assert.notEqual(statSync(SCRIPT_SRC).mode & 0o111, 0);
});

function git(cwd, args, opts = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_OK: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
    ...opts,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result;
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const INSTALL_SKILLS_SRC = join(dirname(fileURLToPath(import.meta.url)), "../../../scripts/install-skills.sh");
const SSH_HOSTS_SRC = join(dirname(fileURLToPath(import.meta.url)), "../../../scripts/ssh-remote-hosts.mjs");

function setupFixture({ dirty = false, conflict = false, evidence = false, decoyStash = false, rebuildFailure = "", skillUpdate = false, profileSrc = false, profileTest = false, profileRuntimeSrc = false, staleEngine = false, gui = false, remoteChange = true, speedData = false, sshRemotes = false, localCommit = true, schedulerSrc = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "rubato-update-"));
  const bare = join(root, "origin.git");
  const seed = join(root, "seed");
  const local = join(root, "local");
  const home = join(root, "home");
  mkdirSync(home);

  git(root, ["init", "--bare", "-b", "rubato/base", bare]);
  git(root, ["clone", bare, seed]);
  git(seed, ["config", "user.email", "upd@example.com"]);
  git(seed, ["config", "user.name", "upd"]);
  git(seed, ["config", "commit.gpgsign", "false"]);
  write(join(seed, "note.txt"), "v1\n");
  write(join(seed, "keep.txt"), "keep\n");
  write(join(seed, ".rubato/evidence/log.txt"), "evidence-v1\n");
  const scriptDest = join(seed, "harness/scripts/rubato-update.sh");
  mkdirSync(dirname(scriptDest), { recursive: true });
  cpSync(SCRIPT_SRC, scriptDest);
  chmodSync(scriptDest, 0o755);
  write(join(seed, "harness/prompts/base.pi.md"), "base\n");
  write(join(seed, "harness/prompts/build.sh"), "#!/bin/sh\nmkdir -p \"$(dirname \"$0\")/.build\"\nprintf built > \"$(dirname \"$0\")/.build/lead.pi.md\"\nprintf built > \"$(dirname \"$0\")/.build/teammate.pi.md\"\nprintf built > \"$(dirname \"$0\")/.build/agent.pi.md\"\n");
  chmodSync(join(seed, "harness/prompts/build.sh"), 0o755);
  write(join(seed, "install.sh"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(seed, "install.sh"), 0o755);
  cpSync(INSTALL_SKILLS_SRC, join(seed, "harness/scripts/install-skills.sh"));
  chmodSync(join(seed, "harness/scripts/install-skills.sh"), 0o755);
  if (speedData) {
    write(join(seed, "harness/scripts/find-node.sh"), `rubato_find_node() { printf '%s\\n' '${process.execPath}'; }\n`);
    write(join(seed, "harness/rubato-pi/scripts/auto-sync-speed-data.mjs"),
      'import { appendFileSync } from "node:fs";\nappendFileSync(process.env.RUBATO_TEST_TRACE, "speed-data\\n");\nprocess.exitCode = Number(process.env.RUBATO_TEST_SPEED_EXIT ?? 0);\n');
  }
  // Any pull that touches harness/ restarts the profile engine. The helper only records: nothing
  // here reaches a real profile engine, and a restart that fails fails the update.
  write(join(seed, "harness/scripts/restart-profile-engine.mjs"),
    'import { appendFileSync } from "node:fs";\n' +
    'appendFileSync(process.env.RUBATO_TEST_TRACE, "restart-profile-engine\\n");\n' +
    'process.stdout.write(`${process.env.RUBATO_TEST_ENGINE_OUT ?? "restarted"}\\n`);\n' +
    'process.exitCode = Number(process.env.RUBATO_TEST_ENGINE_EXIT ?? 0);\n');
  if (staleEngine) {
    // The installed engine is behind the source, so the build really replaces it. The build
    // helper only records too.
    write(join(seed, "harness/scripts/build-active-engine.mjs"),
      'import { appendFileSync } from "node:fs";\n' +
      'if (process.argv[2] === "--check") process.exit(10);\n' +
      'appendFileSync(process.env.RUBATO_TEST_TRACE, `build owner=${process.env.RUBATO_PROFILE_RESTART_OWNER ?? ""}\\n`);\n');
  }
  if (skillUpdate) {
    write(join(seed, "harness/skills/demo/SKILL.md"), "v1\n");
  }
  if (sshRemotes) {
    write(join(seed, "harness/scripts/find-node.sh"), `rubato_find_node() { printf '%s\\n' '${process.execPath}'; }\n`);
    cpSync(SSH_HOSTS_SRC, join(seed, "harness/scripts/ssh-remote-hosts.mjs"));
    // overlay 가 카탈로그 옆에 쓰는 사이드카: 켜진 SSH 환경 둘(하나는 꺼진
    // 기계), 앱에서 꺼 둔 SSH 환경 하나, SSH 가 아닌 프로필 하나.
    write(join(home, ".rubato/t3-home/userdata/ssh-environments.json"), JSON.stringify({
      version: 1,
      profiles: [
        { _tag: "SshConnectionProfile", connectionId: "ssh:a", environmentId: "a", label: "wsl", target: { alias: "wy-wsl", hostname: "127.0.0.1", username: null, port: null } },
        { _tag: "SshConnectionProfile", connectionId: "ssh:b", environmentId: "b", label: "off", target: { alias: "sleeping-box", hostname: "10.0.0.9", username: "me", port: 2200 } },
        { _tag: "SshConnectionProfile", connectionId: "ssh:c", environmentId: "c", label: "disabled", target: { alias: "disabled-box", hostname: "10.0.0.8", username: null, port: null } },
        { _tag: "BearerConnectionProfile", connectionId: "bearer:d", environmentId: "d", label: "lan" },
      ],
      disabledEnvironmentIds: ["c"],
    }));
  }
  if (gui) {
    // The GUI is an artifact of the pin plus the overlay, not of the commits
    // we pull, so the updater has to reach it even on a no-op pull. Standing
    // in for restart-gui.sh, the one script that stops, rebuilds and restarts
    // the app: it only records that it was asked.
    write(
      join(seed, "harness/t3-integration/restart-gui.sh"),
      '#!/bin/sh\nprintf \'restart-gui\\n\' >> "$RUBATO_TEST_TRACE"\nexit 0\n',
    );
    chmodSync(join(seed, "harness/t3-integration/restart-gui.sh"), 0o755);
    // gui_installed() reads this path, so a bare .git marks "installed here".
    mkdirSync(join(home, ".rubato/t3-source/.git"), { recursive: true });
  }
  git(seed, ["add", "note.txt", "keep.txt", ".rubato/evidence/log.txt", "install.sh", "harness/prompts", "harness/scripts"]);
  if (skillUpdate) git(seed, ["add", "harness/skills"]);
  if (gui) git(seed, ["add", "harness/t3-integration"]);
  if (speedData) git(seed, ["add", "harness/rubato-pi/scripts"]);
  git(seed, ["commit", "-m", "base"]);
  git(seed, ["branch", "-M", "rubato/base"]);
  git(seed, ["push", "-u", "origin", "rubato/base"]);

  git(root, ["clone", "-b", "rubato/base", bare, local]);
  git(local, ["config", "user.email", "upd@example.com"]);
  git(local, ["config", "user.name", "upd"]);
  git(local, ["config", "commit.gpgsign", "false"]);

  write(join(seed, "note.txt"), "remote\n");
  if (profileSrc) write(join(seed, "harness/pi-server/src/host.mjs"), "changed\n");
  if (schedulerSrc) write(join(seed, "harness/scheduler/src/scheduler.mjs"), "changed\n");
  if (profileTest) write(join(seed, "harness/pi-server/test/x.test.mjs"), "changed\n");
  if (profileRuntimeSrc) write(join(seed, "harness/pi-runtime/features/providers/host.mjs"), "changed\n");
  if (skillUpdate) {
    write(join(seed, "harness/skills/demo/SKILL.md"), "v2\n");
    write(join(home, ".agents/skills/demo/SKILL.md"), "v1\n");
  }
  if (rebuildFailure === "deps") {
    write(join(seed, "package.json"), "{}\n");
  } else if (rebuildFailure === "prompts") {
    write(join(seed, "harness/prompts/build.sh"), "#!/bin/sh\nprintf 'prompts\\n' >> \"$RUBATO_TEST_TRACE\"\nexit 42\n");
    chmodSync(join(seed, "harness/prompts/build.sh"), 0o755);
  } else if (rebuildFailure === "shell") {
    write(join(seed, "install.sh"), "#!/bin/sh\nprintf 'shell\\n' >> \"$RUBATO_TEST_TRACE\"\necho shell-failed >&2\nexit 42\n");
    chmodSync(join(seed, "install.sh"), 0o755);
  } else if (rebuildFailure === "skills") {
    write(join(seed, "harness/skills/demo/SKILL.md"), "v2\n");
    write(join(seed, "harness/scripts/install-skills.sh"), "#!/bin/sh\nprintf 'skills\\n' >> \"$RUBATO_TEST_TRACE\"\nexit 42\n");
    chmodSync(join(seed, "harness/scripts/install-skills.sh"), 0o755);
  }
  if (remoteChange) {
    git(seed, ["add", "."]);
    git(seed, ["commit", "-m", "remote"]);
    git(seed, ["push", "origin", "rubato/base"]);
  }

  if (localCommit) {
    write(join(local, "extra.txt"), "local-only\n");
    git(local, ["add", "extra.txt"]);
    git(local, ["commit", "-m", "local-only"]);
  }
  const localOnly = git(local, ["rev-parse", "HEAD"]).stdout.trim();

  let decoySha = "";
  if (decoyStash) {
    write(join(local, "decoy.txt"), "decoy\n");
    git(local, ["add", "decoy.txt"]);
    git(local, ["stash", "push", "--include-untracked", "--message", "rubato-update 1"]);
    decoySha = git(local, ["rev-parse", "refs/stash"]).stdout.trim();
  }
  if (dirty) {
    write(join(local, "keep.txt"), "keep dirty\n");
    write(join(local, "scratch.txt"), "scratch\n");
  }
  if (conflict) {
    write(join(local, "note.txt"), "local-wip\n");
  }
  if (evidence) {
    write(join(local, ".rubato/evidence/log.txt"), "evidence-dirty\n");
  }

  const dest = join(local, "harness/scripts/rubato-update.sh");
  const trace = join(root, "rebuild.trace");
  return { root, local, home, dest, localOnly, decoySha, trace };
}

function runUpdate(fixture, { path = process.env.PATH, args = ["--yes"], env = {} } = {}) {
  return spawnSync("sh", [fixture.dest, ...args], {
    cwd: fixture.local,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: fixture.home,
      USERPROFILE: fixture.home,
      GIT_OK: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      PATH: path,
      RUBATO_TEST_TRACE: fixture.trace,
      // 픽스처 HOME 만으로는 격리가 끝나지 않는다. GUI 감지가 절대 경로로
      // /Applications 를 읽어서, 앱이 깔린 기기에서는 need_gui=1 이 켜지고
      // 픽스처에 없는 install-gui.sh 를 부르다 6 개가 깨졌다.
      RUBATO_APPLICATIONS_DIR: join(fixture.root, "Applications"),
      // HOME does not isolate launchd's gui/<uid> services.
      RUBATO_LAUNCHCTL_BIN: "/usr/bin/false",
      ...env,
    },
  });
}

// Whatever is local, the app's update finishes (user, 2026-11-24). The overlapping file takes the
// update; its local version stays in the stash and under refs/rubato/update-kept/.
test("GUI update finishes over overlapping local work and keeps that work", () => {
  const fixture = setupFixture({ dirty: true, conflict: true, localCommit: false });
  const result = runUpdate(fixture, { env: { RUBATO_GUI_UPDATE: "1" } });
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.equal(git(fixture.local, ["rev-parse", "HEAD"]).stdout, git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout);
  assert.equal(readFileSync(join(fixture.local, "note.txt"), "utf8"), "remote\n");
  assert.equal(readFileSync(join(fixture.local, "keep.txt"), "utf8"), "keep dirty\n");
  assert.equal(git(fixture.local, ["ls-files", "-u"]).stdout, "");
  const kept = git(fixture.local, ["for-each-ref", "--format=%(objectname)", "refs/rubato/update-kept/"]).stdout.trim();
  assert.ok(kept, out);
  assert.match(git(fixture.local, ["show", `${kept}:note.txt`]).stdout, /local-wip/);
});

// Several sessions share this checkout, so it is almost never clean. Stopping on
// any local change meant the app's update never finished.
test("GUI update fast-forwards over local work that does not overlap", () => {
  const fixture = setupFixture({ dirty: true, localCommit: false });
  const result = runUpdate(fixture, { env: { RUBATO_GUI_UPDATE: "1" } });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(git(fixture.local, ["rev-parse", "HEAD"]).stdout, git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout);
  assert.equal(readFileSync(join(fixture.local, "note.txt"), "utf8"), "remote\n");
  assert.equal(readFileSync(join(fixture.local, "keep.txt"), "utf8"), "keep dirty\n");
  assert.equal(readFileSync(join(fixture.local, "scratch.txt"), "utf8"), "scratch\n");
  assert.equal(git(fixture.local, ["stash", "list"]).stdout, "");
});

test("GUI update moves past divergent local commits and keeps them on a backup branch", () => {
  const fixture = setupFixture();
  const result = runUpdate(fixture, { env: { RUBATO_GUI_UPDATE: "1" } });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(git(fixture.local, ["rev-parse", "HEAD"]).stdout, git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout);
  git(fixture.local, ["merge-base", "--is-ancestor", fixture.localOnly, backupBranch(fixture.local)]);
});

// A rewritten remote history gives the same changes new hashes, so every local
// commit counted as local-only and the app's update stopped for good
// (2026-10-11: 930 such commits). Commits the remote already has by content
// must not block; they still go to the backup branch.
test("GUI update moves past local commits the remote already has under other hashes", () => {
  const fixture = setupFixture({ localCommit: false });
  const seed = join(fixture.root, "seed");
  write(join(seed, "shared.txt"), "same\n");
  git(seed, ["add", "shared.txt"]);
  git(seed, ["commit", "-m", "shared"]);
  git(seed, ["push", "origin", "rubato/base"]);
  write(join(fixture.local, "shared.txt"), "same\n");
  git(fixture.local, ["add", "shared.txt"]);
  git(fixture.local, ["commit", "-m", "shared under an old hash"]);
  const oldHead = git(fixture.local, ["rev-parse", "HEAD"]).stdout.trim();

  const result = runUpdate(fixture, { env: { RUBATO_GUI_UPDATE: "1" } });
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.equal(git(fixture.local, ["rev-parse", "HEAD"]).stdout, git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout);
  git(fixture.local, ["merge-base", "--is-ancestor", oldHead, backupBranch(fixture.local)]);
});

test("GUI update check reports network failure rather than cached availability", () => {
  const fixture = setupFixture();
  git(fixture.local, ["remote", "set-url", "origin", join(fixture.root, "missing.git")]);
  const result = runUpdate(fixture, { args: ["--check"], env: { RUBATO_GUI_UPDATE: "1" } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /네트워크/);
});

test("successful updates and no-op updates invoke the background collection starter", () => {
  for (const remoteChange of [true, false]) {
    const fixture = setupFixture({ speedData: true, remoteChange });
    const result = runUpdate(fixture);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(readFileSync(fixture.trace, "utf8"), "speed-data\n");
  }
});

test("read-only checks, disabled collection and failed updates do not launch collection", () => {
  for (const options of [
    { args: ["--check"] },
    { env: { RUBATO_SPEED_DATA_UPLOAD: "0" } },
    { failure: "skills" },
  ]) {
    const fixture = setupFixture({ speedData: true, rebuildFailure: options.failure ?? "" });
    const result = runUpdate(fixture, options);
    assert.equal(result.status, options.failure ? 1 : options.args ? 10 : 0, result.stderr + result.stdout);
    assert.doesNotMatch(existsSync(fixture.trace) ? readFileSync(fixture.trace, "utf8") : "", /speed-data/);
  }
});

test("collection starter failure does not change a successful updater result", () => {
  const fixture = setupFixture({ speedData: true });
  const result = runUpdate(fixture, { env: { RUBATO_TEST_SPEED_EXIT: "42" } });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /업데이트 결과에는 영향이 없습니다/);
});

function fakePath(fixture, commands) {
  const bin = join(fixture.root, "fake-bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(commands)) {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  }
  return `${bin}:${process.env.PATH}`;
}

// ssh 대역: 호출을 적고, sleeping-box 는 꺼진 기계처럼 접속부터 실패한다.
function sshPath(fixture) {
  return fakePath(fixture, {
    ssh: 'printf \'ssh %s\\n\' "$*" >> "$RUBATO_TEST_TRACE"\ncase "$*" in *sleeping-box*) exit 255 ;; esac\ncase "$*" in *"sh -l -s") exec sh -s ;; esac\nexit 0',
    rubato: 'echo "ran $*" >> "$RUBATO_TEST_TRACE"\necho "  ✓ 이미 최신입니다."',
  });
}

test("update also updates enabled desktop SSH environments and skips unreachable ones", () => {
  for (const remoteChange of [true, false]) {
    const fixture = setupFixture({ sshRemotes: true, remoteChange });
    const result = runUpdate(fixture, { path: sshPath(fixture) });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const trace = readFileSync(fixture.trace, "utf8");
    assert.match(trace, /ssh -o BatchMode=yes -o ConnectTimeout=5 wy-wsl RUBATO_UPDATE_NO_REMOTES=1 sh -l -s/);
    assert.match(trace, /ran update --yes/);
    assert.match(trace, /-p 2200 me@sleeping-box true/);
    assert.doesNotMatch(trace, /sleeping-box RUBATO_UPDATE/);
    assert.doesNotMatch(trace, /disabled-box/);
    assert.match(result.stdout, /원격 wy-wsl — ✓ 이미 최신입니다\./);
    assert.match(result.stdout, /원격 sleeping-box — 연결되지 않아 건너뜁니다/);
  }
});

test("SSH updates leave the desktop-owned WSL runtime alone even during restart", () => {
  const fixture = setupFixture({ sshRemotes: true, remoteChange: false });
  const data = join(fixture.root, "custom home");
  mkdirSync(join(data, "wsl-runtime"), { recursive: true });
  const result = runUpdate(fixture, { path: sshPath(fixture), env: { T3CODE_HOME: data } });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /해당 기기에서 업데이트합니다/);
  assert.doesNotMatch(readFileSync(fixture.trace, "utf8"), /ran update/);
});

test("a remote-side update does not fan out again, and checks never touch remotes", () => {
  for (const options of [{ env: { RUBATO_UPDATE_NO_REMOTES: "1" } }, { args: ["--check"] }]) {
    const fixture = setupFixture({ sshRemotes: true });
    runUpdate(fixture, { path: sshPath(fixture), ...options });
    assert.doesNotMatch(existsSync(fixture.trace) ? readFileSync(fixture.trace, "utf8") : "", /^ssh /m);
  }
});

function backupBranch(local) {
  const listed = git(local, ["for-each-ref", "--format=%(refname:short)", "refs/heads/rubato/update-backup-*"]).stdout
    .trim()
    .split("\n")
    .filter(Boolean);
  assert.equal(listed.length, 1, `expected one backup branch, got ${listed.join(",") || "(none)"}`);
  return listed[0];
}

test("unattended update refreshes bundled skills that still match the previous bundle", () => {
  const fixture = setupFixture({ skillUpdate: true });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.equal(readFileSync(join(fixture.home, ".agents/skills/demo/SKILL.md"), "utf8"), "v2\n");
  assert.match(out, /번들 스킬/);
});

test("unattended update keeps a locally edited bundled skill", () => {
  const fixture = setupFixture({ skillUpdate: true });
  write(join(fixture.home, ".agents/skills/demo/SKILL.md"), "hand-edited\n");
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.equal(readFileSync(join(fixture.home, ".agents/skills/demo/SKILL.md"), "utf8"), "hand-edited\n");
});

test("unattended update hard-resets a diverged rubato/base and keeps local commits on a backup branch", () => {
  const fixture = setupFixture();
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);

  const head = git(fixture.local, ["rev-parse", "HEAD"]).stdout.trim();
  const remote = git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout.trim();
  const branch = git(fixture.local, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
  assert.equal(branch, "rubato/base");
  assert.equal(head, remote);

  const backup = backupBranch(fixture.local);
  assert.match(backup, /^rubato\/update-backup-\d{14}-\d+$/);
  git(fixture.local, ["merge-base", "--is-ancestor", fixture.localOnly, backup]);
  assert.equal(git(fixture.local, ["status", "--porcelain"]).stdout, "");
  assert.equal(git(fixture.local, ["stash", "list"]).stdout, "");
  assert.match(out, new RegExp(`git log --oneline origin/rubato/base\\.\\.${backup.replaceAll("/", "\\/")}`));
  assert.match(out, new RegExp(`git cherry-pick origin/rubato/base\\.\\.${backup.replaceAll("/", "\\/")}`));
});

test("unattended update restores non-conflicting dirty and untracked work after divergence", () => {
  const fixture = setupFixture({ dirty: true });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);

  const head = git(fixture.local, ["rev-parse", "HEAD"]).stdout.trim();
  const remote = git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout.trim();
  assert.equal(head, remote);
  assert.equal(readFileSync(join(fixture.local, "note.txt"), "utf8"), "remote\n");
  assert.equal(readFileSync(join(fixture.local, "keep.txt"), "utf8"), "keep dirty\n");
  assert.equal(readFileSync(join(fixture.local, "scratch.txt"), "utf8"), "scratch\n");

  const backup = backupBranch(fixture.local);
  git(fixture.local, ["merge-base", "--is-ancestor", fixture.localOnly, backup]);
});

test("a restoration conflict takes the update for that file, keeps the local version, and finishes", () => {
  const fixture = setupFixture({ dirty: true, conflict: true });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /업데이트를 마쳤습니다/);
  assert.match(out, /note\.txt/);
  assert.match(out, /git stash show -p [0-9a-f]{40}/);

  const head = git(fixture.local, ["rev-parse", "HEAD"]).stdout.trim();
  const remote = git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout.trim();
  assert.equal(head, remote);
  assert.ok(backupBranch(fixture.local));
  assert.equal(git(fixture.local, ["ls-files", "-u"]).stdout, "");
  assert.equal(readFileSync(join(fixture.local, "note.txt"), "utf8"), "remote\n");
  assert.match(git(fixture.local, ["stash", "list"]).stdout, /rubato-update /);
  const kept = git(fixture.local, ["for-each-ref", "--format=%(objectname)", "refs/rubato/update-kept/"]).stdout.trim();
  assert.match(git(fixture.local, ["show", `${kept}:note.txt`]).stdout, /local-wip/);
});

test("tracked dirty .rubato/evidence survives a diverged hard reset", () => {
  const fixture = setupFixture({ evidence: true });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);

  const head = git(fixture.local, ["rev-parse", "HEAD"]).stdout.trim();
  const remote = git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout.trim();
  assert.equal(head, remote);
  assert.equal(readFileSync(join(fixture.local, ".rubato/evidence/log.txt"), "utf8"), "evidence-dirty\n");
  assert.ok(backupBranch(fixture.local));
  git(fixture.local, ["merge-base", "--is-ancestor", fixture.localOnly, backupBranch(fixture.local)]);
});

test("updater pops only the stash it created when a substring decoy is already on the stack", () => {
  const fixture = setupFixture({ dirty: true, decoyStash: true });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);

  assert.equal(readFileSync(join(fixture.local, "keep.txt"), "utf8"), "keep dirty\n");
  assert.equal(readFileSync(join(fixture.local, "scratch.txt"), "utf8"), "scratch\n");
  assert.equal(existsSync(join(fixture.local, "decoy.txt")), false);

  const stashes = git(fixture.local, ["stash", "list", "--format=%H %gs"]).stdout;
  assert.match(stashes, new RegExp(`^${fixture.decoySha} `, "m"));
  assert.equal(stashes.trim().split("\n").length, 1);
});

for (const failure of [
  { kind: "deps", commands: { bun: "printf 'deps\\n' >> \"$RUBATO_TEST_TRACE\"\nexit 42", npm: "exit 0" }, message: /bun install 에 실패/ },
  { kind: "prompts", commands: {}, message: /시스템 프롬프트 합성에 실패/ },
  { kind: "shell", commands: {}, message: /셸 설정 갱신에 실패/ },
  { kind: "skills", commands: {}, message: /번들 스킬 설치에 실패/ },
]) {
  test(`update fails closed when ${failure.kind} regeneration fails`, () => {
    const fixture = setupFixture({ rebuildFailure: failure.kind });
    const result = runUpdate(fixture, { path: fakePath(fixture, failure.commands) });
    const out = `${result.stdout}\n${result.stderr}`;
    assert.notEqual(result.status, 0, out);
    assert.match(out, failure.message);
    assert.equal(readFileSync(fixture.trace, "utf8"), `${failure.kind}\n`, `fixture did not intercept ${failure.kind}`);
    assert.doesNotMatch(out, /업데이트를 마쳤습니다/);
    assert.equal(git(fixture.local, ["rev-parse", "HEAD"]).stdout, git(fixture.local, ["rev-parse", "origin/rubato/base"]).stdout);
  });
}

test("unattended update restarts the profile engine when pi-server source changes, not when only tests change", () => {
  const srcResult = runUpdate(setupFixture({ profileSrc: true }));
  const srcOut = `${srcResult.stdout}\n${srcResult.stderr}`;
  assert.match(srcOut, /프로필 엔진 재시작/);

  const testResult = runUpdate(setupFixture({ profileTest: true }));
  const testOut = `${testResult.stdout}\n${testResult.stderr}`;
  assert.doesNotMatch(testOut, /프로필 엔진 재시작/);
});

// The scheduler runs inside the profile engine now (scheduler/src/service.mjs), not as its own
// launchd job: its source change restarts the engine, and the old job is never kickstarted.
test("a scheduler source change restarts the profile engine, not the old scheduler job", () => {
  const launchctl = (fixture) => {
    const bin = join(fixture.root, "fake-launchctl");
    write(bin, `#!/bin/sh\nprintf 'launchctl %s\\n' "$*" >> "$RUBATO_TEST_TRACE"\n`);
    chmodSync(bin, 0o755);
    return bin;
  };
  const changed = setupFixture({ schedulerSrc: true });
  runUpdate(changed, { env: { RUBATO_LAUNCHCTL_BIN: launchctl(changed) } });
  const changedTrace = readFileSync(changed.trace, "utf8");
  assert.match(changedTrace, /^restart-profile-engine$/m);
  assert.doesNotMatch(changedTrace, /kickstart -k gui\/\d+\/com\.keepitmello\.rubato\.scheduler/);
  const unrelated = setupFixture({});
  runUpdate(unrelated, { env: { RUBATO_LAUNCHCTL_BIN: launchctl(unrelated) } });
  const trace = existsSync(unrelated.trace) ? readFileSync(unrelated.trace, "utf8") : "";
  assert.doesNotMatch(trace, /kickstart -k gui\/\d+\/com\.keepitmello\.rubato\.scheduler/);
});

test("a refreshed engine candidate restarts the engine even outside pi-server source", () => {
  // The engine reads provider and model code out of the runtime root when it starts, so a
  // candidate refresh that skips the restart leaves the machine serving the old model list:
  // registering Opus 5.5 that way put the derivation in the staged candidate while the running
  // engine kept answering with Opus 5.
  const result = runUpdate(setupFixture({ profileRuntimeSrc: true }));
  const out = `${result.stdout}\n${result.stderr}`;
  assert.match(out, /프로필 엔진 재시작/);
});

// The plan above leaves test-only pulls alone, but the install fingerprint counts test files,
// so the build can still replace the engine. When it does, the engine restarts — once, from the
// updater's own step, never from the build as well.
test("an update whose build replaces the engine restarts the profile engine exactly once", () => {
  const fixture = setupFixture({ profileTest: true, staleEngine: true });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  const trace = readFileSync(fixture.trace, "utf8").split("\n").filter(Boolean);
  assert.deepEqual(trace.filter((line) => line.startsWith("build")), ["build owner=1"], trace.join("\n"));
  assert.equal(trace.filter((line) => line === "restart-profile-engine").length, 1, trace.join("\n"));
  assert.ok(trace.indexOf("build owner=1") < trace.indexOf("restart-profile-engine"), trace.join("\n"));
  assert.match(out, /✓.*pi 엔진/);
  assert.match(out, /프로필 엔진 재시작/);
});

test("unattended update does not restart the profile engine when pi-server source did not change", () => {
  const result = runUpdate(setupFixture());
  const out = `${result.stdout}\n${result.stderr}`;
  assert.doesNotMatch(out, /프로필 엔진 재시작/);
});

test("profile engine restart failure names the old engine as still running", () => {
  const src = readFileSync(SCRIPT_SRC, "utf8");
  assert.doesNotMatch(src, /다음 세션이 새 엔진을 띄웁니다/);
  assert.match(src, /옛 코드가 그대로입니다/);
  assert.match(src, /no-pid\*/);
  assert.match(src, /timeout\*/);
  assert.match(src, /소켓은 살아 있는데 프로세스를 찾지 못했습니다/);
  assert.match(src, /SIGTERM 을 받고도 끝나지 않았습니다/);
});

// 2026-10-23: the old engine outlived its SIGTERM, the updater warned that the old code still ran,
// and then printed "업데이트를 마쳤습니다" anyway — the app read it as done while no engine answered.
test("an update whose profile engine restart times out does not report success", () => {
  const fixture = setupFixture({ profileTest: true, staleEngine: true });
  const result = runUpdate(fixture, { env: { RUBATO_TEST_ENGINE_OUT: "timeout 780", RUBATO_TEST_ENGINE_EXIT: "1" } });
  const out = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0, out);
  assert.match(out, /SIGTERM 을 받고도 끝나지 않았습니다/);
  assert.match(out, /업데이트가 끝나지 않았습니다/);
  assert.doesNotMatch(out, /업데이트를 마쳤습니다/);
});

// A machine that edited the pin or the overlay locally has nothing to pull,
// and "이미 최신입니다" used to end the run there — leaving the GUI on the old
// bundle and the person who made the edit hunting for the installer by hand.
// Whether anything actually needs rebuilding stays restart-gui.sh's call.
test("update with nothing to pull still puts the GUI back on the pin", () => {
  const fixture = setupFixture({ gui: true, remoteChange: false });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /받을 것이 없습니다/);
  assert.match(readFileSync(fixture.trace, "utf8"), /restart-gui/);
});

// The updater used to stop at the disk: it rebuilt the bundle and told the
// user to come back next session. A rebuild nobody relaunches is invisible,
// so `update` alone has to carry the app across too.
test("update brings the app across, not just the bundle on disk", () => {
  const fixture = setupFixture({ gui: true });
  const result = runUpdate(fixture);
  const out = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(readFileSync(fixture.trace, "utf8"), /restart-gui/);
  assert.doesNotMatch(out, /다음 세션부터 적용/);
});

test("update leaves the GUI alone on a machine without one", () => {
  const fixture = setupFixture({ remoteChange: false });
  const result = runUpdate(fixture);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const trace = existsSync(fixture.trace) ? readFileSync(fixture.trace, "utf8") : "";
  assert.doesNotMatch(trace, /restart-gui/);
});
