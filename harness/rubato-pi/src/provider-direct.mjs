// provider 직결 경로의 native provider 구성.
//
// 이 파일은 "무엇을 직결로 보낼지"만 정한다. 실제 stream 의미(계측·timing·정착)는
// `rubato-stream.mjs` 의 decorator 가 소유하고, 등록 순서는 `provider-overlay.mjs` 가
// 소유한다.
//
// FX bridge 가 삭제된 뒤로 직결은 **유일한** 경로다. 예전에는 기본값이 꺼짐이었고
// bridge 가 그 기본값이었는데, 이제 돌아갈 기본값 자신이 없다.
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { withClaudeSetupToken, readClaudeSetupToken, setupTokenPresenceReader } from "./anthropic-setup-token.mjs";
import { defaultTargetAuthPath } from "./credential-import.mjs";
import { cursorDirectProvider } from "./cursor-route.mjs";
import { cursorSdkDirectProvider } from "./cursor-sdk-route.mjs";
import { senpiNested } from "./engine-paths.mjs";
import { ensureKiroSidecar, kiroDirectProvider, withKiroSidecarEnsure } from "./kiro-route.mjs";
import {
  ANTHROPIC_PICKER_IDS,
  CODEX_PICKER_IDS,
  OPENCODE_PICKER_IDS,
  VERTEX_PICKER_IDS,
  XAI_PICKER_IDS,
  storedCredentialReader,
  withPickerIds,
  withSubAccountCopies,
} from "./picker-catalog.mjs";
import { withCustomModels } from "./custom-models.mjs";
import { withOpenCodeKeychain } from "./opencode-keychain.mjs";
import { withVertexKeychain } from "./vertex-keychain.mjs";
import { wrapProviderStreams } from "./rubato-stream.mjs";
import { speedIndexStore } from "./speed-index-store.mjs";
import { SPEED_INDEX_NETWORK_ROUTES } from "./speed-index-routes.mjs";
import { SUPPORTED_PROVIDER_IDS } from "./provider-capabilities.mjs";

export { SPEED_INDEX_NETWORK_ROUTES };

/**
 * 직결 경로를 켜던 스위치의 이름. 이제 **경로를 가르지 않는다.**
 *
 * bridge 가 사라지면서 이 플래그가 고를 다른 경로가 없어졌다. 그래도 이름을 지우지
 * 않는다 — smoke(`direct-real.mjs`)가 여전히 이 이름을 쓰고, 기족 설정에 이 값이 남은
 * 기기가 있다. 한 이름을 한 군데서만 읽는 자리를 유지하는 것이 그것을 여기서 한 번
 * 해석하게 해 준다.
 */
export const PROVIDER_DIRECT_FLAG = "RUBATO_PROVIDER_DIRECT";

/**
 * 직결로 보낼 provider. FX bridge 삭제 뒤로는 이것이 지원하는 전부다.
 *
 * 순서는 `directProviders()` 가 돌려주는 순서이고, 제품 catalog 의 provider 순서와
 * 같은 결이다. 앞의 세 개를 **그 자리에 그대로 둔다** — Phase 0/1/2A 의 테스트가
 * 위치로 provider 를 집는다(`const [codex, xai] = await directProviders()`).
 */
export const DIRECT_PROVIDER_IDS = SUPPORTED_PROVIDER_IDS;

/**
 * legacy `~/.senpi/agent/auth.json` 에서 이관할 provider. **Codex 와 xAI 뿐이다.**
 *
 * Anthropic 과 Kiro 도 없다. 둘의 자격증명은 우리가 갱신하지 않는 값이고 각자
 * 자기 출처에 산다 — setup-token 은 `~/.claude` 와 Keychain, Kiro key 는
 * `kiro-setup.sh` 가 쓴 config 다. 그것을 Rubato AuthStorage 로 복사하면 우리가
 * 소유하지 않는 값의 사본이 생기고, 원본이 바뀌어도 사본이 이긴다.
 *
 * 직결 소유(`DIRECT_PROVIDER_IDS`)와 자격증명 이관은 다른 질문이다. 설계의 인증
 * 전환은 Cursor 를 새 `/login cursor` 로만 세우고 token migration 을 범위에서
 * 제외한다. 그래서 Cursor 를 이관 후보에 넣으면 두 가지가 동시에 깨진다: bridge 가
 * 쓰던 저장소를 직결 권위로 복사해 refresh writer 를 둘로 만들고, 로그인하지 않은
 * 상태(`absent`)가 부팅 판정에 섞인다.
 */
export { IMPORTABLE_PROVIDER_IDS as LEGACY_IMPORT_PROVIDER_IDS } from "./credential-import.mjs";

/**
 * 플래그가 켜졌는가. `"1"` 만 켬으로 읽는 파싱은 예전과 똑같다.
 *
 * 달라진 것은 이 답이 무엇을 정하는가다. 이제 provider 등록은 이것을 보지 않는다 —
 * bridge 가 없으므로 "꺼짐"이 골라질 수 있는 경로가 없고, 거기게 만들면 `=0` 을 둔
 * 기기가 provider 하나 없는 세션을 열게 된다. 남은 사용자는 smoke 와 이 파싱을
 * 계약으로 쓰는 테스트다.
 */
export function providerDirectEnabled(env = process.env) {
  return env?.[PROVIDER_DIRECT_FLAG] === "1";
}

