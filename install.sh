#!/bin/bash
# Rubato 하네스 설치. 이 레포만으로 끝난다.
#
# 기본은 계획만 출력한다(dry-run). 실제로 깔려면 --apply.
#
# 하는 일: 엔진·의존성 설치 → 역할별 시스템 프롬프트 합성 → ~/.agents/rubato 심링크
#          → 번들 스킬을 ~/.agents/skills 로 → 셸 alias → 대화형·비대화형 확인
#
# 크레덴셜은 만들지 않는다. 있는지 보고 없으면 알려만 준다.
set -uo pipefail

# Git Bash 의 ln -s 는 기본이 "몰래 복사"다. 그러면 ~/.agents/rubato 같은 자리가 설치 시점의
# 사본으로 굳어 업데이트를 영영 못 받는다. 진짜 윈도우 링크를 만들고, 못 만들면 실패하게 한다.
IS_WINDOWS=0
case "$(uname -s 2>/dev/null)" in
  MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=1; export MSYS=winsymlinks:nativestrict CYGWIN=winsymlinks:nativestrict ;;
esac
# 빠진 도구를 까는 명령은 OS 마다 다르다. 윈도우는 winget 이다.
on_windows_else() { if [ "$IS_WINDOWS" -eq 1 ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }

REPO="$(cd "$(dirname "$0")" && pwd)"
HARNESS="$REPO/harness"
APPLY=0
# --only-shell 은 셸 설정(alias 블록, cmux Vault)만 다시 심는다.
# 업데이트가 이걸 부른다 — alias 목록을 두 군데 두면 어깋나기 때문에
# 정본은 여기 하나로 둔다. 의존성·빌드는 건드리지 않는다.
ONLY_SHELL=0
GUI_DONE=0
GUI=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --only-shell) ONLY_SHELL=1 ;;
    --gui) GUI=1 ;;
    --no-gui) GUI=0 ;;
    --help|-h)
      printf '%s\n' '사용법: ./install.sh [--apply] [--only-shell] [--gui|--no-gui]' '' \
        '  인자 없음               설치 계획만 출력한다' \
        '  --apply                 이 클론에서 Rubato를 설치하고 검증한다' \
        '  --only-shell            셸 alias 블록과 cmux 세션 복원만 다시 심는다' \
        '  --gui                   공식 GUI(T3)도 설치하고 Rubato로 연결한다' \
        '  --no-gui                GUI 설치를 묻지 않고 건너뛴다' \
        '  (적용 시)               core.hooksPath=.githooks 로 커밋 게이트를 켠다'
      exit 0 ;;
    *) printf '모르는 옵션: %s\n' "$1" >&2; exit 2 ;;
  esac
  shift
done

BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; RST=$'\033[0m'
head_() { printf '\n%s== %s ==%s\n' "$BOLD" "$1" "$RST"; }
ok()    { printf '  %s✓%s %s\n' "$GRN" "$RST" "$1"; }
warn()  { printf '  %s!%s %s\n' "$YEL" "$RST" "$1"; }
err()   { printf '  %s✗%s %s\n' "$RED" "$RST" "$1"; }
say()   { printf '  %s\n' "$1"; }
plan()  { printf '    %s[계획]%s %s\n' "$DIM" "$RST" "$1"; }

MANUAL=()
add_manual() { MANUAL+=("$1"); }

# ---------------------------------------------------------------- 도구 찾기

# 기본 node 를 바꾸지 않는다. 24+ 를 찾아 그것만 쓴다.
find_node24() {
  local bin ver major best=""
  for bin in "${HOME}/.nvm/versions/node"/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node \
             "$(command -v node 2>/dev/null || true)"; do
    [ -n "$bin" ] && [ -x "$bin" ] || continue
    ver="$("$bin" -v 2>/dev/null || true)"; major="${ver#v}"; major="${major%%.*}"
    [ -n "$major" ] || continue
    if [ "$major" -ge 24 ] 2>/dev/null; then best="$bin"; [ "$major" -eq 24 ] && break; fi
  done
  [ -n "$best" ] && printf '%s' "$best"
}

# 루트는 bun 워크스페이스(`workspace:*`)라 npm 으로는 못 깐다.
# 확장 빌드도 bun 1.4+ 를 요구한다 — 그 아래는 `--metafile` 이 없다.
find_bun() {
  local bin ver major minor
  for bin in "${HOME}/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun \
             "$(command -v bun 2>/dev/null || true)"; do
    [ -n "$bin" ] && [ -x "$bin" ] || continue
    ver="$("$bin" --version 2>/dev/null || true)"
    major="${ver%%.*}"; minor="${ver#*.}"; minor="${minor%%.*}"
    [ -n "$major" ] || continue
    if [ "$major" -gt 1 ] 2>/dev/null || { [ "$major" -eq 1 ] && [ "${minor:-0}" -ge 4 ]; } 2>/dev/null; then
      printf '%s' "$bin"; return 0
    fi
  done
  return 1
}

find_uv() {
  local bin
  for bin in "${HOME}/.local/bin/uv" /opt/homebrew/bin/uv /usr/local/bin/uv \
             "$(command -v uv 2>/dev/null || true)"; do
    [ -n "$bin" ] && [ -x "$bin" ] || continue
    printf '%s' "$bin"; return 0
  done
  return 1
}

# 로그인 셸의 rc 파일. zsh 가 아니어도 맞는 자리에 쓴다.
shell_rc() {
  case "${SHELL##*/}" in
    zsh)  printf '%s' "$HOME/.zshrc" ;;
    bash) [ -f "$HOME/.bash_profile" ] && printf '%s' "$HOME/.bash_profile" || printf '%s' "$HOME/.bashrc" ;;
    *)    printf '%s' "$HOME/.profile" ;;
  esac
}

head_ "단계 0 · 사전 점검"
[ "$APPLY" -eq 1 ] || warn "dry-run 이다. 아무것도 바뀌지 않는다 (적용: ./install.sh --apply)"

