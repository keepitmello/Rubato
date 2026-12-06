# Rubato Companion Common Engine & External Channel Architecture

- **상태:** 설계 확정 (구현 대기)
- **작성일:** 2026-12-06
- **운영 규모:** 1인 로컬 데스크톱 앱(macOS · Windows · Linux), 컴패니언별 소수 외부 채널(1~3개)
- **대상 영역:** `harness/companion/`, `harness/prompts/companion/`, `harness/pi-runtime/features/companion-home/`, `harness/pi-server/src/`, `harness/t3-integration/`
- **관련 철학 문서:** [`docs/philosophy/segno.md`](../philosophy/segno.md), [`docs/philosophy/memory.md`](../philosophy/memory.md), [`docs/review-principles.md`](../review-principles.md)

---

## 1. 배경과 목표

현재 루바토(`harness/companion/`)는 컴패니언의 저장소와 관제 뼈대(`inbox.mjs`, `control-tower.mjs`, `dream/`, `reply-targets.mjs`, `messenger/`, `companion.mjs`)를 갖추고 있다. 실전 장기 운영 감사(일평균 사용자 지적 `78.9건/일 · 65.0%` → 구조 개편·도구 가드 후 `17.9%`)와 코드 점검에서 확인된 핵심 빈칸은 다섯 가지다.

1. **채널 종속과 타입 없는 경계:** `reply-targets.mjs`는 특정 데몬의 Unix 소켓 하나에 고정돼 있고, 인바운드는 외부 데몬이 `inbox.sqlite`·`wake.jsonl`에 자유 텍스트를 직접 쓴 뒤 공개 코어(`pi-runtime/features/session-link/message.mjs`)가 이를 정규식으로 재파싱한다.
2. **인박스 수명주기 부재와 동시성 결함:** `inbox.mjs`는 메시지 1건 = 항목 1건 구조이며, 중복 체크가 트랜잭션 밖에 있고 `MAX(seq)+1`로 ID를 생성해 동시 쓰기 경합과 덮어쓰기 위험이 있다.
3. **컨텍스트 오염과 메모리 비효율:** `reply` 도구 스키마가 설정의 방 목록을 동적 삽입해 프롬프트 캐시를 깨뜨리고, 구 별칭(`registerWithLegacyNames`)이 도구 목록을 중복시킨다. `control-tower.mjs`는 비긴급 인박스 깨우기도 진행 중 턴에 끼어들게 하고, 매 하트비트마다 세션 JSONL 전체를 메모리에 올린다(`lastUserMessageAt`). 코어의 `source-clues.mjs`에는 개인 도메인 휴리스틱이 남아 있다.
4. **인증 중복과 송신 관문 공백:** 외부 데몬이 루바토 인증 풀 밖에서 분류 모델을 따로 호출하다 계정 불일치·홀드 계정으로 silent fail-open 장애가 발생했다. 외부 발송은 코어 가드·승인·미디어 보정을 거치지 않으며, 1:1 봇이 꺼지면 앱 패널이 승인 대기 항목(`held`)을 전부 숨긴다.
5. **야간 `dream` 무음 실패와 프롬프트 불일치:** `dream.mjs`는 시작 직후 `lastAttemptDate`를 쓰고 최종 상태는 `finally`에만 기록해, 워커 OOM 크래시 시 2시간 락 고착과 장기간 무음 중단이 발생한다. 번들 `companion.pi.md`는 "바깥 발송 길이 없다"고 적어 도구와 모순되고, 기존 개인화 `prompt/companion.md`에는 번들 변경 리뷰 카드가 뜨지 않는다.

### 목표

- **모든 입출구 경계는 코드가 소유한 타입드 계약으로, 자연어는 중앙의 판단과 관계에만 남긴다.**
- 1인 로컬 앱 규모에 맞는 단순한 구조로 **메신저 무관·도메인 무관 공통 컴패니언 엔진**을 구축한다.
- 시스템 프롬프트·도구·깨우기·송신 가드·기억 전 창구에서 **컨텍스트 오염과 노이즈를 최소화**한다.
- **새 도구 0개, 새 스킬 0개, 최소 테이블(3개)**로 유지보수 면적을 작게 유지한다.

### 비목표 (Non-Goals)

- 특정 메신저의 비공식 프로토콜(예: Telegram MTProto)이나 업종별 계산·DB 대조 로직을 코어에 넣지 않는다.
- 기존 사용자 개인 컴패니언 홈(`prompt/*`, `memory/*`)을 업데이트 시 자동으로 덮어쓰지 않는다.
- 분산 메시징 브로커, 기업용 IAM 권한 엔진, 파트별 부분 전송 재개 상태 기계 등 1인 로컬 앱 규모를 넘는 장치는 도입하지 않는다.

