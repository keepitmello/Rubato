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

if (process.env.RUBATO_ALLOW_FULL_TEST === "1") process.exit(0);

const [cmd, ...args] = process.argv.slice(2);
const VALUE_FLAGS = new Set([
  "-c", "--config", "--dir", "--root", "-r", "--project", "-t", "--testNamePattern",
  "--reporter", "--outputFile", "--pool", "--maxWorkers", "--minWorkers",
  "--testTimeout", "--hookTimeout", "--environment", "--shard", "--mode",
]);
const PNPM_VALUE_FLAGS = new Set([
  "--filter", "-F", "--dir", "-C", "--prefix", "--reporter", "--loglevel",
]);

function fail(reason) {
  process.stderr.write(
    `with-test-tree.sh: blocked unscoped test command (${reason}).\n` +
    `Pass explicit test file path(s) via \`pnpm --filter <pkg> exec vp test run <file.test.ts>\` or \`vp test run <path/file.test.ts>\`,\n` +
    `or set RUBATO_ALLOW_FULL_TEST=1 when a full suite run is intentional.\n`,
  );
  process.exit(2);
}

function checkVitest(rawArgs, label) {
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
  if (!hasTarget) fail(`${label} ${rawArgs.join(" ")}`.trim());
}

function checkVp(rawArgs) {
  if (rawArgs[0] === "test") {
    checkVitest(rawArgs.slice(1), "vp test");
    return;
  }
  if (rawArgs[0] === "run") {
    for (let i = 1; i < rawArgs.length; i++) {
      const a = rawArgs[i];
      if (a === "--filter" || a === "-F") { i++; continue; }
      if (a.startsWith("-")) continue;
      if (a === "test") fail(`vp ${rawArgs.join(" ")}`);
      return;
    }
  }
}

function checkPnpm(rawArgs) {
  let i = 0;
  while (i < rawArgs.length) {
    const a = rawArgs[i];
    if (PNPM_VALUE_FLAGS.has(a)) { i += 2; continue; }
    if (a.startsWith("-")) { i++; continue; }
    break;
  }
  const sub = rawArgs[i];
  const rest = rawArgs.slice(i + 1);
  if (sub === "exec") {
    if (rest[0] === "vp") checkVp(rest.slice(1));
    else if (rest[0] === "vitest") checkVitest(rest.slice(1), "vitest");
    return;
  }
  const testArgs = sub === "test" ? rest : (sub === "run" && rest[0] === "test" ? rest.slice(1) : null);
  if (testArgs !== null) {
    if (testArgs.includes("--")) {
      fail(`\`pnpm ... test -- ...\` ignores filters after \`--\` and runs the entire suite`);
    }
    checkVitest(testArgs, "pnpm test");
  }
}

if (cmd === "vp") checkVp(args);
else if (cmd === "vitest") checkVitest(args, "vitest");
else if (cmd === "pnpm") checkPnpm(args);
EOF
for shim in vp vitest pnpm; do
  cat <<EOF > "$guard_bin/$shim"
#!/usr/bin/env bash
set -euo pipefail
guard_dir="$guard_bin"
node "\$guard_dir/check.mjs" "$shim" "\$@"
real=""
IFS=: read -r -a dirs <<< "\${PATH:-}"
for d in "\${dirs[@]}"; do
  [ "\$d" = "\$guard_dir" ] && continue
  if [ -n "\$d" ] && [ -x "\$d/$shim" ] && [ ! -d "\$d/$shim" ]; then
    real="\$d/$shim"
    break
  fi
done
if [ -z "\$real" ] && [ -x "\$PWD/node_modules/.bin/$shim" ]; then
  real="\$PWD/node_modules/.bin/$shim"
fi
if [ -z "\$real" ]; then
  printf 'with-test-tree.sh: %s not found on PATH\n' "$shim" >&2
  exit 127
fi
exec "\$real" "\$@"
EOF
  chmod +x "$guard_bin/$shim"
done
export PATH="$guard_bin:$PATH"

git --git-dir="$source_tree" -c core.hooksPath=/dev/null worktree add --quiet --detach -- "$tree" "$pin"
node "$here/apply.mjs" --t3 "$tree" >/dev/null
cd "$tree"
"$@"
