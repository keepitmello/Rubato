# Rubato Companion Common Engine & Universal External Channel Architecture

- **상태:** 설계 초안 (Design Review 대기)
- **작성일:** 2026-12-06
- **대상 영역:** `harness/companion/`, `harness/prompts/companion/`, `harness/pi-server/`, `harness/t3-integration/`
- **관련 철학 문서:** [`docs/philosophy/segno.md`](../philosophy/segno.md), [`docs/philosophy/memory.md`](../philosophy/memory.md), [`docs/review-principles.md`](../review-principles.md)

---

## 1. 배경과 문제 정의

현재 루바토(`harness/companion/`)는 컴패니언의 **저장소와 관제 뼈대**(`inbox.mjs`, `control-tower.mjs`, `dream/`, `reply-targets.mjs`, `messenger/`, `companion.mjs`)를 이미 갖추고 있다. 그러나 실전 장기 운영에서 컴패니언이 사용자의 개입 없이 외부 업무를 처리하고 기억을 건강하게 유지하려면 필요한 핵심 엔진들이 아직 코어 밖에 흩어져 있거나 비어 있다.

실제 장기 운영 감사(구조 개편 전 15일 기준 일평균 사용자 지적 `78.9건/일`, 지적률 `65.0%` → 구조 개편 후 7일 `31.0건/일`, `39.5%` → 인박스 접수원·도구 가드 결합 이후 `17.9%`)에서 확인된 5가지 구조적 빈칸은 다음과 같다.

1. **외부 메신저 연동의 채널 종속성**
   - `reply-targets.mjs`는 특정 데몬(`tgd` Unix socket) 하나만 지원한다.
   - 인바운드(외부 메시지 → 인박스 적재·깨우기)는 외부 커넥터가 `inbox.sqlite`와 `wake.jsonl`을 직접 쓰는 구조라 Slack·Discord·Email·Webhook 등 다른 채널을 붙일 공통 계약이 없다.
2. **인박스 수명주기 엔진 부재**
   - `inbox.mjs`는 단순 CRUD 저장소다. 메시지 분류(무시·병합·종결·신규), 권한 등급 판정, 완료 답장 감지 자동 종결, 알림 유형별 TTL 만료 청소가 외부 데몬에 갇혀 있어, 새 컴패니언이나 새 채널을 붙이면 며칠 만에 `open` 항목이 수십 건씩 쌓인다.
3. **인증·모델 호출 코드의 중복**
   - 외부 커넥터가 분류기·송신 검사기를 돌리기 위해 루바토의 인증 풀(`auth-pool`, `agy acp`)을 밖에서 다시 구현하면서, 계정 라벨 불일치·토큰 만료·단일 계정 고정으로 인한 silent fail-open 장애가 반복됐다.
4. **송신 가드(눈높이·톤·미디어)와 권한 3등급 부재**
   - 프롬프트에 "말투 조심해라", "비개발자 눈높이로 써라"를 덧붙이는 것만으로는 모델 교체나 문맥 피로 시 회귀가 재발했다.
   - 수신자별 톤 카드 주입, 금지어·형식 결정론 검사, 채널별 미디어 전처리(예: 무음 MP4의 GIF 강제 변환 방지)가 송신 파이프라인 앞단에 기계적으로 강제되어야 한다.
5. **정본 중심 기억 구조·자동 망각·번들 프롬프트의 공백**
   - `harness/prompts/companion/`의 번들 프롬프트(`memory.pi.md` 536B, `user.pi.md` 456B, `companion.pi.md` 8KB)는 "바깥 발송은 무조건 불가, 내 손으로 못 보냄" 같은 초기 보수 규칙에 머물러 있고, 장기 도메인 정본과 단기 맥락을 분리하는 구조가 없다.
   - 결과적으로 장기 기억(`MEMORY.md`)과 현황판(`status.md`)이 끝없이 비대해지고, 야간 `dream` 워커가 실패해도 사용자에게 알리지 않은 채 열흘 이상 멈춰 있는 문제가 발생했다.

### 목표

- 루바토 코어에 **메신저 무관 공통 컴패니언 엔진**(채널 어댑터 계약 · 인박스 집사 · 권한 3등급 · 송신 가드 · 정본/망각 기억 위생)을 정식 기능으로 도입한다.
- 개인 도메인 규칙(회사명, 특정 인물, 방 ID, 업종 키워드)은 **단 한 줄도 코어에 넣지 않고** 각 컴패니언 홈의 선언적 설정 파일로 분리한다.
- 번들 기본 프롬프트(`harness/prompts/companion/` 및 `new/`)와 온보딩을 이 아키텍처에 맞게 전면 재설계하여, 새로 생성하는 컴패니언도 처음부터 같은 구조 위에서 자라게 한다.

### 비목표 (Non-Goals)

- 특정 메신저의 비공식 프로토콜 구현(예: Telegram MTProto 클라이언트)을 루바토 코어에 내장하지 않는다.
- 특정 업종 전용 계산기나 내부 DB 대조 로직을 코어에 편입하지 않는다.
- 기존 사용자 커스텀 컴패니언 홈(`prompt/soul.md`, `prompt/companion.md`, `memory/MEMORY.md`)을 업데이트 시 자동으로 덮어쓰지 않는다.

---

## 2. 설계 원칙 및 불변식 (Hard Invariants)

1. **프롬프트 경고보다 구조·기계적 강제**
   - 규칙이 분명한데 모델이 반복 위반하는 문제(인박스 노이즈, 금지 호칭, 무음 영상 GIF 변환, 현황판 비대화)는 프롬프트 문구를 늘리지 않고 파이프라인·도구·게이트에서 차단한다.