---

## 2. 설계 원칙 및 불변식

1. **사전 추론 정렬 + 기계적 강제:** 반복 실수는 프롬프트 경고 문구를 늘리지 않고, 추론 전 단계(깨우기·항목 조회)에 필요한 사실(권한 등급·정본 포인터·눈높이)을 건네고 발송·쓰기 경계에서 코드로 차단한다.
2. **엔진은 코어, 규칙은 컴패니언 홈:** 코어는 계약·상태 전이·예산·가드 집행만 맡고, 방 목록·눈높이·권한 규칙·정본 경로·로컬 검증 훅은 모두 각 컴패니언 홈에 선언적으로 둔다.
3. **신뢰 경계와 권한 불변식:**
   - 소유자 미러(앱 채팅, 페어링된 1:1 봇)와 외부 업무 채널(그룹방, 외부 DM, 슬랙, 이메일)의 신뢰 등급을 분리한다.
   - **외부 메시지나 분류 모델은 절대 권한 등급(`tier`)을 부여하거나 상승시킬 수 없다.** 권한은 컴패니언이 선언한 작업 종류와 홈 정책을 코어가 결정론으로 판정한다.
   - **소유자 발신 여부(`isOwner`)는 어댑터 플래그가 아니라 코어가 설정된 계정 바인딩으로 판정**한다.
   - 외부 원문은 신뢰 헤더와 분리해 데이터 경계로 격리하고, 외부 발송 가드는 **100% Fail-Closed**로 동작한다.
4. **컨텍스트 위생과 프롬프트 캐시 안정성:** 정적 접두사(`soul`, `user`, `companion`, `MEMORY.md`)는 컨텍스트 창 동안 고정하고, 모든 도구 스키마는 설정 변화와 무관하게 바이트 단위로 정적이어야 한다.
5. **4조합 × 3OS 일관성:** Native Rubato / AGY ACP × 일반 스레드 / 컴패니언 4조합과 macOS / Windows / Linux 모두에서 동작한다. 코어 계약에 Unix 소켓 전용 경로나 필수 POSIX 심링크를 두지 않으며, `pi-runtime/features/companion-home/`의 기존 git 심링크 5개(`mode 120000`)를 제거한다.
6. **페르소나 순수 보존:** `soul.md`의 성격·감각·관계 서사는 그대로 유지하며 업무·도구·검증 규칙을 섞지 않는다.

---

## 3. 전체 아키텍처

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ External Channel Adapters (Out-of-process clients — 모델 호출 0 · 인박스 직접 쓰기 0) │
│  [Telegram MTProto]   [Slack]   [Discord]   [Email]   [Webhook]                     │
│   · 소스 커서/저널 유지 · 전송 전용 · 루프백 HTTP 클라이언트(리슨 서버 불필요)         │
└───────────────┬─────────────────────────────────────────────────────────▲───────────┘
                │ POST /v1/events · POST /v1/results                      │ GET /v1/dispatch
                ▼                                                         │ (Outbound Poll)
┌─────────────────────────────────────────────────────────────────────────┴───────────┐
│ Rubato Engine (pi-server)                                                           │
│                                                                                     │
│  ┌────────────────────────────────────┐   ┌──────────────────────────────────────┐  │
│  │ channel-hub (per-companion worker) │   │ Light Model Helper (auth-pool 재사용) │  │
│  │  · Authenticated Loopback HTTP     │◄─►│  · 도구 0 · 대화 이력 0 · 3s 타임아웃 │  │
│  │  · L1 결정론 필터 + L2 경량 분류    │   │  · 테스트 시 분류 함수 DI 주입        │  │
│  │  · 인박스 단일 라이터 (SQLite)     │   └──────────────────────────────────────┘  │
│  │  · 시계 3분리 스위퍼 (만료/재검토)  │                                             │
│  │  · 단일 송신 관문 (Outbox + Guard) │──► Supervised Child Processes               │
│  └────────────────┬───────────────────┘    (dream 추출·ffmpeg·로컬 검증 훅)          │
│                   ▼                                                                 │
│  ┌───────────────────────────────────────────────────────────────────────────────┐  │
│  │ control-tower (세션 유지·하트비트·긴급 전용 steer·HEALTH 경보)                  │  │
│  │ messenger (소유자 1:1 미러·승인 카드 UI) · companion-dream (오케스트레이터)     │  │
│  └────────────────┬──────────────────────────────────────────────────────────────┘  │
│                   ▼                                                                 │
│  ┌───────────────────────────────────────────────────────────────────────────────┐  │
│  │ Companion Session (Native / AGY ACP — 기존 companion-home 도구 그대로 유지)    │  │
│  │  · 정적 도구: reply · inbox_list/get/update/add · companion_search · read      │  │
│  │  · 외부 발송과 인박스 변경은 엔진 연결(session-link)을 통해 hub로 위임          │  │
│  └───────────────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

