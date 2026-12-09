# Phase 1/2: Generic Fetch Chain 상세

> SKILL.md R1/R2/R6의 실행 상세: fetch() API, 내부 단계, 검증 원칙, 격자 축, Playwright 폴백, 수동 힌트(Phase 2).

## 단일 진입점

```python
from insane_search.engine import fetch

result = fetch(
    "https://example.com/path",
    success_selectors=["article", "[class*='product-card']"],  # 포지티브 프루프 (선택)
    device_class="auto",      # "auto" | "desktop" | "mobile"
    user_hint=None,           # {"referer_strategy": "self_root", "impersonate_first": "safari"}
    timeout=25,
)

if result.ok:
    print(result.verdict)     # strong_ok | weak_ok
    html = result.content     # fetched text (raw body unless a rescue path fired)
    agent_text = result.to_untrusted_text()  # pass this to LLM/agent context
    # content-rescue: PDF 응답은 pypdf 추출 텍스트, 얇은 SPA 셸은 JSON-LD
    # articleBody / 렌더된 innerText로 대체될 수 있다. 어떤 경로였는지는
    # result.extraction_source로 판별 ("raw" = 원문 그대로,
    # pdf | json_ld | *+inner_text = 구조 텍스트). 일반 HTML 성공은 항상 raw.
    # 끄기: fetch(..., enable_extraction=False) / CLI --no-extract.
    # 429/502/503/504는 probe에서 backoff 재시도(Retry-After 반영, 총 10초 캡).
    # 끄기: enable_retry=False / CLI --no-retry.
else:
    # Phase 3 수동 개입 (Playwright MCP) 필요: result.trace로 원인 진단
    pass
```

## 내부 단계 (디버깅용 노출)

`fetch()`는 단일 API이지만 내부는 phase로 나뉘어 있다. `result.trace`에서 각 시도를 확인할 수 있다.

```
probe      : curl_cffi + safari + self-referer로 첫 시도
validate   : 4-계층 검증 (marker / size / cookie / success_selectors)
detect     : WAF 제품 감지 ([(profile_id, confidence)] 랭킹)
plan       : 프로파일의 tls_candidates × url_transforms × referer 격자 구성
execute    : 격자 전수 시도 (첫 200에서 탈출하지 않음)
fallback   : capability 태그 기반 Playwright 라우팅 (MCP or local+chrome)
report     : FetchResult(ok, verdict, profile_used, trace, summary)
```

## 검증 원칙

- HTTP 200은 **검사 시작 조건**이지 성공이 아니다.
- 성공 판정은 **4-계층 AND**:
  1. 챌린지 마커 없음 (`sec-if-cpt-container`, `Access Denied`, `Just a moment...`, `DataDome`)
  2. 비정상 크기 아님 (< 3KB 또는 WAF fingerprint 크기)
  3. 쿠키 센서 상태 정상 (`_abck=~-1~` 아님)
  4. `success_selectors` 중 하나 이상 매칭 (caller 제공 시 → `strong_ok`, 미제공 시 → `weak_ok`)

## 격자 축 (profile이 우선순위 추천, 격자는 전수 시도)

| 축 | 값 | 비고 |
|----|-----|------|
| `url_transforms` | `original`, `mobile_subdomain` (`www.→m.`), `am_prefix`, `drop_www` | 사이트명 없음, 규칙만 |
| `tls_impersonate` | `safari`, `safari_ios`, `chrome99`, `chrome119`, `chrome131`, `chrome_android`, `firefox`... | 프로파일별 avoid 리스트 존재 |
| `referer_strategy` | `self_root`, `google_search`, `none` | |

**device_class**:
- `"auto"` (기본): 프로파일 전략 따름
- `"desktop"`: TLS 데스크톱만 + `mobile_subdomain` 비활성
- `"mobile"`: TLS 모바일만 + `mobile_subdomain` 활성

## Playwright 폴백 (capability-matched)

`../engine/executor.py`가 프로파일의 `capabilities_needed`를 읽고 실행기를 자동 선택:

| 태그 | 실행기 | 언제 |
|------|--------|------|
| `needs_protocol_stealth` | `protocol_stealth_chrome` (nodriver → patchright+channel=chrome) | 자동화 프로토콜(Runtime.enable)을 지문화하는 게이트다. Playwright 심 계열은 패치 무관 실패(2026 벤치 실측) |
| `needs_real_tls_stack` + `needs_js_exec` | `playwright_real_chrome.js` (로컬 Node) | Chromium 번들 TLS가 탐지되는 경우 |
| `needs_js_exec` only | Playwright MCP (`mcp__playwright__*`) | Cloudflare 기본 방어 등 |
| `needs_mobile_context` (+ real_tls) | `playwright_mobile_chrome.js` | 모바일 디바이스 에뮬레이션 필요 |

`protocol_stealth_chrome`는 `pip install nodriver`(또는 patchright)가 필요하다. 없으면 다음 fallback으로 진행하며, `INSANE_AUTO_INSTALL=1`이면 첫 호출 시 자동 설치.
자세한 선택 기준: [playwright.md](playwright.md).

## Playwright MCP 호출 규칙

`fetch_chain`의 `needs_js_exec only` 케이스는 **Claude 세션에서 MCP 도구를 직접 호출**해야 한다. subprocess 경로 없음. 즉:
1. `result.summary`에 "Playwright MCP must be invoked from the Claude session"이 포함되면
2. `mcp__playwright__browser_navigate` → `browser_wait_for` → `browser_snapshot` 흐름으로 Claude가 직접 처리

## Phase 2: 수동 개입 (옵션)

Phase 1이 `ok=False`를 반환하면 사용자 힌트를 받아 재시도:

```python
result = fetch(
    url,
    success_selectors=[...],
    user_hint={"impersonate_first": "safari_ios", "referer_strategy": "none"},
)
```

힌트는 **현재 호출 1회에만** 적용되며 저장되지 않는다.
