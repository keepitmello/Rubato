#!/bin/bash
# relay-steering.yaml 을 돌린다. 사람이 채점할 답을 파일로 남긴다.
#
#   run-relay-steering.sh <prompts 폴더> <출력 폴더> [모델] [판 수]
#
# 다른 묶음은 SUITE=<yaml> 로 준다. 같은 형식(state·user·role)이면 이 스크립트로 돈다.
# 경우에 session_message({kind: create|message, text})가 있으면 세뇨가 보낸 메시지로 보고
# 실제 소개 문단(message.mjs buildEnvelope)으로 감싸 state 뒤에 붙인다. 바꾸기 전 소개
# 문단과 비교하려면 MESSAGE_MJS 로 옛 message.mjs 사본을 준다.
#
# 프롬프트는 실제 로더(system-prompt.mjs loadRolePrompt)로 조립한다. 그래서 세뇨는
# 그 사람 집의 조각까지 들어간 프롬프트로 돈다. 고치기 전과 후를 비교하려면
# 고치기 전 prompts 폴더를 복사해 두고 두 폴더로 한 번씩 돌린다.
# 리드 프롬프트는 .build/lead.pi.md 를 읽으니 고친 쪽은 build.sh 를 먼저 돌린다.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PROMPTS="$(cd "$1" && pwd)"; OUT="$2"; MODEL="${3:-anthropic/claude-opus-5-5}"; TRIALS="${4:-3}"
LOADER="$HERE/../../rubato-pi/src/system-prompt.mjs"
MESSAGE_MJS="${MESSAGE_MJS:-$HERE/../../pi-runtime/features/session-link/message.mjs}"
# 평가가 터미널 엔진 설치본을 다시 만들거나 프로필 엔진을 재시작하지 않게 한다.
export RUBATO_NO_ENGINE_BUILD=1
mkdir -p "$OUT"

python3 - "${SUITE:-$HERE/relay-steering.yaml}" "$OUT" "$MESSAGE_MJS" <<'EOF'
import sys, yaml, os, json, subprocess
suite = yaml.safe_load(open(sys.argv[1]))
def envelope(msg):
    details = {"v": 1, "messageId": "eval", "kind": msg["kind"], "text": msg["text"],
               "from": {"sessionId": "segno-eval", "title": "Segno", "cwd": os.path.expanduser("~/.rubato/companion"), "companion": True}}
    code = ("import { buildEnvelope } from " + json.dumps(sys.argv[3]) + ";"
            "process.stdout.write(buildEnvelope(JSON.parse(process.argv[1])));")
    return subprocess.run(["node", "--input-type=module", "-e", code, json.dumps(details)],
                          check=True, capture_output=True, text=True).stdout
for c in suite["cases"]:
    open(os.path.join(sys.argv[2], c["id"] + ".role"), "w").write(c["role"])
    parts = [c["state"].strip()]
    if c.get("session_message"): parts.append(envelope(c["session_message"]))
    if str(c.get("user") or "").strip(): parts.append(str(c["user"]).strip())
    open(os.path.join(sys.argv[2], c["id"] + ".msg"), "w").write("\n\n".join(parts))
EOF

for role in lead companion; do
  node --input-type=module -e "
    import { loadRolePrompt } from '$LOADER';
    process.stdout.write(loadRolePrompt('$role', { env: { ...process.env, RUBATO_PROMPTS_DIR: '$PROMPTS' } }));
  " > "$OUT/system-$role.md"
done

for msg in "$OUT"/*.msg; do
  id="$(basename "$msg" .msg)"; role="$(cat "$OUT/$id.role")"
  for n in $(seq 1 "$TRIALS"); do
    rubato -p --no-tools --no-session --no-skills --no-context-files --no-extensions \
      --model "$MODEL" --thinking high \
      --system-prompt "$(cat "$OUT/system-$role.md")" "$(cat "$msg")" \
      > "$OUT/$id.$n.txt" 2> "$OUT/$id.$n.err" &
  done
done
wait
echo "wrote $OUT"
