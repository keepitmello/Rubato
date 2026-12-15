#!/usr/bin/env bash
# Run one foreground T3 check in a disposable checkout without copying the
# running desktop tree or its dependencies. Keep all authored changes in Rubato.
set -euo pipefail

if [ "${1:-}" != -- ] || [ "$#" -lt 2 ]; then
  printf 'usage: bash with-test-tree.sh -- COMMAND [ARG ...]\n' >&2
  exit 2
fi
shift

here="$(cd "$(dirname "$0")" && pwd -P)"
source_tree="${RUBATO_T3_SOURCE:-$HOME/.rubato/t3-source}"
source_tree="$(git -C "$source_tree" rev-parse --path-format=absolute --git-common-dir)"
pin="$(node -p 'require(process.argv[1]).upstreamCommit' "$here/upstream.json")"
git --git-dir="$source_tree" cat-file -e "$pin^{commit}"

scratch="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/rubato-t3-check.XXXXXXXX")" && pwd -P)"
tree="$scratch/t3"
guard_bin="$scratch/guard-bin"
cleanup() {
  local status=$?
  trap - EXIT
  rm -rf -- "$guard_bin" 2>/dev/null || true
  if [ -e "$tree/.git" ] || [ -d "$tree" ]; then
    if ! git --git-dir="$source_tree" worktree remove --force -- "$tree"; then
      printf 'could not remove temporary T3 checkout: %s\n' "$tree" >&2
      [ "$status" -ne 0 ] || status=1
    fi
  fi
  rmdir "$scratch" 2>/dev/null || true
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Guard against accidental unscoped full-monorepo / full-suite vitest sweeps inside
# disposable T3 checkouts (including subcommands in `bash -c`). Bypass explicitly with
# RUBATO_ALLOW_FULL_TEST=1 when a full suite run is intentional.
mkdir -p "$guard_bin"
cat <<'EOF' > "$guard_bin/check.mjs"
import process from "node:process";
import path from "node:path";

if (process.env.RUBATO_ALLOW_FULL_TEST === "1") process.exit(0);

const [cmd, ...args] = process.argv.slice(2);
const treeRoot = process.env.RUBATO_TEST_TREE ? path.resolve(process.env.RUBATO_TEST_TREE) : null;
const atTreeRoot = treeRoot !== null && path.resolve(process.cwd()) === treeRoot;
const VALUE_FLAGS = new Set([
  "-c", "--config", "--dir", "--root", "-r", "--project", "-t", "--testNamePattern",
  "--reporter", "--outputFile", "--pool", "--maxWorkers", "--minWorkers",
  "--testTimeout", "--hookTimeout", "--environment", "--shard", "--mode",
]);
const PNPM_VALUE_FLAGS = new Set([
  "--filter", "-F", "--dir", "-C", "--prefix", "--reporter", "--loglevel",
]);
const UNSCOPED_ROOT_SCRIPTS = new Set(["test", "typecheck", "check", "lint"]);

function fail(reason, hint) {
  process.stderr.write(
    `with-test-tree.sh: blocked command (${reason}).\n` +
    `${hint}\n` +
    `Set RUBATO_ALLOW_FULL_TEST=1 when a full sweep is intentional.\n`,
  );
  process.exit(2);
}

function failTest(reason) {
  fail(
    `unscoped test command: ${reason}`,
    "Pass explicit test file path(s) via `pnpm --filter <pkg> exec vp test run <file.test.ts>` or `vp test run <path/file.test.ts>`.",
  );
}

function checkVitest(rawArgs, label) {
  if (rawArgs[0] === "watch") {
    fail(`watch mode: ${label} ${rawArgs.join(" ")}`.trim(), "Use `run` with explicit test file path(s) instead of watch mode.");
  }
  for (const a of rawArgs) {
    if (a === "--watch" || a === "-w" || a === "--watch=true") {
      fail(`watch mode: ${label} ${rawArgs.join(" ")}`.trim(), "Remove --watch/-w; disposable checkouts run non-interactively.");
    }
  }
  let i = 0;
  if (["run", "watch", "bench", "related"].includes(rawArgs[0])) i = 1;
  if (rawArgs[0] === "list") return;
  let hasTarget = false;
  for (; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (a === "-h" || a === "--help" || a === "-v" || a === "--version" || a === "--list") return;
    if (a === "--") continue;
    if (a === "-t" || a === "--testNamePattern" || a.startsWith("--testNamePattern=")) {
      hasTarget = true;
      if (a === "-t" || a === "--testNamePattern") i++;
      continue;
    }
    if (VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    hasTarget = true;
  }
  if (!hasTarget) failTest(`${label} ${rawArgs.join(" ")}`.trim());
}

function checkTsc(rawArgs, label) {
  for (const a of rawArgs) {
    if (a === "-h" || a === "--help" || a === "-v" || a === "--version") return;
    if (a === "-w" || a === "--watch") {
      fail(`watch mode: ${label} ${rawArgs.join(" ")}`.trim(), "Remove --watch/-w; disposable checkouts run non-interactively.");
    }
  }
  if (label === "tsc" || label.endsWith(" tsc")) {
    fail(
      `slow/OOM plain tsc: ${label} ${rawArgs.join(" ")}`.trim(),
      "Plain Node tsc OOMs or times out on T3's Effect packages. Use `pnpm --filter <pkg> exec effect-tsgo tsrs --noEmit` (or `vp run --filter <pkg> typecheck`) instead.",
    );
  }
  if (!atTreeRoot) return;
  for (const a of rawArgs) {
    if (a === "-p" || a === "--project" || a.startsWith("--project=")) return;
  }
  fail(
    `unscoped root typecheck: ${label} ${rawArgs.join(" ")}`.trim(),
    "Scope typecheck to a single package via `-p apps/<pkg>/tsconfig.json`, `pnpm --filter <pkg> ...`, or run inside a package directory.",
  );
}

function checkVp(rawArgs) {
  const sub = rawArgs[0];
  if (sub === "install" || sub === "i") {
    fail(
      `hanging install: vp ${rawArgs.join(" ")}`.trim(),
      "Do not run `vp install` inside disposable checkouts (it stalls downloading/prompting). Use scoped `pnpm --filter <pkg>... install --prefer-offline --ignore-scripts` only when needed.",
    );
  }
  if (sub === "test") {
    checkVitest(rawArgs.slice(1), "vp test");
    return;
  }
  if (sub === "check" || sub === "lint") {
    let hasTarget = false;
    for (let i = 1; i < rawArgs.length; i++) {
      const a = rawArgs[i];
      if (a === "-h" || a === "--help" || a === "-v" || a === "--version") return;
      if (a.startsWith("-")) continue;
      hasTarget = true;
    }
    if (atTreeRoot && !hasTarget) {
      fail(
        `unscoped root ${sub}: vp ${rawArgs.join(" ")}`.trim(),
        "Pass explicit file/package path(s) or run inside a single package directory.",
      );
    }
    return;
  }
  if (sub === "exec") {
    const target = rawArgs[1];
    if (target === "tsc" || target === "effect-tsgo") checkTsc(rawArgs.slice(2), `vp exec ${target}`);
    else if (target === "vitest") checkVitest(rawArgs.slice(2), "vitest");
    return;
  }
  if (sub === "run") {
    let scoped = !atTreeRoot;
    for (let i = 1; i < rawArgs.length; i++) {
      const a = rawArgs[i];
      if (a === "--filter" || a === "-F") { scoped = true; i++; continue; }
      if (a.startsWith("--filter=")) { scoped = true; continue; }
      if (a.startsWith("-")) continue;
      if (a === "test") failTest(`vp ${rawArgs.join(" ")}`);
      if (!scoped && UNSCOPED_ROOT_SCRIPTS.has(a)) {
        fail(
          `unscoped root script: vp ${rawArgs.join(" ")}`.trim(),
          "Pass `--filter <pkg>` or run inside a single package directory.",
        );
      }
      return;
    }
  }
}

function checkPnpm(rawArgs) {
  let i = 0;
  let scoped = !atTreeRoot;
  let hasFilter = false;
  while (i < rawArgs.length) {
    const a = rawArgs[i];
    if (a === "--filter" || a === "-F") {
      scoped = true;
      hasFilter = true;
      i += 2;
      continue;
    }
    if (a === "--dir" || a === "-C" || a === "--prefix") {
      scoped = true;
      i += 2;
      continue;
    }
    if (a.startsWith("--filter=")) {
      scoped = true;
      hasFilter = true;
      i++;
      continue;
    }
    if (a.startsWith("--dir=") || a.startsWith("--prefix=")) {
      scoped = true;
      i++;
      continue;
    }
    if (PNPM_VALUE_FLAGS.has(a)) { i += 2; continue; }
    if (a.startsWith("-")) { i++; continue; }
    break;
  }
  const sub = rawArgs[i];
  const rest = rawArgs.slice(i + 1);
  for (const a of rest) {
    if (a === "--filter" || a === "-F" || a.startsWith("--filter=")) { scoped = true; hasFilter = true; }
  }
  if (sub === "install" || sub === "i") {
    if (!hasFilter) {
      fail(
        `unscoped monorepo install: pnpm ${rawArgs.join(" ")}`.trim(),
        "Scope install to the needed package via `pnpm --filter <pkg>... install --prefer-offline --ignore-scripts`.",
      );
    }
    return;
  }
  if (sub === "exec") {
    if (rest[0] === "vp") checkVp(rest.slice(1));
    else if (rest[0] === "vitest") checkVitest(rest.slice(1), "vitest");
    else if (rest[0] === "tsc") {
      checkTsc(rest.slice(1), "pnpm exec tsc");
    } else if (rest[0] === "effect-tsgo") {
      if (!scoped) checkTsc(rest.slice(1), "pnpm exec effect-tsgo");
    }
    return;
  }
  const testArgs = sub === "test" ? rest : (sub === "run" && rest[0] === "test" ? rest.slice(1) : null);
  if (testArgs !== null) {
    if (testArgs.includes("--")) {
      failTest(`\`pnpm ... test -- ...\` ignores filters after \`--\` and runs the entire suite`);
    }
    checkVitest(testArgs, "pnpm test");
    return;
  }
  const scriptName = sub === "run" ? rest[0] : sub;
  if (!scoped && scriptName && UNSCOPED_ROOT_SCRIPTS.has(scriptName)) {
    fail(
      `unscoped root script: pnpm ${rawArgs.join(" ")}`.trim(),
      "Pass `--filter <pkg>` or run inside a single package directory.",
    );
  }
}

if (cmd === "vp") checkVp(args);
else if (cmd === "vitest") checkVitest(args, "vitest");
else if (cmd === "pnpm") checkPnpm(args);
else if (cmd === "tsc" || cmd === "effect-tsgo") checkTsc(args, cmd);
EOF
for shim in vp vitest pnpm tsc effect-tsgo; do
  cat <<EOF > "$guard_bin/$shim"
#!/usr/bin/env bash
set -euo pipefail
guard_dir="$guard_bin"
node "\$guard_dir/check.mjs" "$shim" "\$@"
real=""
clean_path=""
IFS=: read -r -a dirs <<< "\${PATH:-}"
for d in "\${dirs[@]}"; do
  [ "\$d" = "\$guard_dir" ] && continue
  clean_path="\${clean_path:+\$clean_path:}\$d"
  if [ -z "\$real" ] && [ -n "\$d" ] && [ -x "\$d/$shim" ] && [ ! -d "\$d/$shim" ]; then
    real="\$d/$shim"
  fi
done
if [ -z "\$real" ] && [ -x "\$PWD/node_modules/.bin/$shim" ]; then
  real="\$PWD/node_modules/.bin/$shim"
fi
if [ "$shim" = "pnpm" ] && [ -n "\${RUBATO_TEST_TREE:-}" ] && [ -f "\$RUBATO_TEST_TREE/package.json" ]; then
  pinned_pnpm_ver="\$(node -e 'const fs = require("node:fs"); try { const pm = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).packageManager; const m = typeof pm === "string" && /^pnpm@([0-9][0-9A-Za-z._-]*)/.exec(pm); if (m) process.stdout.write(m[1]); } catch {}' "\$RUBATO_TEST_TREE/package.json")"
  if [ -n "\$pinned_pnpm_ver" ]; then
    for pnpm_root in "\${PNPM_HOME:-}" "\$HOME/Library/pnpm" "\$HOME/.local/share/pnpm"; do
      if [ -n "\$pnpm_root" ] && [ -f "\$pnpm_root/.tools/pnpm/\$pinned_pnpm_ver/node_modules/pnpm/bin/pnpm.mjs" ]; then
        PATH="\$clean_path" exec node "\$pnpm_root/.tools/pnpm/\$pinned_pnpm_ver/node_modules/pnpm/bin/pnpm.mjs" "\$@"
      fi
    done
  fi
fi
if [ -z "\$real" ]; then
  printf 'with-test-tree.sh: %s not found on PATH\n' "$shim" >&2
  exit 127
fi
PATH="\$clean_path" exec "\$real" "\$@"
EOF
  chmod +x "$guard_bin/$shim"
done

cat <<'EOF' > "$guard_bin/run-with-timeout.mjs"
import { spawn } from "node:child_process";
import process from "node:process";

const rawTimeout = (process.env.RUBATO_TEST_TIMEOUT ?? "").trim();
const timeoutSec = rawTimeout === "" ? 60 : Number(rawTimeout);
const [cmd, ...args] = process.argv.slice(2);
if (!cmd) process.exit(2);

const child = spawn(cmd, args, {
  stdio: ["ignore", "inherit", "inherit"],
  detached: true,
  env: {
    ...process.env,
    CI: process.env.CI || "1",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    npm_config_yes: "true",
  },
});

let timedOut = false;
let killTimer = null;

function terminateGroup(sig) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    try { child.kill(sig); } catch {}
  }
}

