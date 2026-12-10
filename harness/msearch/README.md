# msearch

에이전트 메모리를 의미 기반으로 검색한다. BM25 + 벡터 하이브리드에 한국어 조사·어미 처리와
최신성·앵커 가중치가 얹혀 있다. Node 22.13+(Rubato 앱에 든 Node 포함) 하나로 돌고, 따로 깔 것이 없다.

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
msearch --doctor [--json]      상태 진단 (--json 은 온보딩 화면이 읽는 구조)
```

`--doctor` 부터 돌리면 된다. 뭐가 없는지와 다음에 뭘 할지 알려준다.

## 스코프

기본은 **현재 디렉터리에 해당하는 메모리 저장소와 공용 사용자 저장소(`user.shared`)**다. 색인은 메모리
루트를 통째로 훑으므로 여러 프로젝트의 기억이 한 인덱스에 같이 있고, 그중 이 둘만 보여준다. 사용자에 대한
사실은 어느 프로젝트에서나 필요하고, 다른 프로젝트의 판단은 이 프로젝트의 답이 아니어서다. `-u` 는 사용자
저장소만, `-a` 는 전체를 본다.

현재 저장소는 엔진과 같은 규칙으로 정한다(`src/scope.mjs`): 폴더 설정의 `memory.agent`,
아니면 git 저장소 루트(그 루트를 `store.json` 의 `roots` 에 가진 저장소, 없으면 루트 이름),
아니면 홈 디렉터리의 `home`. 셋 다 아니면 저장소가 없다. 어느 폴더도 `user.shared` 로 풀리지 않는다.

묻지 않으면 넓히지 않는다. 현재 폴더에 저장소가 없으면 사용자 저장소만, 현재 저장소에 아직 색인된 기억이
없으면 현재 저장소와 사용자 저장소만 보고, 결과 끝에 다른 프로젝트까지 보려면 `-a` 라고 알린다.

## 질의 언어

기억과 합의 기록은 영어로 쓰고 사용자 원문(`## Symptom` 본문, 인용)만 원래 언어로 둔다. 그래서
영어로 묻는 게 기본이다. 한글이 든 질의는 원래 질의와 함께, 작은 모델(`gpt-6-luna`,
`MSEARCH_TRANSLATE_MODEL` 로 바꾼다)로 옮긴 영어 질의로도 찾아 파일마다 더 나은 쪽으로 합친다.
번역 프롬프트에는 Rubato 가 한국어로 뜻을 정해 쓰는 낱말(사고 = thinking 등)을 적어 둔다. 원래 질의가 계속 도는 건 생 에러나 사용자 말이 `## Symptom` 에 원문 그대로 있어서다. 번역은
`<state>/query-translations.json` 에 캐시하고, 실패하거나 `MSEARCH_TRANSLATE=0` 이면 원래 질의만 쓴다.
프롬프트의 정본은 `src/translate-prompt.mjs` 하나다 — Rubato AI 게이트웨이도 이 파일을 가져다 쓴다.

번역과 원문 질의의 임베딩은 동시에 띄우고, 질의 임베딩도 색인 DB 에 캐시한다. 같은 질의를 다시 찾으면
네트워크를 타지 않는다.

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
  문턱 값과 그 근거는 `src/intent.mjs` 머리에 있다.
- `--json` 은 지금처럼 기억 목록만 돌려준다.

색인은 기억과 같은 DB 의 다른 테이블(`intent_chunks`)에 둔다. 한 테이블에 섞으면 기억 랭킹과 정리
로직이 intent 를 건드린다.

## 색인은 알아서 따라온다

검색할 때마다 색인이 실제 파일과 어긋나는지 보고, 뒤처졌으면 바뀐 파일만 다시 색인한다.
메모리에 뭘 쓴 뒤의 검색은 반드시 최신을 본다 — 도구로 썼든 손으로 고쳤든 `git pull` 을 받았든
상관없다. 합의 기록도 같은 검사에 들어가고, `--index`/`--reindex` 도 둘을 함께 다룬다. 처음 검색이
색인을 통째로 만든다(이 Mac 의 573개 파일·2283조각에 14초 안팎).

변경이 없으면 검사는 수십 ms 다(파일 크기·수정 시각이 같으면 내용을 다시 해시하지 않는다).
끄려면 `MSEARCH_NO_AUTOINDEX=1`.

같은 글의 임베딩은 한 번만 받는다. 조각마다 입력의 해시로 캐시해 두니 `--reindex` 나 한 절만 고친 파일은
바뀐 조각만 보낸다. 임베딩을 못 받은 파일(오프라인, 게이트웨이 한도)은 어휘 검색에는 바로 들어가고,
벡터는 15분 뒤 다음 검색이 다시 시도한다.