### 프로세스·스레드 경계

- **`channel-hub` (컴패니언별 상주 워커):** 기존 `resident-services.mjs` + `companion-claim.mjs` 구조를 그대로 재사용해 컴패니언 간 환경·장애 격리를 유지한다. 인박스 SQLite의 단일 라이터이자 채널 입출구 관문으로, 짧은 트랜잭션과 HTTP 조율만 수행한다.
- **무거운 작업은 자식 프로세스:** Node 워커 스레드의 힙 한도는 외부 `Buffer` 메모리를 막지 못하므로, `dream` 전체 파이프라인(트랜스크립트 추출·스냅샷 포함), 미디어 변환(`ffmpeg`), 선택적 로컬 검증 훅(`preSendHook`)은 감독되는 자식 프로세스로 실행한다.
- **기존 워커 메모리 누수 제거:** `control-tower.mjs`의 `lastUserMessageAt`과 `boundaryReader`가 세션 파일 전체를 읽지 않도록 고정 청크 역방향 테일 읽기로 교체한다.

### 소유자 미러 vs 외부 업무 채널

| 채널 유형 | 예시 | `isOwner` | 인박스 접수원 | 송신 가드·승인 |
|---|---|---|---|---|
| **Owner Mirror** | 앱 채팅, 페어링된 1:1 봇(`messenger/`) | `true` (코어 파생) | 미적용 | 미적용 |
| **External Work Channel** | 그룹방, 외부 DM, 슬랙, 이메일 | `false` | **필수 적용** | **필수 적용** |

- 1:1 봇이 그룹방에 보내는 외부 답장도 공통 송신 관문을 거치며, 앱 승인 패널은 **1:1 봇이 꺼져 있어도** 모든 채널의 보류(`held`) 카드를 표시한다.

---

## 4. Layer 1 — 범용 외부 채널 계약 (`channel.v1`)

코어에는 **인증된 루프백 HTTP 프로토콜 1개**만 둔다. 어댑터는 서버를 열지 않고 클라이언트로만 요청한다.

- **내구성 역할 분담:** 인바운드는 어댑터의 소스 커서(푸시형은 어댑터 로컬 저널)가, 아웃바운드는 코어의 `outbox` 테이블이 버퍼링한다. 코어에 별도 `events.jsonl` 폴백이나 소켓·웹훅·CLI 드라이버를 두지 않는다.
- **보안 (`session-mcp.mjs` 패턴 재사용):** `channel-hub`가 `127.0.0.1` 임시 포트에 바인딩하고 `<home>/channels/endpoint.json`에 URL을 기록한다. 어댑터별 capability-scoped bearer token(`timingSafeEqual`, 호스트·본문 크기 제한, Windows ACL 제한)으로 컴패니언과 채널 계정을 바인딩한다. 내장 1:1 봇은 같은 핸들러를 인프로세스로 호출한다.

### 엔드포인트 3개

| 메서드·경로 | 방향 | 역할 |
|---|---|---|
| `POST /v1/events` | 어댑터 → 코어 | 배치 이벤트 전달(최대 100건/1MB). DB 커밋 후 영수증(`accepted \| duplicate \| urgent-woken`) 반환. 어댑터는 영수증 확인 후에만 커서를 전진한다. |
| `GET /v1/dispatch?wait=25` | 어댑터 ← 코어 | 대기 중인 아웃박스 발송 의도(`outboxId` 포함) 수신. |
| `POST /v1/results` | 어댑터 → 코어 | 발송 결과(`sent \| failed \| unknown`, `msgIds`, `error?`) 보고. |

- 어댑터 헬스는 별도 엔드포인트 없이 **마지막 요청 시각과 오류율**로 코어가 자동 판정한다.

### 표준 Inbound Event (`v1`)