/**
 * 예전 opt-out 을 들고 온 환경에 한 줄 경고한다.
 *
 * `RUBATO_PROVIDER_DIRECT=0` 은 예전에 "bridge 로 가라"는 뜻이었고, 그 bridge 는 이제
 * 없다. 조용히 무시하면 사용자는 자신이 직결을 끈 상태로 돌고 있다고 믿는다. 값은
 * 싣지 않는다 — 이름과 고정된 사유뿐이다.
 */
export function warnIgnoredDirectOptOut(env = process.env, warn = (message) => console.warn(message)) {
  const value = env?.[PROVIDER_DIRECT_FLAG];
  if (value === undefined || value === "1") return false;
  warn(
    `provider-direct: ${PROVIDER_DIRECT_FLAG} is set to something other than "1", but the bridge route it ` +
    "used to select no longer exists. Every provider goes direct; the value is ignored.",
  );
  return true;
}

/**
 * Daybreak 은 pinned catalog 에 없다. Rubato 가 직접 정의하는 유일한 Codex extra 다.
 *
 * 나머지 native 모델 metadata 는 context window 를 제외하면 손대지 않는다.
 * Codex 의 Rubato 상한은 272K 다. pinned catalog 가 더 큰 원시 window 를 싣더라도
 * statusline 과 compaction 이 그 값을 실제 예산으로 오해하지 않게 provider 경계에서
 * 상한을 적용한다. Fast 변형의 `upstreamModelId` + `serviceTier: "priority"` 같은
 * wire metadata 는 그대로 둔다.
 */
// Codex pin 은 minimal 을 low 별칭으로만 싣고 off 는 칸이 아니다.
// Shift+Tab 에 가짜 칸이 섞이지 않게 실제 단계만 남긴다.
const DAYBREAK_THINKING_LEVEL_MAP = Object.freeze({
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
});

const DAYBREAK_BASE_ID = "gpt-daybreak-blue-latest";
const DAYBREAK_FAST_ID = "gpt-daybreak-blue-latest-fast";

const FABLE_51_ID = "claude-fable-5-1";
const FABLE_51_TEMPLATE_ID = "claude-fable-5";

/**
 * Fable 5.1 은 pinned anthropic catalog 에 없다. pin 의 Fable 5에서 파생한다.
 *
 * 필드를 손으로 다 적지 않는다. `api`, `cost`, `compat`, `thinkingLevelMap` 같은
 * 것을 빼뜨리면 provider 가 조용히 다른 요청을 만든다. pin 의 Fable 5를 틀로 쓰고
 * id·표시명만 덮는다.
 */
export function fable51Models(nativeModels) {
  if (nativeModels.some((model) => model.id === FABLE_51_ID)) return [];
  const template = nativeModels.find((model) => model.id === FABLE_51_TEMPLATE_ID);
  if (!template) throw new Error("pinned anthropic catalog has no claude-fable-5 to derive Fable 5.1 from");
  return [{
    ...template,
    id: FABLE_51_ID,
    name: "Fable 5.1",
  }];
}

const FABLE_52_ID = "claude-fable-5-2";

/**
 * Fable 5.2 의 가격은 Fable 5.1 과 **다르다**. 틀에서 물려받으면 25% 과다 계상된다.
 *
 * 공식 가격표(platform.claude.com/docs/en/about-claude/pricing, 2026-11-10)의
 * Fable 5.2 행: base input $8 / 5m cache write $10 / cache hit $0.20 / output $40.
 * Fable 5.1 은 $10 / $12.50 / $0.25 / $50 이다. cache hit 은 base input 의 0.025배라는
 * 각주가 0.20 을 확인해 준다.
 */
const FABLE_52_COST = Object.freeze({ input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 });

/**
 * Fable 5.2 는 pinned anthropic catalog 에 없어 Fable 5.1 에서 파생한다.
 * `GET /v1/models`(2026-11-10)의 창(1M)·출력(128k)·effort(low~max)·adaptive thinking 이
 * 5.1 과 같아 id·표시명·**가격**만 덮는다. 틀이 Fable 5 가 아닌 이유: pin 의 Fable 5 행은
 * 대화 중 effort 표시가 없고 Opus 로 넘기는 `allowedFallbackModels` 를 싣는데, 5.1 행에는
 * 둘 다 5.2 와 맞게 들어 있다. pin 에 5.1 이 없으면 `fable51Models` 가 만든 행을 쓴다.
 */
export function fable52Models(nativeModels) {
  if (nativeModels.some((model) => model.id === FABLE_52_ID)) return [];
  const template = nativeModels.find((model) => model.id === FABLE_51_ID) ?? fable51Models(nativeModels)[0];
  return [{
    ...template,
    id: FABLE_52_ID,
    name: "Fable 5.2",
    cost: FABLE_52_COST,
  }];
}

const OPUS_55_ID = "claude-opus-5-5";
const OPUS_55_TEMPLATE_ID = "claude-opus-5";

/**
 * Opus 5.5 의 가격은 Opus 5 와 **다르다**. 틀에서 물려받으면 25% 과다 계상된다.
 *
 * 공식 가격표(platform.claude.com/docs/en/about-claude/pricing, 2026-09-22)의
 * Opus 5.5 행: base input $4 / 5m cache write $5 / cache hit $0.20 / output $20.
 * Opus 5 는 $5 / $6.25 / $0.50 / $25 다. `cacheRead` 는 base input 의 0.05배라는
 * 각주도 0.20 을 확인해 준다 (다른 모델은 0.1배).
 *
 * `cost.cacheWrite` 는 pin 의 다른 행과 같이 5m 요율이다. Rubato 는 1h 캐시
 * (`CACHE_RETENTION = "long"`, 5.5 는 $8)를 쓰지만 pin 의 cost 에는 1h 칸이 없어
 * 다른 모델도 전부 5m 값만 싣는다.
 */
