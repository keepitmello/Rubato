# Rubato Companion External Channel Architecture

- **상태:** Phase A 완료 · 외부 어댑터 경량 설계 확정 (2026-12-10 개정)
- **운영 규모:** 1인 로컬 데스크톱 앱(macOS · Windows · Linux, Docker/Redis/Postgres 없음), 컴패니언별 소수 외부 채널
- **대상 영역:** `harness/companion/`, `harness/pi-runtime/features/companion-home/`, `harness/t3-integration/`
- **관련 철학 문서:** [`docs/philosophy/segno.md`](../philosophy/segno.md), [`docs/philosophy/memory.md`](../philosophy/memory.md), [`docs/philosophy/lightweight-harness.md`](../philosophy/lightweight-harness.md)

---

## 1. 배경과 목표

루바토는 통화에 LiveKit, GUI에 T3 Code를 채택한 것과 같은 원칙으로 **외부 메신저 통신 자체는 성숙한 오픈소스 어댑터에 맡기고, 루바토 코어는 승인 카드와 최소 발송 가드만 얇게 소유**한다.

Phase A(안전·내구성 바닥공사, 커밋 `388191253`)로 `inbox.sqlite` 3테이블(`items`, `item_events`, `outbox`), 테일 읽기, `dream` 자식 프로세스 격리·`health.json` 경보, 정적 `reply` 스키마, `canon.jsonc` 색인이 이미 반영됐다. 본 문서는 그 위에 올라가는 **외부 메신저 연동 계층의 확정 설계**를 정의한다. (구 설계의 자체 HTTP 롱폴링 허브·3모드 섀도우 절체·7단계 발송 파이프라인·시계 3분리 스위퍼·교차 모델 톤 검사는 1인 로컬 앱 규모에 과설계로 판단해 폐기했다.)

### 목표

- **기존 세뇨(뇌·기억·리드·도구)를 건드리지 않고** 외부 메신저 입출구와 앱 승인 카드만 끼워 넣는다.
- **어댑터 2트랙 + 커스텀 래퍼 1개**를 하나의 얇은 계약 아래로 통합한다:
  1. **공식 봇·API 트랙 (`Vercel Chat SDK`):** 슬랙(소켓 모드)·텔레그램 봇·디스코드·팀즈·지메일 등을 내장 SQLite `StateAdapter`로 외부 DB 없이 로컬 구동한다.
  2. **본인 계정 트랙 (`Agent Messenger`):** 봇이 아닌 본인 계정으로 응답해야 하는 채널(예: 카카오톡 태블릿 서브기기 슬롯, 개인 텔레그램, 채널톡 등)을 지원하며, 필수 `preSend` 훅(`required: true`, fail-closed)으로 터미널 직접 호출 우회까지 차단한다.
  3. **로컬 커스텀 어댑터 래퍼:** 사용자가 이미 운영하는 로컬 메신저 데몬·이력 DB가 있는 경우 기존 수집기·DB를 건드리지 않고 발송 문턱만 같은 승인 관문 뒤에 연결한다.
- **새 DB 테이블 0개, 새 에이전트 도구 0개, 외부 인프라 의존성 0개**로 프롬프트 캐시와 유지보수 면적을 지킨다.

### 비목표 (Non-Goals)

- 자체 다중 채널 HTTP 롱폴링 서버, 3모드 섀도우 무중단 절체, Matrix/Postgres/Redis/Docker 기반 범용 메시지 버스 구축.
- 발송 전 교차 모델 톤 검사, 코어 내장 `ffmpeg` 영상 자동 변환, 임의 자식 프로세스 확장 검증 훅 프로토콜.
- 상태 7종 의무 인박스, 시계 3분리 스위퍼, 스레드 자동 병합·종결 휴리스틱.
- 비공식 개인 계정 채널의 전 방 대량 이력 수집이나 미지원 기능(예: 카카오톡 파일 다운로드·리액션·수정/삭제·전체 검색) 구현.
- 기존 개인 컴패니언 홈 파일(`prompt/*`, `memory/*`) 또는 사용자 로컬 아카이브 DB의 강제 이식·덮어쓰기.

---

## 2. 설계 원칙 및 불변식