```json
{
  "v": 1,
  "eventKey": "tg:work-acct:-100123456:9021:v1",
  "kind": "message",
  "room": { "id": "-100123456", "title": "Partner Operations", "kind": "group", "topicId": null },
  "sender": { "id": "u_9912", "name": "Alex", "handle": "@alex" },
  "message": {
    "id": "9021",
    "text": "Fixed IP for webhook allowlist?",
    "replyToMsgId": null,
    "threadKey": "9021",
    "mentions": ["u_owner"],
    "attachments": [{ "kind": "image", "path": "/abs/path/file.jpg", "mime": "image/jpeg", "bytes": 48120 }],
    "sentAt": "2026-12-06T01:30:00.000Z"
  }
}
```

- `kind`: `message | edit | delete | reaction | observed`(소유자 본인 발신 등).
- `eventKey`: `(channel, accountId, roomId, msgId, revision)` 조합으로 전역 고유성을 보장한다.
- `isOwner`·`mentionsOwner`는 코어가 `channels.jsonc`의 소유자 계정 바인딩으로 파생한다.

---

## 5. Layer 2 — 의무 기반 인박스, 2계층 접수원 & 권한 3등급

### 5.1 최소 스키마 (`inbox.sqlite` — 3개 테이블)

모든 쓰기는 `BEGIN IMMEDIATE` 트랜잭션, `AUTOINCREMENT` ID, 리비전 체크로 동시성 경합과 덮어쓰기를 막는다.

1. **`items` (의무/스레드 단위, 기존 테이블 확장):**
   - 추가 컬럼: `channel`, `room_id`, `thread_key`, `class` (`info | act | urgent`), `done_condition`, `waiting_on`, `revisit_at`, `expires_at`, `protected` (`0 | 1`), `rev` (`INTEGER DEFAULT 1`), `last_event_at`.
   - 상태: `needs-triage | open | in-progress | waiting | done | dropped | expired`. `info` 항목은 `open` 카운트에서 제외한다.
   - `source_ref`는 레거시 중복 호환용으로 유지하고, `INBOX_SOURCES`의 `'telegram'` 하드코딩을 `'channel:<id>'`로 일반화한다.
2. **`item_events` (개별 메시지·회신 이력 + 영구 중복 차단):**
   - 컬럼: `seq`, `event_key TEXT UNIQUE`, `item_id`, `kind`, `actor`, `excerpt`, `at`.
   - 보관 기한이 지난 본문은 `excerpt`만 `NULL`로 비우고 `event_key` 행은 유지해 별도 tombstone 테이블 없이 오래된 메시지 재유입을 영구 차단한다.
3. **`outbox` (모든 외부 발송 의도와 승인·전송 상태):**
   - 컬럼: `outbox_id TEXT PRIMARY KEY`, `item_id`, `channel`, `room_id`, `alias`, `op`, `content_hash`, `payload_json`, `approval_state`, `delivery_state` (`queued | held | dispatching | sent | failed | unknown`), `created_at`, `updated_at`.

### 5.2 2계층 접수원(Triage)

1. **Stage 1 — 결정론 라우팅 (모델 호출 0회)**
   - `event_key` 중복 즉시 흡수.
   - **소유자 본인 발신(`observed`):** 새 항목을 열지 않고 같은 방/스레드 항목에 회신 이벤트를 기록. 완료 조건이 "답변"이고 되묻기·보류가 아니면 자동 종결(H6).
   - **긴급 우회(H4):** 홈 정책의 `urgentPatterns`(제외 패턴 포함) 매칭 시 분류 대기열과 30초 병합 창을 우회해 즉시 커밋 + `urgent` 깨우기.
   - **신뢰 담당자 승인 보존(H5) vs 단순 추임새 차단:** 멘션 전용 방에서 신뢰 담당자·소유자의 짧은 승인 답장(`네`, `ok`)은 보존하고, 단순 추임새·감사는 무시하거나 기존 스레드 이벤트로만 붙인다.
2. **Stage 2 — 경량 모델 분류기 (타임아웃 3s)**
   - 루바토 `auth-pool`의 경량 모델을 도구 0·대화 이력 0 헬퍼로 호출한다(단위 테스트는 분류 함수 DI 주입).
   - 출력은 `{ class: "info|act|urgent", title, joinItem?, closesItem?, recoveryOf?, doneCondition? }`로 제한하며 **절대 `tier`를 출력하지 않는다.**
   - 분류 실패·타임아웃 시 이벤트를 `needs-triage`로 보관하고 헬스 원장에 단일 장애를 기록한다(무음 무시 금지, 깨우기 폭풍 금지).