case "$(uname -s 2>/dev/null)" in
  MINGW*|MSYS*|CYGWIN*)
    LINK_PROBE="$(mktemp -d)"
    if ln -s "$REPO" "$LINK_PROBE/link" 2>/dev/null && [ -L "$LINK_PROBE/link" ]; then
      ok "윈도우 심링크를 만들 수 있다"
      # Git for Windows 는 기본(core.symlinks=false)으로 레포의 심링크를 "경로 한 줄짜리 파일"로
      # 꺼낸다. 그 파일이 엔진에 복사되면 엔진이 SyntaxError 로 뜨지 못한다.
      if [ "$APPLY" -eq 1 ]; then
        git -C "$REPO" config core.symlinks true
        git -C "$REPO" ls-files -s | awk '$1 == "120000" { sub(/^[^\t]*\t/, ""); print }' |
          while IFS= read -r link_path; do
            [ -L "$REPO/$link_path" ] || git -C "$REPO" checkout -- "$link_path"
          done
        ok "레포의 심링크를 진짜 링크로 꺼냈다"
      else
        plan "git config core.symlinks true, 레포 심링크를 진짜 링크로 다시 꺼낸다"
      fi
    else
      err "윈도우 심링크를 만들 수 없다"
      add_manual "설정 > 시스템 > 개발자용 에서 개발자 모드를 켜거나, 관리자 권한 Git Bash 에서 다시 실행"
      [ "$APPLY" -eq 1 ] && { rm -rf "$LINK_PROBE"; exit 1; }
    fi
    rm -rf "$LINK_PROBE"
    ;;
esac

NODE24="$(find_node24)"
if [ -n "$NODE24" ]; then ok "Node 24+ : $NODE24 ($("$NODE24" -v))"
else err "Node 24+ 가 없다"; add_manual "$(on_windows_else "winget install OpenJS.NodeJS" "nvm install 24 또는 brew install node@24")"; fi

BUN="$(find_bun || true)"
if [ -n "$BUN" ]; then ok "bun 1.4+ : $BUN ($("$BUN" --version))"
else err "bun 1.4+ 가 없다"; add_manual "$(on_windows_else "winget install Oven-sh.Bun" "curl -fsSL https://bun.sh/install | bash")"; fi

UV="$(find_uv || true)"
if [ "$ONLY_SHELL" -eq 1 ]; then
  : # 셸만 갱신할 때는 Python 도구를 요구하지 않는다.
elif [ -n "$UV" ]; then ok "uv : $UV ($("$UV" --version))"
else say "uv 없음 (msearch venv 를 새로 만들 때만 필요)"; fi


if [ -z "$NODE24" ] || [ -z "$BUN" ]; then
  err "필수 도구가 없어 여기서 멈춘다"
  printf '\n%s== 남은 일 ==%s\n' "$BOLD" "$RST"
  for m in "${MANUAL[@]}"; do say "- $m"; done
  exit 1
fi

PATH="$(dirname "$NODE24"):$PATH"

head_ "단계 0.5 · 커밋 게이트"
# Stage 9 가 반복해서 깨진 이유: 실행 비트가 빠진 채 푸시되는 것. 이 클론의
# hooksPath 를 레포 .githooks 로 고정하면 pre-commit 이 +x 를 되돌린다.
if [ "$APPLY" -eq 0 ]; then
  plan "git config core.hooksPath .githooks"
else
  git -C "$REPO" config core.hooksPath .githooks
  chmod +x "$REPO/.githooks/pre-commit"
  ok "커밋 때 실행 비트가 지켜진다"
fi

# T3 는 매 턴 `git add -A` 로 작업 폴더 스냅샷을 뜬다. 그 인덱스는 매번 새로
# 만들어져서 stat 캐시가 없고, 비용이 "바뀐 파일"이 아니라 "레포 전체 파일"에
# 비례한다. 우리 도구가 흘리는 산출물 폴더가 무시 목록 밖에 있으면 그 전부를
# 매 턴 다시 해시한다 — 48만 파일짜리 _workspace 하나가 30초 타임아웃을 넘겨
# 체크포인트를 매 턴 실패시켰고, 체크포인트가 없으면 메시지별 되감기 버튼도
# 뜨지 않는다. 레포마다 손으로 .gitignore 를 고치는 대신 전역 목록에 한 번
# 심는다. gitignore 는 이미 추적 중인 파일에는 영향을 주지 않으므로, 이 이름을
# 정말 커밋하는 레포는 그대로 굴러간다.
GIT_EXCLUDES="$(git config --global core.excludesFile 2>/dev/null || true)"
[ -n "$GIT_EXCLUDES" ] || GIT_EXCLUDES="$HOME/.config/git/ignore"
case "$GIT_EXCLUDES" in "~/"*) GIT_EXCLUDES="$HOME/${GIT_EXCLUDES#\~/}" ;; esac
if grep -q 'rubato:artifact-dirs' "$GIT_EXCLUDES" 2>/dev/null; then
  :
elif [ "$APPLY" -eq 0 ]; then
  plan "전역 git 무시 목록에 산출물 폴더 등록 ($GIT_EXCLUDES)"
else
  mkdir -p "$(dirname "$GIT_EXCLUDES")"
  {
    printf '\n# rubato:artifact-dirs — 에이전트 산출물. T3 체크포인트가 매 턴 해시하지 않도록 둔다.\n'
    printf '_workspace/\n.outpost/\n.consult/\n.rubato-pi/\n'
  } >> "$GIT_EXCLUDES"
  git config --global core.excludesFile "$GIT_EXCLUDES"
  ok "전역 git 무시 목록에 산출물 폴더를 넣었다 ($GIT_EXCLUDES)"
fi

# --only-shell 이면 의존성·프롬프트·스킬은 손대지 않는다. 셸 설정만 다시 심는다.
if [ "$ONLY_SHELL" -eq 0 ]; then

head_ "단계 1 · 의존성"
if [ "$APPLY" -eq 0 ]; then
  plan "bun install                        (워크스페이스)"
  plan "npm install --prefix harness/rubato-pi"
  plan "npm ci --prefix harness/pi-runtime"
  plan "npm ci --prefix harness/pi-server"
  plan "build-active-engine.mjs            (pi 엔진 설치 — 유일한 실행기)"
