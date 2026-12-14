#!/bin/bash
# 번들된 스킬을 ~/.agents/skills 에 깐다. bundle-skills.sh 의 반대 방향이다.
#
# 이 레포만 clone 한 기기를 위한 것이다. rubato 는 `~/.agents/skills` 를 읽고
# 기존 shared CLI도 이 위치를 사용한다.
#
# 기본(첫 설치): 없는 것만 넣는다. 이미 있는 것은 그 기기 정본일 수 있다.
# --sync-from <rev>: 업데이트용. 설치본이 그 rev 의 번들과 같으면 새 번들로
#   갈아끼운다. 사람이 고친 자리(번들과 다름)는 그대로 둔다.
# --ask: 사람이 고친 자리를 그냥 두지 않고 하나씩 묻는다. y 면 백업하고 갈아
#   끼운다. 세션 시작처럼 출력이 /dev/null 로 가는 자리에서는 절대 켜지 마라 —
#   보이지 않는 프롬프트에서 멈춘다. `rubato update` 만 이걸 넘긴다.
# --force: 있는 것도 전부 덮는다.
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)/skills"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DEST="${AGENTS_SKILLS_DIR:-$HOME/.agents/skills}"
FORCE=0
SYNC_FROM=""
ASK=0
BACKUP_ROOT="${AGENTS_SKILL_BACKUPS:-$HOME/.agents/skill-backups}/$(date -u +%Y%m%dT%H%M%SZ)"
backup_used=""

while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1 ;;
    --ask) ASK=1 ;;
    --sync-from)
      [ "${2:-}" ] || { echo "install-skills: --sync-from 에 rev 가 없다" >&2; exit 2; }
      SYNC_FROM="$2"
      shift
      ;;
    --sync-from=*)
      SYNC_FROM="${1#--sync-from=}"
      [ -n "$SYNC_FROM" ] || { echo "install-skills: --sync-from 에 rev 가 없다" >&2; exit 2; }
      ;;
    *) echo "install-skills: 모르는 옵션 $1" >&2; exit 2 ;;
  esac
  shift
done

if [ ! -d "$SRC" ]; then
  echo "install-skills: 번들이 없다 - $SRC (건너뜀)"
  exit 0
fi
mkdir -p "$DEST"

# 일반 로컬 스킬은 보존하지만, 남이 심은 디스커버리 스텁은 업데이트 때 지운다.
# orca-cli·orchestration 은 번들에서 뺀 Orca 스텁이다. aside-browser 는 Aside CLI
# 가 업데이트마다 그 이름이 있는 자리를 자기 스텁으로 다시 쓰므로(심링크면 링크를
# 따라 번들까지) 번들은 `aside` 로 옮겼고, 옛 이름은 비워 둬야 Aside 가 다시 쓰지 않는다.
# companion-settings 는 세뇨만의 스킬이라 harness/companion/skills 로 옮겼다. 여기 남아 있으면 모든
# 세션과 다른 CLI 가 "내 설정"으로 읽는다(사용자, 2026-10-21, 세뇨 기억·정체성 격리).
# claude-prompting-lab 은 harness-engineering 으로 이름을 바꿨다.
removed=0
for name in orca-cli orchestration aside-browser companion-settings claude-prompting-lab; do
  if [ -e "$DEST/$name" ] || [ -L "$DEST/$name" ]; then
    rm -rf "$DEST/$name"
    removed=$((removed + 1))
  fi
done

same_tree() {
  # 런타임 부산물은 "사람이 고친 자리" 가 아니다. 파이썬을 쓰는 스킬(outpost,
  # humanize-korean)은 실행만 해도 설치본에 __pycache__ 가 생기고, 그것 하나로
  # 보존 규칙에 걸려 그 스킬은 영영 번들 갱신을 못 받는다.
  diff -qr -x .DS_Store -x .git -x __pycache__ -x '*.pyc' -x .pytest_cache "$1" "$2" >/dev/null 2>&1
}

PREV=""
cleanup_prev() {
  [ -n "$PREV" ] && rm -rf "$PREV"
}
if [ -n "$SYNC_FROM" ]; then
  git -C "$REPO" rev-parse --verify "$SYNC_FROM^{commit}" >/dev/null 2>&1 \
    || { echo "install-skills: --sync-from rev 를 찾지 못했다: $SYNC_FROM" >&2; exit 1; }
  PREV="$(mktemp -d "${TMPDIR:-/tmp}/install-skills-prev.XXXXXX")"
  trap cleanup_prev EXIT
  # 옛 번들이 없던 커밋이면 비어 있는 채로 둔다. 그때는 있는 것을 덮지 않는다.
  git -C "$REPO" archive "$SYNC_FROM" harness/skills 2>/dev/null | tar -x -C "$PREV" \
    || true
fi