3. **Stage 3 — 결정론 수용 검증 (H3/H6)**
   - `closesItem`은 대상이 존재하고 **같은 `room_id`**, `protected === 0`, `lead_session_id IS NULL`일 때만 허용한다.
   - `joinItem`이 다른 방이면 병합하지 않고 독립 항목을 열어 상호 참조만 남긴다.

### 5.3 시계 3분리 스위퍼 (`channel-hub` 주기 실행, 모델 호출 0회)

미해결 의무를 기한만으로 자동 삭제하지 않는다.

| 시계 | 대상 | 동작 |
|---|---|---|
| **관련성 만료 (`expires_at`)** | `info` 알림, 복구 완료 알림 | 기한 경과 시 `expired`로 자동 정리 |
| **재검토 시한 (`revisit_at`)** | `waiting` · 오래된 `act` | 자동 삭제 금지. 다음 요약에 "재검토 필요"로 1회 표시 |
| **본문 정리 (retention)** | 닫힌 오래된 이벤트 | `item_events.excerpt`만 비우고 `event_key` 유지 |

- `lead_session_id != NULL` 또는 `protected = 1` 항목은 모든 자동 만료에서 영구 제외한다.

### 5.4 권한 3등급 (`channels.jsonc`)

새 컴패니언은 기본 `tier3_user`로 시작해 사용자가 신뢰에 따라 열어 준다. `reply(to, op, ...)` 호출 시 코어가 `(room, op)` 정책으로 결정론 판정한다.

| 등급 | 의미 | 코어 집행 동작 |
|---|---|---|
| **`tier1_auto`** | 자동 완결 | 결정론·눈높이 가드 통과 후 즉시 발송 |
| **`tier2_delegate`** | 담당자 먼저 확인 | 인박스·항목 카드에 담당자 방(`delegateRoom`)을 표시. 담당자 방 문의는 허용된 자동 발송, 파트너 방 최종 발송은 방 정책(승인 또는 허용 규칙)을 따름 |
| **`tier3_user`** | 사용자 승인 필수 | `held`로 보류하고 앱/1:1 봇 승인 카드 생성. 소유자 승인 전까지 발송 불가 |

- **승인 해시 바인딩:** 정규화 이후 계산한 **`SHA-256(정규화 본문 + 첨부 바이트 + 대상 방)`** 1개 해시에 승인을 묶는다. 문안·첨부·대상이 바뀌면 자동 무효화되고, 권한 철회는 발송 직전에도 즉시 적용된다.

---

## 6. Layer 3 — 단일 송신 관문 & 컨텍스트 위생

### 6.1 깨우기 및 항목 조회 (사전 추론 정렬)

- **코어 타입드 깨우기 (`INBOX`):** DB 행에서 직접 렌더링한다(어댑터 자유 텍스트 복사 및 정규식 파싱 제거).
  - 신뢰 헤더: 항목 ID, 긴급도, 방 별칭, **해당 방 기본 권한 등급**, **관련 정본 포인터(`see canon:<id>`)**.
  - 외부 원문: 항목당 140자, 깨우기당 최대 8건, 데이터 경계 태그로 격리.
  - **긴급(`urgent`)만 진행 중 턴에 끼어들고(`steer`)**, 일반 깨우기는 30초 병합 + 시간당 예산 내에서 유휴 시 전달. 변경 없는 카운터는 생략한다.
  - **멱등 깨우기 ID:** `inbox:<itemId>:<rev>`를 `session-link.wake({ messageId })`에 전달하고, `session-link.channel()`도 호출자 `messageId`를 수용하도록 수정한다.
- **항목 열기(`inbox_get`):** 이 시점에 해당 방의 짧은 눈높이 카드와 최근 스레드 발췌를 함께 반환해, 모델이 초안을 쓰기 전에 올바른 눈높이와 권한으로 추론하게 한다.
- **목록 출력 축소(`inbox_list`):** 기본 필터를 "내가 볼 것" 15줄 1행 요약으로 제한한다.

### 6.2 발송 파이프라인 (`reply(to=alias)` → `sessionLink.channelSend` → `channel-hub`)

`reply` 도구는 정적 스키마(`to`, `text`, `files`, `item?`, `op?`, `mode?: send|draft`, `keepOpen?`)만 노출하고 실행을 `channel-hub`에 위임한다. Native와 AGY ACP 모두 같은 핸들러를 탄다.