else
  say "엔진을 깐다 (bun)"
  (cd "$REPO" && "$BUN" install) || { err "bun install 실패"; exit 1; }
  say "rubato-pi 를 깐다"
  npm install --prefix "$HARNESS/rubato-pi" >/dev/null 2>&1 || { err "rubato-pi 설치 실패"; exit 1; }
  say "pi-runtime 을 깐다"
  npm ci --prefix "$HARNESS/pi-runtime" >/dev/null 2>&1 || { err "pi-runtime 설치 실패"; exit 1; }
  say "pi-server 를 깐다"
  # pi-server 의 package-lock.json 은 커밋돼 있지 않다 (.gitignore 예외는
  # pi-runtime·rubato-pi 둘뿐). `npm ci` 는 잠금이 없으면 EUSAGE 로 죽으므로,
  # 새 클론에서 이 단계가 설치를 통째로 멈춘다. 잠금 없이도 맞추는 install 을 쓴다.
  npm install --prefix "$HARNESS/pi-server" >/dev/null 2>&1 || { err "pi-server 설치 실패"; exit 1; }
  # 세션이 실제로 도는 엔진은 pi 하나뿐이다(senpi 폴백 폐기).
  # 이걸 빼면 설치는 성공했는데 `rubato` 가 "engine is not installed" 로
  # 죽는 상태가 만들어진다.
  say "pi 엔진을 깐다"
  (cd "$REPO" && "$NODE24" "$HARNESS/scripts/build-active-engine.mjs") \
    >/dev/null 2>&1 || { err "pi 엔진 설치 실패"; exit 1; }
  "$NODE24" "$HARNESS/scripts/build-active-engine.mjs" --check >/dev/null 2>&1 \
    || { err "pi 엔진이 소스와 맞지 않는다"; exit 1; }
  ok "의존성 설치 완료"
fi

head_ "단계 2 · 역할별 시스템 프롬프트"
# 생성물(.build/)은 커밋하지 않으므로 clone 만으로는 없다.
if [ "$APPLY" -eq 0 ]; then
  plan "harness/prompts/build.sh 로 lead / teammate 프롬프트 합성"
  plan "~/.agents/rubato → harness/prompts 심링크"
else
  "$HARNESS/prompts/build.sh" >/dev/null || { err "프롬프트 합성 실패"; exit 1; }
  ok "프롬프트 합성"
  mkdir -p "$HOME/.agents"
  DEST="$HOME/.agents/rubato"
  if [ -L "$DEST" ]; then
    [ "$(readlink "$DEST")" = "$HARNESS/prompts" ] && ok "심링크 이미 맞다" \
      || { rm "$DEST"; ln -s "$HARNESS/prompts" "$DEST"; ok "심링크를 이 클론으로 바꿨다"; }
  elif [ -f "$DEST/core-lead.pi.md" ] && [ -f "$DEST/build.sh" ]; then
    # 예전 Git Bash 설치가 링크 대신 남긴 harness/prompts 사본이다. 사람이 쓴 파일이 아니니
    # 백업해 두고 링크로 바꾼다.
    PROMPT_BACKUP="$HOME/.rubato-pi/backups/agents-rubato-$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$(dirname "$PROMPT_BACKUP")" && mv "$DEST" "$PROMPT_BACKUP" \
      && ln -s "$HARNESS/prompts" "$DEST" \
      && ok "옛 프롬프트 사본을 링크로 바꿨다 (백업: $PROMPT_BACKUP)" \
      || { err "옛 프롬프트 사본을 링크로 바꾸지 못했다: $DEST"; exit 1; }
  elif [ -e "$DEST" ]; then
    err "~/.agents/rubato 가 심링크가 아니다. 기존 파일을 보존하려고 멈춘다"
    say "기존 경로를 직접 백업하거나 치운 뒤 다시 실행해라: $DEST"
    exit 1
  else
    ln -s "$HARNESS/prompts" "$DEST"; ok "~/.agents/rubato → harness/prompts"
  fi
fi

head_ "단계 3 · 스킬"
if [ "$APPLY" -eq 0 ]; then
  plan "harness/scripts/install-skills.sh  (번들 → ~/.agents/skills, 있는 것은 유지)"
else
  "$HARNESS/scripts/install-skills.sh" || { err "스킬 설치 실패"; exit 1; }
  for skill in dispatching dispatched; do
    if ! cmp -s "$HARNESS/skills/$skill/SKILL.md" "$HOME/.agents/skills/$skill/SKILL.md"; then
      err "필수 스킬이 번들과 다르다: $skill"
      say "기존 파일을 보존하려고 멈췄다. 확인 후 이 명령으로 Rubato 번들을 설치해라:"
      say "  $HARNESS/scripts/install-skills.sh --force"
      exit 1
    fi
  done
  ok "필수 계약 스킬 확인"
fi

head_ "단계 3.5 · 확장"
# 엔진이 agentDir/extensions 를 훑어 자동으로 불러오는 사용자 확장이다.
# harness/rubato-pi/src/extensions/ 의 것들과 다르다 — 저쪽은 launch.mjs 가
# 경로를 직접 지정해 실어 넣는 하네스 부품이라 설치라는 단계가 없다.
if [ "$APPLY" -eq 0 ]; then
  plan "harness/scripts/install-extensions.sh  (번들 → agentDir/extensions, 있는 것은 유지)"
else
  "$HARNESS/scripts/install-extensions.sh" >/dev/null || { err "확장 설치 실패"; exit 1; }
  ok "번들 확장"
fi

fi   # ONLY_SHELL 스킵 끝

head_ "단계 4 · alias"
RC="$(shell_rc)"

# alias 는 낱개로 관리하지 않고 마커로 둔 블록을 통째 갈아끼운다.
# 낱개로 넣으면 alias 를 하나 늘릴 때마다 기존 사용자에게는 그게 안 간다.
# 블록이면 무엇이 늘고 줄었든 한 번에 맞춰진다.
ALIAS_BEGIN="# >>> rubato aliases >>>"
ALIAS_END="# <<< rubato aliases <<<"