1. **통신은 어댑터, 안전 경계는 코어:** 메신저 프로토콜·인증·재연결은 어댑터가 맡고, 코어는 **수신 정규화·승인 카드·최소 발송 가드 3종**만 강제한다.
2. **외부 발송은 기본적으로 사용자 승인 필수:** 새로 연결한 외부 방의 기본 권한은 항상 **승인 보류(`held`)**다. 신뢰가 쌓인 방만 사용자가 개별적으로 자동 발송으로 해제한다.
3. **1:1 봇과 무관한 승인 카드:** 모든 외부 채널의 보류 초안은 1:1 텔레그램 봇 활성 여부와 관계없이 루바토 데스크톱·모바일 앱 승인 카드에 표시된다(문안 수정 후 전송 · 거절 지원).
4. **프롬프트 캐시 불변:** 연결된 채널·방 수가 바뀌어도 컴패니언 세션에 노출되는 정적 `reply` 도구 스키마는 바이트 단위로 동일하게 유지된다.
5. **신뢰 경계:** 외부 방 메시지는 소유자 명령 권한을 갖지 못하며, 설정·권한·승인 상태를 변경할 수 없다.

---

## 3. 전체 아키텍처

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ External Channel Adapters (플러그형 · 루바토 코어와 통신 분리)           │
│                                                                         │
│  [1] Vercel Chat SDK (공식 봇·API)                                      │
│      · Slack Socket Mode · Telegram Bot · Discord · Teams · Gmail       │
│      · Embedded node:sqlite StateAdapter (Redis/Postgres/Docker 없음)   │
│                                                                         │
│  [2] Agent Messenger (본인 계정 직접 연동)                               │
│      · KakaoTalk (태블릿 서브기기 슬롯, 지정 소수 방 20~30s 폴링)        │
│      · Personal Telegram / Channel Talk 등                              │
│      · Mandatory preSend Hook (required: true, 승인 토큰 없으면 차단)   │
│                                                                         │
│  [3] Custom Local Wrapper (기존 로컬 데몬 보존)                          │
│      · 기존 아카이브 DB·실시간 수집기 무손실 유지, 발송만 관문 경유     │
└───────────────────┬─────────────────────────────────▲───────────────────┘
                    │ Normalized Inbound              │ Approved Send
                    ▼                                 │
┌─────────────────────────────────────────────────────┴───────────────────┐
│ Rubato Thin Channel Gate (기존 inbox.sqlite · 새 테이블/도구 0개)        │
│                                                                         │
│  · Inbound: event_key 중복 차단 → inbox.sqlite 기록 → 긴급만 깨우기     │
│  · Outbox & Approval: 기본 held 보류 → 데스크톱/모바일 승인 카드        │
│  · 3 Fail-Closed Guards:                                                │
│      1) 내부 경로 · 세션 ID · 금지어 차단                                │
│      2) SHA-256(본문 + 첨부 + 대상) 해시 바인딩 — 수정 시 승인 무효화   │
│      3) unknown / delivery_unknown 결과 시 자동 재전송 금지             │
└───────────────────┬─────────────────────────────────▲───────────────────┘
                    │ Wake / Inbox Read               │ reply(to=alias)
                    ▼                                 │
┌─────────────────────────────────────────────────────┴───────────────────┐
│ Existing Companion (Native / AGY ACP — 뇌·기억·리드·정적 도구 그대로)   │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 4. 얇은 어댑터 계약

모든 어댑터는 아래 두 가지 동작만 구현하면 루바토 코어에 연결된다.

1. **수신(Inbound → 코어):** `{ eventKey, channel, roomId, roomTitle, sender, isOwner, text, attachments, receivedAt }` 형태로 정규화해 기존 `inbox.sqlite`(`items`, `item_events`)에 기록한다.
   - `eventKey` 유니크 제약으로 폴링·재접속 중복을 흡수한다.
   - 비긴급 메시지는 진행 중 턴에 끼어들지 않고 유휴 시 전달한다(Phase A 멱등 `messageId` 깨우기 재사용).
   - 개인 계정 폴링 채널(예: 카카오톡)은 **사용자가 명시적으로 허용한 소수 방만 20~30초 이상 간격**으로 조회해 계정 보호조치 리스크를 낮춘다.
2. **발송(코어 → Outbound):** 승인 및 가드를 통과한 `outbox` 항목(`outboxId`, `roomId`, `text`, `files`)을 전송하고 `{ state: "sent" | "failed" | "unknown", remoteId?, errorCode?, error? }`를 반환한다.
   - `Agent Messenger` 카카오톡처럼 `success: false`여도 프로세스 종료 코드가 0일 수 있는 어댑터는 JSON `success` 필드를 반드시 검사한다.
   - `delivery_unknown` 또는 응답 전 단절은 `unknown`으로 기록하며 절대 자동 재전송하지 않는다.

---

## 5. 발송 관문, 최소 가드 3종 & 승인 카드

컴패니언의 기존 정적 `reply(to, text, files, ...)` 호출이 외부 방 별칭을 가리키면, 네이티브와 AGY ACP 모두 같은 발송 관문을 탄다.