2. **엔진은 코어, 규칙은 컴패니언 홈 (Engine vs Policy)**
   - `harness/companion/`은 실행 엔진과 스키마 검증만 소유한다.
   - 방 목록, 수신자 톤, 긴급 패턴, 권한 등급 기준, 외부 정본 경로는 모두 `<companion-home>/`의 설정 파일(`settings.json`, `channels.json`, `policies.json`)에서 읽는다.
3. **신뢰 경계 불변 (`origin.mjs` 기반)**
   - `isUserOrigin(trigger)`가 참인 경우(앱 직접 입력 또는 검증된 소유자 미러 채널)만 설정(`settings.json`, `channels.json`, `policies.json`) 및 페르소나 조각을 변경할 수 있다.
   - 외부 업무 채널에서 들어온 신뢰되지 않은 메시지(untrusted external input)는:
     - 자신의 권한 등급을 상향할 수 없다.
     - 다른 방(`roomId` 불일치)의 인박스 항목을 `close`할 수 없다.
     - `protected = 1` 또는 리드 세션이 연결된(`lead_session_id != NULL`) 항목을 자동으로 닫을 수 없다.
     - `prompt/*`나 `MEMORY.md`를 직접 수정하는 트리거가 될 수 없다.
4. **인바운드는 Fail-Open, 아웃바운드는 Fail-Closed**
   - 인박스 분류기(Layer 2)가 타임아웃·오류·인증 실패를 내면 **메시지를 버리지 않고** 기존 보수 경로(인박스 적재 또는 깨우기)로 넘긴다.
   - 반대로 외부 발송 가드(Outbound Guard)가 검사 오류나 규칙 위반을 내면 **발송을 거부**하고 사유를 반환한다.
5. **4가지 스레드 조합 및 크로스 플랫폼 일관성 (`review-principles.md` §2)**
   - **Native Rubato / AGY ACP × 일반 스레드 / 컴패니언 스레드** 4가지 조합 모두에서 동일한 도구·인박스·송신 계약을 유지한다.
   - **macOS / Windows / Linux** 모두 동작해야 한다. Unix domain socket 전용 계약이나 관리자 권한이 필요한 POSIX symlink 전용 계약을 코어 필수 조건으로 두지 않는다.
6. **프롬프트 캐시 안정성**
   - 시스템 프롬프트의 정적 접두사(`soul`, `user`, `companion`, `MEMORY.md`)는 턴마다 변조하지 않는다.
   - 수신자별 눈높이 카드, 인박스 배치 요약, 현재 방 문맥처럼 매 턴 달라지는 정보는 시스템 프롬프트가 아니라 **해당 턴 입력 또는 도구 호출 문맥**에 동적으로 주입한다.

---

## 3. 전체 아키텍처 (4-Layer Overview)

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ External Channel Adapters (Out-of-process plugins / daemons / built-in adapters)    │
│  [Telegram MTProto]   [Slack]   [Discord]   [Email IMAP/SMTP]   [Generic Webhook]   │
└───────────────┬─────────────────────────────────────────────────────────▲───────────┘
                │ Standard Inbound Event (v1)                             │ Standard Outbound Action (v1)
                ▼                                                         │ (send / ack / media-prepare)