rubato_alias_block() {
  cat <<EOF
$ALIAS_BEGIN
# 이 블록은 install.sh 가 관리한다. 손으로 고쳐도 다음 설치에 덮인다.
RUBATO_HARNESS="$HARNESS"
alias rubato="sh \$RUBATO_HARNESS/scripts/rubato-pi.sh"
alias rubato-pi="sh \$RUBATO_HARNESS/scripts/rubato-pi.sh"
# 공식 GUI(T3). 화면 제공자 이름은 Rubato다.
alias rubato-gui="sh \$RUBATO_HARNESS/t3-integration/start-gui.sh"
# 역할별 프롬프트 조립 없이 Documents/SOUL.md 만 시스템 프롬프트로.
alias rubato-soul="sh \$RUBATO_HARNESS/scripts/rubato-soul.sh"
# msearch — 기억 검색. alias 는 사람이 쓰는 대화형 셸용이고,
# 에이전트가 부르는 비대화형 bash 는 rc 를 안 읽으므로 ~/.local/bin 심링크가 정본이다.
alias msearch="\$RUBATO_HARNESS/msearch/msearch"
# dispatch — 비대화 워커. alias 는 대화형 셸용이고, 에이전트 bash 는
# ~/.local/bin/dispatch 심링크가 정본이다.
alias dispatch="\$RUBATO_HARNESS/scripts/rubato-dispatch.sh"
$ALIAS_END
EOF
}

if [ "$APPLY" -eq 0 ]; then
  plan "$RC 에 alias 블록을 넣는다 (rubato, rubato-pi, rubato-gui, rubato-soul, msearch, dispatch)"
  plan "이미 있으면 블록을 이 클론으로 갈아끼운다"
else
  touch "$RC"
  NEW_BLOCK="$(rubato_alias_block)"

  if grep -qF "$ALIAS_BEGIN" "$RC" 2>/dev/null; then
    CUR_BLOCK="$(sed -n "/^# >>> rubato aliases >>>$/,/^# <<< rubato aliases <<<$/p" "$RC")"
    if [ "$CUR_BLOCK" = "$NEW_BLOCK" ]; then
      ok "alias 블록 이미 맞다"
    else
      # 블록만 도려낸다. 그 밖의 rc 내용은 손대지 않는다.
      tmp="$(mktemp)"
      sed "/^# >>> rubato aliases >>>$/,/^# <<< rubato aliases <<<$/d" "$RC" > "$tmp"
      printf '%s\n' "$NEW_BLOCK" >> "$tmp"
      mv "$tmp" "$RC"
      ok "alias 블록을 이 클론으로 갈았다 ($RC)"
    fi
  else
    # 마커 이전에 손으로/옛 설치기로 넣은 낱개 줄이 있으면 거둔다.
    # 안 거두면 나중에 정의된 옛 줄이 블록을 이긴다.
    # rubato-restart/rbr 는 삭제된 bridge 재기동 alias 다. 남아 있으면 여기서 걷어낸다.
    if grep -qE '^alias (rubato|rubato-pi|rubato-soul|rubato-restart|rbr|msearch|dispatch)=' "$RC" 2>/dev/null; then
      tmp="$(mktemp)"
      grep -vE '^alias (rubato|rubato-pi|rubato-soul|rubato-restart|rbr|msearch|dispatch)=' "$RC" > "$tmp"
      mv "$tmp" "$RC"
      say "옛 alias 줄을 거두고 블록으로 옮겼다"
    fi
    printf '\n%s\n' "$NEW_BLOCK" >> "$RC"
    ok "alias 블록을 넣었다 ($RC)"
  fi
  add_manual "새 셸을 열거나 'source $RC' 해야 alias 가 먹는다"
fi

head_ "단계 4.2 · msearch·dispatch·outpost 를 PATH 에"
# alias 는 대화형 셸에서만 산다. 에이전트가 도구로 부르는 bash 는 비대화형이라
# rc 를 안 읽어서 alias 가 없다 — 프롬프트는 msearch 로 기억을 찾으라고 지시하는데
# 정작 그 명령이 없는 상태가 오래 갔다. 심링크가 그 구멍을 막는다.
# dispatch 도 같다. 정본은 rubato dispatch 이고, PATH 이름은 같은 스크립트다.
# outpost 는 ~/.agents/skills 정본을 가리킨다. 스킬이 아직 없으면 번들 사본.
MSEARCH_LINK="$HOME/.local/bin/msearch"
MSEARCH_SRC="$HARNESS/msearch/msearch"
DISPATCH_LINK="$HOME/.local/bin/dispatch"
DISPATCH_SRC="$HARNESS/scripts/rubato-dispatch.sh"
GEMINI_TASK_LINK="$HOME/.local/bin/gemini-task"
GEMINI_TASK_SRC="$HARNESS/scripts/gemini-task.sh"
OUTPOST_LINK="$HOME/.local/bin/outpost"
OUTPOST_SRC="${AGENTS_SKILLS_DIR:-$HOME/.agents/skills}/outpost/scripts/outpost"
[ -f "$OUTPOST_SRC" ] || OUTPOST_SRC="$HARNESS/skills/outpost/scripts/outpost"
RUBATO_LINK="$HOME/.local/bin/rubato"
RUBATO_SRC="$HARNESS/scripts/rubato-pi.sh"
if [ "$APPLY" -eq 0 ]; then
  plan "$MSEARCH_LINK -> $MSEARCH_SRC 심링크를 만든다"
  plan "$DISPATCH_LINK -> $DISPATCH_SRC 심링크를 만든다"
  plan "$GEMINI_TASK_LINK -> $GEMINI_TASK_SRC 심링크를 만든다"
  plan "$OUTPOST_LINK -> $OUTPOST_SRC 심링크를 만든다"
  plan "$RUBATO_LINK 가 sh 로 $RUBATO_SRC 를 부르게 한다"
