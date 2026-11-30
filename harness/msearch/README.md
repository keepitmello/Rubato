# msearch

에이전트 메모리를 의미 기반으로 검색한다. BM25 + 벡터 하이브리드에 한국어 형태소
토크나이즈와 최신성·앵커 가중치가 얹혀 있다.

원본은 한 개인 동반 에이전트 시스템에서 채널 전용으로 자란 코드다. 여기서는 통로와
이름공간을 설정으로 빼서 아무 메모리 저장소나 가리킬 수 있게 하고, 그 시스템에만
있던 갈래(내면 큐·원문 전사·인물/정서 색인·에피소드 게이트)는 걷어냈다. 랭킹의
알맹이인 BM25 + 벡터 하이브리드는 그대로다.

## 쓰기

```
msearch '찾을 내용'            현재 프로젝트 기억과 사용자에 대한 기억에서 검색
msearch -u '내용'              사용자에 대한 기억에서만 검색
msearch -a '내용'              모든 기억에서 검색
msearch --scope <id> '내용'    한 저장소로 좁혀서
msearch --list-scopes          색인된 저장소 목록 (* = 현재 위치)
msearch --index                색인 수동 갱신
msearch --reindex              전체 재색인
msearch --doctor               설치 상태 진단
```

`--doctor` 부터 돌리면 된다. 뭐가 없는지와 다음에 뭘 할지 알려준다.

## 스코프

기본은 **현재 디렉터리에 해당하는 메모리 저장소와 공용 사용자 저장소(`user.shared`)**다. 색인은 메모리
루트를 통째로 훑으므로 여러 프로젝트의 기억이 한 인덱스에 같이 있고, 그중 이 둘만 보여준다. 사용자에 대한
사실은 어느 프로젝트에서나 필요하고, 다른 프로젝트의 판단은 이 프로젝트의 답이 아니어서다. `-u` 는 사용자
저장소만, `-a` 는 전체를 본다.

현재 저장소는 엔진과 같은 규칙으로 정한다(`msearch_scope.py`): 폴더 설정의 `memory.agent`,
아니면 git 저장소 루트(그 루트를 `store.json` 의 `roots` 에 가진 저장소, 없으면 루트 이름),
아니면 홈 디렉터리의 `home`. 셋 다 아니면 저장소가 없다. 어느 폴더도 `user.shared` 로 풀리지 않는다.

묻지 않으면 넓히지 않는다. 현재 폴더에 저장소가 없으면 사용자 저장소만, 현재 저장소에 아직 색인된 기억이
없으면 현재 저장소와 사용자 저장소만 보고, 결과 끝에 다른 프로젝트까지 보려면 `-a` 라고 알린다.

## 질의 언어

기억과 합의 기록은 영어로 쓰고 사용자 원문(`## Symptom` 본문, 인용)만 원래 언어로 둔다. 그래서
영어로 묻는 게 기본이다. 한글이 든 질의는 원래 질의와 함께, 작은 모델(`gpt-4.1-mini`,
`MSEARCH_TRANSLATE_MODEL` 로 바꾼다)로 옮긴 영어 질의로도 찾아 파일·절마다 높은 점수로 합친다.
번역 프롬프트에는 Rubato 가 한국어로 뜻을 정해 쓰는 낱말(사고 = thinking 등)을 적어 둔다. 원래 질의가 계속 도는 건 생 에러나 사용자 말이 `## Symptom` 에 원문 그대로 있어서다. 번역은
`<state>/query-translations.json` 에 캐시하고, 실패하거나 `MSEARCH_TRANSLATE=0` 이면 원래 질의만 쓴다.

## 합의 기록(intent)도 같이 찾는다

같은 질의로 현재 저장소에 묶인 프로젝트들의 합의 기록도 찾는다. 대상은 저장소 `store.json`
의 `roots` 각각에 있는 `intent/<id>/intent.md` 다. `-a` 면 모든 저장소의 루트를 보고, 현재 저장소가
없거나 `-u` 면 찾지 않는다(사용자 저장소엔 프로젝트 루트가 없다). 기록 형식의 정본은 work-intent 스킬이고, 여기서는 읽기만 한다.
기억 저장소와 합의 기록을 왜 나눠 보여주는지는 [작업기억과 세 축의 장기기억](../../docs/philosophy/memory.md)에 있다.