let mainTimer = null;
if (Number.isFinite(timeoutSec) && timeoutSec > 0) {
  mainTimer = setTimeout(() => {
    timedOut = true;
    process.stderr.write(
      `\nwith-test-tree.sh: timed out after ${timeoutSec}s — killed stuck command (${cmd}).\n` +
      `Set RUBATO_TEST_TIMEOUT=<seconds> (or 0 to disable) only when a longer run is expected.\n`,
    );
    terminateGroup("SIGTERM");
    killTimer = setTimeout(() => terminateGroup("SIGKILL"), 3000);
    killTimer.unref();
  }, timeoutSec * 1000);
  mainTimer.unref();
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    terminateGroup(sig);
    process.exit(sig === "SIGINT" ? 130 : 143);
  });
}

child.on("error", (err) => {
  if (mainTimer) clearTimeout(mainTimer);
  if (killTimer) clearTimeout(killTimer);
  process.stderr.write(`with-test-tree.sh: failed to start ${cmd}: ${err.message}\n`);
  process.exit(127);
});

child.on("exit", (code, signal) => {
  if (mainTimer) clearTimeout(mainTimer);
  if (killTimer) clearTimeout(killTimer);
  if (timedOut) process.exit(124);
  if (signal) process.exit(128);
  process.exit(code ?? 1);
});
EOF

export PATH="$guard_bin:$PATH"
export RUBATO_TEST_TREE="$tree"

git --git-dir="$source_tree" -c core.hooksPath=/dev/null worktree add --quiet --detach -- "$tree" "$pin"
node "$here/apply.mjs" --t3 "$tree" >/dev/null
cd "$tree"
node "$guard_bin/run-with-timeout.mjs" "$@"