else
  mkdir -p "$HOME/.local/bin"
  chmod +x "$RUBATO_SRC" "$HARNESS/scripts/rubato-soul.sh" "$DISPATCH_SRC" "$GEMINI_TASK_SRC" 2>/dev/null || true
  RUBATO_WRAP=$(printf '#!/bin/sh\nexec /bin/sh "%s" "$@"\n' "$RUBATO_SRC")
  if [ -f "$RUBATO_LINK" ] && [ "$(cat "$RUBATO_LINK")" = "$RUBATO_WRAP" ]; then
    ok "rubato PATH 래퍼 이미 맞다"
  else
    printf '%s\n' "$RUBATO_WRAP" > "$RUBATO_LINK"
    chmod +x "$RUBATO_LINK"
    ok "rubato 를 PATH 에 놓았다 ($RUBATO_LINK)"
  fi
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      WIN_BASH="$(cygpath -w "$(command -v bash)" 2>/dev/null || true)"
      [ -n "$WIN_BASH" ] || WIN_BASH='C:\Program Files\Git\usr\bin\bash.exe'
      WIN_SRC="$(cygpath -w "$RUBATO_SRC")"
      # PowerShell PATH often has Git\cmd but not usr\bin, so dirname/uname
      # vanish when this trampoline starts a non-login bash.
      printf '@echo off\r\nsetlocal\r\nset "PATH=%s;%s;%s;%%PATH%%"\r\n"%s" "%s" %%*\r\n' \
        'C:\Program Files\Git\usr\bin' \
        'C:\Program Files\Git\bin' \
        'C:\Program Files\Git\cmd' \
        "$WIN_BASH" "$WIN_SRC" > "$RUBATO_LINK.cmd"
      ok "rubato.cmd 를 PATH 에 놓았다 ($RUBATO_LINK.cmd)"
      # PowerShell treats an extensionless file as a native Application and
      # fails to launch the POSIX wrapper. Keep only the .cmd trampoline.
      rm -f "$RUBATO_LINK"
      ;;
  esac
  if [ "$(readlink "$MSEARCH_LINK" 2>/dev/null)" = "$MSEARCH_SRC" ]; then
    ok "msearch 심링크 이미 맞다"
  else
    ln -sf "$MSEARCH_SRC" "$MSEARCH_LINK"
    ok "msearch 를 PATH 에 놓았다 ($MSEARCH_LINK)"
  fi
  if [ "$(readlink "$DISPATCH_LINK" 2>/dev/null)" = "$DISPATCH_SRC" ]; then
    ok "dispatch 심링크 이미 맞다"
  else
    ln -sf "$DISPATCH_SRC" "$DISPATCH_LINK"
    ok "dispatch 를 PATH 에 놓았다 ($DISPATCH_LINK)"
  fi
  if [ "$(readlink "$GEMINI_TASK_LINK" 2>/dev/null)" = "$GEMINI_TASK_SRC" ]; then
    ok "gemini-task 심링크 이미 맞다"
  else
    ln -sf "$GEMINI_TASK_SRC" "$GEMINI_TASK_LINK"
    ok "gemini-task 를 PATH 에 놓았다 ($GEMINI_TASK_LINK)"
  fi
  # macOS Gemini.app Task 브리지 번들(gemini-task-bridge).
  # 파이썬 표준 라이브러리만 쓰므로 venv 없이 ~/.local/share/gemini-task-bridge 로 동기화한다.
  if [ "$(uname -s)" = "Darwin" ] && [ -d "$HARNESS/gemini-task-bridge" ]; then
    GEMINI_BRIDGE_SRC="$HARNESS/gemini-task-bridge"
    GEMINI_BRIDGE_DIR="$HOME/.local/share/gemini-task-bridge"
    GEMINI_BRIDGE_LINK="$HOME/.local/bin/gemini-task-bridge"
    GEMINI_BRIDGE_PY=""
    for _cand_py in \
      /Library/Frameworks/Python.framework/Versions/3.13/bin/python3 \
      /Library/Frameworks/Python.framework/Versions/3.12/bin/python3 \
      /opt/homebrew/bin/python3 \
      "$(command -v python3 2>/dev/null || true)" \
      /usr/bin/python3; do
      [ -n "$_cand_py" ] && [ -x "$_cand_py" ] || continue
      if "$_cand_py" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then
        GEMINI_BRIDGE_PY="$_cand_py"
        break
      fi
    done
    if [ -n "$GEMINI_BRIDGE_PY" ]; then
      mkdir -p "$GEMINI_BRIDGE_DIR"
      GEMINI_BRIDGE_CHANGED=0
      for _bf in gemini_task_bridge.py bridge_ax.py control_plane.py error_catalog.py mcp_server.py; do
        [ -f "$GEMINI_BRIDGE_SRC/$_bf" ] || continue
        if ! cmp -s "$GEMINI_BRIDGE_SRC/$_bf" "$GEMINI_BRIDGE_DIR/$_bf" 2>/dev/null; then
          cp "$GEMINI_BRIDGE_SRC/$_bf" "$GEMINI_BRIDGE_DIR/$_bf"
          chmod +x "$GEMINI_BRIDGE_DIR/$_bf"
          GEMINI_BRIDGE_CHANGED=1
        fi
      done
      GEMINI_BRIDGE_WRAP=$(printf '#!/bin/sh\n# Baked defaults sit behind either prefix; the bridge handles precedence.\nif [ "${T3_GEMINI_BRIDGE_ROOT+x}" != x ]; then export T3_GEMINI_BRIDGE_ROOT=%s; fi\nif [ "${T3_GEMINI_BRIDGE_LABEL+x}" != x ]; then export T3_GEMINI_BRIDGE_LABEL=io.gemini-task-bridge.daemon; fi\nexec %s -B %s/gemini_task_bridge.py "$@"\n' "$GEMINI_BRIDGE_DIR" "$GEMINI_BRIDGE_PY" "$GEMINI_BRIDGE_DIR")
      if [ ! -f "$GEMINI_BRIDGE_LINK" ] || [ "$(cat "$GEMINI_BRIDGE_LINK" 2>/dev/null)" != "$GEMINI_BRIDGE_WRAP" ]; then
        printf '%s\n' "$GEMINI_BRIDGE_WRAP" > "$GEMINI_BRIDGE_LINK"
        chmod +x "$GEMINI_BRIDGE_LINK"
        GEMINI_BRIDGE_CHANGED=1
      fi
      if [ "$GEMINI_BRIDGE_CHANGED" -eq 1 ]; then
        ok "gemini-task-bridge 번들을 동기화했다 ($GEMINI_BRIDGE_DIR)"
      else
        ok "gemini-task-bridge 번들 이미 맞다"
      fi
      if [ -d "/Applications/Gemini.app" ] || [ -d "$HOME/Applications/Gemini.app" ]; then
        GEMINI_BRIDGE_PLIST="$HOME/Library/LaunchAgents/io.gemini-task-bridge.daemon.plist"
        if [ ! -f "$GEMINI_BRIDGE_PLIST" ]; then
          if "$GEMINI_BRIDGE_LINK" service install >/dev/null 2>&1; then
            ok "gemini-task-bridge LaunchAgent 를 등록했다"
          else
            warn "gemini-task-bridge LaunchAgent 등록 실패 — 손으로: gemini-task-bridge service install"
          fi
        elif [ "$GEMINI_BRIDGE_CHANGED" -eq 1 ]; then
          if "$GEMINI_BRIDGE_LINK" service restart >/dev/null 2>&1; then
            ok "gemini-task-bridge 데몬을 재시작했다"
          else
            warn "gemini-task-bridge 데몬 재시작 실패 — 손으로: gemini-task-bridge service restart"
          fi
        fi
        if ! "$GEMINI_BRIDGE_LINK" doctor --json 2>/dev/null | grep -q '"axTrusted": true'; then
          add_manual "Gemini Task 브리지 접근성 권한이 필요하다 (시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에 Python 허용)"
        fi
      fi
    else
      warn "Python 3.9+ 가 없어 gemini-task-bridge 를 설치하지 못했다"
    fi
  fi
  if [ -f "$OUTPOST_SRC" ]; then
    chmod +x "$OUTPOST_SRC" 2>/dev/null || true
    if [ "$(readlink "$OUTPOST_LINK" 2>/dev/null)" = "$OUTPOST_SRC" ]; then
      ok "outpost 심링크 이미 맞다"
    else
      ln -sfn "$OUTPOST_SRC" "$OUTPOST_LINK"
      ok "outpost 를 PATH 에 놓았다 ($OUTPOST_LINK)"
    fi
    rm -f "$HOME/.local/bin/consult"
  else
    warn "outpost 실행 파일이 없어 PATH 에 심지 못했다"
  fi
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) : ;;
    *) add_manual "~/.local/bin 이 PATH 에 없다. rc 에 추가해야 msearch·dispatch·outpost 가 잡힌다" ;;
  esac