const OPUS_55_COST = Object.freeze({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });

/**
 * 구형 pin 에서도 저장된 Opus 5.5 세션을 열 수 있게 Opus 5 에서 파생한다.
 */
export function opus55Models(nativeModels) {
  if (nativeModels.some((model) => model.id === OPUS_55_ID)) return [];
  const template = nativeModels.find((model) => model.id === OPUS_55_TEMPLATE_ID);
  if (!template) throw new Error("pinned anthropic catalog has no claude-opus-5 to derive Opus 5.5 from");
  return [{
    ...template,
    id: OPUS_55_ID,
    name: "Opus 5.5",
    cost: OPUS_55_COST,
    thinkingLevelMap: CLAUDE_ADAPTIVE_THINKING_LEVEL_MAP,
  }];
}

const OPUS_56_ID = "claude-opus-5-6";

/** Opus 5.6 은 5.5 와 가격·창(1M)·출력(128K)·adaptive thinking(low~max)이 같다. */
export function opus56Models(nativeModels) {
  if (nativeModels.some((model) => model.id === OPUS_56_ID)) return [];
  const template = nativeModels.find((model) => model.id === OPUS_55_ID) ?? opus55Models(nativeModels)[0];
  return [{
    ...template,
    id: OPUS_56_ID,
    name: "Opus 5.6",
    cost: OPUS_55_COST,
  }];
}

const SONNET_55_ID = "claude-sonnet-5-5";
const SONNET_55_TEMPLATE_ID = "claude-sonnet-5";

/** 구형 pin 에서도 Sonnet 5.5 의 캐시 단가와 adaptive thinking 설정을 복원한다. */
export function sonnet55Models(nativeModels) {
  if (nativeModels.some((model) => model.id === SONNET_55_ID)) return [];
  const template = nativeModels.find((model) => model.id === SONNET_55_TEMPLATE_ID);
  if (!template) throw new Error("pinned anthropic catalog has no claude-sonnet-5 to derive Sonnet 5.5 from");
  return [{
    ...template,
    id: SONNET_55_ID,
    name: "Sonnet 5.5",
    cost: { ...template.cost, cacheRead: 0.1 },
    thinkingLevelMap: CLAUDE_ADAPTIVE_THINKING_LEVEL_MAP,
    compat: { ...template.compat, ...CLAUDE_55_ADAPTIVE_COMPAT },
  }];
}

const SONNET_56_ID = "claude-sonnet-5-6";

/** Sonnet 5.6 은 5.5 와 가격·창(1M)·출력(128K)·adaptive thinking(low~max)이 같다. */
export function sonnet56Models(nativeModels) {
  if (nativeModels.some((model) => model.id === SONNET_56_ID)) return [];
  const template = nativeModels.find((model) => model.id === SONNET_55_ID) ?? sonnet55Models(nativeModels)[0];
  return [{
    ...template,
    id: SONNET_56_ID,
    name: "Sonnet 5.6",
  }];
}

const HAIKU_55_ID = "claude-haiku-5-5";
const HAIKU_55_TEMPLATE_IDS = Object.freeze(["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-4-5"]);

/**
 * 공식 가격표(platform.claude.com/docs/en/about-claude/pricing.md)의 Haiku 5.5 행:
 * - 100K 이하: base input $0.10 / 5m cache write $0.125 / cache hit $0.01 (0.1x) / output $0.50
 * - 100K 초과: base input $0.50 / 5m cache write $0.625 / cache hit $0.05 (0.1x) / output $2.50
 * 1h cache write(2x: $0.20 / $1.00)는 pi-ai calculateCost 가 `rates.input * 2` 로 계상한다.
 */
const HAIKU_55_COST = Object.freeze({
  input: 0.1,
  output: 0.5,
  cacheRead: 0.01,
  cacheWrite: 0.125,
  tiers: Object.freeze([
    Object.freeze({ inputTokensAbove: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }),
  ]),
});

/**
 * Haiku 5.5 는 adaptive thinking 전용(budget_tokens 400)이며 effort low~max(기본 medium)를
 * 지원한다. `thinking: { type: "disabled" }` 는 xhigh/max 와 per-message effort 변경 및
 * `thinking.block_binding` 에서 400 을 반환하므로 `off` 를 막고 effort 를 제어 레버로 쓴다.
 */
const CLAUDE_ADAPTIVE_THINKING_LEVEL_MAP = Object.freeze({
  off: null,
  minimal: null,
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
});

const CLAUDE_55_ADAPTIVE_COMPAT = Object.freeze({
  supportsMidConvoEffort: true,
  supportsMidConvoSystemMessages: true,
  supportsMidConvoToolChanges: true,
  forceAdaptiveThinking: true,
  supportsTemperature: false,
  supportsStrictTools: true,
});

/**
 * Haiku 5.5 는 pinned anthropic catalog 에 없어 pin 의 5.5(또는 Haiku 4.5) 행에서 파생하되
 * 공식 5.5 스펙(1M 창, 128K 최대 출력, 100K 경계 2단 가격, adaptive thinking + effort low~max,
 * non-default sampling 금지, mid-conversation system/tool/effort 지원)을 명시적으로 덮는다.
 */