결과는 기억 랭킹에 섞지 않고 기억 출력 **뒤에** `=== 합의 기록 (intent)` 블록으로 따로 붙는다.
기억이 0건이어도 `NO RELEVANT MEMORY` 뒤에 붙는다. 기록마다 이렇게 보인다:

```
intent stock-pi-0-86-1 · 지난 기록 · fulfilled (끝난 합의) · rev 1 · 2026-10-03 갱신
  Rubato 엔진을 stock pi 0.86.1로 올린다
  Constraints: **Rubato는 98~99% 프롬프트 캐시 히트를 지향한다.** ...
  /Users/wy/Github-repos/rubato-lab/intent/stock-pi-0-86-1/intent.md
```

- 경로는 현재 폴더 안이면 상대경로, 밖이면 절대경로다.
- `fulfilled`·`abandoned`·`superseded` 는 줄머리에 `지난 기록` 이 붙는다. `superseded` 는 뒤를 이은 id 도 보인다.
- 블록 안의 어떤 줄도 `[` 로 시작하지 않는다. `[경로]` 줄은 기억 결과의 계약이고
  `reference/memory-benchmark.sh` 가 그 줄로 상위 3개를 센다.
- 범위 안 기록을 통째로 읽어 고른다. 범위 안 기록 1/3 이하에만 나오는 단어가 겹치고 의미 거리도
  가까워야 하고, 의미가 아주 가까우면 그것만으로 된다. 한 기록은 가장 맞는 절 하나로만 나온다.
- 고르기와 표시는 `##` 절 단위다. 절을 통째로 임베딩하면 조건 여럿이 한 벡터에 섞여 묽어지므로,
  목록 항목마다(긴 항목은 문장마다) 거리만 재는 조각을 따로 두고 절의 거리는 그중 가장 가까운 값을 쓴다.
  문턱 값과 그 근거는 `msearch_intent.py` 머리에 있다.
- `--json` 은 지금처럼 기억 목록만 돌려준다.

색인은 기억과 따로 둔다: 인덱스 `<MSEARCH_INDEX>_intent`, 키 `msearch:intent:channel:<채널>:`.
기억 인덱스의 프리픽스는 만들 때 고정돼 바꿀 수 없고, 한 인덱스에 섞으면 기억 랭킹과 정리
로직이 intent 를 건드린다.

## 색인은 알아서 따라온다

검색할 때마다 색인이 실제 파일과 어긋나는지 보고, 뒤처졌으면 바뀐 파일만 다시 색인한다.
메모리에 뭘 쓴 뒤의 검색은 반드시 최신을 본다 — 도구로 썼든 손으로 고쳤든 `git pull` 을 받았든
상관없다. 합의 기록도 같은 검사에 들어가고, `--index`/`--reindex` 도 둘을 함께 다룬다.

변경이 없으면 검사는 20ms 안팎이다(로컬 해시 대조만 한다). 끄려면 `MSEARCH_NO_AUTOINDEX=1`.

별도의 git 훅은 안 건다 — memory-core 가 메모리 저장소의 `post-commit` 을 자기 것으로 쓰고
매 startup 마다 재생성한다. 그 파일을 놓고 다투는 대신 상태를 본다.

## 필요한 것

| 항목 | 누가 챙기나 |
|------|------|
| Python 3.13.2 + 패키지 잠금 | `install.sh --apply` 가 `harness/msearch/.venv` 에 재현한다 |
| JDK 17 | **손으로 깐다** (`brew install openjdk@17`) |
| Redis 8.4.0 + Search 8.4.2 | `install.sh --apply` 가 6380 에 세운다. macOS 는 launchd, 다른 OS 는 Docker 컨테이너 (아래) |
| `OPENAI_API_KEY` | **손으로 넣는다** (아래) |

네 개가 다 서야 검색이 돈다. 어디까지 됐는지는 `msearch --doctor` 한 곳에서만 판정한다.

### python

정상 기준은 [`runtime.lock`](runtime.lock)에 두고, 설치기는 그 Python 버전과
[`requirements.lock`](requirements.lock)의 전체 패키지 버전이 일치하는 환경만 쓴다.
`install.sh --apply`는 머신의 전역 패키지를 재사용하지 않고 `harness/msearch/.venv`를
잠금대로 임시 경로에서 완성한 뒤 바꾼다. 설치가 끊겨 불완전한 venv가 남아도 런처는 선택하지 않는다.
다른 파이썬을 명시하려면 `MSEARCH_PYTHON`을 쓰되 `msearch --doctor`에서 잠금 일치를 확인한다.
정확한 Python patch 버전은 `uv`가 받아서 venv를 만들므로 머신의 기본 Python 버전에 기대지 않는다.