fi

if [ "$ONLY_SHELL" -eq 0 ]; then

head_ "단계 4.3 · msearch 파이썬 환경"
# 4.2 의 심링크는 명령을 PATH 에 놓을 뿐이다. msearch 는 redis/dotenv/openai/konlpy
# 위에서 돌기 때문에, 심링크만 걸어 두면 "명령은 있는데 첫 줄에서 죽는" 상태가 된다 —
# 절반만 설치된 그 상태가 실제로 한 머신에서 오래 갔다.
# 최근 배포판의 시스템 파이썬은 PEP 668 로 전역 설치를 막으므로(EXTERNALLY-MANAGED)
# 전역 pip 를 강행하지 않고 msearch 옆에 잠긴 venv 를 원자적으로 세운다. 설치가
# 중간에 끊겨도 완성 전 venv 는 런처가 볼 수 없다.
MSEARCH_VENV="$HARNESS/msearch/.venv"
MSEARCH_LOCK="$HARNESS/msearch/requirements.lock"
msearch_env_ok() { "$1" "$HARNESS/msearch/msearch_env.py" >/dev/null 2>&1; }
# A venv keeps its interpreter in bin/ on macOS·Linux and in Scripts/ on Windows.
venv_python() { if [ -f "$1/Scripts/python.exe" ]; then printf '%s\n' "$1/Scripts/python.exe"; else printf '%s\n' "$1/bin/python"; fi; }

if [ -x "$(venv_python "$MSEARCH_VENV")" ] && msearch_env_ok "$(venv_python "$MSEARCH_VENV")"; then
  ok "msearch venv 가 잠금과 맞다 ($MSEARCH_VENV)"
elif [ "$APPLY" -eq 0 ]; then
  plan "runtime.lock의 Python으로 $MSEARCH_LOCK 그대로 venv 를 세운다"
else
  MSEARCH_VENV_TMP="$(mktemp -d "$HARNESS/msearch/.venv.tmp.XXXXXX")"
  MSEARCH_PYTHON_VERSION="$(awk -F= '$1 == "PYTHON_VERSION" { print $2 }' "$HARNESS/msearch/runtime.lock")"
  # 실패를 조용히 삼키지 않는다. 한 머신에서 uv 가 20개월 묵어 --managed-python 을
  # 모르는 바람에 venv 가 안 서는데, warn 한 줄만 남아 아무도 원인을 못 찾았다.
  # 그 사이 검색은 이틀 넘게 죽어 있었다. 에러 원문을 그대로 보여준다.
  MSEARCH_SETUP_LOG="$(mktemp "${TMPDIR:-/tmp}/msearch-setup.XXXXXX")"
  if [ -n "$UV" ] &&
     "$UV" venv --python "$MSEARCH_PYTHON_VERSION" --managed-python --seed "$MSEARCH_VENV_TMP" >>"$MSEARCH_SETUP_LOG" 2>&1 &&
     "$UV" pip install --python "$(venv_python "$MSEARCH_VENV_TMP")" -q -r "$MSEARCH_LOCK" >>"$MSEARCH_SETUP_LOG" 2>&1 &&
     msearch_env_ok "$(venv_python "$MSEARCH_VENV_TMP")"; then
    rm -rf "$MSEARCH_VENV"
    mv "$MSEARCH_VENV_TMP" "$MSEARCH_VENV"
    rm -f "$MSEARCH_SETUP_LOG"
    ok "msearch venv 를 잠금대로 세웠다 ($MSEARCH_VENV)"
  else
    rm -rf "$MSEARCH_VENV_TMP"
    warn "msearch venv 를 못 세웠다"
    if [ -s "$MSEARCH_SETUP_LOG" ]; then
      tail -n 5 "$MSEARCH_SETUP_LOG" | sed 's/^/      /'
    fi
    if [ -z "$UV" ]; then
      add_manual "uv 설치: $(on_windows_else "winget install astral-sh.uv" "curl -LsSf https://astral.sh/uv/install.sh | sh")"
    elif grep -q 'managed-python' "$MSEARCH_SETUP_LOG" 2>/dev/null; then
      add_manual "uv 가 낡았다: uv self update 후 다시 실행: ./install.sh --apply"
    else
      add_manual "harness/msearch/runtime.lock을 확인한 뒤 다시 실행: ./install.sh --apply"
    fi
    rm -f "$MSEARCH_SETUP_LOG"
  fi
fi