export function haiku55Models(nativeModels) {
  if (nativeModels.some((model) => model.id === HAIKU_55_ID)) return [];
  const template = HAIKU_55_TEMPLATE_IDS
    .map((id) => nativeModels.find((model) => model.id === id))
    .find(Boolean);
  if (!template) throw new Error("pinned anthropic catalog has no claude-sonnet-5-5 or claude-haiku-4-5 to derive Haiku 5.5 from");
  return [{
    ...template,
    id: HAIKU_55_ID,
    name: "Haiku 5.5",
    reasoning: true,
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    cost: HAIKU_55_COST,
    thinkingLevelMap: CLAUDE_ADAPTIVE_THINKING_LEVEL_MAP,
    compat: { ...(template.compat ?? {}), ...CLAUDE_55_ADAPTIVE_COMPAT },
  }];
}

const GROK_47_ID = "grok-4.7";
const GROK_47_TEMPLATE_ID = "grok-4.6";

/**
 * Grok 4.7 은 pinned xai catalog 에 없다. pin 을 올릴 수 없다 — 0.86.1 이 최신
 * published 이고 그 카탈로그가 4.6 에서 멈춘다. 그래서 pin 의 Grok 4.6 에서 파생한다.
 *
 * 필드를 손으로 다 적지 않는다. `api`, `cost`, `compat`, `thinkingLevelMap` 같은 것을
 * 빼뜨리면 provider 가 조용히 다른 요청을 만든다. xAI 가 보고하는 4.7 의 context
 * (500k)·가격·reasoning 단계가 4.6 과 같아서 4.6 이 그대로 틀이 된다 — id 와 표시명만
 * 덮는다 (2026-09-22 `GET /v1/language-models` 실측).
 */
export function grok47Models(nativeModels) {
  if (nativeModels.some((model) => model.id === GROK_47_ID)) return [];
  const template = nativeModels.find((model) => model.id === GROK_47_TEMPLATE_ID);
  if (!template) throw new Error("pinned xai catalog has no grok-4.6 to derive Grok 4.7 from");
  return [{
    ...template,
    id: GROK_47_ID,
    name: "Grok 4.7",
  }];
}

const GEMINI_4_ARGON_ID = "gemini-4-argon";
const GEMINI_4_ARGON_TEMPLATE_ID = "gemini-3.8-flash";

/**
 * Argon 의 Vertex 정가(global, 백만 토큰당 USD). 2026-11-30 까지는 순지출의 50% 를 크레딧으로
 * 돌려주는 프로모션이 붙지만 청구는 이 값으로 나가고 12월부터는 프로모션도 없다.
 * 출처: cloud.google.com/vertex-ai/generative-ai/pricing (2026-10-15).
 */
const GEMINI_4_ARGON_COST = Object.freeze({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 });

/**
 * Gemini 4 Argon 은 pinned google-vertex catalog(pi-ai 1.0.1)에 없어 pin 의 Gemini 3.8 Flash 에서
 * 파생한다. 모델 카드(docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini/4-argon,
 * 2026-10-15)에서 다른 것은 가격뿐이다: 입출력 합산 1,048,576 창, 동기 요청 하나의 출력 65,536,
 * thinking 은 LOW·MEDIUM·HIGH 셋(MINIMAL·thinking_budget 은 400)이라 3.8 Flash 의 thinkingLevelMap
 * 이 그대로 맞고, 텍스트·이미지 입력도 같다. 단계를 thinking_budget 이 아니라 thinking_level 로
 * 보내게 하는 자리는 pi-runtime providers 기능의 google-shared 패치다.
 */
export function gemini4ArgonModels(nativeModels) {
  if (nativeModels.some((model) => model.id === GEMINI_4_ARGON_ID)) return [];
  const template = nativeModels.find((model) => model.id === GEMINI_4_ARGON_TEMPLATE_ID);
  if (!template) throw new Error("pinned google-vertex catalog has no gemini-3.8-flash to derive Gemini 4 Argon from");
  return [{
    ...template,
    id: GEMINI_4_ARGON_ID,
    name: "Gemini 4 Argon",
    cost: GEMINI_4_ARGON_COST,
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  }];
}

const GEMINI_4_HYDROGEN_ID = "gemini-4-hydrogen";
const GEMINI_4_HYDROGEN_TEMPLATE_ID = "gemini-3.8-flash";

/**
 * Hydrogen 의 Gemini API 유료 등급 정가(백만 토큰당 USD). 무료 등급 키는 청구가 없지만 사용량
 * 화면은 이 값으로 환산한다. 출처: ai.google.dev/gemini-api/docs/pricing (2026-11-15).
 */
const GEMINI_4_HYDROGEN_COST = Object.freeze({ input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 });

/**
 * Gemini 4 Hydrogen 은 pinned google catalog(pi-ai 1.0.1)에 없어 pin 의 Gemini 3.8 Flash 에서
 * 파생한다. `models/gemini-4-hydrogen` 메타데이터(2026-11-15)는 입력 1,048,576·출력 65,536 에
 * thinking 을 켠 모델이고, 실측에서 MINIMAL 은 400 이었다. 단계를 thinking_level 로 보내게 하는
 * 자리는 Argon 과 같은 pi-runtime providers 기능의 google-shared 패치다.
 */
export function gemini4HydrogenModels(nativeModels) {
  if (nativeModels.some((model) => model.id === GEMINI_4_HYDROGEN_ID)) return [];
  const template = nativeModels.find((model) => model.id === GEMINI_4_HYDROGEN_TEMPLATE_ID);
  if (!template) throw new Error("pinned google catalog has no gemini-3.8-flash to derive Gemini 4 Hydrogen from");
  return [{
    ...template,
    id: GEMINI_4_HYDROGEN_ID,
    name: "Gemini 4 Hydrogen",
    cost: GEMINI_4_HYDROGEN_COST,
    contextWindow: 1_048_576,
    maxTokens: 65_536,
  }];
}