시스템 파이썬에 `pip install` 이 `externally-managed-environment` 로 거부당하는 것은
PEP 668 이다. `--break-system-packages` 로 뚫는 대신 venv 를 쓰는 이유가 그것이다.

### Redis

정상 기준은 `runtime.lock`의 **Redis 8.4.0 + Search 8.4.2**다. 이 조합에서 색인, BM25, vector,
`FT.HYBRID`를 검증했다. `redis-server --version`만 보지 말고 `INFO modules`의
`search_version`까지 확인해야 한다.

macOS 는 `redis-service.sh` 가 맡는다 (`install.sh --apply` 가 부른다. 인자 없이 부르면 계획만 말한다):

- 6380 에 맞는 서버가 이미 떠 있으면 손대지 않는다.
- 없으면 redis/redis tap 의 cask 를 `runtime.lock` 의 `REDIS_CASK_COMMIT` 에서 깐다. 그 cask 는
  arm64·x86_64 바이너리와 Search 모듈을 함께 담는다. 자동 업그레이드는 검증 전까지 하지 않는다.
- 깔린 서버와 모듈이 `otool -L` 로 링크한 Homebrew 라이브러리 중 없는 것의 formula 를 깐다.
  tap 의 지금 cask 가 아니라 바이너리를 본다 — Search 모듈은 `llvm@18` 의 libunwind 를
  링크하는데 tap 은 더 이상 그것을 적지 않아서, brew 정리로 지워지자 모듈 로드에서 죽고
  launchd 는 재시작만 되풀이했다.
- 같은 포트로 redis 를 띄우는 launchd 작업이 이미 있으면 그것을 되살리고, 없으면
  `com.keepitmello.rubato.msearch-redis` 를 만든다(데이터 `~/.rubato/msearch/redis`,
  127.0.0.1 만, 로그인 때 뜨고 죽으면 다시 뜬다).