# 검색 백엔드인 Redis + Search 는 msearch/redis-service.sh 가 6380 에 세우고 launchd 에
# 건다(macOS. 다른 OS 는 Docker 컨테이너). 처음엔 손설치였는데, 재부팅이나 brew 정리 뒤 조용히 죽은 채로 남아
# msearch 가 아무것도 못 찾았다. launchd 작업은 HOME 이 아니라 계정에 하나라서 시험·
# 샌드박스 HOME 에서는 건드리지 않는다. 전체 판정(키·색인 포함)은 msearch --doctor 다.
. "$HARNESS/scripts/account-home.sh"
if [ "$APPLY" -eq 0 ]; then
  "$HARNESS/msearch/redis-service.sh" 2>&1 | sed 's/^  /    /'
elif [ -n "${RUBATO_NO_MSEARCH_REDIS-}" ]; then
  say "msearch 검색 백엔드는 건너뛴다 (RUBATO_NO_MSEARCH_REDIS)"
elif ! rubato_home_is_account_home; then
  say "msearch 검색 백엔드는 건너뛴다 (이 HOME 은 이 계정의 홈이 아니다)"
elif REDIS_OUT="$("$HARNESS/msearch/redis-service.sh" --apply 2>&1)"; then
  ok "$(printf '%s' "$REDIS_OUT" | tail -n 1 | sed 's/^ *//')"
else
  warn "msearch 검색 백엔드를 못 세웠다"
  printf '%s\n' "$REDIS_OUT" | tail -n 6 | sed 's/^/      /'
  add_manual "msearch 검색 백엔드: harness/msearch/redis-service.sh --apply 를 다시 실행한다"
fi
# msearch 의 한국어 형태소 분석(KoNLPy)은 JDK 를 쓴다. 손으로 까는 것이라 없으면 남은 일에 적는다.
MSEARCH_JAVA="$(awk -F= '$1 == "JAVA_MAJOR" { print $2 }' "$HARNESS/msearch/runtime.lock")"
if java -version 2>&1 | grep -q "version \"$MSEARCH_JAVA"; then
  ok "JDK $MSEARCH_JAVA (msearch)"
else
  warn "JDK $MSEARCH_JAVA 가 PATH 에 없다 (msearch 의 한국어 검색)"
  add_manual "JDK $MSEARCH_JAVA: $(on_windows_else "winget install Microsoft.OpenJDK.$MSEARCH_JAVA" "brew install openjdk@$MSEARCH_JAVA")"
fi
say "검색 키(OPENAI_API_KEY)와 색인 상태는 msearch --doctor 로 본다"
# 폰은 Tailscale 로 이 데스크톱에 붙는다. 집 밖에서도 되는 길이 기본이라 손으로 깔 것을 남은 일에 적는다.
if command -v tailscale >/dev/null 2>&1 || [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ] \
  || [ -x "/c/Program Files/Tailscale/tailscale.exe" ]; then
  ok "Tailscale (폰 연결)"
else
  warn "Tailscale 이 없다 (폰이 어디서든 이 데스크톱에 붙는 길)"
  add_manual "Tailscale: $(on_windows_else "winget install tailscale.tailscale" "brew install --cask tailscale") 뒤 로그인하고, 폰에도 깔아 같은 계정으로 로그인한다"
fi

fi   # ONLY_SHELL 의존성 스킵 끝

head_ "단계 4.5 · cmux 세션 복원 (선택)"
# cmux 는 터미널 안의 코딩 에이전트를 감지해 앱을 다시 띄울 때 세션을 이어붙인다.
# rubato 는 `node .../rubato-pi.mjs` 로 떠고 세션도 ~/.rubato-pi 에 쌓여서
# 기본 감지에 안 걸린다. 둘 다 Vault 에 명시해야 맞는다.
# cmux.json 은 JSONC 라 쓰면 주석을 잃는다. 그래서 백업을 남긴다.
if [ ! -f "$HOME/.config/cmux/cmux.json" ]; then
  say "cmux 를 안 쓴다. 건너륐다"
elif [ "$APPLY" -eq 0 ]; then
  plan "cmux Vault 에 rubato 를 등록한다 (백업을 남긴다)"
else
  VAULT_OUT="$(node "$HARNESS/scripts/cmux-vault.mjs" --apply 2>/dev/null || true)"
  case "$VAULT_OUT" in
    *"백업: "*)
      ok "cmux 세션 복원 — 재시작해도 세션이 돌아온다"
      say "  ${DIM}백업 ${VAULT_OUT##*백업: }${RST}"
      add_manual "cmux 설정을 반영하려면: cmux reload-config" ;;
    *"이미 맞다"*) ok "cmux Vault 에 rubato 가 이미 있다" ;;
    *) warn "cmux Vault 등록을 건너뛰었다 (cmux config doctor 로 확인해라)" ;;
  esac
fi

if [ "$ONLY_SHELL" -eq 0 ]; then

head_ "단계 5 · 크레덴셜 (읽기만 한다)"
CRED_OK=1
[ -f "$HOME/.rubato-pi/agent/auth.json" ] && ok "xAI — ~/.rubato-pi/agent/auth.json" \
  || { warn "xAI OAuth 가 없다"; CRED_OK=0; add_manual "xAI 로그인이 필요하다"; }
# Claude 는 1년짜리 장기 setup-token 이다(sk-ant-oat...). 직결 Anthropic 경로
# (`anthropic-setup-token.mjs`)는 파일을 먼저 보고 없으면 Keychain 으로 넘어간다.
# 계정 이름 기본값은 sub 이고 RUBATO_CLAUDE_ACCOUNT 로 바꾼다(예전 FX_ 이름도 읽는다).
CLAUDE_ACCOUNT="${RUBATO_CLAUDE_ACCOUNT:-${FX_CLAUDE_ACCOUNT:-sub}}"
if [ -f "$HOME/.claude/auth/setup-token-$CLAUDE_ACCOUNT" ]; then
  ok "Claude 장기 setup-token — ~/.claude/auth/setup-token-$CLAUDE_ACCOUNT"
elif security find-generic-password -s "Claude Code-setup-token-$CLAUDE_ACCOUNT" >/dev/null 2>&1; then
  ok "Claude 장기 setup-token — Keychain ($CLAUDE_ACCOUNT)"
else
  warn "Claude setup-token 이 없다 (계정: $CLAUDE_ACCOUNT)"
  CRED_OK=0
  add_manual "claude setup-token 으로 받아 ~/.claude/auth/setup-token-$CLAUDE_ACCOUNT 에 넣어라"
