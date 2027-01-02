#!/bin/bash
# Stage 9에서 반복해서 깨지던 검사와 같은 게이트.
# pre-push 와 CI 의 "Existing build and transform checks" 가 이걸 그대로 부른다.
set -euo pipefail

REPO="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)"
cd "$REPO"

say() { printf '== %s ==\n' "$1"; }

say "required executables"
node scripts/check-executables.mjs

say "no prompt/skill prose-assertion tests"
node scripts/check-no-prose-tests.mjs

say "license and notice policy"
node scripts/license-policy.mjs
node scripts/check-third-party-notices.mjs
node --test \
  scripts/check-executables.test.mjs \
  scripts/check-no-prose-tests.test.mjs \
  scripts/check-third-party-notices.test.mjs \
  scripts/license-policy.test.mjs

say "prompt synthesis"
bash harness/prompts/build.sh
mkdir -p "$HOME/.agents"
ln -sfn "$REPO/harness/prompts" "$HOME/.agents/rubato"

say "rubato-pi unit tests"
# harness/rubato-pi is outside the root bun workspace and declares its own
# dependencies, so the root install does not provide them. This ran green only
# because undici happened to be hoisted into the root tree by the web layer;
# removing that layer took it with it. Install what the package declares.
npm --prefix harness/rubato-pi ci --workspaces=false --ignore-scripts
# The unit runner stages the candidate engine features from harness/pi-runtime so the tests read
# the same patched stock pi the engine runs (senpi's packages no longer stand in for it).
npm --prefix harness/pi-runtime ci --workspaces=false --ignore-scripts
npm --prefix harness/rubato-pi test