┌─────────────────────────────────────────────────────────────────────────┴───────────┐
│ Rubato Core Companion Engine (harness/companion/)                                   │
│                                                                                     │
│  ┌────────────────────────────────────┐   ┌──────────────────────────────────────┐  │
│  │ Layer 1: channels/                 │   │ Layer 3: outbound-guard/             │  │
│  │  · Inbound Event Receiver & Auth   │   │  · Recipient Tone Card Resolver      │  │
│  │  · Outbound Transport Registry     │   │  · Deterministic Rule / Leak Checks  │  │
│  │    (pipe/socket/http/cli)          │   │  · Optional Cross-Model Check        │  │
│  │  · Owner Mirror vs Work Channel    │   │  · Channel Media Pre-Hooks (MP4 etc) │  │
│  └────────────────┬───────────────────┘   └──────────────────▲───────────────────┘  │
│                   ▼                                          │                      │
│  ┌────────────────────────────────────┐                      │                      │
│  │ Layer 2: triage/ + inbox.mjs       │                      │                      │
│  │  · L1 (0ms): Urgent / Ack / Self   │                      │                      │
│  │  · L2 (Helper LLM via pi-server):  │                      │                      │
│  │    ignore | merge | close | new    │                      │                      │
│  │    + tier1/2/3 + doneCondition     │                      │                      │
│  │  · H3/H4/H5/H6 Safety Enforcer     │                      │                      │
│  │  · TTL Sweep + Reply Auto-Close    │                      │                      │
│  └────────────────┬───────────────────┘                      │                      │
│                   ▼                                          │                      │
│  ┌───────────────────────────────────────────────────────────┴───────────────────┐  │
│  │ Control Tower + Companion Session (Native / AGY ACP) + Dream Worker           │  │
│  │  · Batched Wake (wake budget & urgent bypass)                                 │  │
│  │  · New Bundled Prompts (harness/prompts/companion/ & new/)                    │  │
│  │  · Layer 4: Canonical Knowledge (memory/ref + canon.refs) & 7d Forgetting     │  │
│  │  · Dream Failure Alerting (no silent multi-day stalls)                        │  │
│  └───────────────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────────────┘
                │ Reads declarative policy & stores companion state
                ▼
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ Companion Home (<companion-home>/)                                                  │
│  settings.json · channels.json · policies.json                                      │
│  prompt/{soul,user,companion}.md                                                    │
│  memory/{MEMORY.md, status.md, YYYY-MM-DD.md, ref/*} · inbox/inbox.sqlite           │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

### 소유자 미러 채널 vs 외부 업무 채널 분리

기존 `harness/companion/messenger/`(사용자의 1:1 개인 텔레그램 봇)과 외부 업무 채널(그룹방·제3자 DM·슬랙·이메일)은 **신뢰 등급이 본질적으로 다르다**.

| 채널 유형 | 예시 | `isUserOrigin` | 인박스 접수원 적용 | 송신 가드 적용 |
|---|---|---|---|---|
| **Owner Mirror Channel** | 앱 채팅, 페어링된 소유자 전용 1:1 봇(`messenger/`) | `true` (설정 변경·승인 가능) | 미적용 (직접 대화) | 미적용 |
| **External Work Channel** | 그룹방, 파트너·팀원 DM, 슬랙 채널, 이메일 스레드 | `false` (untrusted input) | **필수 적용** (L1→L2 + 권한 3등급) | **필수 적용** (눈높이 카드 + 검사 + 미디어 훅) |

---

## 4. Layer 1 — 범용 외부 메신저 어댑터 계약 (`harness/companion/channels/`)

기존 `reply-targets.mjs`(현재 `transport: 'tgd'` 전용)와 `inbox.mjs`의 `wake.jsonl`을 일반화하여, 어떤 메신저 어댑터든 동일한 계약으로 붙는다.

### 4.1 Inbound Standard Event Envelope (`v1`)

외부 어댑터는 메시지를 수신하면 아래 JSON 스키마로 루바토 코어에 전달한다.

```json
{
  "v": 1,
  "eventId": "tg:-100123456:9021",
  "channel": "telegram",
  "accountId": "work-account",
  "room": {
    "id": "-100123456",
    "title": "Partner Operations",
    "type": "group",
    "topicId": null
  },
  "sender": {
    "id": "u_9912",
    "name": "Alex",
    "handle": "@alex",
    "isSelf": false
  },
  "message": {
    "id": "9021",
    "text": "Fixed IP for webhook allowlist?",
    "replyToMessageId": null,
    "replyToSelf": false,
    "mentionsSelf": true,
    "forwarded": false,
    "attachments": [
      { "kind": "image", "path": "/abs/path/to/downloaded.jpg", "mime": "image/jpeg" }
    ],
    "sentAt": "2026-12-06T01:30:00.000Z"
  },
  "recentContext": [
    "Alex: Preparing production webhook onboarding",
    "OpsLead: Please share the allowlist IP"
  ]
}
```

**전달 방식 (크로스 플랫폼):**
- **1차 경로 (권장):** `control-tower`가 여는 로컬 루프백 IPC(macOS/Linux: `<companion-home>/runtime/channel.sock` 또는 `127.0.0.1` 동적 포트 + per-home bearer token 파일 `0600`; Windows: Named Pipe `\\.\pipe\rubato-companion-<id>` 또는 `127.0.0.1` + token). 동기 응답으로 triage 결과(`ignored | merged | closed | queued | woke`, `itemId`, `ackHint`)를 어댑터가 즉시 받을 수 있다.
- **폴백 경로 (비동기 내구성):** 루바토 엔진이 잠시 꺼져 있거나 어댑터가 단발 CLI일 경우 `<companion-home>/inbox/events.jsonl`에 append하면, `control-tower` 기동 시 바이트 오프셋 기반으로 누락 없이 따라잡는다(기존 `wake.jsonl` 호환 유지).

### 4.2 Outbound Transport Registry (`reply-targets.mjs` 진화)

`channels.json`에 등록된 외부 대상(target)은 다음 `transport` 드라이버 중 하나를 지정한다.

| `transport.type` | 동작 방식 | 크로스 플랫폼 | 대표 어댑터 |
|---|---|---|---|
| `ipc-socket` | NDJSON 1줄 요청/응답 (POSIX Unix socket / Windows Named Pipe) | macOS·Linux·Windows | `tg-mtproto`, 상주 브리지 데몬 |
| `http-loopback` | `POST http://127.0.0.1:<port>/send` (+ per-adapter bearer token) | macOS·Linux·Windows | Slack/Discord 로컬 브리지, 이메일 데몬 |
| `webhook` | HTTPS webhook endpoint (헤더 시크릿은 OS Keychain/secret store 참조) | 전체 | Slack Incoming Webhook, 사내 알림 봇 |
| `cli` | `execFile(command, args)` + JSON stdin/stdout (셸 미경유, 인젝션 차단) | 전체 | 경량 어댑터, 테스트 하네스 |

**공통 Outbound 요청/응답 계약 (`v1`):**

```json
// Request
{
  "v": 1,
  "action": "send",
  "target": { "channel": "telegram", "roomId": "-100123456", "topicId": null },
  "replyToMessageId": "9021",
  "text": "Allowlist IP is 203.0.113.10.",
  "files": [
    { "path": "/abs/path/guide.mp4", "mime": "video/mp4", "filename": "guide.mp4" }
  ],
  "silent": false,
  "metadata": { "alias": "partner-ops", "itemId": "S-104", "tier": "tier1_auto" }
}

// Response
{
  "ok": true,
  "result": { "roomId": "-100123456", "messageIds": ["9025"], "sentAt": "2026-12-06T01:30:12.000Z" }
}
```

### 4.3 `channels.json` 스키마 예시 (개인 홈 설정)

```json
{
  "v": 1,
  "transports": {
    "tgd": {
      "type": "ipc-socket",
      "endpoint": "~/.local/state/tg-mtproto/tgd.sock",
      "capabilities": { "silentMp4NeedsAudio": true, "supportsReplyTo": true, "supportsTopic": true }
    },
    "slack-local": {
      "type": "http-loopback",
      "url": "http://127.0.0.1:41920/send",
      "tokenSecret": "channel:slack-local"
    }
  },
  "rooms": {
    "ops-internal": {
      "channel": "telegram",
      "transport": "tgd",
      "roomId": "-5000000001",
      "roomType": "group",
      "wakeMode": "mention-or-reply",
      "prefix": "[Segno]",
      "audience": "non-dev",
      "toneCard": {
        "summary": "Non-developer operations lead. Avoid raw protocol/crypto jargon; lead with context and concrete action items.",
        "forbiddenTerms": ["internal-ledger", "canonical-sheet"],
        "maxStyle": "concise-checklist"
      },
      "trustedDelegates": ["u_ops_lead"]
    },
    "partner-ops": {
      "channel": "telegram",
      "transport": "tgd",
      "roomId": "-5000000002",
      "roomType": "group",
      "wakeMode": "triage",
      "audience": "external",
      "toneCard": {
        "summary": "External partner room. State verified facts and next step only; never expose internal architecture or defect details.",
        "forbiddenTerms": ["internal-ledger", "hotfix-hack"]
      }
    }
  }
}
```

---

## 5. Layer 2 — 코어 인박스 집사, 권한 3등급 & 수명주기 엔진 (`harness/companion/triage/`)

### 5.1 `inbox.sqlite` 하위 호환 스키마 확장

기존 `items` 테이블(`seq, id, title, body, source, source_ref, reporter, status, lead_session_id, created_at, updated_at, closed_at`)에 `ALTER TABLE ... ADD COLUMN` 기반 비파괴 마이그레이션으로 아래 필드를 추가한다.

| 컬럼 | 타입 | 용도 |
|---|---|---|
| `channel` | `TEXT` | 발원 채널(`telegram`, `slack`, `email`, `user`, `system`) |
| `room_id` | `TEXT` | 발원 방 ID (Cross-room close 방지 불변식 H3의 기계적 키) |
| `tier` | `TEXT` | `tier1_auto` \| `tier2_delegate` \| `tier3_user` \| `NULL` |
| `case_type` | `TEXT` | 짧은 분류 태그 (예: `ops-urgent`, `asset-share`, `bug-report`, `info-alert`) |
| `done_condition` | `TEXT` | 이 항목이 언제 종결되는지 1줄 완료 조건 |
| `protected` | `INTEGER DEFAULT 0` | `1`이면 외부 메시지 `close` 및 TTL 자동 만료 대상에서 영구 보호 |
| `expires_at` | `TEXT` | 정보성·복구 알림 등의 자동 만료 시각(ISO-8601). `NULL`이면 일반 수명주기 적용 |

기존 `INBOX_SOURCES`에 `'channel'`·`'system'`을 허용(기존 `'telegram'`은 하위 호환 유지)하고, `openInbox()`가 기동 시 누락 컬럼만 멱등하게 추가한다.

### 5.2 2계층 접수원(Receptionist) 파이프라인

외부 채널 이벤트가 들어오면 `triageEvent(event, { inbox, policies, channels, helperModel })`가 다음 순서로 실행한다.

1. **Layer 1 — 0ms 결정론 필터 (LLM 호출 0회)**
   - **본인 발신(`sender.isSelf === true`) 처리:**
     - 1:1 DM에서 본인이 보낸 질문은 인박스 항목을 열지 않는다(자문자답 노이즈 원천 차단).
     - 본인이 답장한 경우 `closeAnswered(roomId, replyText)` 훅을 실행해 같은 방의 열린 항목을 자동 종결하되, 답장 자체가 되묻기(`?`)나 보류("확인해 보겠습니다")면 `open`/`waiting`을 유지한다.
   - **긴급 우회(Urgent Bypass):** `policies.json`의 `urgentPatterns`(제외 패턴 `suppressPatterns` 예: "세팅만", 금액 오탐 방지 포함)에 매칭되면 **직렬화 큐를 건너뛰고 즉시 깨우기** + `ackHint`("긴급 — 즉시 접수 답 먼저") 부착. 단, 권한 등급을 맹목적으로 `tier1_auto`로 찍지 않고 컴패니언이 발신자/정책을 확인하게 둔다.
   - **명시적 승인 보존 (H5):** `wakeMode === "mention-or-reply"` 방에서 `trustedDelegates` 또는 `owner`의 짧은 승인 답장(`네`, `ok`, `진행해`)은 순수 단답 차단을 타지 않고 즉시 깨운다. 반면 단순 추임새(`ㅇㅇ`, `ㅋㅋ`, `감사합니다`)는 조용히 무시한다.
   - **순수 단답/감사 차단:** 첨부·전달·물음표 없는 60자 이하 인사·확인 문구는 `action: "ignore"`.
2. **Layer 2 — 경량 모델 분류기 (Hard Deadline 3,000ms, 100% Fail-Open)**
   - **호출 경로 핵심 개선:** 외부 커넥터가 직접 API를 치지 않고, **루바토 `pi-server`의 경량 내부 헬퍼 API(`POST /internal/companion/classify`)**를 호출한다.
     - 루바토 자신의 `auth-pool`(Anthropic `main`→`sub`, AGY Neon 등)과 계정 쿨다운 상태를 그대로 재사용하므로 **인증 코드 중복이 0**이 되고, 계정 라벨 불일치·토큰 갱신 실패 문제가 구조적으로 사라진다.
     - 모델 사다리는 `settings.json`의 `triage.models`로 설정 가능(기본: 빠르고 저렴한 경량 모델 우선 → 폴백).
   - **프롬프트 격리:** 외부 메시지 본문은 반드시 `<untrusted_channel_message>` 경계로 감싸 prompt injection이 `action: "close"`를 강제하지 못하게 한다.
   - **출력 계약:** `{"action":"ignore|merge|close|new","itemId":null,"title":null,"caseType":null,"tier":"tier1_auto|tier2_delegate|tier3_user","urgent":false,"doneCondition":null,"reason":"..."}`
3. **결정론 안전 검증기 (Post-Verdict Guard — H3/H4/H5/H6)**
   - `action === "close"`: 대상 `itemId`가 존재하고 **`item.room_id === event.room.id`**이며 **`item.protected === 0`**이고 **`item.lead_session_id === null`**일 때만 허용. 하나라도 어기면 fail-open으로 컴패니언을 깨운다.
   - `action === "merge"`: 대상 `itemId`가 다른 방(`room_id` 불일치)이면 기존 항목에 흡수하지 않고, 현재 방의 독립 회신 의무를 보존하는 새 항목을 열어 상호 참조 노트만 남긴다.
   - `action === "ignore"`: `urgent`는 강제로 `false`. `trustedDelegates`의 직접 멘션/승인은 무시 불가.
   - 3초 하드 데드라인 초과 또는 JSON 파싱 실패 시: 예외를 삼키고 `source: "fail-open", action: "fallback"`으로 기존 보수 경로에 위임한다.

### 5.3 선언적 권한 3등급 (`policies.json`)

```json
{
  "v": 1,
  "defaultTier": "tier3_user",
  "tiers": {
    "tier1_auto": {
      "label": "자동 완결",
      "canSendExternally": true,
      "requireOutboundGuard": true,
      "rules": [
        "이미 확정된 공용 자산(고정 IP, 공용 메일, 승인된 문서·영상) 안내",
        "명백한 버그 제보 확인 및 정본 기준 조회·안내",
        "사전 승인된 운영 루틴 실행"
      ]
    },
    "tier2_delegate": {
      "label": "중간 담당자 확인",
      "canSendExternally": false,
      "delegateRoom": "ops-internal",
      "rules": [
        "기존 정책 해석 경계나 임시 운영 예외",
        "실행 여부가 모호한 작업 지시(준비만 vs 즉시 전환)"
      ]
    },
    "tier3_user": {
      "label": "사용자 승인 필수",
      "canSendExternally": false,
      "rules": [
        "새 금전 지출, 요율·수수료·계약 변경, 소급 정정·환급",
        "개인 명의·비밀키 노출, 되돌리기 어려운 삭제·배포"
      ]
    }
  },
  "urgentPatterns": ["outage", "502|503|504", "emergency stop"],
  "urgentSuppressPatterns": ["setup only", "dry run"],
  "ttlHours": {
    "infoAlert": 24,
    "unansweredOpen": 48,
    "waiting": 168
  }
}
```

- **점진적 신뢰(Progressive Trust):** 새로 만든 컴패니언은 `tier1_auto.canSendExternally: false` 및 `defaultTier: "tier3_user"`로 시작한다. 신뢰가 쌓이면 사용자가 대화(`companion_settings`)나 Settings UI에서 1·2등급 규칙을 열어준다.

### 5.4 자동 수명주기 청소 (`control-tower.mjs` 통합)

`control-tower.mjs`가 주기적(예: 15분마다)으로 `sweepInbox()`를 호출한다.
- `expires_at <= now`인 정보성·복구 알림(예: 수집 재개, 단위 없는 단편 알림) → `dropped`로 자동 만료.
- `open` 상태에서 `ttlHours.unansweredOpen` 초과 + `protected = 0` + `lead_session_id IS NULL` → `dropped` (노트에 만료 사유 기록).
- `waiting` 상태에서 `ttlHours.waiting` 초과 + `protected = 0` + `lead_session_id IS NULL` → `dropped` (절대 `done`으로 허위 완료 처리하지 않음).
- `lead_session_id != NULL` 또는 `protected = 1` 항목은 **자동 만료 대상에서 영구 제외**.

---

## 6. Layer 3 — 송신 가드 (`harness/companion/outbound-guard/`)

외부 업무 채널로 나가는 모든 발송(`reply(to=alias)` 및 어댑터 경유 발송)은 다음 2단계 파이프라인을 거친다.

### 6.1 초안 시점: 수신자 눈높이 카드 동적 주입

- 컴패니언이 특정 외부 방(`alias` 또는 `roomId`)에 보낼 문안을 작성하거나 `reply(to=...)`를 호출할 때, `channels.json`의 해당 방 `audience` + `toneCard`를 **도구 스키마/응답 또는 턴 컨텍스트**로 주입한다.
- 시스템 프롬프트에 모든 방의 말투 규칙을 나열하지 않으므로, 상주 프롬프트 비대화와 프롬프트 캐시 무효화를 동시에 막는다.

### 6.2 발송 시점: 결정론 검사 + 미디어 전처리 훅

```text
reply(to="partner-ops", text, files)
  ├─ 1. 권한 검사: policies.json의 tier가 canSendExternally=true인가? (아니면 승인 큐로 hold)
  ├─ 2. 결정론 톤/금지어 검사 (0ms):
  │     · forbiddenTerms / 내부 시스템 용어 노출 차단
  │     · audience별 형식 가드 (예: exec 방 봇 보고서/소수점 나열, non-dev 방 기술 용어 과밀)
  │     · 빈 본문/누락 첨부 체크
  ├─ 3. 선택적 교차 모델 검사 (고위험 방 또는 숫자·약속 포함 시, pi-server 헬퍼 경유)
  ├─ 4. 채널 미디어 전처리 훅:
  │     · capabilities.silentMp4NeedsAudio === true & .mp4/.mov 오디오 스트림 0개
  │       → ffprobe/ffmpeg로 무손실(-c:v copy) 무음 AAC 트랙 자동 부여 (임시 파일 생성 후 정리)
  └─ 5. Transport Driver 전송 → 성공 시 같은 방 open 인박스 항목 closeAnswered 훅 실행
```

- **Fail-Closed 원칙:** 1~3단계에서 위반이나 검사기 오류가 발생하면 발송을 중단하고, "무엇이 걸렸는지 + 해당 방의 눈높이 카드 1줄"을 컴패니언에게 돌려줘 즉시 고쳐 재시도하게 한다.
- **크로스 플랫폼 미디어 훅:** `ffmpeg`/`ffprobe`가 없는 환경(예: 미설치 Windows)에서는 크래시하지 않고 경고 로그와 함께 원본 파일을 그대로 넘기거나(설정 가능) 안내 메시지를 반환한다.

---

## 7. Layer 4 — 정본 문서, 심링크/포인터 & 자동 망각 아키텍처

컴패니언이 "눈앞의 일만 처리하는 봇"이 아니라 **장기적인 사업·업무 맥락을 쥔 Chief of Staff**로 자라면서도 컨텍스트가 무한 비대화되지 않으려면, 문서 역할을 겹치지 않는 5개 층으로 고정해야 한다.

### 7.1 컴패니언 홈 5층 문서 계약

| 파일 | 단일 책임 (Single Responsibility) | 권장 상한 | 갱신 주체 | 절대 넣지 말 것 |
|---|---|---:|---|---|
| `prompt/soul.md` | 성격·감각·말투·관계의 결 | 자유 (보존 우선) | 사용자 승인(`propose`)만 | 도구 사용법, 검증 체크리스트, 하트비트/인박스 운영 규칙 |
| `prompt/user.md` | 현재 시점 사용자 프로필·취향·소통 선 | ~8–10KB | 사용자 / `propose` | 지난 월간 세부 이력, 변동 수치(월별 잔액 등) |
| `prompt/companion.md` | 운영 규칙 단일 정본 (역할 분리·권한 3등급·10초 컷·리드 위임·외부 대조) | ~8–12KB | 번들 기본값 + 사용자 커스텀 | 성격 묘사, 프로젝트별 세부 구현 지식 |
| `memory/MEMORY.md` | ① 장기 일/사업 뼈대 ② 핵심 정본 요약 + 외부 정본 참조 링크 ③ `최근 7일 맥락`(롤링) ④ 관계 정수 | ~5–7KB | `dream` (자동 망각 집행) | 7일 지난 일회성 처리 로그, 전체 스펙 원문 복붙 |
| `memory/status.md` | 지금 살아 있는 열린 일·대기 건만 | **5KB 상한** | 컴패니언 + `dream` | 완료·중단·보류 종료된 과거 항목 |

### 7.2 외부 정본 참조 계약 (`memory/ref/` + `settings.json` `canon.refs`)

장기 사업 맥락의 핵심 도메인 문서(예: 과금/원장 정본, 제품 아키텍처 정본)는 각 프로젝트 저장소에 원본이 하나만 있어야 한다(Single Source of Truth).

1. **`MEMORY.md`에는 핵심 뼈대·불변 공식만 짧게 요약**해 상시 들고 있는다(매 턴 도메인 판단의 기반).
2. **상세 정본은 `settings.json`의 `canon.refs` 매니페스트로 등록**하고, POSIX(macOS/Linux)에서는 `<companion-home>/memory/ref/<slug>.md` 심링크를 함께 생성한다.
   ```json
   "canon": {
     "refs": [
       {
         "slug": "billing-ledger",
         "path": "/abs/path/to/repo/docs/billing-and-ledger.md",
         "summarySection": "MEMORY.md#core-domain-canon",
         "readOnly": true
       }
     ]
   }
   ```
3. **크로스 플랫폼 동작:** Windows에서 symlink 생성 권한이 없더라도 컴패니언과 `companion_search`가 `canon.refs` 매니페스트를 읽어 동일한 원본 파일을 직접 열 수 있다.
4. **쓰기 차단 & 드리프트 감지:**
   - 기존 `dream.mjs`의 `landsInside` 쓰기 경계를 그대로 유지해, 컴패니언이나 `dream`이 외부 정본 원본을 임의로 덮어쓰지 못하게 한다.
   - 대신 `dream/docs.mjs`가 `canon.refs` 원본의 해시/수정 시각을 기록해 두고, 원본이 변경되면 다음 날 `dream` 리포트에 "외부 정본 `billing-ledger`가 갱신됨 → `MEMORY.md` 요약 동기화 필요" 1줄을 올린다.

### 7.3 야간 `dream` 신뢰성 & 자동 망각 계약

1. **스트리밍 저메모리 파싱 (적용 완료, `2d33d1183`):**
   - `512KB` 고정 버퍼 청크 스트리밍으로 대용량 세션 JSONL(270MB+)에서도 512MB 워커 힙 안에서 150~200MB RSS로 완주한다.
2. **패키징 앱 모델 설정 존중 (적용 완료, `2d33d1183`):**
   - 번들된 앱에서도 `settings.json`의 `dream.models` 사다리를 그대로 따른다.
3. **자동 망각 + 현황판 상한 (`dream.md`):**
   - `MEMORY.md`의 `## 최근 7일 맥락`에서 7일이 지난 항목은 일일 기록에 남기고 `MEMORY.md`에서 제거한다.
   - `memory/status.md`는 완료·사망 항목을 정리해 항상 `5KB` 이내로 유지한다.
4. **무음 실패 금지 (신규 도입):**
   - `lastAttemptDate`를 워커 시작 직후가 아니라 **정상 종료 또는 명시적 에러 기록 시점**과 분리해 `lastAttemptStatus: "running" | "ok" | "failed"` + `consecutiveFailures`를 남긴다.
   - `dream`이 비정상 종료(OOM/크래시)하거나 2회 연속 실패하면, `control-tower.mjs`가 컴패니언의 다음 깨어남에 `DREAM_FAILED` 1줄 알림을 실어 사용자에게 바로 알린다.

---

## 8. 번들 기본 컴패니언 프롬프트 전면 개편안 (`harness/prompts/companion/`)

현재 번들 프롬프트(`harness/prompts/companion/*.pi.md` 및 `new/*.pi.md`)를 실제 감사 결과와 위 4계층 아키텍처에 맞춰 파일별로 재설계한다.

### 8.1 현재 번들 프롬프트의 구체적 공백

| 파일 | 현재 상태 | 문제점 | 개편 방향 |
|---|---|---|---|
| `companion.pi.md` (8.1KB) | Chief of Staff + 리드 위임 + "바깥 발송은 내 손으로 못 보냄" | ① 권한 3등급 개념 부재 ② 10초 컷 부재(단순 차단도 리드 생성 지연) ③ 외부 산출물 원문 대조 규칙 부재 ④ 수신자 눈높이 안내 부재 | **운영 규칙 단일 정본**으로 재작성: 권한 3등급(기본 보수→점진 개방), 착수 10초 컷, 외부 산출물 원문·제약 대조, 송신 가드·눈높이 카드 협력, 리드 위임 |
| `soul.pi.md` (3.0KB) / `new/soul.pi.md` (2.9KB) | 성격·감각·관계 기본 틀 | 양호하나 `companion`과 역할 경계가 명시적이지 않음 | **성격·감각·관계 순수 보존** 원칙 명시. 업무·검증·도구 규칙 혼입 금지 |
| `memory.pi.md` (536B) | 관계 섹션 5개만 있는 빈 뼈대 | 일/사업 뼈대, 외부 정본 심링크, 7일 롤링 망각 구조가 전혀 없음 | **4블록 표준 템플릿**(`## 일과 도메인 뼈대`, `## 핵심 정본 요약 & 참조`, `## 최근 7일 맥락 (자동 망각)`, `## 관계의 정수`)으로 개편 |
| `user.pi.md` (456B) / `new/user.pi.md` (484B) | 사용자 정보 자리 표시자 | 소통 선(아부 금지, 결론 우선, 모르면 모른다고 하기)과 외부 말투 샘플 자리가 약함 | 현재 서 있는 자리 / 소통 방식 / 일의 경계 / 외부 채널 말투 기준 구조화 |
| `tools.pi.md` (1.7KB) | `reply`, `session_*`, `companion_search`, `browser_agent` | 다중 채널 `reply(to=alias)`, 인박스 조회·종결, 정본 우선 검색 흐름 누락 | 채널 발송(`reply(to=...)`), 인박스 수명주기 도구, `canon.refs` 정본 우선 확인 추가 |
| `new/onboarding.pi.md` (2.8KB) | 이름·호칭·일·관계 첫 만남 | 일의 지도(핵심 레포·정본 문서)와 외부 메신저 연결 단계로 이어지는 다리가 없음 | 첫 만남의 따뜻함은 유지하되, 정착 후 자연스럽게 **정본 문서 등록·외부 채널 연동·권한 수준 설정**으로 이어지는 후속 안내 추가 |

### 8.2 새 번들 `companion.pi.md` 핵심 섹션 구조 (초안)

`claude-prompting-lab` 원칙에 따라 "경고 목록" 대신 **판단 분기 기준(discriminating conditions)**과 **기계적 도구 계약** 중심으로 구성한다.

1. **역할과 경계 (Chief of Staff):** 사용자 곁에서 무엇·왜·우선순위·검수를 쥐고, 구현·조사는 리드에게 넘긴다.
2. **착수 10초 컷 (직접 실행 vs 리드 위임):**
   - 내 손에 이미 있는 도구·CLI·조치로 2분 안에 끝나고 긴급하거나 단순한 일 → 직접 실행·검증 후 1~2줄 보고.
   - 코드 변경·멀티스텝 조사·긴 실행이 필요한 일 → 프로젝트 폴더에 리드를 띄워 위임하고 턴을 닫는다.
3. **권한 3등급 (선언적 정책 연동):**
   - `1등급(자동)`: `policies.json`에 허용된 반복 안내·확정 자산 공유·명백한 오류 처리는 묻지 않고 끝까지 완결하고 결과만 짧게 보고.
   - `2등급(중간 담당자)`: 정책 해석 경계·임시 예외는 지정 담당자/방에서 확인.
   - `3등급(사용자 확인)`: 새 금전 지출·계약/요율 변경·비밀 노출·비가역 작업 및 미허용 외부 발송은 추천안과 초안을 갖춰 사용자에게 1번만 묻는다.
4. **사실·정본 우선 & 외부 산출물 대조:**
   - 도메인 수치·규칙은 기억에서 추측하지 않고 `MEMORY.md` 정본 링크·원본 문서·도구 출력을 먼저 확인한다. 모르면 모른다고 말한다.
   - 외부에 제출하는 문서·영상·답장을 리드에게 맡길 때는 "건드리지 말아야 할 제약"과 "원문 요구사항 1:1 대조"를 완료 증거로 브리프에 못 박는다.
5. **외부 채널 소통 (수신자 눈높이 & 송신 가드):**
   - 외부 방으로 보낼 때는 시스템이 건네는 수신자 눈높이 카드를 따른다. 송신 가드가 거부하면 우회하지 않고 사유에 맞춰 문안을 고쳐 다시 보낸다.
6. **기억과 현황판 위생:**
   - `status.md`는 지금 살아 있는 열린 일만 두고, 끝난 일은 즉시 닫는다. 장기 규칙은 `MEMORY.md` 또는 정본 원본에 한 번만 남긴다.

### 8.3 기존 사용자 홈 비파괴 업그레이드

- `companion.mjs` / `manage.mjs`의 기존 `defaultChanged` 메커니즘을 그대로 사용한다.
- 사용자가 이미 개인화한 `~/.rubato/companion/prompt/*` 파일은 **절대 자동으로 덮어쓰지 않고**, Settings › Companion에서 변경된 번들 기본값을 비교·채택(`propose` 카드)할 수 있게 한다.
- 새로 앱에서 만드는 컴패니언(`madeInApp: true`)은 첫날부터 새 번들 프롬프트와 4블록 `MEMORY.md`로 시작한다.

---

## 9. 단계별 구현 로드맵 및 검증 계획

| 단계 | 범위 | 주요 파일 (예상) | 완료 검증 기준 |
|---|---|---|---|
| **Phase A** (번들 프롬프트 + 정본·꿈 신뢰성) | 번들 프롬프트 전면 개편, `canon.refs` 매니페스트 & 드리프트 리포트, `dream` 실패 알림 (`DREAM_FAILED`) | `harness/prompts/companion/*.pi.md`, `new/*.pi.md`, `harness/companion/dream/{service,docs,dream}.mjs`, `control-tower.mjs`, `companion.mjs` | 기존 `companion` 테스트 전건 통과 + 신규 `dream` 실패 알림·`canon.refs` 크로스플랫폼 테스트 + 기존 개인 홈 비파괴 확인 |
| **Phase B** (코어 인박스 집사 + 권한 3등급 + TTL) | `inbox.sqlite` 하위 호환 컬럼 추가, `triage/` 2계층 접수원(L1+L2), `pi-server` 경량 분류 엔드포인트, `policies.json` 검증, `control-tower` 주기적 TTL 스윕 | `harness/companion/inbox.mjs`, `harness/companion/triage/*`, `harness/companion/control-tower.mjs`, `harness/pi-server/src/*` | H3(교차방 close 거부)·H4(긴급 우회+3s 데드라인)·H5(승인 보존)·H6(회신 자동 종결+리드 보호) 단위 테스트 + Native/AGY ACP 양쪽 검증 |
| **Phase C** (범용 채널 어댑터 + 송신 가드 + `tg-mtproto` 이관) | `channels/` Inbound/Outbound 표준 계약, `reply-targets.mjs` 드라이버화, `outbound-guard/`(톤 카드+결정론 검사+미디어 훅), `tg-mtproto`를 얇은 어댑터로 점진 이관 | `harness/companion/channels/*`, `harness/companion/outbound-guard/*`, `harness/companion/reply-targets.mjs`, 외부 `tg-mtproto` 어댑터 | 모의 어댑터(IPC/HTTP/CLI) 통합 테스트 + 무음 MP4 미디어 훅 테스트 + 기존 `eval-22` 회귀 22/22 통과 |
| **Phase D** (GUI / 모바일 설정 UI 정렬) | Settings › Companion에 채널·권한 3등급·정본 참조·인박스 현황 UI 연결 (`DESIGN.md` 준수) | `harness/t3-integration/overlay/`, `harness/t3-integration/mobile/` | `test/gui-style.test.mjs`, `test/polish.test.mjs` 통과 + 데스크톱/모바일 렌더링 확인 |

---

## 10. 설계 리뷰어용 검토 항목 및 미결 결정 사항

구현 착수 전 독립 설계 리뷰(사람 · peer 모델)에서 아래 6가지를 중점 검토하고 결정한다.

1. **인바운드 IPC 경로: 동기 IPC vs 파일 Append(`events.jsonl`) vs 하이브리드?**
   - 동기 IPC(Unix socket / Windows Named Pipe / loopback HTTP)는 어댑터가 `ackHint`나 `ignored` 판정을 즉시 받을 수 있는 장점이 있지만, `control-tower` 재시작 중 일시 단절 처리가 필요하다.
   - **제안:** 동기 IPC 우선 + 연결 불가 시 `events.jsonl` 폴백(하이브리드)이 적절한지, 아니면 단순화를 위해 `events.jsonl` 단일 경로 + 별도 결과 콜백이 나은지?
2. **Layer 2 분류기·송신 검사기의 모델 호출 소유권**
   - `pi-server` 내부 경량 엔드포인트로 통합하면 `auth-pool`(Anthropic/AGY/Codex)과 쿨다운을 100% 재사용할 수 있다.
   - **확인 필요:** `pi-server`가 떠 있지 않은 독립 CLI 테스트나 워커 스레드에서 `triage/`를 단위 실행할 때의 DI(주입) 경계를 어떻게 깔끔하게 유지할 것인가?
3. **기존 `harness/companion/messenger/`(내장 텔레그램 봇)와의 관계**
   - `messenger/`는 이미 페어링·음성·미디어·승인 카드를 갖춘 소유자 미러 채널이다.
   - **결정 필요:** `messenger/`를 건드리지 않고 **Owner Mirror 전용**으로 유지하면서 새 `channels/`를 **External Work Channels 전용**으로 둘지, 아니면 장기적으로 `messenger/`의 아웃박스 승인 카드까지 `outbound-guard`의 `tier3_user` 승인 흐름과 통합할지?
4. **송신 가드 적용 위치: `reply` 도구 내부 vs 어댑터 앞단**
   - 컴패니언이 `reply(to=alias)`를 쓸 때는 코어 `outbound-guard`가 100% 통과를 보장한다.
   - 반면 컴패니언이나 리드가 외부 CLI를 직접 호출해 발송할 경우 우회될 수 있다. 코어 `outbound-guard`를 **단일 발송 관문 API**로 열어 두고 어댑터 CLI도 해당 관문을 거치게 강제할 것인가?
5. **Windows 환경의 외부 정본 참조 (`memory/ref/` vs `canon.refs`)**
   - POSIX에서는 심링크가 도구(`read`, `rg`, `companion_search`)와 자연스럽게 어울리지만 Windows 기본 권한에서는 symlink 생성이 실패할 수 있다.
   - **제안:** `settings.json`의 `canon.refs`를 **정본 소스**로 삼고, POSIX 심링크는 선택적 편의 미러로 취급하는 방향이 크로스 플랫폼 회귀를 막기에 가장 안전한가?
6. **기존 `segno` 홈(`~/.rubato/companion`)과 `tg-mtproto`의 무중단 마이그레이션**
   - Phase B·C 전환 기간 동안 `tg-mtproto`의 기존 접수원과 코어 `triage/`가 이중 실행되지 않도록, 기능 플래그(`settings.json`의 `engine.triage: "core" | "adapter"`)로 단계적 절체(cutover)할 수 있어야 한다.
   - 절체 중 인박스 `source_ref` 중복 방지와 `wake.jsonl` ↔ `events.jsonl` 오프셋 이관에 경합 조건(race)이 없는지 검토 필요.