fi
# Codex 는 rubato auth.json 의 openai-codex OAuth 로 직접 간다.
if [ -f "$HOME/.rubato-pi/agent/auth.json" ] && grep -q '"openai-codex"' "$HOME/.rubato-pi/agent/auth.json" 2>/dev/null; then
  ok "Codex — ~/.rubato-pi/agent/auth.json (openai-codex)"
else
  warn "Codex OAuth 가 없다"
  CRED_OK=0
  add_manual "Codex 로그인이 필요하다 (rubato auth.json 의 openai-codex)"
fi

head_ "단계 6 · 확인"
if [ "$APPLY" -eq 0 ]; then
  plan "비대화형으로 한 번 띄워 모델 왕복을 확인한다"
elif [ "$CRED_OK" -eq 0 ]; then
  warn "크레덴셜이 빠져 모델 호출을 확인하지 못한다"
  say "  설치 자체는 끝났다. 로그인 뒤 'rubato' 로 확인해라"
else
  say "비대화형으로 띄워 본다"
  probe="$(mktemp -d)"; (cd "$probe" && git init -q && echo x > a.md)
  out="$(cd "$probe" && /bin/sh "$HARNESS/scripts/rubato-pi.sh" --print "Say only: ok" 2>&1 | tail -1)"
  rm -rf "$probe"
  if [ "$out" = "ok" ]; then ok "엔진 비대화 왕복 성공"
  else err "왕복 실패: $out"; add_manual "엔진 점검: rubato-pi.sh --print \"Say only: ok\""; fi
fi

fi   # ONLY_SHELL 스킵 끝

if [ "$ONLY_SHELL" -eq 0 ] && [ "$(uname -s 2>/dev/null)" = "Darwin" ]; then
head_ "단계 6 · 상주 엔진 (launchd)"
# 프로필 엔진을 launchd 작업(com.keepitmello.rubato.engine)으로 건다. 로그인하면 뜨고 죽으면
# 다시 뜬다. 대화, 세뇨, 예약 작업 스케줄러가 그 안에서 돌아서 앱을 닫아도 이어진다.
# 옛 스케줄러 작업(com.keepitmello.rubato.scheduler)이 있으면 걷어낸다 — 스케줄러는 이제
# 엔진 안에 있다(harness/pi-server/src/launchd.mjs). launchd 작업은 HOME 이 아니라 계정에
# 하나라서, 시험·샌드박스 HOME 에서는 계정의 작업을 건드리지 않는다.
. "$HARNESS/scripts/account-home.sh"
if [ "$APPLY" -eq 0 ]; then
  plan "pi-server/src/launchd.mjs ensure    (launchd com.keepitmello.rubato.engine)"
elif [ -n "${RUBATO_NO_ENGINE_LAUNCHD-}" ]; then
  say "건너뛴다 (RUBATO_NO_ENGINE_LAUNCHD)"
elif ! rubato_home_is_account_home; then
  say "건너뛴다 (이 HOME 은 이 계정의 홈이 아니다)"
elif [ -z "$NODE24" ]; then
  add_manual "엔진을 launchd 에 못 걸었다(Node 24+ 없음). Node 를 깐 뒤: node harness/pi-server/src/launchd.mjs ensure"
elif ENGINE_JOB_OUT="$("$NODE24" "$HARNESS/pi-server/src/launchd.mjs" ensure 2>&1)"; then
  ok "엔진 launchd 등록 ($ENGINE_JOB_OUT)"
else
  warn "엔진을 launchd 에 못 걸었다: $ENGINE_JOB_OUT"
  add_manual "상주 엔진: node harness/pi-server/src/launchd.mjs ensure 를 다시 실행해라 (앱 설정 > macOS Permissions 에서도 켤 수 있다)"
fi
fi

if [ "$ONLY_SHELL" -eq 0 ]; then
head_ "단계 7 · 공식 GUI (T3)"
if [ -z "$GUI" ] && [ "$APPLY" -eq 1 ] && [ -t 0 ]; then
  printf '  공식 GUI(T3 데스크톱)도 설치할까? [y/N] '
  read -r _gui_ans
  case "$_gui_ans" in y|Y|yes|YES) GUI=1 ;; *) GUI=0 ;; esac
fi
if [ "${GUI:-0}" = "1" ]; then
  # install-gui.sh 는 bash 스크립트다(pipefail). 우분투의 sh 는 dash 라서
  # sh 로 부르면 첫 줄에서 죽는다. 맥은 sh 가 bash 라 드러나지 않았다.
  if [ "$APPLY" -eq 0 ]; then
    bash "$HARNESS/t3-integration/install-gui.sh"
  elif bash "$HARNESS/t3-integration/install-gui.sh" --apply; then
    GUI_DONE=1
  else
    add_manual "GUI 설치 실패. harness/t3-integration/install-gui.sh --apply 를 다시 실행해라"
  fi
elif [ "$APPLY" -eq 0 ]; then
  plan "GUI는 --gui 또는 적용 때 물어본다"
elif [ -z "$GUI" ]; then
  # TTY 가 아니면 위의 질문이 아예 안 뜬다. 그때 조용히 지나가면 "설치는 끝났는데
  # 앱이 없다" 만 남고, 그 상태를 되돌릴 안내가 어디에도 안 남는다 — 실제로 그것
  # 때문에 맥에서 GUI 를 못 깐 사례가 있었다. 그래서 남은 일에 적는다.
  say "건너뛴다. 나중에: ./install.sh --apply --gui"
  add_manual "GUI(데스크톱 앱)를 깔지 않았다. 쓰려면 ./install.sh --apply --gui"
else
  say "건너뛴다 (--no-gui)"
fi
fi

head_ "요약"
if [ "$APPLY" -eq 0 ]; then
  say "계획만 보였다. 적용하려면: ./install.sh --apply"
elif [ "$GUI_DONE" -eq 1 ]; then
  say "대화형은 'rubato', GUI는 'rubato-gui', 비대화형 워커는 'rubato dispatch <name> < brief.md' 다."
else
  say "대화형은 'rubato', 비대화형 워커는 'rubato dispatch <name> < brief.md>' 다."
fi
if [ "${#MANUAL[@]}" -gt 0 ]; then
  printf '\n%s남은 일%s\n' "$BOLD" "$RST"
  for m in "${MANUAL[@]}"; do say "- $m"; done
fi
exit 0