1. **가드 1 — 결정론 유출·금지어 차단 (0ms, Fail-Closed):** 로컬 절대 경로, 내부 세션·항목 ID, 사용자가 지정한 금지어가 포함되면 즉시 거부하고 1~2줄 수정 사유만 반환한다.
2. **가드 2 — 승인 해시 바인딩:** 정규화된 본문·첨부 바이트·대상 방의 `SHA-256` 해시를 `outbox.content_hash`에 저장한다. 승인 전후로 내용이 조금이라도 바뀌면 기존 승인은 무효화된다.
3. **가드 3 — `unknown` 중복 발송 금지:** 원격 수락 여부가 불명확한 `unknown` 상태 항목은 자동 재시도하지 않고 사용자가 방을 확인하도록 안내한다.
4. **앱·모바일 공통 승인 카드:** `harness/t3-integration/src/companion/service.mjs`의 패널 `held` 조회에서 1:1 텔레그램 봇 활성 조건을 제거해, 어떤 어댑터에서 올라온 보류 초안이든 데스크톱·모바일 앱에서 **문안 수정 후 전송** 또는 **거절**할 수 있게 한다.
5. **터미널 우회 이중 잠금 (`Agent Messenger`):** `hooks.json`의 `preSend` 훅(`required: true`)이 루바토가 발급한 단기 승인 표식(또는 관문 경유 컨텍스트) 없는 쓰기 명령을 거부한다.

---

## 6. 이미 완료된 바닥공사 (Phase A, `388191253`)

아래 구성은 이미 구현·검증 완료돼 그대로 유지한다.

- **`inbox.sqlite` v2:** `items`·`item_events`·`outbox` 3테이블, `BEGIN IMMEDIATE` 트랜잭션, `AUTOINCREMENT`, 리비전 충돌 방지.
- **메모리·깨우기 위생:** `control-tower.mjs` 테일 읽기(전체 JSONL 로드 제거), 멱등 `messageId` 깨우기, 비긴급 유휴 대기.
- **야간 `dream` 신뢰성:** 실행 전 런 원장, 자식 프로세스(`worker-child.mjs`) 분리, 크래시 시 락 즉시 복구, `health.json`(36시간 무성공·연속 실패 시 1회 경보).
- **정적 도구·크로스 플랫폼 정본:** 정적 `reply` 스키마, 구 별칭 카탈로그 숨김, `companion-home` git 심링크 0개, `canon.jsonc` 읽기 전용 색인, 개인 `prompt/companion.md` 번들 변경 리뷰 카드.

---

## 7. 파일럿 범위 및 구현 순서

| 단계 | 범위 | 완료 검증 게이트 |
|---|---|---|
| **Phase A** (완료) | 안전·내구성 바닥공사 (`388191253`) | 완료 (CI 단위·통합 테스트 통과) |
| **Phase B** (얇은 관문 + 3어댑터 파일럿) | ① 공통 어댑터 계약 + 최소 발송 가드 3종 + 1:1 봇 무관 데스크톱/모바일 승인 카드 일반화<br>② **공식 채널 파일럿:** `Vercel Chat SDK` 1개 채널(권장: Slack Socket Mode, 대안: Telegram Bot) + 내장 SQLite `StateAdapter`<br>③ **본인 계정 파일럿:** `Agent Messenger` 카카오톡(태블릿 슬롯 · 지정 방 20~30s 폴링 · `preSend` 필수 훅)<br>④ **로컬 커스텀 래퍼:** 기존 로컬 텔레그램 데몬의 발송 경계만 공통 관문 뒤에 연결(기존 DB·수집기 무변경) | 3어댑터 공통 계약 테스트, 가드 3종(유출 차단·수정 시 승인 무효·`unknown` 재전송 금지), 1:1 봇 꺼짐 상태 승인 카드, 정적 `reply` 바이트 불변 테스트, 실기 3채널 스모크 통과 |

---

## 8. 검증 기준 (CI 상시 · macOS & Windows)

- **공통 어댑터 계약:** `Vercel Chat SDK`(내장 SQLite 상태), `Agent Messenger`(`success: false` exit-0 처리·`delivery_unknown`→`unknown`·승인 없는 `preSend` 훅 차단), 커스텀 래퍼가 동일한 인터페이스로 동작.
- **승인 카드 일반화:** 1:1 텔레그램 봇 비활성 상태에서도 데스크톱·모바일 패널에 보류 초안이 표시되고, 문안 수정 후 승인·거절이 정상 반영.
- **최소 발송 가드 3종:** 내부 경로/세션 ID/금지어 차단, 해시 불일치 시 승인 무효화, `unknown` 상태 자동 재전송 0회.
- **캐시·비파괴 불변:** 채널·방 추가/제거 전후 정적 `reply` 도구 스키마 바이트 동일성, 개인 홈 파일 및 기존 로컬 아카이브 DB 무변경, 공개 저장소 내 비공개 정보·심링크 0건.