별도의 git 훅은 안 건다 — memory-core 가 메모리 저장소의 `post-commit` 을 자기 것으로 쓰고
매 startup 마다 재생성한다. 그 파일을 놓고 다투는 대신 상태를 본다.

## 필요한 것

| 항목 | 누가 챙기나 |
|------|------|
| Node 22.13+ (`node:sqlite`, FTS5) | Rubato 앱에 들어 있다. 셸의 `msearch` 는 PATH 의 `node` 가 낮으면 앱의 Node 를 쓴다 |
| 임베딩·번역 | `OPENAI_API_KEY` 가 있으면 OpenAI 로 직접, 없으면 Rubato AI 게이트웨이로 알아서 간다 |

Docker, Redis, JDK, Python 은 쓰지 않는다. 기억 파일과 색인 DB 는 이 컴퓨터를 떠나지 않고,
나가는 것은 임베딩할 글 조각과 짧은 검색 질의뿐이다. 어디까지 됐는지는 `msearch --doctor` 한 곳에서만 판정한다.

### 내 OpenAI 키를 쓰려면

환경변수로 두거나 `<state>/.env` 에 `OPENAI_API_KEY=sk-...` 한 줄로 둔다. state 경로는 `--doctor` 가
알려준다. 키가 있으면 게이트웨이는 쓰지 않는다. ChatGPT 구독의 OAuth 토큰(`~/.codex/auth.json`)으로는
안 된다 — platform.openai.com 의 API 키가 따로 필요하다. 비용은 `text-embedding-3-small` 기준
100만 토큰에 $0.02 라 기억 수천 조각 규모에서도 사실상 0 이다.

## 설정

전부 선택이고, 기본값은 rubato 메모리 레이아웃을 가리킨다.

| 변수 | 기본값 | 뜻 |
|------|--------|-----|
| `MSEARCH_ROOT` | `~/.rubato/memory/agents` | 색인 대상 루트 |
| `MSEARCH_INCLUDE` | 루트 전체 | 검색할 상대경로의 JSON 배열. 파일과 폴더를 함께 지정 |
| `MSEARCH_EXCLUDE` | 추가 제외 없음 | 제외할 상대경로 조각의 JSON 배열 |
| `MSEARCH_STATE_DIR` | `<root>/../msearch-state` | 색인 DB·회상 로그·`.env`·번역 캐시 |
| `MSEARCH_DB` | `<state>/msearch-<채널>.sqlite` | 색인 SQLite 파일 |
| `MSEARCH_CHANNEL` | `rubato` | 논리적 이름공간. 채널마다 DB 파일이 따로 선다 |
| `MSEARCH_INDEX` | `msearch_idx` | 진단에 보이는 이름 |
| `MSEARCH_EMBEDDING_MODEL` | `text-embedding-3-small` | |
| `MSEARCH_TRANSLATE_MODEL` | `gpt-6-luna` | 한글 질의를 영어로 옮기는 모델 |
| `MSEARCH_ROUTE` | `~/.rubato/rubato.jsonc` `memory.search.route` | 검색 경로 (`gateway` · `codex` · `openai`). `codex` 는 번역·리랭킹을 Codex 구독으로 먼저 호출하고 실패 시 키·게이트웨이로 폴백 |
| `MSEARCH_RERANK` | `1` (켜짐) | 선택적 경량 리랭킹 (`0`/`off`로 끄기) |
| `MSEARCH_RERANK_MODEL` | `gpt-6-luna` | 애매·복합 질의 상위 15개 후보 재정렬 모델 |
| `RUBATO_AI_GATEWAY_URL` | `https://rubato-ai-gateway.keepitmello.workers.dev` | 키가 없을 때 쓰는 게이트웨이 |
| `MSEARCH_NODE` | PATH 의 `node` | 셸 래퍼가 쓸 Node |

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
| `msearch` | 셸 진입점. node:sqlite 가 있는 Node 를 골라 `msearch.mjs` 를 부른다 |
| `msearch.mjs` | 크로스플랫폼 진입점. 다른 Node 코드가 부를 때 쓰는 `resolveMsearchExec` 도 여기 있다 |
| `src/config.mjs` | 모든 경로·이름 해석. 다른 파일은 여기서만 읽는다 |
| `src/scope.mjs` | 현재 폴더가 쓰는 저장소 규칙 (엔진 `memory-core/src/identity/project.ts` 와 같다) |
| `src/corpus.mjs` | 색인 대상 파일 목록과 이름·지문 |
| `src/chunk.mjs` | 마크다운 → 조각, 증상 원문 줄 |
| `src/git-age.mjs` | git 이력의 마지막 실질 커밋 시각 |
| `src/store.mjs` | SQLite 스키마: 조각·FTS5·벡터·임베딩 캐시 |
| `src/indexer.mjs` | 조각 → 임베딩 → DB, 신선도 검사 |
| `src/query.mjs` | 질의 낱말·앵커·불용어 |
| `src/search.mjs` | 하이브리드 검색과 랭킹, 관련성 문턱, 출력 |
| `src/intent.mjs` | 합의 기록(intent) 찾기·조각내기·색인·고르기·출력 블록 |
| `src/ai.mjs` | 임베딩·번역 호출. 내 키면 OpenAI, 없으면 게이트웨이 |
| `src/rerank-prompt.mjs` | 리스트와이즈 리랭킹 프롬프트·요청·파서의 정본 (게이트웨이도 쓴다) |
| `src/rerank.mjs` | 선택적 리랭킹 발동 조건과 폴백 |
| `src/translate-prompt.mjs` | 번역 프롬프트와 요청 모양의 정본 (게이트웨이도 쓴다) |
| `src/translate.mjs` | 한글 질의의 영어 표현과 그 캐시 |
| `src/doctor.mjs` | 진단 (`doctorReport` 는 온보딩이 직접 부를 수 있다) |
| `src/cli.mjs` | 검색·색인 명령 |
| `test/` | `node --test test/` |