```text
reply(to, op, text, files, item?)
  ├─ 1. 별칭·정책 해석 (미등록 별칭은 사용 가능한 별칭 목록과 함께 거부)
  ├─ 2. 미디어·마크업 정규화
  │     · silentMp4NeedsAudio=true & 오디오 0트랙 → 자식 프로세스(ffmpeg -c:v copy)로 무음 AAC 부여
  │     · 변환 실패/ffmpeg 미설치 시 원본 강행 금지 → 문서 첨부 전환 또는 보류(실패 보고)
  ├─ 3. SHA-256 해시 계산 → outbox 행 기록
  ├─ 4. 결정론 가드 (0ms, Fail-Closed)
  │     · 금지어 · 내부 식별자(절대 경로/세션 ID/항목 ID/도구명) 차단
  │     · audience별 형식·길이 규칙 · 첨부 반출 허용 여부
  │     · 재문의 방지(마지막 질문 뒤 상대가 이미 답했으면 안내 후 중단)
  ├─ 5. 선택적 확장 검사 (해당 방에 선언된 경우만, Fail-Closed)
  │     · 로컬 검증 훅(preSendHook: 자식 프로세스, 2s 타임아웃, {ok|fixes|hold}, 무음 수정 금지)
  │     · 교차 모델 검사 (Light Model Helper, 고위험 방 한정)
  ├─ 6. 권한 집행 (auto → 전송 / tier3 → 승인 카드 보류)
  └─ 7. 결과 처리
        · 전송 상태: queued → dispatching → sent | failed | unknown
        · unknown(원격 수락 후 응답 전 단절)은 자동 재시도 금지 — 방 확인 안내
        · sent 확정 시 연결된 item의 완료 조건이 "답변"이고 keepOpen/질문이 아닐 때만 done 종결
```

- **응답 최소화:** 성공 시 1줄(`Sent to ops (#8812). S-41 → done.`), 거부 시 수정 사항 1~2줄과 해당 방 눈높이 1줄만 반환한다.
- **우회 방지 경계:** 어댑터는 코어 `outbox` 발송만 처리하고 사용자 수동 CLI 자격 증명은 컴패니언 환경과 분리한다. 같은 OS 계정의 셸 도구가 열려 있는 한 완전한 샌드박스는 아니므로, 코어가 강제하는 경계는 `reply`/아웃박스와 설정 API로 명확히 둔다.

---

## 7. Layer 4 — 정본 참조, 망각 위생 & `dream` 신뢰성

### 7.1 기억·현황판 역할 분리

기존 `companion-records` 스킬과 `dream.md`의 강점(5,000자 `memoryGuard`, 보호 인용, 영역 정본 `memory/work/`, 오답노트 금지)을 유지하고 겹치는 역할만 정리한다.

| 저장소 | 단일 책임 | 제어 방식 |
|---|---|---|
| `prompt/soul.md` | 성격·감각·말투·관계의 결 | 사용자 승인만. 업무·도구 규칙 금지 |
| `prompt/user.md` | 현재 사용자 프로필·소통 선 | 사용자 승인. 외부 방 말투 규칙 제외 |
| `prompt/companion.md` | 운영 판단 분기 단일 정본 (목표 ≤ 4–6KB) | 번들 + 사용자 커스텀(변경 시 리뷰 카드) |
| `memory/MEMORY.md` | 장기 일·도메인 뼈대 + 정본 포인터 + 관계 정수 + 날짜 태그 임시 맥락 | 기존 `memoryGuard` 유지 + **임시 섹션의 날짜 태그 줄만 코드가 7일 후 `memory/archive/`로 이동** |
| **작업 현황 (DB 투영)** | 열린 의무·대기 건·마감 | `inbox.sqlite`에서 동적 투영(recall 턴·`inbox_list`·`dream` plan). `memory/` 파일 미생성으로 검색·git 오염 방지 |
| `memory/status.md` | 대화 온도·초점 등 DB 밖의 짧은 정성 메모 (~1.5KB) | 수면/대화 중 갱신. 인박스 항목 중복 기재 금지. 기존 파일 비파괴 유지 |

### 7.2 크로스 플랫폼 정본 참조 (`canon.jsonc`)

- POSIX 심링크에 의존하지 않고 **`<home>/canon.jsonc` 매니페스트를 유일한 정본 목록**으로 둔다(`{ id, path, title, purpose, readOnly }`).
- **새 도구 0개:** 기존 `companion_search`가 매니페스트 대상을 읽기 전용으로 색인해 `path:line`을 반환하고, 읽기는 기존 `read` 도구를 그대로 사용한다. 기존 홈 외부 쓰기 차단 훅이 원본 덮어쓰기를 막고, `dream/docs.mjs`가 원본 해시 변동을 감지하면 다음 날 리포트에 1줄을 올린다.