`/opt/homebrew/etc/redis.conf` 는 쓰지 않는다. 한 머신에서 그 파일이 바이너리(8.4.0)보다 새
버전용 설정을 담고 있어 서버가 기동을 거부했다("Module Configuration detected without
loadmodule directive"). conf 는 cask 와 따로 움직여 또 어긋나니 필요한 인자만 명령줄로 준다.

다른 OS(Windows·Linux)는 `redis-service.sh` 가 공식 `redis:8.4.0` 이미지를 컨테이너 `rubato-msearch-redis` 로
127.0.0.1:6380 에 띄운다(`--restart unless-stopped`, 데이터 `~/.rubato/msearch/redis`). Docker Desktop 이 켜져 있어야 한다.
확인은 어느 쪽이든 같다:

```bash
redis-cli -p 6380 INFO server | grep redis_version       # 8.4.0
redis-cli -p 6380 INFO modules | grep search_version     # 8.4.2
redis-cli -p 6380 COMMAND INFO FT.CREATE FT.HYBRID       # 둘 다 있어야 함
```

### OPENAI_API_KEY

환경변수로 두거나 `<state>/.env` 에 `OPENAI_API_KEY=sk-...` 한 줄로 둔다.
state 경로는 `--doctor` 가 알려준다.

ChatGPT 구독의 OAuth 토큰(`~/.codex/auth.json`)으로는 안 된다 — 그 파일의
`OPENAI_API_KEY` 는 `auth_mode` 가 `chatgpt` 이면 `null` 이다. platform.openai.com 의
API 키가 따로 필요하다. 비용은 `text-embedding-3-small` 기준 100만 토큰에 $0.02 라
기억 수십 개 규모에서는 사실상 0 이다. 한글 질의 번역도 같은 키를 쓴다.

## 설정

전부 선택이고, 기본값은 rubato 메모리 레이아웃을 가리킨다.

| 변수 | 기본값 | 뜻 |
|------|--------|-----|
| `MSEARCH_ROOT` | `~/.rubato/memory/agents` | 색인 대상 루트 |
| `MSEARCH_INCLUDE` | 루트 전체 | 검색할 상대경로의 JSON 배열. 파일과 폴더를 함께 지정 |
| `MSEARCH_EXCLUDE` | 추가 제외 없음 | 제외할 상대경로 조각의 JSON 배열 |
| `MSEARCH_STATE_DIR` | `<root>/../msearch-state` | 회상 로그·`.env` 등 런타임 상태 |
| `MSEARCH_REDIS_URL` | `redis://localhost:6380` | |
| `MSEARCH_INDEX` | `msearch_idx` | RediSearch 인덱스 이름 |
| `MSEARCH_INTENT_INDEX` | `<MSEARCH_INDEX>_intent` | 합의 기록 인덱스 이름 |
| `MSEARCH_CHANNEL` | `rubato` | 논리적 이름공간. 한 redis 에 여러 코퍼스를 나눠 담을 때 |
| `MSEARCH_EMBEDDING_MODEL` | `text-embedding-3-small` | |

`ROO_MEMORY_*` 도 계속 읽는다. roo-channel 에서 넘어온 기존 설정이 그대로 살아야 하기
때문이고, 새 이름이 있으면 새 이름이 이긴다.

다른 코퍼스를 가리키려면 루트와 채널을 같이 바꾼다. 채널을 안 바꾸면 한 이름공간에
두 코퍼스가 섞인다.

```bash
MSEARCH_ROOT=~/notes MSEARCH_CHANNEL=notes msearch --index
```

## 구조

| 파일 | 역할 |
|------|------|
| `msearch` | 진입점. 백엔드가 죽어 있으면 검색 대신 진단으로 보낸다 |
| `msearch_config.py` | 모든 경로·이름 해석. 다른 파일은 여기서만 읽는다 |
| `msearch_scope.py` | 현재 폴더가 쓰는 저장소 규칙 (엔진 `memory-core/src/identity/project.ts` 와 같다) |
| `msearch_env.py` | Python·패키지가 두 잠금 파일과 일치하는지 판정한다 |
| `runtime.lock` | 검증한 Python·Java·Redis·Search 버전의 정본 |
| `redis-service.sh` | 6380 의 Redis + Search 를 세운다. macOS 는 launchd, 다른 OS 는 Docker (`install.sh --apply` 가 부른다) |
| `requirements.lock` | 검증한 Python 패키지 전체 버전의 정본 |
| `test-runtime.sh` | 설치 모드와 런처 환경 선택의 회귀 테스트 |
| `msearch_freshness.py` | 색인이 뒤처졌는지 보고 따라잡는다 |
| `msearch_intent.py` | 합의 기록(intent) 찾기·조각내기·색인·고르기·출력 블록 |
| `test_msearch_intent.py` | intent 색인·신선도·고르기·출력 계약의 테스트 (표준 라이브러리만) |
| `msearch_doctor.py` | 설치 진단 |
| `memory-index.py` | 마크다운 → 청크 → 임베딩 → Redis |
| `memory-search.py` | 하이브리드 검색과 랭킹 |

## 알아둘 것

- **검색 결과는 사용자 화면에만 뜬다.** 에이전트 컨텍스트로 자동 주입되지 않는다.
- 색인은 `.git/`, `runtime/`, 저장소의 `archive/` 를 제외한다.
- 기록의 최신성은 파일 수정 시각이 아니라 git 이력의 마지막 실질 커밋 시각에서 구한다.
  `Rubato-No-Bump-Age: true` 트레일러가 붙은 정리·망각 커밋과 과거 영어 번역 커밋은
  최신성을 갱신하지 않는다.
- 랭킹은 청크 누적 대신 문서 단위로 합산하며 frontmatter `description` 과 문서 단위
  의미 거리를 함께 반영한다. 결과에는 기록의 경과 일수(`(updated Nd ago)`)와 코드 주장은
  저장소에서 확인하라는 안내가 붙는다.
- 관련성 임계값을 못 넘으면 결과 대신 `NO RELEVANT MEMORY` 를 돌려준다. 낮은 점수의
  후보를 억지로 내놓는 대신, 없다고 말하고 호출자가 판단하게 둔다.
- 평가·벤치마크 실행이 회상 로그(`recall-log.jsonl`)를 오염시키지 않으려면
  `MSEARCH_RECALL_LOG=0` (또는 `ROO_RECALL_LOG=0`)을 준다. 엔진의 `read` 열람 기록
  (`open-log.jsonl`)도 같은 `MSEARCH_STATE_DIR` 에 쌓인다.