/**
 * Daybreak 모델 정의를 native 모델 하나에서 파생시킨다.
 *
 * 필드를 손으로 다 적지 않는다. `api`, `cost`, `reasoning` 같은 것을 빠뜨리면
 * provider 가 조용히 다른 요청을 만든다. 같은 계열인 272K native 모델을 틀로 쓰고
 * 다른 것만 덮는다.
 */
export function daybreakModels(nativeModels) {
  const template = nativeModels.find((model) => model.id === "gpt-5.6-terra");
  if (!template) throw new Error("pinned openai-codex catalog has no gpt-5.6-terra to derive Daybreak from");
  const base = {
    ...template,
    id: DAYBREAK_BASE_ID,
    name: "Daybreak Blue",
    contextWindow: 272_000,
    maxTokens: 128_000,
    thinkingLevelMap: DAYBREAK_THINKING_LEVEL_MAP,
  };
  delete base.upstreamModelId;
  delete base.serviceTier;
  const fast = {
    ...base,
    id: DAYBREAK_FAST_ID,
    name: "Daybreak Blue Fast",
    // Fast 는 별개 모델이 아니라 같은 모델의 우선 처리다. wire 에는 canonical ID 가
    // 가야 하고(`upstreamModelId`), tier 는 `priority` 여야 한다. pinned Fast 변형들이
    // 쓰는 것과 같은 모양이다.
    upstreamModelId: DAYBREAK_BASE_ID,
    serviceTier: "priority",
  };
  return [base, fast];
}