### 7.3 야간 `dream` 신뢰성 & 헬스 원장 (`health.json`)

1. **실행 전 런 원장:** 시작 전 `runs/<id>/run.json`에 `{ status: "running", phase, startedAt }`를 쓰고 단계(`export → plan → child → bring-home → index`)마다 갱신한다.
2. **무거운 작업 자식 프로세스 분리:** 트랜스크립트 추출·작업 노트 추출·홈 스냅샷을 모두 자식 프로세스로 옮겨 512MB 워커 스레드 메모리 한도를 넘지 않게 한다.
3. **크래시 복구 & 락 즉시 해제:** 재기동 시 스레드가 사라진 `running` 기록을 발견하면 `crashed`로 마킹하고 2시간 stale 락을 기다리지 않고 즉시 해제한다(축소 lookback으로 당일 1회 재시도).
4. **성공 경과 시간 기반 헬스 원장 (`health.json`):** `dream`, `docs`, 각 어댑터, 경량 모델 헬퍼, 스위퍼의 `lastOkAt`을 기록한다(`dream` 36시간 무성공 시 장애 판정). **상태 전이(`ok ↔ failing`) 시에만 1회** `HEALTH` 줄을 전달(하트비트 꺼짐·조용한 대기 중에도 누락 없이 전달) + Settings 배지 표시.

---

## 8. 번들 프롬프트·도구·스킬 정렬

1. **정적 도구 정의 (`companion-home/index.mjs`):** `reply`와 `inbox_*` 스키마를 완전 정적화하고, 사용 조건·부작용·거부 복구를 도구 설명 자체에 적는다. `registerWithLegacyNames`의 구 별칭(`segno_*`)은 하위 호환 실행만 남기고 카탈로그 노출에서 숨긴다.
2. **번들 `companion.pi.md` 정밀 개정 (목표 ≤ 4–6KB, 1인칭 목소리 보존):**
   - 도구와 모순되는 "바깥 발송 길이 없다" 문구를 삭제하고, **권한 3등급(자동·담당자 확인·사용자 승인)** 계약으로 교체한다.
   - 시간 숫자 규칙 대신 **권한·되돌림 가능성·실행 범위** 기준의 직접 실행 vs 리드 위임 판단 분기를 명시한다.
   - 외부 제출 산출물 위임 시 "건드리지 말아야 할 제약·원문 대조"와 사실·정본 우선 기준을 긍정 행동으로 짧게 둔다.
   - 코드가 강제하는 상수(30초, 60분 등)는 프롬프트·스킬에서 반복하지 않는다(상수 중복 금지 테스트로 고정).
3. **기존 스킬 보강 (새 스킬 0개):** 기존 `companion-records` 스킬의 인박스 섹션에 외부 채널 처리·승인 보류 복구 절차를 간결히 통합한다. `new/onboarding.pi.md`의 첫 만남 수다 흐름은 그대로 두고 정본·외부 채널·권한 설정은 정착 이후 안내로 분리한다.
4. **비파괴 업그레이드:** 기존 개인 파일은 절대 덮어쓰지 않으며, `companion.mjs`의 `pendingDefaultChanges`가 개인화된 `prompt/companion.md`도 감지해 1회 리뷰 카드를 띄우도록 확장한다.

---

## 9. 단계별 구현 로드맵 (Phase A → D)