added=0; current=0; replaced=0; kept=0
# 남의 CLI 가 덮어쓴 자리는 "사람이 고친 자리" 가 아니다.
#
# 아래 보존 규칙은 설치본이 번들과 다르면 그 기기 사람의 손길로 보고 지킨다.
# 그런데 Aside CLI 는 `aside guide` 로 가는 15줄 진입점 스텁을 같은 경로에 덮어
# 쓴다. 우리 것은 계정 정책(모델 강제 금지, 프로파일 이름)을 담은 121줄이고,
# 그것이 사라지면 세션이 `-m openai/gpt-5.6-sol` 같은 남의 계정 예시를 따라간다.
# 보존 규칙으로는 영영 안 돌아오므로, 그 스텁임이 확실할 때만 되돌린다.
foreign_stub() {
  [ -f "$1/SKILL.md" ] || return 1
  grep -q "This file is only an entry point" "$1/SKILL.md" 2>/dev/null
}

# 심링크는 낡은 사본이 아니라 "저기를 봐라" 는 뜻이다. 번들을 가리키면 늘
# 최신이고, 다른 레포를 가리키면 그쪽이 정본이다. 어느 쪽이든 묻지 않는다.
ask_replace() {
  [ "$ASK" -eq 1 ] || return 1
  # /dev/tty 가 있다고 사람이 있는 것은 아니다. 세션 시작처럼 stdin 이 막힌
  # 자리에서 이 조건이 없으면 보이지 않는 프롬프트에서 그대로 멈춘다.
  [ -t 0 ] && [ -e /dev/tty ] || return 1
  local reply=""
  printf '  %s — 설치본이 번들과 다릅니다. 최신으로 교체할까요? (기존은 백업) [y/N] ' "$1"
  read -r reply || reply=""
  case "$reply" in [yY] | [yY][eE][sS]) return 0 ;; *) return 1 ;; esac
}

backup_dest() {
  mkdir -p "$BACKUP_ROOT"
  cp -R "$2" "$BACKUP_ROOT/$1"
  backup_used="$BACKUP_ROOT"
}

for dir in "$SRC"/*/; do
  name="$(basename "$dir")"
  [ -f "$dir/SKILL.md" ] || continue
  dest="$DEST/$name"
  prev="$PREV/harness/skills/$name"
  if [ ! -e "$dest" ]; then
    cp -R "$dir" "$dest"
    added=$((added + 1))
  elif [ "$FORCE" -eq 1 ]; then
    rm -rf "$dest"
    cp -R "$dir" "$dest"
    replaced=$((replaced + 1))
  elif same_tree "$dest" "$dir"; then
    current=$((current + 1))
  elif foreign_stub "$dest"; then
    rm -rf "$dest"
    cp -R "$dir" "$dest"
    replaced=$((replaced + 1))
  elif [ -n "$SYNC_FROM" ] && [ -d "$prev" ] && same_tree "$dest" "$prev"; then
    rm -rf "$dest"
    cp -R "$dir" "$dest"
    replaced=$((replaced + 1))
  elif [ -L "$dest" ]; then
    kept=$((kept + 1))
  elif ask_replace "$name"; then
    backup_dest "$name" "$dest"
    rm -rf "$dest"
    cp -R "$dir" "$dest"
    replaced=$((replaced + 1))
  else
    kept=$((kept + 1))
  fi
done

install_outpost_cli() {
  local src="$DEST/outpost/scripts/outpost"
  local link="$HOME/.local/bin/outpost"
  [ -f "$src" ] || return 0
  mkdir -p "$HOME/.local/bin"
  chmod +x "$src" 2>/dev/null || true
  if [ "$(readlink "$link" 2>/dev/null)" != "$src" ]; then
    ln -sfn "$src" "$link"
    echo "install-skills: outpost -> $link"
  fi
  if [ -e "$HOME/.local/bin/consult" ]; then
    rm -f "$HOME/.local/bin/consult"
  fi
  if [ -e "$DEST/outpost/SKILL.md" ] && [ -e "$DEST/consult" ]; then
    rm -rf "$DEST/consult"
    echo "install-skills: 옛 consult 자리를 지웠다"
  fi
}
install_outpost_cli

echo "install-skills: 새로 $added, 이미 최신 $current, 갱신 $replaced, 로컬 유지 $kept, 폐기 $removed -> $DEST"
if [ -n "$backup_used" ]; then
  echo "  (갈아끼우기 전 사본: $backup_used)"
fi
if [ "$kept" -gt 0 ]; then
  if [ -n "$SYNC_FROM" ]; then
    echo "  (로컬에서 고친 스킬은 두었다. 덮어쓰려면 --force)"
  elif [ "$FORCE" -eq 0 ]; then
    echo "  (이미 있는 것은 두었다. 덮어쓰려면 --force)"
  fi
fi

# 이 HEAD 에서 스킬을 맞춘 것을 기록한다. 세션 시작이 이 값과 다르면
# 한 번 더 맞춘다 — 예전 업데이터가 있는 스킬을 건너뛴 기기를 고친다.
if git -C "$REPO" rev-parse --verify HEAD >/dev/null 2>&1; then
  stamp="${RUBATO_SKILLS_STAMP:-$HOME/.rubato-pi/skills-bundle-head}"
  mkdir -p "$(dirname "$stamp")"
  git -C "$REPO" rev-parse HEAD > "$stamp"
fi
exit 0
