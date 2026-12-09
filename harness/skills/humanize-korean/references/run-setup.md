# 실행 준비 상세 — run_id·스크립트 경로·shim 인자

> SKILL.md의 Phase 0·스크립트 경로 규칙·Phase 1에서 이관한 세부. **실행 규칙의 뼈대는 SKILL.md에 있다.** 이 파일은 경로 유도가 실패했거나, shim을 기본 인자 밖으로 부르거나, run 디렉터리가 꼬였을 때 읽는다.

## run_id — Glob 조회 세부와 TAG 를 빼면 안 되는 이유

- `Glob(pattern="_workspace/YYYY-MM-DD-*/01_input.txt")` 는 폴더명 끝에 `-TAG` 가 붙어도 접두어가 같아 그대로 맞는다. 결과에서 폴더명을 추출해 NNN 최댓값 + 1 을 쓴다.
- `Bash ls` 를 금지하는 이유: OS·셸 환경에 따라 경로 해석이 달라진다.

> 🔴 **TAG 를 빼지 마라.** 한 머신에서 세션이 여러 개 동시에 도는 환경에서는 NNN 만으로
> 겹친다. Glob 으로 자리를 확인하고 `mkdir` 하기까지 틈이 있어 다른 세션이 같은 번호를
> 잡기 때문이다. 두 세션이 한 디렉터리를 쓰면 서로의 `01_input.txt` 를 덮어쓰고, 게이트가
> *남의 원문과 내 윤문본*을 비교해 있지도 않은 제목·인용이 사라졌다며 ABORT 를 낸다.
> 윤문본 자체는 멀쩡하므로 원인을 찾기가 특히 어렵다.

## `${SKILL_ROOT}` 유도 스니펫이 하는 일

`scripts/*.py`는 설치 루트에 있고 cwd 는 사용자 작업 디렉터리다. 마켓플레이스 설치에서 둘은 **절대 일치하지 않는다.** 반면 `_workspace/` 같은 데이터 경로는 cwd 기준이다. 두 기준이 한 명령줄에 섞이므로 스크립트 쪽만 절대경로로 고정한다.

스니펫은 `.claude-plugin/` 디렉터리, 또는 `scripts/prepare_monolith_input.py` 를 품은 디렉터리를 만날 때까지 거슬러 올라간다. 뒤 조건은 `install.sh --copy` 설치용이다 — 복사 설치는 스킬 디렉터리만 떼어 오므로 조상에 마커가 없고, 대신 런타임 스크립트를 스킬 디렉터리 안 `scripts/` 에 함께 복사한다(#144). 둘째 줄은 `/humanize`·`/humanize-scan`·`/humanize-redo` 로 들어온 복사 설치용 폴백이다 — 이 래퍼 스킬에는 `scripts/` 가 없으므로, `/` 까지 올라가도 못 찾으면 형제 `humanize-korean/` 을 본다. **고정된 횟수로 올라가지 않는 이유**는 스킬 위치가 배포 방식마다 다를 수 있어서다 — 고정 깊이는 레이아웃이 바뀌면 조용히 엉뚱한 곳을 가리킨다.

**`cd -P` 가 핵심이다.** 심링크 설치(`install.sh` 기본)에서는 스킬 디렉터리가 저장소를 가리키는 심링크라, 그냥 `cd` 하면 셸이 논리 경로를 유지해 엉뚱한 곳(홈 디렉터리)으로 올라간다. `-P` 로 물리 경로를 먼저 푼 뒤 올라가야 심링크·플러그인 양쪽에서 같은 답이 나온다.

경로 확인이 실패했을 때 사용자에게 알리는 이유: 조용히 건너뛰면 route_hint 와 철칙 #4 게이트가 사라진 것을 아무도 모른다.

## shim(`prepare_monolith_input.py`) 인자·산출 세부

- `--run-dir`·`--diagnosis`의 상대 경로는 **cwd 기준**으로 해석된다(run_id 규칙과 동일 기준).
- `--text`: run-dir 없이 즉석 실행. 새 run 디렉토리를 자동 생성한다 — 이때는 `--session-tag {TAG}` 를 같이 준다.
- `--baseline`: baseline JSON 경로 override. 평소 불필요.
- `--diagnosis`: 진단 텍스트 파일을 점수 블록 앞에 prepend — standard·heavy의 진단 결합용.
- 점수 산출: `${CLAUDE_SKILL_DIR}/references/metrics_v2.py`(실패 시 `metrics.py` fallback) + `${CLAUDE_SKILL_DIR}/references/baseline.json` 기반 사전 점수 + `route_hint`.

### 텍스트 위생 (`sanitize_text.py`)

`${SKILL_ROOT}/scripts/sanitize_text.py` — shim이 자동 호출(끄려면 `--no-sanitize`). 제로폭·bidi·특수공백 제거 + 한글 NFD→NFC 정규화를 `01_input.txt`에 반영해 이후 변경률 게이트·diff·글자수가 같은 기준을 쓰게 한다. 결정적 처리, LLM 0콜. 변경이 있으면 `00_sanitize.json` 기록. **AI 워터마크 제거 기능이 아니다** (CLAUDE.md 「AI 워터마킹에 대한 입장」 참조)

### 챗봇 잔재 위생 (v2.6) — 왜 벗겨내도 되는가

실사용자는 챗봇 출력을 그대로 붙여넣는 일이 많고, 머리·꼬리·지식 한계 면책 문장은 본문이 아니므로 제거해도 의미 손실이 0이다.