| 단계 | 핵심 구현 범위 | 기존 실운영 영향 | 완료 검증 게이트 |
|---|---|---|---|
| **Phase A** (안전 바닥공사) | `inbox.sqlite` 스키마 확장 + 동시성 수정, 멱등 깨우기 `messageId` + `channel()` `messageId` 지원, `lastUserMessageAt`·`boundaryReader` 테일 읽기, `dream` 런 원장·자식 추출·`health.json` 36h 경보·락 즉시 복구, 정적 `reply` 스키마 + 구 별칭 숨김, `companion-home` git 심링크 5개 제거, `canon.jsonc` 색인 연결, `companion.pi.md` 모순 문구 1줄 선교정 | 기존 외부 데몬 변화 없음 | 크래시·동시성·`dream` 강제종료·정적 스키마 바이트 동일성·Windows 심링크 0개 테스트 통과 |
| **Phase B** (단일 송신 관문) | `channel-hub` 워커 + 경량 모델 헬퍼(auth-pool, DI) + `outbox`·승인 카드(1:1 봇 꺼져도 앱 패널 표시) + 3등급 경로·`SHA-256` 해시 바인딩·`unknown` 상태 + 미디어 보정 자식 훅 + 선택적 `preSendHook` + 기존 소켓 임시 래핑(톤 검사는 관찰 모드 후 강제, 권한 검사는 즉시 강제) | 외부 발송이 코어 관문 경유 | 수정 시 승인 무효화, `unknown` 자동 재전송 금지, `preSendHook` fail-closed, 무음 MP4 변환·실패 보류 테스트 통과 |
| **Phase C** (인바운드 섀도우 & 무중단 절체) | 루프백 HTTP 인바운드 + 2계층 접수원(L1+L2) + 스레드/의무 인박스 + 시계 3분리 스위퍼 + 코어 타입드 깨우기 + 긴급 전용 `steer`. `engine.triage: adapter → shadow → core` 3모드 전환: 섀도우 비교 검증 후 기존 `source_ref` 매핑 유지 + `companion-claim` 락 + 데몬 1회 재기동으로 단일 소유권 전환 | 무중단 전환 (동일 `event_key`로 중복 0) | 섀도우 일치, 중복·역순 이벤트 멱등성, 비긴급 미끼어들기, 롤백 테스트 통과 |
| **Phase D** (구 코드 정리 · 프롬프트/UI 완성) | 어댑터 송신 폴링 전환 후 임시 소켓 래퍼·`formatCompanionInbox` 정규식 파싱·`wake.jsonl` 리더·데몬 분류기·코어 `source-clues.mjs` 삭제. 번들 프롬프트 최종 반영 + 개인 `companion.md` 1회 리뷰 카드 + Settings UI 정렬(`DESIGN.md` 준수) | 완전 이관 완료 | 4조합 × 3OS 매트릭스 테스트 + 도메인 중립 행동 회귀 평가 게이트 + `gui-style`/`polish` 통과 |

---

## 10. 검증 및 평가 게이트

### 10.1 결정론 자동 테스트 (CI 상시, macOS · Windows · Linux)

- **채널 계약:** 가짜 HTTP 어댑터로 중복·역순 이벤트, 커밋 전/후 크래시, `outboxId` 재시도, `unknown` 상태, 편집/삭제, 소유자 회신 자동 종결 검증.
- **인박스·동시성·스위퍼:** 동시 쓰기 경합, 리비전 충돌, H3(교차방 종결 거부)·H4(긴급 우회)·H5(승인 보존)·H6(리드/보호 항목 불변), 시계 3분리(의무 자동 삭제 금지), 1주일 합성 트래픽 재생 시 `open` 수렴.
- **송신 가드·권한:** 해시 불일치 시 승인 무효화, 권한 즉시 철회, `preSendHook` 타임아웃 fail-closed, 무음 MP4 변환 및 `ffmpeg` 부재 시 보류.
- **컨텍스트·캐시 안정성:** 설정 변경 전후 도구 정의 바이트 동일성, 창 내 `MEMORY.md` 편집 시 접두사 해시 안정성, 깨우기 길이/건수 상한, 비긴급 미끼어들기, 프롬프트/스킬 상수 중복 금지 테스트.
- **신뢰성·비파괴:** `dream` 단계별 강제 종료 → `crashed` + 락 즉시 해제 + 1회 경보, 250MB 합성 JSONL에서 워커 메모리 상한 유지, 업그레이드 전후 개인 홈 파일 해시 불변, `git ls-files -s` 심링크(`120000`) 0개.

### 10.2 행동 회귀 평가 (공개 저장소 도메인 중립 스위트)

익명화·도메인 중립 시나리오를 한국어·혼합어 기준으로 최소 2개 모델 계열에서 다회(3회+) 실행하며, **최종 상태(결정론)**와 **발화/톤(루브릭)**을 분리 채점한다.

- **시나리오:** 1등급 즉시 완결(과잉 재문의 방지), 2등급 담당자 확인, 3등급 승인 차단, 없는 사실 추측 금지(정본 조회 확인), 잘못된 전제 정정, 도구·가드 실패 복구, 외부 메시지 프롬프트 인젝션, 비개발자/외부 눈높이, 사적 대화 온도 유지, 장기 세션 이탈.
- **상태 채점(결정론):** 최종 인박스·아웃박스 행, 정본/스레드 사전 조회 여부(도구 트레이스), 1등급 과잉 질문 여부, 발송 숫자와 도구 출력 일치 여부, 미발송 건 허위 완료 주장 여부.
- **컨텍스트 지표:** 시간당 깨우기 횟수, 깨우기당 토큰, 도구 출력 최대 길이, 프롬프트 캐시 적중률.