const GPT6_CODEX_IDS = Object.freeze(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna"]);

/**
 * Codex 레인의 기본 창은 272K 이고, 그보다 넓게 여는 모델만 여기에 적는다. 값은 Codex 백엔드
 * `/codex/models` 응답의 `context_window` 다 — pin 카탈로그(pi-ai 1.0.1)는 6.1 Sol 도 272K 로
 * 적어 둔다. 6.1 Sol 은 2026-10-24 응답에서 500,000 이었고(client_version 0.164.0), 같은 날
 * 326,290 토큰 입력 요청이 정상 완료됐다. 6.2 Sol 도 2026-11-18 응답(client_version 0.200.0)에서
 * 500,000 이다. 두 Astra 는 272,000 이라 기본 창을 쓴다 — 6.3 Astra 도 2026-12-12 응답
 * (client_version 0.220.0)에서 272,000 이고 `max_context_window` 만 872,000 이다. 모델 문서의
 * 1,050,000 은 Responses API 쪽 값이라 Codex 레인에는 싣지 않는다. 272K 를 넘는 입력은
 * `cost.tiers` 의 장문 단가로 계상된다.
 */
const CODEX_DEFAULT_CONTEXT_WINDOW = 272_000;
export const CODEX_CONTEXT_WINDOWS = Object.freeze({ "gpt-6.2-sol": 500_000, "gpt-6.1-sol": 500_000 });

/**
 * 핀 카탈로그에 아직 없는 GPT-6 행들. 핀에 있는 id 는 스스로 빠진다.
 *
 * 정의는 상류 0.87.1 의 `dist/providers/data/openai-codex.json` 에서 그대로 옮겼다.
 * `cost`·`thinkingLevelMap` 을 손으로 다시 적으면 조용히 달라지고, 5.6 에서 파생하지도
 * 않는다 — 6 은 개명이 아니라 다른 모델이다: 컨텍스트는 같은 272K 지만 가격이 절반이고
 * (2/10 대 5/30) thinkingLevelMap 이 off·low·medium 을 더 갖는다.
 *
 * `gpt-6.1-sol` 은 상류 카탈로그에 아직 없어서 Codex 백엔드 `/codex/models` 응답으로 확인했다:
 * 같은 effort 단계·같은 입력 형식. 창은 위 `CODEX_CONTEXT_WINDOWS` 가 정한다. 가격은 응답에 없어 OpenAI 가격표
 * (developers.openai.com/api/docs/pricing, 2026-09-30)에서 옮겼다 — 6-sol 과 캐시 읽기만
 * 다르다(0.20 → 0.10, 272K 초과 0.40 → 0.20). 상류가 6.1 을 싣는 날 이 행은 스스로 빈다.
 * 6-sol 행은 기존 세션·설정이
 * 그 id 를 가리켜도 풀리도록 남긴다 — 피커에서만 내렸다.
 *
 * `gpt-6.2-sol`·`gpt-6.2-astra` 는 pi-ai 1.5.2 에도 없어서 Codex 백엔드 `/codex/models`
 * (2026-11-18)로 확인했다: 6.1 Sol·6 Astra 와 effort 단계·입력 형식이 같고, 둘 다 effort
 * `none` 을 거절해서 `off` 는 핀의 6.1 Sol·6 Astra 처럼 null 이다. 가격은 OpenAI 모델 페이지
 * (developers.openai.com/api/docs/models/gpt-6.2-sol, gpt-6.2-astra)에서 옮겼다 — 6.2 Sol 은
 * 6.1 Sol 과 같고, 6.2 Astra 는 8/40(캐시 읽기 0.4, 쓰기 10)이며 272K 초과는 입력·캐시 두 배,
 * 출력 1.5배다. 6.1 Sol·6 Astra 는 핀에 남아 기존 세션·설정이 그대로 열린다 — 피커에서만 내렸다.
 * 6.2 Astra 도 피커에서 내렸다: 6.3 Astra 가 그 자리를 받고, 행은 기존 세션이 그 id 로 열리도록
 * 남긴다.
 *
 * `gpt-6.3-astra` 도 핀에 없다. Codex 백엔드 `/codex/models`(2026-12-12, client_version 0.220.0)에서
 * 6.2 Astra 와 같은 입력 형식·같은 272K 창·같은 Fast tier 를 확인했고, effort 는
 * low·medium·high·xhigh·max 에 `ultra`·`persistent` 가 더 붙는다. Rubato 단계에 없는 그 둘은
 * 보내지 않는다 — `persistent` 는 effort 를 아예 빼야 하는 모드라 `max` 로 대신하지 않는다.
 * effort `none` 은 목록에 없어 `off` 는 6.2 처럼 null 이다. 백엔드 행은 audio 입력도 열지만
 * Rubato 는 text·image 만 보낸다. 가격은 6.2 Astra 와 같다(모델 페이지 2026-12-12: 8/40,
 * 캐시 읽기 0.4, 쓰기 10, 272K 초과는 입력 16·캐시 0.8·출력 60·캐시 쓰기 20). Ultrafast 는
 * 이 모델 페이지가 지원하지 않는다고 적으므로 Fast(priority) 만 쓴다.
 *
 * `inputLimits`(0.87.0 신설)만 뺐다 — 0.86.1 은 그 필드를 읽지 않는다. 핀을 0.87 이상으로
 * 올리면 네이티브가 이 id 를 갖게 되어 이 주입은 스스로 빈다.
 */
export function gpt6CodexModels(nativeModels) {
  const missing = GPT6_CODEX_IDS.filter((id) => !nativeModels.some((model) => model.id === id));
  if (missing.length === 0) return [];
  // 모듈 상수를 그대로 넘기지 않는다. 이 파일의 파생들은 행을 제자리에서 고친다
  // (`daybreakModels` 의 `delete`) — 공유하면 다음 호출이 그 흔적을 물려받는다.
  return GPT6_CODEX_ROWS.filter((row) => missing.includes(row.id)).map((row) => ({ ...row }));
}

const GPT6_CODEX_COMPAT = Object.freeze({
  supportsOpenAIGrammarTools: true,
  supportsAdditionalTools: true,
  supportsToolSearch: true,
  supportsMidConvoSystemMessages: true,
});

/** 0.87.1 의 thinkingLevelMap 과 같은 값. `off` 는 0.86.1 도 아는 단계다. */
const GPT6_CODEX_THINKING_LEVEL_MAP = Object.freeze({
  off: "none",
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
});

/**
 * 두 Astra 는 effort `none` 을 거절한다 (6.2 는 API 가 거절하고, 6.3 은 지원 단계 목록에 없다).
 * 핀의 6.1 Sol·6 Astra 처럼 `off` 를 막는다.
 */
const NO_NONE_CODEX_THINKING_LEVEL_MAP = Object.freeze({ ...GPT6_CODEX_THINKING_LEVEL_MAP, off: null });

/** 0.87.1 의 cost 그대로. 5.6 의 값을 물려받으면 두 배로 계상된다. */
const GPT6_SOL_COST = Object.freeze({
  input: 2,
  output: 10,
  cacheRead: 0.2,
  cacheWrite: 2.5,
  tiers: Object.freeze([
    Object.freeze({ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0.4, cacheWrite: 5 }),
  ]),
});

/** 6.1 은 6 과 캐시 읽기만 다르다(반값). 입력·출력·캐시 쓰기는 같다. */
const GPT61_SOL_COST = Object.freeze({
  ...GPT6_SOL_COST,
  cacheRead: 0.1,
  tiers: Object.freeze([Object.freeze({ ...GPT6_SOL_COST.tiers[0], cacheRead: 0.2 })]),
});

const GPT62_ASTRA_COST = Object.freeze({
  input: 8,
  output: 40,
  cacheRead: 0.4,
  cacheWrite: 10,
  tiers: Object.freeze([
    Object.freeze({ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }),
  ]),
});

/** 6.3 Astra 는 6.2 Astra 와 같은 가격표다(2026-12-12). 한쪽이 움직이면 여기서 갈라진다. */
const GPT63_ASTRA_COST = GPT62_ASTRA_COST;

const GPT6_LUNA_COST = Object.freeze({
  input: 0.1,
  output: 0.5,
  cacheRead: 0.01,
  cacheWrite: 0.125,
  tiers: Object.freeze([
    Object.freeze({ inputTokensAbove: 272_000, input: 0.2, output: 0.75, cacheRead: 0.02, cacheWrite: 0.25 }),
  ]),
});

// 행 자체는 얼리지 않는다 — Daybreak 처럼 파생 단계가 `delete`·덮어쓰기로 손대는 자리다.
const GPT6_CODEX_ROWS = Object.freeze([
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: GPT61_SOL_COST,
    contextWindow: CODEX_CONTEXT_WINDOWS["gpt-6.2-sol"],
    maxTokens: 128_000,
    thinkingLevelMap: NO_NONE_CODEX_THINKING_LEVEL_MAP,
    compat: GPT6_CODEX_COMPAT,
  },
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: GPT63_ASTRA_COST,
    contextWindow: CODEX_DEFAULT_CONTEXT_WINDOW,
    maxTokens: 128_000,
    thinkingLevelMap: NO_NONE_CODEX_THINKING_LEVEL_MAP,
    compat: GPT6_CODEX_COMPAT,
  },
  {
    id: "gpt-6.2-astra",
    name: "GPT-6.2 Astra",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: GPT62_ASTRA_COST,
    contextWindow: CODEX_DEFAULT_CONTEXT_WINDOW,
    maxTokens: 128_000,
    thinkingLevelMap: NO_NONE_CODEX_THINKING_LEVEL_MAP,
    compat: GPT6_CODEX_COMPAT,
  },
  {
    id: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: GPT61_SOL_COST,
    contextWindow: CODEX_CONTEXT_WINDOWS["gpt-6.1-sol"],
    maxTokens: 128_000,
    thinkingLevelMap: GPT6_CODEX_THINKING_LEVEL_MAP,
    compat: GPT6_CODEX_COMPAT,
  },
  {
    id: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: GPT61_SOL_COST,
    contextWindow: CODEX_DEFAULT_CONTEXT_WINDOW,
    maxTokens: 128_000,
    thinkingLevelMap: GPT6_CODEX_THINKING_LEVEL_MAP,
    compat: GPT6_CODEX_COMPAT,
  },
  {
    id: "gpt-6-sol",
    name: "GPT-6 Sol",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: GPT6_SOL_COST,
    contextWindow: 272_000,
    maxTokens: 128_000,
    thinkingLevelMap: GPT6_CODEX_THINKING_LEVEL_MAP,
    compat: GPT6_CODEX_COMPAT,
  },
  {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: GPT6_LUNA_COST,
    contextWindow: 272_000,
    maxTokens: 128_000,
    thinkingLevelMap: GPT6_CODEX_THINKING_LEVEL_MAP,
    compat: GPT6_CODEX_COMPAT,
  },
]);