## 랭킹이 보는 것

- 어휘: FTS5 BM25 로 후보를 모은다. 색인은 조각의 낱말을 한 번씩만 넣는다(같은 낱말을 여러 번 쓴 긴
  기록이 BM25 를 독차지하지 않게). 한글 질의 낱말은 조사·어미를 떼고 앞부분 일치로 찾아 "검색" 이
  "검색하면" 에 걸린다. 4자 이상 한글 단서는 한 글자 다른 낱말까지 본다.
- 의미: 모든 조각과 정확한 코사인 거리를 잰다(근사 이웃이 아니다). FT.HYBRID 와 같은 RRF(상위 20,
  상수 30)로 어휘와 의미 순위를 섞는다.
- 증상 원문: `## Symptom` 의 줄마다 따로 임베딩해 원래 질의와 잰다. 한 줄이 아주 가깝고(0.45 이하) 다른
  어느 기록의 증상보다 분명히 가까우면 "전에 같은 말을 했다" 로 보고 글자 그대로 일치만큼 믿는다.
- 기록의 최신성은 파일 수정 시각이 아니라 git 이력의 마지막 실질 커밋 시각에서 구한다.
  `Rubato-No-Bump-Age: true` 트레일러가 붙은 정리·망각 커밋과 과거 영어 번역 커밋은
  최신성을 갱신하지 않는다.
- **순위 감쇠:** 보관함(`archive/`)은 색인·검색에서 빼지 않고 강한 감쇠(`-3.2`)와 `[archived]` 표시를 붙인다. 일반 참고·노트 메모는 30일 이후 부드럽게 감쇠하되, 명시적 결정·규칙(`decisions/`, `constraints/`, `working-style/`, `preferences/`, `system/`)은 나이로 감쇠하지 않는다.
- **관찰 사실 vs 추론 분리:** `(추론)`·`[inferred]`·`certainty: inferred`·`observations/` 등 추론 기록은 `-2.4` 페널티와 `[inferred]` 표시를 붙여 같은 주제의 사실·규칙보다 아래에 놓는다.
- **선택적 경량 리랭킹:** 원문·증상 일치가 확실한 질의는 1차 하이브리드 결과를 바로 돌려주고, 바꿔 말하기·복합·경계선 질의에서만 상위 15개 후보(120자 요약)를 `gpt-6-luna`로 1회 재정렬·기권 판정한다. 오프라인이거나 호출이 실패하면 1차 하이브리드 결과로 자동 폴백한다.
- 랭킹은 문서 단위로 한 자리씩이며 frontmatter `description` 과 문서 단위 의미 거리를 함께 반영한다.
  결과에는 기록의 경과 일수(`(updated Nd ago)`)와 코드 주장은 저장소에서 확인하라는 안내가 붙는다.
- 관련성 임계값을 못 넘으면 결과 대신 `NO RELEVANT MEMORY` 를 돌려준다. 낮은 점수의
  후보를 억지로 내놓는 대신, 없다고 말하고 호출자가 판단하게 둔다.

## 알아둘 것

- **검색 결과는 사용자 화면에만 뜬다.** 에이전트 컨텍스트로 자동 주입되지 않는다.
- 색인은 `.git/`, `runtime/`, `backups/` 를 제외한다(`archive/` 는 순위 감쇠로 유지).
- 평가·벤치마크 실행이 회상 로그(`recall-log.jsonl`)를 오염시키지 않으려면
  `MSEARCH_RECALL_LOG=0` (또는 `ROO_RECALL_LOG=0`)을 준다. 엔진의 `read` 열람 기록
  (`open-log.jsonl`)도 같은 `MSEARCH_STATE_DIR` 에 쌓인다.