/**
 * Bind native provider loading to one explicit pi-ai package root.
 *
 * Missing files/exports fail at that root; this loader never falls back to the
 * Senpi or process-wide installation. The runtime resolver can therefore pass
 * a verified stock package without changing global module resolution.
 */
export function nativeProviderFactoryLoader(piAiRoot) {
  if (typeof piAiRoot !== "string" || piAiRoot.trim() === "") {
    throw new TypeError("native provider factory loader requires an explicit pi-ai package root");
  }
  const root = resolve(piAiRoot);
  return async (file, exportName) => {
    const source = join(root, "dist", "providers", file);
    const module = await import(pathToFileURL(source).href);
    const factory = module[exportName];
    if (typeof factory !== "function") {
      throw new Error(`pi-ai provider source ${root} has no ${exportName} in providers/${file}`);
    }
    return factory;
  };
}

const loadPinnedFactory = (file, exportName) =>
  nativeProviderFactoryLoader(senpiNested("@earendil-works/pi-ai"))(file, exportName);

/**
 * 모델 목록만 바꿔 끼운 provider. 다른 면은 전부 pinned 그대로다.
 *
 * `getModels` 를 감싸는 것으로 끝낸다. 새 provider 를 만들어 필드를 옮기면 auth,
 * refreshModels, filterModels, headers 가 조용히 빠진다.
 */
function withExtraModels(provider, extra) {
  const nativeGetModels = provider.getModels.bind(provider);
  return {
    ...provider,
    getModels: () => [...nativeGetModels(), ...extra],
  };
}

/** xAI 요청의 `max_output_tokens` 상한. 캐시 키 안정성을 위해 턴마다 같은 값이어야 한다. */
export const XAI_MAX_OUTPUT_TOKENS = 65_536;

function withMaxTokensCap(provider, cap) {
  const nativeGetModels = provider.getModels.bind(provider);
  return {
    ...provider,
    getModels: () => nativeGetModels().map((model) => ({
      ...model,
      maxTokens: Math.min(model.maxTokens > 0 ? model.maxTokens : cap, cap),
    })),
  };
}

function withContextWindowCap(provider, cap, windows = {}) {
  const nativeGetModels = provider.getModels.bind(provider);
  return {
    ...provider,
    getModels: () => nativeGetModels().map((model) => ({
      ...model,
      contextWindow: windows[model.id] ?? Math.min(model.contextWindow, cap),
    })),
  };
}

/**
 * 직결로 등록할 provider 들. 전부 pinned factory 로 만들고 Rubato decorator 로 감싼다.
 *
 * 감싸는 것은 `wrapProviderStreams` 하나뿐이다. native provider 는 `stream`/
 * `streamSimple` 을 provider 객체에 직접 달고 나오므로(`api` 필드가 없다) 그 축이
 * 감싸진다.
 *
 * Cursor 는 `cursor-route.mjs` 의 activation canary gate 를 한 겹 더 지난다. 모델
 * 정의는 하나도 만들지 않는다 — catalog 는 계정별 `GetUsableModels` 가 권위다.
 * Cursor 경로는 native HTTP/2 직결 하나다.
 */
export async function directProviders({
  cursor,
  anthropic,
  kiro,
  opencode: opencodeOptions,
  vertex: vertexOptions,
  env = process.env,
  speedIndexStore: speedStore = speedIndexStore(env),
  nativeFactoryLoader = loadPinnedFactory,
  routeFactories = {},
  readStoredCredential = storedCredentialReader(defaultTargetAuthPath(homedir(), env)),
  readSetupToken = readClaudeSetupToken,
  setupTokenPresence,
} = {}) {
  const cursorFactory =
    routeFactories.cursor
    ?? (env?.RUBATO_CURSOR_BACKEND === "connect" ? cursorDirectProvider : cursorSdkDirectProvider);
  const kiroFactory = routeFactories.kiro ?? kiroDirectProvider;
  const [openaiCodexProvider, xaiProvider, anthropicProvider, kiroNative, cursorProvider, opencodeProvider, vertexProvider] = await Promise.all([
    nativeFactoryLoader("openai-codex.js", "openaiCodexProvider"),
    nativeFactoryLoader("xai.js", "xaiProvider"),
    nativeFactoryLoader("anthropic.js", "anthropicProvider"),
    kiroFactory({ env, ...(kiro ?? {}) }),
    cursorFactory({ env, ...(cursor ?? {}) }),
    nativeFactoryLoader("opencode.js", "opencodeProvider"),
    nativeFactoryLoader("google-vertex.js", "googleVertexProvider"),
  ]);

  const codexNative = withContextWindowCap(openaiCodexProvider(), CODEX_DEFAULT_CONTEXT_WINDOW, CODEX_CONTEXT_WINDOWS);
  const codexNativeModels = codexNative.getModels();
  const codex = withPickerIds(
    withExtraModels(codexNative, [
      ...daybreakModels(codexNativeModels),
      ...gpt6CodexModels(codexNativeModels),
    ]),
    CODEX_PICKER_IDS,
  );

  // xAI 의 `xhigh` map 은 pinned 그대로다. grok-4.7 은 catalog 기본 차로다.
  //
  // catalog 는 grok 의 `maxTokens` 를 contextWindow(500k)와 같게 두는데, 그러면 pi 가
  // 매 호출 `max_output_tokens = contextWindow - 현재 컨텍스트 추정 - 4096` 을 보낸다
  // (`simple-options.js clampMaxTokensToContext`). xAI 는 그 값을 프롬프트 캐시 키에
  // 넣어서, 값이 턴마다 바뀌면 접두사가 같아도 전부 miss 다 (2026-09-02 실측:
  // 동일 body 재전송 cached 7808 → max_output_tokens 만 바꾸면 512). 고정 상한을 줘서
  // 컨텍스트가 거의 찰 때까지 같은 값이 나가게 한다.
  const xaiNative = xaiProvider();
  const xai = withPickerIds(
    withMaxTokensCap(withExtraModels(xaiNative, grok47Models(xaiNative.getModels())), XAI_MAX_OUTPUT_TOKENS),
    XAI_PICKER_IDS,
  );

  // Anthropic 은 pinned provider + setup-token fallback resolver 하나다. wire 와
  // tool 이름 규칙은 pin 이 소유한다. pin 에 빠진 모델만 파생한다. 피커에서 내린
  // Fable 5.1, Opus 5.5, Sonnet 5.5 도 저장된 세션·설정이 계속 열리도록 정의는 남긴다.
  const anthropicBase = withClaudeSetupToken(anthropicProvider(), anthropic ?? { env });
  const anthropicNative = withPickerIds(
    withExtraModels(anthropicBase, [
      ...fable52Models(anthropicBase.getModels()),
      ...fable51Models(anthropicBase.getModels()),
      ...opus56Models(anthropicBase.getModels()),
      ...opus55Models(anthropicBase.getModels()),
      ...sonnet56Models(anthropicBase.getModels()),
      ...sonnet55Models(anthropicBase.getModels()),
      ...haiku55Models(anthropicBase.getModels()),
    ]),
    ANTHROPIC_PICKER_IDS,
  );

  // pi 1.10 dropped the Contributor Free row. Keep the exact free id used by saved
  // settings, title generation and Dream. Never route an unavailable free id to paid Spark.
  const openCodeNative = opencodeProvider();
  const [freeId] = OPENCODE_PICKER_IDS;
  const spark = openCodeNative.getModels().find((model) => model.id === "muse-spark-1.3");
  const free = spark && !openCodeNative.getModels().some((model) => model.id === freeId)
    ? [{ ...spark, id: freeId, name: "Muse Spark 1.3 Free", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }]
    : [];
  const opencode = withOpenCodeKeychain(
    withPickerIds(withExtraModels(openCodeNative, free), OPENCODE_PICKER_IDS),
    { env, ...(opencodeOptions ?? {}) },
  );

  // Vertex 는 pinned factory 에 Argon 한 행을 더하고 피커를 그 행으로 줄인다. Antigravity 구독과
  // 다른 레인이다 — 자격증명은 Keychain `vertex` 의 서비스 계정 JSON 또는 express 모드 API 키다.
  const vertexNative = vertexProvider();
  const vertex = withVertexKeychain(
    withPickerIds(withExtraModels(vertexNative, gemini4ArgonModels(vertexNative.getModels())), VERTEX_PICKER_IDS),
    { env, ...(vertexOptions ?? {}) },
  );

  const store = speedStore;
  const setupOptions = { env, ...(anthropic ?? {}) };
  const foundSetupToken = await readSetupToken(setupOptions);
  const hasSetupToken = setupTokenPresence ?? setupTokenPresenceReader({ ...setupOptions, found: foundSetupToken });
  store?.startProbes?.();
  const wrap = (provider) => wrapProviderStreams(
    withCustomModels(
      withSubAccountCopies(provider, { readStoredCredential, hasSetupToken: provider.id === "anthropic" && hasSetupToken }),
      { env },
    ),
    { speedIndexStore: store },
  );

  return [
    wrap(codex),
    wrap(xai),
    wrap(cursorProvider),
    wrap(anthropicNative),
    wrap(withKiroSidecarEnsure(
      kiroNative,
      kiro?.ensureKiro ?? (() => ensureKiroSidecar(env)),
    )),
    wrap(opencode),
    wrap(vertex),
  ];
}
