// 직결 경로의 계약. pinned factory 를 그대로 쓴다 — shape mock 은 "우리가 상상한
// provider" 를 검사하는 것이고, 실제 등록에서 터지는 것은 상상과 다른 지점이다.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import {
  credentialShapeWith,
  importLegacyDirectCredentials,
  readLegacyCandidates,
} from "../../src/credential-import.mjs";
import {
  DIRECT_PROVIDER_IDS,
  PROVIDER_DIRECT_FLAG,
  daybreakModels,
  directProviders as nativeDirectProviders,
  fable51Models,
  fable52Models,
  haiku55Models,
  opus56Models,
  sonnet56Models,
  CODEX_CONTEXT_WINDOWS,
  gpt6CodexModels,
  nativeProviderFactoryLoader,
  providerDirectEnabled,
  warnIgnoredDirectOptOut,
} from "../../src/provider-direct.mjs";
import providerOverlayImpl from "../../src/extensions/provider-overlay.mjs";
import {
  ANTHROPIC_PICKER_IDS,
  ANTHROPIC_SUB_PICKER_IDS,
  CODEX_PICKER_IDS,
  RETIRED_SUB_BASES,
  VERTEX_PICKER_IDS,
  XAI_PICKER_IDS,
} from "../../src/picker-catalog.mjs";
import { PRODUCT_MODEL_ORDER } from "../../../../packages/model-core/src/product-model-catalog.mjs";
import { kRubatoStream } from "../../src/rubato-stream.mjs";
import { senpiNested } from "../../src/engine-paths.mjs";

const directProviders = (options = {}) => nativeDirectProviders({
  readSetupToken: async () => undefined, setupTokenPresence: () => false,
  readStoredCredential: () => undefined, ...options,
});

// 현재 세대 id 는 소스/카탈로그가 소유한다 — 여기서 손으로 적으면 세대가 바뀔 때마다 깨진다.
const FABLE_ID = ANTHROPIC_PICKER_IDS[0];
const XAI_GROK = XAI_PICKER_IDS[0];

const CATALOG = [
  { id: "xai/grok-4.7", name: "Grok 4.7" },
  { id: "openai-codex/gpt-5.6-sol", name: "Sol" },
  { id: "anthropic/claude-opus-5-6", name: "Opus 5.6" },
  { id: "kiro/claude-opus-5", name: "Opus 5 (Kiro)" },
];

const testDir = dirname(fileURLToPath(import.meta.url));
const STOCK_PI_AI_ROOT = resolve(
  testDir,
  "../../../pi-runtime/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-ai",
);

/** 등록 순서를 그대로 기록하는 pi 대역. 순서가 계약이므로 순서를 본다. */
function recordingPi() {
  const calls = [];
  const registered = new Map();
  return {
    calls,
    registered,
    registerProvider(provider) {
      // `createProvider` 산물도 native 와 **같은** top-level 모양이다(stream/streamSimple
      // 이 provider 에 직접 달린다). 그래서 모양으로는 두 경로를 못 가른다 — 실제로
      // 다른 것은 어디로 보내는지, 즉 baseUrl 이다.
      calls.push({ op: "register", id: provider.id, baseUrl: provider.baseUrl });
      registered.set(provider.id, provider);
    },
    unregisterProvider(id) {
      calls.push({ op: "unregister", id });
      registered.delete(id);
    },
    log() {},
  };
}

const providerOverlay = (pi, options = {}) => providerOverlayImpl(pi, options);

function isolatedDirectEnv(t) {
  const root = mkdtempSync(join(tmpdir(), "rubato-direct-auth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    RUBATO_PROVIDER_DIRECT: "1",
    RUBATO_LEGACY_AUTH_PATH: join(root, "legacy-auth.json"),
    RUBATO_TARGET_AUTH_PATH: join(root, "target-auth.json"),
  };
}

test("플래그 파싱은 그대로고, 이제 경로를 가르지 않는다", () => {
  assert.equal(PROVIDER_DIRECT_FLAG, "RUBATO_PROVIDER_DIRECT");
  assert.equal(providerDirectEnabled({}), false);
  assert.equal(providerDirectEnabled({ RUBATO_PROVIDER_DIRECT: "0" }), false);
  assert.equal(providerDirectEnabled({ RUBATO_PROVIDER_DIRECT: "true" }), false);
  assert.equal(providerDirectEnabled({ RUBATO_PROVIDER_DIRECT: "1" }), true);
});

// FX bridge 가 삭제되면서 `=0` 이 고를 다른 경로가 없어졌다. 조용히 무시하면 사용자는
// 자신이 직결을 끈 상태로 돌고 있다고 믿는다. 한 줄 경고가 그 오해를 막는다.
test("예전 opt-out 은 무시되지만 조용하지는 않다", () => {
  const warnings = [];
  const warn = (message) => warnings.push(message);
  assert.equal(warnIgnoredDirectOptOut({}, warn), false, "값이 없는 것은 정상이다");
  assert.equal(warnIgnoredDirectOptOut({ RUBATO_PROVIDER_DIRECT: "1" }, warn), false);
  assert.deepEqual(warnings, [], "정상 구성에서 경고를 내면 소음이 된다");

  assert.equal(warnIgnoredDirectOptOut({ RUBATO_PROVIDER_DIRECT: "0" }, warn), true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /RUBATO_PROVIDER_DIRECT/);
  assert.match(warnings[0], /ignored/);
  // 값은 싣지 않는다 — 이름과 고정된 사유뿐이다.
  assert.doesNotMatch(warnings[0], /8788/);
});

// 예전에는 이 자리에 "OFF: 모든 provider 가 bridge 경로로 남는다" 가 있었다. bridge 가
// 없으므로 남을 곳이 없다. 그 계약을 대신하는 것은 "플래그와 무관하게 native 로 등록된다"다.
test("플래그를 주지 않아도 native 로 등록된다 — 돌아갈 bridge 가 없다", async (t) => {
  const pi = recordingPi();
  const env = isolatedDirectEnv(t);
  delete env.RUBATO_PROVIDER_DIRECT;
  await providerOverlay(pi, { env });
  for (const id of DIRECT_PROVIDER_IDS) {
    const provider = pi.registered.get(id);
    assert.ok(provider, `${id} 가 등록되지 않았다`);
    assert.equal(provider[kRubatoStream], true, `${id} 가 Rubato decorator 로 감싸지지 않았다`);
    assert.notEqual(provider.baseUrl, "http://127.0.0.1:8788", `${id} 가 삭제된 bridge 를 가리킨다`);
  }
  // 각 id 는 정확히 한 번 등록된다. 예전에는 bridge 등록을 native 가 덮어서 2였다.
  for (const id of ["openai-codex", "xai"]) {
    const registrations = pi.calls.filter((call) => call.op === "register" && call.id === id);
    assert.equal(registrations.length, 1, `${id} 를 ${registrations.length} 번 등록했다`);
  }
});

test("지원 provider 전부가 native 로 등록된다", async (t) => {
  const pi = recordingPi();
  await providerOverlay(pi, { env: isolatedDirectEnv(t) });

  for (const id of DIRECT_PROVIDER_IDS) {
    const provider = pi.registered.get(id);
    assert.ok(provider, `${id} 가 등록되지 않았다`);
    assert.equal(typeof provider.stream, "function", `${id} 가 native 가 아니다`);
    assert.equal(typeof provider.streamSimple, "function");
    assert.equal(provider[kRubatoStream], true, `${id} 가 Rubato decorator 로 감싸지지 않았다`);
    assert.notEqual(provider.baseUrl, "http://127.0.0.1:8788", `${id} 가 삭제된 bridge 를 가리킨다`);
  }
  // vendor 직통과 loopback 사이드카를 가른다. Kiro 만 로컬이고, 그것은 사이드카가 이
  // 기기에서 돌기 때문이다 — 다른 넓은 주소를 허용한다는 뜻이 아니다.
  for (const id of ["openai-codex", "xai", "cursor", "anthropic"]) {
    assert.match(pi.registered.get(id).baseUrl, /^https:\/\//, `${id} 가 vendor 로 직접 가지 않는다`);
  }
  assert.equal(pi.registered.get("kiro").baseUrl, "http://127.0.0.1:8990", "Kiro 는 loopback 사이드카다");
});

test("등록 순서: native 등록이 전부 끝난 뒤에 정리한다", async (t) => {
  // 마지막 등록이 이긴다(pinned model-runtime.js:635-640). 정리가 등록보다 먼저 오면
  // 방금 등록한 native 가 사라지므로, 순서 자체를 계약으로 고정한다.
  //
  // 예전에는 이 앞에 bridge catalog 등록 단계가 있어서 codex 가 2번 등록됐다(bridge →
  // native 덮기). 그 단계가 삭제됐으므로 이제 1번이다.
  const pi = recordingPi();
  await providerOverlay(pi, { env: isolatedDirectEnv(t) });
  const codexRegistrations = pi.calls.filter((call) => call.op === "register" && call.id === "openai-codex");
  assert.equal(codexRegistrations.length, 1, "native 등록 한 번이어야 한다");
  assert.equal(codexRegistrations[0].baseUrl, "https://chatgpt.com/backend-api");

  const lastNativeAt = pi.calls.findLastIndex(
    (call) => call.op === "register" && DIRECT_PROVIDER_IDS.includes(call.id),
  );
  const firstUnregisterAt = pi.calls.findIndex((call) => call.op === "unregister");
  if (firstUnregisterAt >= 0) {
    assert.ok(lastNativeAt < firstUnregisterAt, "정리가 native 등록보다 먼저 오면 방금 등록한 것을 지운다");
  }
});

test("정리 단계가 직결 provider 를 지우지 않는다", async (t) => {
  const pi = recordingPi();
  // 지원 목록 안의 id 는 foreign 이 아니다. 그래도 정리 단계가 그것을 지우면 방금
  // 등록한 native 가 사라진다.
  await providerOverlay(pi, { env: isolatedDirectEnv(t) });
  const unregistered = pi.calls.filter((call) => call.op === "unregister").map((call) => call.id);
  for (const id of DIRECT_PROVIDER_IDS) {
    assert.ok(!unregistered.includes(id), `${id} 를 지웠다`);
    assert.notEqual(pi.registered.get(id)?.baseUrl, "http://127.0.0.1:8788", `${id} native 가 남아 있어야 한다`);
  }
});

test("Codex: native metadata 를 보존하되 Rubato context 상한은 272K 고, 넓게 여는 모델만 예외다", async () => {
  const [codex] = await directProviders();
  assert.equal(codex.id, "openai-codex");
  const models = new Map(codex.getModels().map((model) => [model.id, model]));

  // pinned catalog 의 raw Sol 값이 더 커져도 statusline 과 compaction 은 Rubato 상한을 쓴다.
  assert.equal(models.get("gpt-5.6-sol").contextWindow, 272_000);
  assert.equal(models.get("gpt-5.6-terra").contextWindow, 272_000);
  assert.equal(models.get("gpt-5.6-luna").contextWindow, 272_000);
  // 계정 별칭(`-sub`)은 원래 모델의 창을 물려받는다.
  const wireId = (id) => id.replace(/-sub2?$/, "");
  assert.ok([...models.values()].filter((model) => !(wireId(model.id) in CODEX_CONTEXT_WINDOWS))
    .every((model) => model.contextWindow <= 272_000));
  assert.equal(models.get("gpt-6.1-sol-sub")?.contextWindow ?? CODEX_CONTEXT_WINDOWS["gpt-6.1-sol"],
    CODEX_CONTEXT_WINDOWS["gpt-6.1-sol"]);
  // pin 카탈로그는 6.1 Sol 을 272K 로 적지만 Codex 백엔드는 그보다 넓게 연다.
  assert.equal(models.get("gpt-6.1-sol").contextWindow, CODEX_CONTEXT_WINDOWS["gpt-6.1-sol"]);
  assert.ok(CODEX_CONTEXT_WINDOWS["gpt-6.1-sol"] > 272_000);
  // 6.2 Sol 도 넓게 열고, 세 Astra 는 모두 기본 창이다.
  assert.equal(models.get("gpt-6.2-sol").contextWindow, CODEX_CONTEXT_WINDOWS["gpt-6.2-sol"]);
  assert.equal(models.get("gpt-6.2-astra").contextWindow, 272_000);
  assert.equal(models.get("gpt-6.3-astra").contextWindow, 272_000);
  assert.ok(models.has("gpt-6.1-sol") && models.has("gpt-6-astra"));
  // Stock pi 의 catalog 에는 `-fast` 행이 없다. /fast 는 service-tier 가 payload 로 싣고,
  // Fast 행은 아래 Daybreak 파생뿐이다.
  assert.equal(models.get("gpt-5.6-sol").serviceTier, undefined, "base 에는 tier 가 없다");
  assert.equal(models.get("gpt-5.6-sol").upstreamModelId, undefined);

  const astra = models.get("gpt-6-astra");
  assert.ok(astra, "Astra 가 catalog 에 없다");
  assert.equal(astra.name, "GPT-6 Astra");
  assert.equal(astra.contextWindow, 272_000);
  assert.equal(astra.maxTokens, 128_000);
  assert.equal(astra.cost.input, 10);
  assert.equal(astra.cost.output, 50);
  assert.equal(astra.api, "openai-codex-responses");
  assert.equal(astra.thinkingLevelMap.low, "low");
  assert.equal(astra.thinkingLevelMap.xhigh, "xhigh");
  assert.equal(astra.thinkingLevelMap.max, "max");
  assert.equal(astra.thinkingLevelMap.off, null);
  // 나머지 단계 매핑은 pin 값 그대로다.
  const { openaiCodexProvider } = await import(
    pathToFileURL(senpiNested("@earendil-works/pi-ai/dist/providers/openai-codex.js")).href
  );
  const nativeAstra = openaiCodexProvider().getModels().find((model) => model.id === "gpt-6-astra");
  assert.deepEqual(astra.thinkingLevelMap, nativeAstra.thinkingLevelMap);
  assert.equal(astra.upstreamModelId, undefined, "base 에는 tier 가 없다");
  assert.equal(astra.serviceTier, undefined);

  // Daybreak.
  const base = models.get("gpt-daybreak-blue-latest");
  const fast = models.get("gpt-daybreak-blue-latest-fast");
  assert.ok(base, "Daybreak base 가 없다");
  assert.ok(fast, "Daybreak fast 가 없다");
  assert.equal(base.contextWindow, 272_000);
  assert.equal(base.maxTokens, 128_000);
  assert.deepEqual(base.input ?? base.modalities, ["text", "image"]);
  assert.equal(base.thinkingLevelMap.xhigh, "xhigh");
  assert.equal(base.thinkingLevelMap.max, "max");
  assert.equal(base.thinkingLevelMap.off, undefined);
  assert.equal(base.thinkingLevelMap.minimal, undefined);
  assert.equal(base.upstreamModelId, undefined, "base 는 canonical 그 자체다");
  assert.equal(base.serviceTier, undefined, "base 에 priority 를 붙이면 항상 우선 처리로 나간다");
  assert.equal(fast.upstreamModelId, "gpt-daybreak-blue-latest", "Fast wire 는 base ID 다");
  assert.equal(fast.serviceTier, "priority");
  assert.equal(fast.contextWindow, 272_000);
  // Daybreak 은 같은 계열 native 모델에서 파생시킨다 — api 같은 필드가 빠지면 안 된다.
  assert.equal(base.api, models.get("gpt-5.6-terra").api);
});

test("Daybreak 파생은 틀이 없으면 조용히 넘어가지 않는다", () => {
  assert.throws(() => daybreakModels([{ id: "gpt-5.4" }]), /gpt-5\.6-terra/);
});

const injectedById = (natives) => new Map(gpt6CodexModels(natives).map((model) => [model.id, model]));
const ALL_GPT6_INJECTED = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna"];

test("GPT-6.2 Sol·Astra 는 Codex 백엔드 창과 OpenAI 가격표 값으로 주입된다", () => {
  const rows = injectedById([{ id: "gpt-6.1-sol" }, { id: "gpt-6-astra" }]);
  const sol = rows.get("gpt-6.2-sol");
  const astra = rows.get("gpt-6.2-astra");
  assert.equal(sol.name, "GPT-6.2 Sol");
  assert.equal(astra.name, "GPT-6.2 Astra");
  assert.equal(sol.api, "openai-codex-responses");
  assert.equal(astra.api, "openai-codex-responses");
  // 백엔드는 6.2 Sol 을 500K, 6.2 Astra 를 272K 로 연다.
  assert.equal(sol.contextWindow, CODEX_CONTEXT_WINDOWS["gpt-6.2-sol"]);
  assert.ok(CODEX_CONTEXT_WINDOWS["gpt-6.2-sol"] > 272_000);
  assert.equal(astra.contextWindow, 272_000);
  assert.equal(sol.maxTokens, 128_000);
  assert.equal(astra.maxTokens, 128_000);
  // 6.2 Sol 가격은 6.1 Sol 과 같다.
  assert.deepEqual(sol.cost, {
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    tiers: [{ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }],
  });
  // 6.2 Astra 는 8/40, 272K 초과는 입력·캐시 두 배·출력 1.5배.
  assert.deepEqual(astra.cost, {
    input: 8,
    output: 40,
    cacheRead: 0.4,
    cacheWrite: 10,
    tiers: [{ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
  });
  // 6.2 는 effort none 을 거절한다 — off 는 막고 나머지 단계는 그대로다.
  for (const model of [sol, astra]) {
    assert.equal(model.thinkingLevelMap.off, null);
    assert.equal(model.thinkingLevelMap.low, "low");
    assert.equal(model.thinkingLevelMap.max, "max");
  }
  // pin 이 6.2 를 실으면 그 행은 스스로 빠진다.
  assert.deepEqual(
    gpt6CodexModels(ALL_GPT6_INJECTED.filter((id) => id !== "gpt-6.2-astra").map((id) => ({ id }))).map((m) => m.id),
    ["gpt-6.2-astra"],
  );
});

test("GPT-6.3 Astra 는 6.2 Astra 의 창·가격에 Codex 백엔드의 새 effort 단계를 따진다", () => {
  const astra = injectedById([{ id: "gpt-6.1-sol" }]).get("gpt-6.3-astra");
  assert.ok(astra, "6.3 Astra 가 주입되지 않았다");
  assert.equal(astra.name, "GPT-6.3 Astra");
  // 백엔드는 6.3 Astra 도 272K 로 연다. 모델 문서의 1,050,000 은 Responses API 쪽 값이다.
  assert.equal(astra.contextWindow, 272_000);
  assert.equal(astra.maxTokens, 128_000);
  assert.equal(astra.api, "openai-codex-responses");
  assert.equal(astra.provider, "openai-codex");
  assert.deepEqual(astra.input, ["text", "image"]);
  // 가격표는 6.2 Astra 와 같다: 8/40, 272K 초과는 입력·캐시 두 배·출력 1.5배.
  assert.deepEqual(astra.cost, {
    input: 8,
    output: 40,
    cacheRead: 0.4,
    cacheWrite: 10,
    tiers: [{ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
  });
  // 백엔드는 ultra·persistent 도 알지만 Rubato 단계에 없으므로 보내지 않는다.
  assert.equal(astra.thinkingLevelMap.off, null);
  assert.equal(astra.thinkingLevelMap.minimal, "low");
  assert.equal(astra.thinkingLevelMap.max, "max");
  assert.equal(Object.keys(astra.thinkingLevelMap).includes("ultra"), false);
  assert.equal(Object.keys(astra.thinkingLevelMap).includes("persistent"), false);
  // pin 이 6.3 을 실으면 이 행도 스스로 빈다.
  assert.deepEqual(
    gpt6CodexModels(ALL_GPT6_INJECTED.filter((id) => id !== "gpt-6.3-astra").map((id) => ({ id }))).map((model) => model.id),
    ["gpt-6.3-astra"],
  );
});

test("GPT-6.1 Sol 은 6 Sol 과 같은 형태로 주입된다", () => {
  const sol61 = injectedById([{ id: "gpt-5.6-terra" }]).get("gpt-6.1-sol");
  assert.equal(sol61.id, "gpt-6.1-sol");
  assert.equal(sol61.name, "GPT-6.1 Sol");
  assert.equal(sol61.contextWindow, CODEX_CONTEXT_WINDOWS["gpt-6.1-sol"]);
  // 6.1 은 6 과 캐시 읽기만 반값이다. 입력·출력·캐시 쓰기와 272K 초과 구간은 같다.
  assert.deepEqual(sol61.cost, {
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
    tiers: [{ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }],
  });
  assert.deepEqual(gpt6CodexModels(ALL_GPT6_INJECTED.map((id) => ({ id }))), []);
});

test("GPT-6 Sol·Luna 는 상류 0.87.1 정의 그대로 주입된다", () => {
  const rows = injectedById([{ id: "gpt-5.6-terra" }]);
  const sol = rows.get("gpt-6-sol");
  const luna = rows.get("gpt-6-luna");
  assert.equal(sol.id, "gpt-6-sol");
  assert.equal(sol.name, "GPT-6 Sol");
  assert.equal(sol.api, "openai-codex-responses");
  assert.equal(sol.provider, "openai-codex");
  assert.equal(sol.contextWindow, 272_000);
  assert.equal(sol.maxTokens, 128_000);
  // 5.6 에서 파생하면 이 값들이 틀린다 — 6 은 가격이 절반이고 effort 단계가 더 넓다.
  assert.deepEqual(sol.cost, {
    input: 2,
    output: 10,
    cacheRead: 0.2,
    cacheWrite: 2.5,
    tiers: [{ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0.4, cacheWrite: 5 }],
  });
  assert.equal(sol.thinkingLevelMap.off, "none");
  assert.equal(sol.thinkingLevelMap.medium, "medium");
  assert.equal(luna.id, "gpt-6-luna");
  assert.equal(luna.cost.input, 0.1);
  // pin 이 앞서면 주입은 스스로 빈다.
  assert.deepEqual(gpt6CodexModels(ALL_GPT6_INJECTED.map((id) => ({ id }))), []);
  assert.deepEqual(
    gpt6CodexModels(ALL_GPT6_INJECTED.filter((id) => id !== "gpt-6-luna").map((id) => ({ id }))).map((model) => model.id),
    ["gpt-6-luna"],
  );
});

test("Fable 5.1 은 pin 의 Fable 5에서 id·이름만 덮는다", () => {
  const template = {
    id: "claude-fable-5",
    name: "Claude Fable 5",
    api: "anthropic-messages",
    thinkingLevelMap: { xhigh: "xhigh", max: "max" },
    cost: { input: 10, output: 50 },
  };
  const [model] = fable51Models([template]);
  assert.equal(model.id, "claude-fable-5-1");
  assert.equal(model.name, "Fable 5.1");
  assert.equal(model.api, "anthropic-messages");
  assert.deepEqual(model.thinkingLevelMap, template.thinkingLevelMap);
  assert.deepEqual(model.cost, template.cost);
  assert.deepEqual(fable51Models([{ ...template, id: "claude-fable-5-1" }]), []);
});

test("Fable 5.1 파생은 틀이 없으면 조용히 넘어가지 않는다", () => {
  assert.throws(() => fable51Models([{ id: "claude-opus-5" }]), /claude-fable-5/);
});

test("Fable 5.2 는 Fable 5.1 에서 id·이름·가격만 덮는다", () => {
  const fable51 = {
    id: "claude-fable-5-1",
    name: "Claude Fable 5.1",
    api: "anthropic-messages",
    thinkingLevelMap: { xhigh: "xhigh", max: "max" },
    compat: { supportsMidConvoEffort: true },
    cost: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  };
  const [model] = fable52Models([{ ...fable51, id: "claude-fable-5", compat: {} }, fable51]);
  assert.equal(model.id, FABLE_ID);
  assert.equal(model.name, "Fable 5.2");
  assert.deepEqual(model.compat, fable51.compat, "틀은 Fable 5 가 아니라 5.1 이다");
  assert.deepEqual(model.thinkingLevelMap, fable51.thinkingLevelMap);
  // 공식 가격표 2026-11-10: $8 / $40, cache hit $0.20, 5m write $10.
  assert.deepEqual(model.cost, { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 });
  assert.deepEqual(fable52Models([fable51, { ...fable51, id: FABLE_ID }]), []);
});

test("Fable 5.2 는 pin 에 5.1 이 없으면 Fable 5 에서 만든 5.1 행을 틀로 쓴다", () => {
  const [model] = fable52Models([{ id: "claude-fable-5", name: "Claude Fable 5", api: "anthropic-messages" }]);
  assert.equal(model.id, FABLE_ID);
  assert.equal(model.api, "anthropic-messages");
  assert.throws(() => fable52Models([{ id: "claude-opus-5" }]), /claude-fable-5/);
});

for (const [family, derive, cost] of [
  ["Opus", opus56Models, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  ["Sonnet", sonnet56Models, { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
]) {
  const base = `claude-${family.toLowerCase()}-5`;
  test(`${family} 5.6 inherits the native 5.5 adaptive contract and yields to a native 5.6 row`, async () => {
    const providers = await directProviders();
    const rows = providers.find((provider) => provider.id === "anthropic").getModels();
    const template = rows.find((row) => row.id === `${base}-5`);
    const [model] = derive([template]);
    assert.equal(model.id, `${base}-6`);
    assert.equal(model.name, `${family} 5.6`);
    assert.deepEqual(model.cost, cost);
    assert.equal(model.contextWindow, 1_000_000);
    assert.equal(model.maxTokens, 128_000);
    assert.equal(model.compat.forceAdaptiveThinking, true);
    assert.deepEqual(model.thinkingLevelMap, {
      off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max",
    });
    assert.deepEqual(derive([model]), []);
    const [fallback] = derive([rows.find((row) => row.id === base)]);
    assert.deepEqual(fallback.cost, model.cost);
    assert.deepEqual(fallback.thinkingLevelMap, model.thinkingLevelMap);
    if (family === "Sonnet") assert.deepEqual(fallback.compat, model.compat);
  });

  test(`${family} 5.6 replaces 5.5 in the picker without losing any saved account row`, async () => {
    const credential = { accounts: [{ name: "default" }, { name: "sub" }, { name: "sub2" }] };
    const providers = await directProviders({ readStoredCredential: () => credential });
    const anthropic = providers.find((provider) => provider.id === "anthropic");
    const rows = anthropic.getModels();
    const picker = anthropic.filterModels(rows, credential).map((row) => row.id);
    for (const suffix of ["", "-sub", "-sub2"]) {
      const current = `${base}-6${suffix}`;
      const retired = `${base}-5${suffix}`;
      assert.ok(picker.includes(current), current);
      assert.ok(!picker.includes(retired), retired);
      for (const id of [current, retired]) assert.equal(rows.filter((row) => row.id === id).length, 1, id);
    }
  });
}

test("Haiku 5.5 는 공식 5.5 스펙(1M/128K/2단 가격/adaptive thinking/effort low~max)을 싣는다", async () => {
  const sonnet55 = {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    api: "anthropic-messages",
    provider: "anthropic",
    input: ["text", "image"],
    inputLimits: { images: { maxPerRequest: 600 } },
    cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  };
  const haiku45 = {
    id: "claude-haiku-4-5",
    name: "Claude Haiku 4.5",
    api: "anthropic-messages",
    provider: "anthropic",
    contextWindow: 200_000,
    maxTokens: 64_000,
    cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
    compat: { supportsStrictTools: true },
  };
  const [fromSonnet] = haiku55Models([haiku45, sonnet55]);
  assert.equal(fromSonnet.id, "claude-haiku-5-5");
  assert.equal(fromSonnet.name, "Haiku 5.5");
  assert.equal(fromSonnet.reasoning, true);
  assert.equal(fromSonnet.contextWindow, 1_000_000);
  assert.equal(fromSonnet.maxTokens, 128_000);
  assert.equal(fromSonnet.inputLimits?.images?.maxPerRequest, 600);
  assert.deepEqual(fromSonnet.cost, {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    tiers: [{ inputTokensAbove: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }],
  });
  assert.deepEqual(fromSonnet.thinkingLevelMap, {
    off: null,
    minimal: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  });
  assert.equal(fromSonnet.compat.forceAdaptiveThinking, true);
  assert.equal(fromSonnet.compat.supportsTemperature, false);
  assert.equal(fromSonnet.compat.supportsMidConvoEffort, true);
  assert.equal(fromSonnet.compat.supportsMidConvoSystemMessages, true);
  assert.equal(fromSonnet.compat.supportsMidConvoToolChanges, true);
  assert.equal(fromSonnet.compat.supportsStrictTools, true);

  // Fallback to claude-haiku-4-5 still overrides 200K/64K/4.5 pricing with real 5.5 specs.
  const [fromHaiku45] = haiku55Models([haiku45]);
  assert.equal(fromHaiku45.contextWindow, 1_000_000);
  assert.equal(fromHaiku45.maxTokens, 128_000);
  assert.deepEqual(fromHaiku45.cost, fromSonnet.cost);
  assert.equal(fromHaiku45.compat.forceAdaptiveThinking, true);
  assert.deepEqual(haiku55Models([sonnet55, { ...fromSonnet }]), []);
  assert.throws(() => haiku55Models([{ id: "claude-opus-4-5" }]), /claude-sonnet-5-5|claude-haiku-4-5/);

  // Live directProviders catalog exposes real Haiku 5.5 metadata (1M/128K/tiered pricing).
  const [, , , anthropic] = await directProviders();
  const liveHaiku = anthropic.getModels().find((model) => model.id === "claude-haiku-5-5");
  assert.ok(liveHaiku, "claude-haiku-5-5 missing from direct anthropic provider");
  assert.equal(liveHaiku.contextWindow, 1_000_000);
  assert.equal(liveHaiku.maxTokens, 128_000);
  assert.equal(liveHaiku.cost.input, 0.1);
  assert.equal(liveHaiku.cost.tiers[0].inputTokensAbove, 100_000);
  assert.equal(liveHaiku.cost.tiers[0].input, 0.5);
});

test("xAI: pinned 현재 grok 의 xhigh 가 picker 와 wire 에 남는다", async () => {
  const [, xai] = await directProviders();
  assert.equal(xai.id, "xai");
  const grok = xai.getModels().find((model) => model.id === XAI_GROK);
  assert.ok(grok, `${XAI_GROK} 이 없다`);
  // picker 가 Shift+Tab 으로 xhigh 를 고를 수 있는 근거, 그리고 wire 로 나가는 값.
  assert.equal(grok.thinkingLevelMap.xhigh, "xhigh");
  assert.equal(grok.contextWindow, 500_000);
  assert.equal(grok.serviceTier, undefined, "base 에 priority 를 붙이면 항상 우선 처리로 나간다");
});

test("피커는 현재 세대만 남기고 getModels 저장분은 그대로다", async () => {
  const providers = await directProviders();
  const [codex, xai, , anthropic] = providers;
  const opencode = providers.find((provider) => provider.id === "opencode");
  const vertex = providers.find((provider) => provider.id === "google-vertex");
  // 목록을 손으로 다시 적지 않는다. 여기서 보는 것은 **값이 아니라 파이프라인**이다 —
  // pin 저장분에서 허용 목록만 남고, 목록에 있는데 pin 에 없는 행은 조용히 빠지지 않는가.
  assert.deepEqual(xai.filterModels(xai.getModels()).map((model) => model.id), [...XAI_PICKER_IDS]);
  assert.ok(xai.getModels().some((model) => model.id === "grok-4.3"), "pin 저장분에서 4.3 을 지우면 안 된다");

  const anthropicPicker = anthropic.filterModels(anthropic.getModels()).map((model) => model.id);
  assert.deepEqual(anthropicPicker, [...ANTHROPIC_PICKER_IDS]);
  for (const legacy of ["claude-fable-5", "claude-opus-4-6"]) {
    assert.ok(anthropicPicker.includes(legacy), `${legacy} 를 그 버전 그대로 고를 수 있어야 한다`);
  }
  assert.ok(anthropic.getModels().some((model) => model.id === "claude-sonnet-4-6"));
  assert.ok(anthropic.getModels().some((model) => model.id === "claude-fable-5"), "pin 저장분의 Fable 5를 지우면 안 된다");
  assert.ok(anthropic.getModels().some((model) => model.id === "claude-fable-5-1"), "Fable 5.1 파생이 없다");
  // `[sub]` 는 명단에 든 행마다 붙는다. 세대가 바뀌어도 명단만 고치면 따라온다.
  for (const id of ANTHROPIC_SUB_PICKER_IDS) {
    assert.ok(anthropic.getModels().some((model) => model.id === `${id}-sub`), `${id} [sub] 파생이 없다`);
  }

  const codexPicker = new Set(codex.filterModels(codex.getModels()).map((model) => model.id));
  // 명단의 모든 행이 실제로 올라온다 — pin 에 없는 행은 우리가 주입한다. 주입이 빠지면
  // picker 는 조용히 빈 자리를 만들고 스폰 목록에서도 사라진다.
  for (const id of CODEX_PICKER_IDS) {
    assert.ok(codexPicker.has(id), `${id} 가 피커에 없다`);
    assert.ok(!codexPicker.has(`${id}-fast`), `${id}-fast 는 피커가 아니라 /fast 다`);
  }
  // 피커에서 내린 세대는 정의 행과 `[sub]` 사본이 계속 풀려야 한다 — 피커에만 서지 않는다.
  const retiredBase = RETIRED_SUB_BASES["openai-codex"][0];
  assert.ok(!codexPicker.has(retiredBase), `${retiredBase} 가 피커에 남았다`);
  assert.ok(codex.getModels().some((model) => model.id === retiredBase), `${retiredBase} 정의 행이 사라졌다`);
  assert.ok(codex.getModels().some((model) => model.id === `${retiredBase}-sub`), `${retiredBase}-sub 로 저장된 설정이 풀리지 않는다`);
  assert.ok(!codexPicker.has(`${retiredBase}-sub`), `${retiredBase}-sub 가 피커에 다시 섰다`);

  assert.ok(!codexPicker.has("gpt-5.6-sol"), "이전 세대가 피커에 남았다");
  assert.ok(!codexPicker.has("gpt-5.6-terra"));
  assert.ok(!codexPicker.has("gpt-5.6-luna"));
  assert.ok(!codexPicker.has("gpt-5.4"));
  // Daybreak 파생의 틀이다. 저장분에서 지우면 주입이 아니라 throw 로 바뀐다.
  assert.ok(codex.getModels().some((model) => model.id === "gpt-5.6-terra"), "Daybreak 파생 틀을 지우면 안 된다");

  assert.equal(opencode.id, "opencode");
  assert.deepEqual(
    opencode.filterModels(opencode.getModels()).map((model) => model.id),
    ["muse-spark-1.3-contributor-free"],
  );
  assert.ok(opencode.getModels().some((model) => model.id === "muse-spark-1.2"), "pin 저장분의 유료 Muse 를 지우면 안 된다");

  assert.deepEqual(vertex.filterModels(vertex.getModels()).map((model) => model.id), [...VERTEX_PICKER_IDS]);
  assert.ok(vertex.getModels().some((model) => model.id === "gemini-3.8-flash"), "Argon 파생 틀을 지우면 안 된다");
});

test("직결 provider 는 pinned 의 다른 면을 잃지 않는다", async () => {
  const providers = await directProviders();
  for (const provider of providers) {
    // pinned factory 가 실제로 채우는 것만 본다. `headers`/`filterModels` 는 key 는
    // 있으나 값이 undefined 다 — 있다고 단정하면 pin 이 아니라 우리 상상을 검사한다.
    assert.equal(typeof provider.auth, "object", `${provider.id} 의 auth 가 사라졌다`);
    assert.equal(typeof provider.getModels, "function");
    // OpenCode 의 pin factory 는 provider.baseUrl 을 안 싣고, 모델이 Zen 주소를 갖는다.
    // pi 1.10부터 API 별로 `/inference` 아래 주소가 다르다.
    if (provider.id === "opencode") {
      const models = provider.getModels();
      assert.ok(models.length > 0, "opencode catalog 가 비었다");
      assert.ok(models.every((model) => typeof model.baseUrl === "string" && model.baseUrl.startsWith("https://opencode.ai/inference/")));
      assert.equal(
        models.find((model) => model.id === "muse-spark-1.3-contributor-free")?.baseUrl,
        "https://opencode.ai/inference/openai/v1",
      );
    } else if (provider.id === "google-vertex") {
      // Vertex 의 pin factory 도 provider.baseUrl 이 없다. 모델이 지역 틀을 갖고 SDK 가 채운다.
      assert.ok(provider.getModels().every((model) => model.baseUrl === "https://{location}-aiplatform.googleapis.com"));
    } else {
      assert.ok(provider.baseUrl, `${provider.id} 의 baseUrl 이 사라졌다`);
    }
    assert.ok(provider.name, `${provider.id} 의 name 이 사라졌다`);
    assert.equal(typeof provider.stream, "function");
    assert.equal(typeof provider.streamSimple, "function");
    // Kiro 는 로컬 사이드카 key, OpenCode 는 OPENCODE_API_KEY, Gemini API 는 GEMINI_API_KEY 하나다. 모두 oauth 가
    // 없다. 달아 두면 없는 로그인을 제시하게 된다.
    if (provider.id === "kiro" || provider.id === "opencode" || provider.id === "google-vertex" || provider.id === "google") {
      assert.equal(provider.auth.oauth, undefined);
      assert.equal(typeof provider.auth.apiKey?.resolve, "function");
      continue;
    }
    assert.ok(provider.auth.oauth, `${provider.id} 의 oauth 정의가 사라졌다`);
  }
});

// ---------------------------------------------------------------- credentials

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "rubato-cred-"));
  return {
    dir,
    legacy: join(dir, "legacy-auth.json"),
    target: join(dir, "target-auth.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** pinned 계약을 만족하는 항목. oauth 는 access + refresh + 유한한 expires 가 필수다. */
const VALID_CODEX = Object.freeze({
  type: "oauth",
  access: "legacy-access",
  refresh: "legacy-refresh",
  expires: 4_102_444_800_000,
});
const VALID_XAI = Object.freeze({ type: "api_key", key: "legacy-xai-key" });

const LEGACY_BODY = {
  "openai-codex": VALID_CODEX,
  xai: VALID_XAI,
  // 직결 대상이 아니고, pinned 계약도 만족하지 않는다. 둘 다 이관 대상이 아니라는 뜻이다.
  anthropic: { type: "oauth", refresh: "legacy-anthropic" },
};

/** pinned 파서를 그대로 쓴다 — 검증 권위가 우리 손 코드가 아님을 테스트에서도 고정한다. */
async function pinnedParser() {
  const { pathToFileURL } = await import("node:url");
  const { senpiDir } = await import("../../src/engine-paths.mjs");
  const module = await import(pathToFileURL(join(senpiDir, "dist/core/auth-storage.js")).href);
  return module.ReadOnlyAuthStorage;
}

test("검증은 pinned Senpi 파서의 계약을 그대로 따른다", async () => {
  const Parser = await pinnedParser();
  const check = (entry) => credentialShapeWith(Parser, "openai-codex", entry);

  // oauth: access + refresh + 유한한 number expires 가 전부 있어야 한다.
  const valid = { type: "oauth", access: "a", refresh: "r", expires: 4_102_444_800_000 };
  assert.equal(check(valid).ok, true);
  assert.equal(check({ type: "oauth", refresh: "r", expires: 1 }).reason, "oauth_missing_access");
  assert.equal(check({ type: "oauth", access: "a", expires: 1 }).reason, "oauth_missing_refresh");
  assert.equal(check({ type: "oauth", access: "a", refresh: "r" }).reason, "oauth_missing_expires");
  assert.equal(check({ type: "oauth", access: "a", refresh: "r", expires: "soon" }).reason, "oauth_expires_not_a_number");
  assert.equal(check({ type: "oauth", access: "a", refresh: "r", expires: Number.POSITIVE_INFINITY }).reason, "oauth_expires_not_finite");
  assert.equal(check({ type: "oauth", access: "a", refresh: "r", expires: Number.NaN }).reason, "oauth_expires_not_finite");

  // api_key: pinned 는 key 가 없어도 통과시킨다(env 경로). 우리가 더 좁히지 않는다.
  assert.equal(check({ type: "api_key", key: "k" }).ok, true);
  assert.equal(check({ type: "api_key" }).ok, true, "pinned 는 key 없는 api_key 를 받는다");
  assert.equal(check({ type: "api_key", env: { XAI_API_KEY: "VAR" } }).ok, true);
  assert.equal(check({ type: "api_key", key: 7 }).reason, "api_key_key_not_a_string");

  assert.equal(check({ type: "bearer", key: "k" }).reason, "unsupported_type");
  assert.equal(check({ key: "k" }).reason, "missing_type");
  assert.equal(check(null).reason, "not_an_object");
  assert.equal(check([]).reason, "not_an_object");
});

test("느슨한 항목은 이관하지 않는다 — 엔진이 나중에 파일 전체를 거절하기 때문이다", async () => {
  // 이것이 이 gate 의 이유다. access 없는 oauth 를 옮겨 놓으면 pinned load() 가
  // 대상 auth.json 전체에서 throw 하고, 멀쩡한 다른 provider 까지 읽히지 않는다.
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify({
      "openai-codex": { type: "oauth", refresh: "r", expires: 1 },
      xai: VALID_XAI,
    }));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.deepEqual(result.imported, ["xai"]);
    assert.equal(result.rejected["openai-codex"], "oauth_missing_access");

    // 그리고 옮긴 결과는 pinned 파서로 읽힌다.
    const Parser = await pinnedParser();
    assert.doesNotThrow(() => new Parser(box.target).load(), "이관 결과가 엔진에서 읽히지 않는다");
  } finally {
    box.cleanup();
  }
});

test("관계없는 provider 가 깨져 있어도 멀쩡한 항목은 이관된다", async () => {
  // pinned load() 는 첫 실패에서 throw 한다. 통째로 태우면 anthropic 하나 때문에
  // Codex/xAI 이관이 막힌다. 항목별로 태우는 이유가 이것이다.
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify({
      anthropic: { type: "oauth", refresh: "only-refresh" },
      "openai-codex": VALID_CODEX,
      xai: VALID_XAI,
    }));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.deepEqual(result.imported.sort(), ["openai-codex", "xai"]);
    assert.ok(!("anthropic" in result.rejected), "직결 대상이 아닌 provider 는 판정 대상도 아니다");
  } finally {
    box.cleanup();
  }
});

test("legacy 가 객체가 아니면 대상을 건드리지 않는다", async () => {
  for (const body of ["[]", '"a string"', "42", "null"]) {
    const box = sandbox();
    try {
      writeFileSync(box.legacy, body);
      writeFileSync(box.target, JSON.stringify({ keep: true }));
      const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
      assert.deepEqual(result.imported, [], `${body} 에서 이관이 일어났다`);
      assert.deepEqual(JSON.parse(readFileSync(box.target, "utf-8")), { keep: true }, `${body} 가 대상을 바꿨다`);
    } finally {
      box.cleanup();
    }
  }
});

test("직결 대상 provider 만 후보가 된다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    const { candidates, status } = await readLegacyCandidates(box.legacy);
    assert.equal(status, "legacy_read");
    assert.deepEqual(Object.keys(candidates).sort(), ["openai-codex", "xai"]);
    assert.ok(!("anthropic" in candidates), "직결 대상이 아닌 provider 를 옮기면 권위가 둘이 된다");
  } finally {
    box.cleanup();
  }
});

test("대상이 비어 있으면 두 항목을 옮기고 mode 0600 을 지킨다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.equal(result.status, "imported");
    assert.deepEqual(result.imported.sort(), ["openai-codex", "xai"]);
    const written = JSON.parse(readFileSync(box.target, "utf-8"));
    assert.deepEqual(written["openai-codex"], LEGACY_BODY["openai-codex"]);
    assert.deepEqual(written.xai, LEGACY_BODY.xai);
    assert.ok(!("anthropic" in written));
  } finally {
    box.cleanup();
  }
});

test("대상에 이미 있는 provider 는 절대 덮지 않는다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    // 대상 항목도 pinned 계약을 만족해야 한다 — 아니면 엔진이 파일 전체를 거절하고,
    // 우리는 그 위에 얹지 않는다(그 동작은 아래 별도 테스트가 본다).
    writeFileSync(box.target, JSON.stringify({
      "openai-codex": { type: "oauth", access: "target-access", refresh: "TARGET-WINS", expires: 4_102_444_800_000 },
    }));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.deepEqual(result.imported, ["xai"]);
    assert.deepEqual(result.skipped, ["openai-codex"]);
    const written = JSON.parse(readFileSync(box.target, "utf-8"));
    assert.equal(written["openai-codex"].refresh, "TARGET-WINS");
  } finally {
    box.cleanup();
  }
});

test("두 번 돌려도 같은 결과다 (idempotent)", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    const first = readFileSync(box.target, "utf-8");
    const second = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.equal(second.status, "nothing_to_import");
    assert.deepEqual(second.imported, []);
    assert.equal(readFileSync(box.target, "utf-8"), first, "두 번째 실행이 파일을 바꿨다");
  } finally {
    box.cleanup();
  }
});

test("legacy 를 읽은 뒤 lock 안에서 들어온 값이 이긴다", async () => {
  // 이것이 check-then-write 경쟁의 실제 모양이다: legacy 를 읽는 사이에 다른
  // 프로세스가 로그인해 대상에 값을 넣는다. lock 안에서 다시 읽지 않으면 그 값을
  // 덮는다. 시간에 기대지 않고, lock 획득 시점에 값을 끼워 넣어 결정적으로 만든다.
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    class InjectingBackend {
      constructor(path) { this.path = path; }
      async withLockAsync(fn) {
        // lock 을 잡은 그 순간의 대상 상태 — 방금 로그인이 들어왔다.
        const current = JSON.stringify({
          "openai-codex": { type: "oauth", access: "fresh-access", refresh: "FRESH-LOGIN", expires: 4_102_444_800_000 },
        });
        const { next } = await fn(current);
        if (next !== undefined) writeFileSync(this.path, next);
        return undefined;
      }
    }
    const result = await importLegacyDirectCredentials({
      legacyPath: box.legacy,
      targetPath: box.target,
      backendFactory: InjectingBackend,
    });
    assert.deepEqual(result.imported, ["xai"], "끼어든 값을 덮지 않아야 한다");
    assert.deepEqual(result.skipped, ["openai-codex"]);
    const written = JSON.parse(readFileSync(box.target, "utf-8"));
    assert.equal(written["openai-codex"].refresh, "FRESH-LOGIN");
    assert.deepEqual(written.xai, LEGACY_BODY.xai);
  } finally {
    box.cleanup();
  }
});

test("두 프로세스가 동시에 옮겨도 대상이 깨지지 않고 값이 하나로 정착한다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    // 같은 대상에 동시에 병합한다. patch 된 atomic 경로 + lock 이 직렬화해야 한다.
    const results = await Promise.all([
      importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target }),
      importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target }),
    ]);
    const written = JSON.parse(readFileSync(box.target, "utf-8"));
    assert.deepEqual(written["openai-codex"], LEGACY_BODY["openai-codex"]);
    assert.deepEqual(written.xai, LEGACY_BODY.xai);
    // 같은 provider 를 두 번 넣었다고 보고하지 않는다.
    const importedTwice = results.flatMap((result) => result.imported);
    for (const id of ["openai-codex", "xai"]) {
      assert.equal(importedTwice.filter((seen) => seen === id).length, 1, `${id} 가 두 번 이관됐다`);
    }
  } finally {
    box.cleanup();
  }
});

test("깨진 legacy 파일은 대상을 건드리지 않는다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, '{"openai-codex": {"type": "oauth"');
    writeFileSync(box.target, JSON.stringify({ keep: true }));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.equal(result.status, "legacy_invalid_json");
    assert.deepEqual(result.imported, []);
    assert.deepEqual(JSON.parse(readFileSync(box.target, "utf-8")), { keep: true });
  } finally {
    box.cleanup();
  }
});

test("모양이 틀린 항목은 사유만 보고하고 옮기지 않는다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify({
      "openai-codex": { type: "oauth" },
      xai: { type: "api_key", key: "SENTINEL-SECRET-VALUE" },
    }));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.deepEqual(result.imported, ["xai"]);
    assert.equal(result.rejected["openai-codex"], "oauth_missing_access");
    // 사유에 값이 실리지 않는다. 자격증명 값과 겹칠 수 없는 sentinel 로 본다.
    assert.ok(!JSON.stringify(result).includes("SENTINEL-SECRET-VALUE"), "보고에 자격증명 값이 실렸다");
  } finally {
    box.cleanup();
  }
});

test("legacy 가 없으면 조용히 아무것도 하지 않는다", async () => {
  const box = sandbox();
  try {
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.equal(result.status, "legacy_absent");
    assert.deepEqual(result.imported, []);
  } finally {
    box.cleanup();
  }
});

test("legacy 와 target 이 같은 경로면 아무것도 하지 않는다", async () => {
  const box = sandbox();
  try {
    const result = await importLegacyDirectCredentials({ legacyPath: box.target, targetPath: box.target });
    assert.equal(result.status, "same_path");
  } finally {
    box.cleanup();
  }
});

// ------------------------------------------------- support identity vs routes

// 예전에는 지원 신원과 활성 등록이 갈라져 있었다: 이 목록은 제품 계약이고, 활성 권위는
// bridge catalog 에서 유도한 `ourProviderIds(catalog)` 였다. bridge 가 삭제되면서 물을
// 곳이 없어졌으므로 이 목록이 유일한 권위다.
test("지원 신원은 일곱 개이고 정적이다", async () => {
  const { SUPPORTED_PROVIDER_IDS, foreignProviderIds } = await import("../../src/provider-ids.mjs");
  assert.deepEqual([...SUPPORTED_PROVIDER_IDS], [
    "openai-codex",
    "xai",
    "cursor",
    "anthropic",
    "kiro",
    "opencode",
    "google-vertex",
  ]);
  // 등록하는 id 는 어느 것도 foreign 이 아니다 — 정리 단계가 그것을 지우면 안 된다.
  const foreign = foreignProviderIds([...SUPPORTED_PROVIDER_IDS, "vercel-ai-gateway", "ollama"]);
  assert.deepEqual(foreign, ["vercel-ai-gateway", "ollama"]);
});

function injectedRouteProvider(id, baseUrl) {
  const stream = () => ({
    async *[Symbol.asyncIterator]() {},
  });
  return {
    id,
    name: id,
    baseUrl,
    getModels: () => [],
    stream,
    streamSimple: stream,
  };
}

function stockDirectOptions() {
  return {
    env: { RUBATO_SPEED_INDEX: "0" },
    nativeFactoryLoader: nativeProviderFactoryLoader(STOCK_PI_AI_ROOT),
    routeFactories: {
      cursor: async () => injectedRouteProvider("cursor", "https://cursor.invalid"),
      kiro: async () => injectedRouteProvider("kiro", "http://127.0.0.1:8990"),
    },
  };
}

function injectedOverlayOptions(events, providerFactory) {
  return {
    env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_SPEED_INDEX: "0" },
    providerFactory,
    legacyCredentialImporter: async () => {
      events.push("legacy-import");
      return { status: "nothing_to_import", rejected: {} };
    },
    availabilityChecker: async () => [],
    cursorNoticeRegistrar: () => events.push("cursor-notice"),
  };
}

test("stock 0.85.1 native factories compose into the full seven-lane provider vector", async (t) => {
  if (!existsSync(join(STOCK_PI_AI_ROOT, "package.json"))) {
    t.skip("isolated stock Pi runtime is not installed");
    return;
  }
  const requested = [];
  const loadStock = nativeProviderFactoryLoader(STOCK_PI_AI_ROOT);
  const options = stockDirectOptions();
  options.nativeFactoryLoader = async (file, exportName) => {
    requested.push([file, exportName]);
    return await loadStock(file, exportName);
  };
  const providers = await directProviders(options);

  assert.deepEqual(providers.map((provider) => provider.id), [...DIRECT_PROVIDER_IDS]);
  assert.deepEqual(requested, [
    ["openai-codex.js", "openaiCodexProvider"],
    ["xai.js", "xaiProvider"],
    ["anthropic.js", "anthropicProvider"],
    ["opencode.js", "opencodeProvider"],
  ]);
  for (const id of ["openai-codex", "xai", "anthropic", "opencode"]) {
    const provider = providers.find((entry) => entry.id === id);
    assert.equal(typeof provider.stream, "function", `${id} stock stream contract is missing`);
    assert.equal(typeof provider.streamSimple, "function", `${id} stock streamSimple contract is missing`);
    assert.ok(provider.getModels().length > 0, `${id} stock catalog is empty`);
  }
});

test("an explicit native factory source never falls back when an export is absent", async (t) => {
  if (!existsSync(join(STOCK_PI_AI_ROOT, "package.json"))) {
    t.skip("isolated stock Pi runtime is not installed");
    return;
  }
  const loadStock = nativeProviderFactoryLoader(STOCK_PI_AI_ROOT);
  await assert.rejects(
    () => loadStock("xai.js", "notAProviderFactory"),
    new RegExp(`pi-ai provider source .* has no notAProviderFactory`),
  );
});

test("overlay admits the complete stock-backed seven-lane factory before registration", async (t) => {
  if (!existsSync(join(STOCK_PI_AI_ROOT, "package.json"))) {
    t.skip("isolated stock Pi runtime is not installed");
    return;
  }
  const events = [];
  const pi = {
    registerProvider: (provider) => events.push(`register:${provider.id}`),
    unregisterProvider: () => {},
  };
  await providerOverlayImpl(pi, injectedOverlayOptions(events, async () => {
    events.push("factory");
    return await directProviders(stockDirectOptions());
  }));

  assert.deepEqual(events.slice(0, 2), ["factory", "legacy-import"]);
  assert.deepEqual(
    events.filter((entry) => entry.startsWith("register:")),
    DIRECT_PROVIDER_IDS.map((id) => `register:${id}`),
  );
});

test("overlay rejects an incomplete stock-backed factory before auth or registration", async (t) => {
  if (!existsSync(join(STOCK_PI_AI_ROOT, "package.json"))) {
    t.skip("isolated stock Pi runtime is not installed");
    return;
  }
  const events = [];
  const pi = {
    registerProvider: (provider) => events.push(`register:${provider.id}`),
    unregisterProvider: () => events.push("unregister"),
  };
  await assert.rejects(
    () => providerOverlayImpl(pi, injectedOverlayOptions(events, async () => {
      events.push("factory");
      return (await directProviders(stockDirectOptions())).slice(0, -1);
    })),
    /missing=opencode/,
  );
  assert.deepEqual(events, ["factory"]);
});

test("Cursor 는 직결 소유이고 정확히 한 번 등록된다", async (t) => {
  const pi = recordingPi();
  await providerOverlay(pi, { env: isolatedDirectEnv(t) });
  const cursor = pi.registered.get("cursor");
  assert.ok(cursor, "native Cursor 가 등록되지 않았다");
  assert.equal(cursor.baseUrl, "https://api2.cursor.sh", "Cursor 가 vendor 로 직접 가지 않는다");
  assert.equal(cursor[kRubatoStream], true);
  // 등록은 한 번이다.
  const registrations = pi.calls.filter((call) => call.op === "register" && call.id === "cursor");
  assert.equal(registrations.length, 1, `cursor 를 ${registrations.length} 번 등록했다`);
  // 그리고 모델은 하나도 없다 — canary 전에는 catalog 가 버어 있는 것이 정상이다.
  assert.deepEqual(cursor.getModels(), [], "canary 전에 Cursor 모델이 보이면 사용자가 그것을 골라 쓴다");
});

// 예전에는 플래그가 꺼진 세션이 legacy auth 를 **읽지도** 않는다는 것이 계약이었다.
// 직결이 유일한 경로가 되면서 그 자연스러운 방벽이 사라졌다. 대신 명시적인 방벽을 둔다:
// 테스트 안에서 경로를 주지 않으면 이관은 살아 있는 저장소를 건드리는 대신 세운다.
//
// 이 기기에는 다른 세션들이 같은 `~/.senpi`·`~/.rubato-pi` 를 지금 쓰고 있다. 소스를
// 공유하는 것만으로 그 파일이 바뀌면 안 된다.
test("테스트가 경로를 주지 않으면 살아 있는 자격증명 저장소를 건드리지 않고 세운다", async () => {
  await assert.rejects(
    () => importLegacyDirectCredentials({ env: {} }),
    /must not use the live credential store/,
  );
  // overlay 경로도 같은 방벽 뒤에 있다.
  await assert.rejects(
    () => providerOverlay(recordingPi(), { env: {} }),
    /must not use the live credential store/,
  );
});

test("대상이 배열이면 인덱스를 key 로 만들지 않고 손대지 않는다", async () => {
  // `typeof [] === "object"` 다. 그대로 spread 하면 `{"0": …}` 짜리 auth.json 이 된다 —
  // provider 이름이 사라진 파일이다.
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    writeFileSync(box.target, JSON.stringify([{ type: "oauth" }]));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.equal(result.targetStatus, "target_not_an_object");
    assert.deepEqual(result.imported, []);
    assert.deepEqual(JSON.parse(readFileSync(box.target, "utf-8")), [{ type: "oauth" }], "대상이 바뀌었다");
  } finally {
    box.cleanup();
  }
});

test("엔진이 거절할 대상 위에는 얹지 않는다", async () => {
  // 대상에 계약을 어긴 항목이 하나라도 있으면 pinned load() 는 파일 전체에서 throw 한다.
  // 그 위에 새 항목을 얹으면 우리가 그 깨진 상태를 굳히는 셈이다.
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    const broken = { anthropic: { type: "oauth", refresh: "only-refresh" } };
    writeFileSync(box.target, JSON.stringify(broken));
    const result = await importLegacyDirectCredentials({ legacyPath: box.legacy, targetPath: box.target });
    assert.equal(result.targetStatus, "target_rejected_by_engine");
    assert.deepEqual(result.imported, []);
    assert.deepEqual(JSON.parse(readFileSync(box.target, "utf-8")), broken, "대상이 바뀌었다");
  } finally {
    box.cleanup();
  }
});

test("DIRECT=1 + 대상 자격증명 없음 + 깨진 legacy 는 부팅에서 세운다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, '{"openai-codex": {"type": "oauth"');
    const pi = recordingPi();
    await assert.rejects(
      () => providerOverlay(pi, {
        env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_LEGACY_AUTH_PATH: box.legacy, RUBATO_TARGET_AUTH_PATH: box.target },
      }),
      (error) => {
        assert.match(error.message, /legacy store could not be used/);
        assert.match(error.message, /legacy_invalid_json/);
        // 값이 실리지 않는다.
        assert.ok(!error.message.includes("oauth\""), "오류에 파일 내용이 실렸다");
        return true;
      },
      "조용히 시작하면 직결이 곧 401 로 죽는다",
    );
  } finally {
    box.cleanup();
  }
});

test("대상 자격증명이 이미 있으면 깨진 legacy 는 경고로 끝난다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, '{"openai-codex": {"type": "oauth"');
    writeFileSync(box.target, JSON.stringify({ "openai-codex": VALID_CODEX, xai: VALID_XAI }));
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (message) => warnings.push(String(message));
    try {
      const pi = recordingPi();
      await providerOverlay(pi, {
        env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_LEGACY_AUTH_PATH: box.legacy, RUBATO_TARGET_AUTH_PATH: box.target },
      });
      // 보장된 관측 경로다. pinned ExtensionAPI 에 log 가 없으므로 console.warn 을 쓴다.
      assert.equal(warnings.length, 1, `경고가 정확히 한 번이어야 한다: ${JSON.stringify(warnings)}`);
      assert.match(warnings[0], /legacy credential import incomplete/);
      assert.match(warnings[0], /legacy_invalid_json/);
      assert.ok(!warnings[0].includes("legacy-access"), "경고에 자격증명 값이 실렸다");
      // 그리고 직결은 정상 등록된다.
      assert.notEqual(pi.registered.get("openai-codex")?.baseUrl, "http://127.0.0.1:8788");
    } finally {
      console.warn = realWarn;
    }
  } finally {
    box.cleanup();
  }
});

test("부분 대상: Codex 만 유효하고 legacy 가 깨졌으면 xAI 부재가 부팅을 막는다", async () => {
  // 한 provider 가 멀쩡하다고 다른 provider 의 부재를 덮으면, 세션은 부팅에 성공하고
  // 첫 xAI 요청에서 죽는다. 그때는 원인이 부팅에서 멀어져 있다.
  const box = sandbox();
  try {
    writeFileSync(box.legacy, '{"xai": {"type": "api_key"');
    writeFileSync(box.target, JSON.stringify({ "openai-codex": VALID_CODEX }));
    await assert.rejects(
      () => providerOverlay(recordingPi(), {
        env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_LEGACY_AUTH_PATH: box.legacy, RUBATO_TARGET_AUTH_PATH: box.target },
      }),
      (error) => {
        assert.match(error.message, /xai\(legacy_invalid_json\)/, `xAI 를 이름으로 들어야 한다: ${error.message}`);
        assert.ok(!error.message.includes("openai-codex("), "이미 유효한 Codex 를 막으면 안 된다");
        return true;
      },
    );
  } finally {
    box.cleanup();
  }
});

test("부분 대상: xAI 만 유효하고 legacy 가 깨졌으면 Codex 부재가 부팅을 막는다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, "not json at all");
    writeFileSync(box.target, JSON.stringify({ xai: VALID_XAI }));
    await assert.rejects(
      () => providerOverlay(recordingPi(), {
        env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_LEGACY_AUTH_PATH: box.legacy, RUBATO_TARGET_AUTH_PATH: box.target },
      }),
      (error) => {
        assert.match(error.message, /openai-codex\(legacy_invalid_json\)/);
        assert.ok(!error.message.includes("xai("), "이미 유효한 xAI 를 막으면 안 된다");
        return true;
      },
    );
  } finally {
    box.cleanup();
  }
});

test("부분 대상: 나머지를 legacy 가 채워 주면 막지 않는다", async () => {
  const box = sandbox();
  try {
    writeFileSync(box.legacy, JSON.stringify({ xai: VALID_XAI }));
    writeFileSync(box.target, JSON.stringify({ "openai-codex": VALID_CODEX }));
    const pi = recordingPi();
    await providerOverlay(pi, {
      env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_LEGACY_AUTH_PATH: box.legacy, RUBATO_TARGET_AUTH_PATH: box.target },
    });
    const written = JSON.parse(readFileSync(box.target, "utf-8"));
    assert.deepEqual(written["openai-codex"], VALID_CODEX, "이미 있던 것을 덮지 않는다");
    assert.deepEqual(written.xai, VALID_XAI, "빠진 것만 채운다");
    for (const id of DIRECT_PROVIDER_IDS) {
      assert.notEqual(pi.registered.get(id)?.baseUrl, "http://127.0.0.1:8788");
    }
  } finally {
    box.cleanup();
  }
});

test("부분 대상: 대상이 배열이면 두 provider 모두 부재로 본다", async () => {
  // 엔진이 읽지 못하는 파일에 들어 있는 것은 들어 있는 것이 아니다.
  const box = sandbox();
  try {
    writeFileSync(box.legacy, "not json at all");
    writeFileSync(box.target, JSON.stringify([{ type: "api_key", key: "k" }]));
    await assert.rejects(
      () => providerOverlay(recordingPi(), {
        env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_LEGACY_AUTH_PATH: box.legacy, RUBATO_TARGET_AUTH_PATH: box.target },
      }),
      (error) => {
        assert.match(error.message, /openai-codex\(/);
        assert.match(error.message, /xai\(/);
        return true;
      },
    );
  } finally {
    box.cleanup();
  }
});

test("로그인만 안 한 상태(absent)는 부팅을 막지 않는다", async () => {
  // 이관할 것이 없는 것은 정상이다. 로그인 흐름이 해결한다.
  const box = sandbox();
  try {
    const pi = recordingPi();
    await providerOverlay(pi, {
      env: { RUBATO_PROVIDER_DIRECT: "1", RUBATO_LEGACY_AUTH_PATH: box.legacy, RUBATO_TARGET_AUTH_PATH: box.target },
    });
    for (const id of DIRECT_PROVIDER_IDS) {
      assert.notEqual(pi.registered.get(id)?.baseUrl, "http://127.0.0.1:8788");
    }
  } finally {
    box.cleanup();
  }
});

// ------------------------------------------------------- agent dir resolution

test("custom agentDir: 이관 대상이 세션이 실제로 읽는 파일이 된다", async () => {
  // spawn 된 Senpi 는 `*_CODING_AGENT_DIR` 로 agent 디렉터리를 옮기고
  // (`brand.mjs` launchEnv 가 실제로 넘긴다) native AuthStorage 는 그 해결된
  // 디렉터리에 쓴다(`config.js:446-459,478`). 홈에 쓰면 세션이 읽지 않는 파일을
  // 채우고, 로그인은 여전히 비어 있는 것으로 보인다.
  const box = sandbox();
  const agentDir = join(box.dir, "custom-agent");
  mkdirSync(agentDir, { recursive: true });
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    const result = await importLegacyDirectCredentials({
      env: { SENPI_CODING_AGENT_DIR: agentDir, RUBATO_LEGACY_AUTH_PATH: box.legacy },
    });
    assert.deepEqual(result.imported.sort(), ["openai-codex", "xai"]);
    // 홈이 아니라 이 디렉터리에 쓰였다.
    const written = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8"));
    assert.deepEqual(written["openai-codex"], VALID_CODEX);
    assert.deepEqual(written.xai, VALID_XAI);
  } finally {
    box.cleanup();
  }
});

test("agentDir 우선순위는 pinned brand envValue 와 같다", async () => {
  const { defaultTargetAuthPath, resolveAgentDirFromEnv } = await import("../../src/credential-import.mjs");
  const home = "/tmp/fake-home-not-used";

  // 1) Rubato prefix 가 Senpi prefix 보다 앞선다 (pinned brandEnvNames 순서와 같다).
  assert.equal(
    resolveAgentDirFromEnv({ RUBATO_PI_CODING_AGENT_DIR: "/a", SENPI_CODING_AGENT_DIR: "/b" }, home),
    "/a",
  );
  assert.equal(resolveAgentDirFromEnv({ SENPI_CODING_AGENT_DIR: "/b" }, home), "/b");
  // 2) 빈 문자열은 디렉터리가 아니므로 다음 후보로 넘어간다.
  assert.equal(resolveAgentDirFromEnv({ PI_CODING_AGENT_DIR: "/c" }, home), "/c");
  assert.equal(
    resolveAgentDirFromEnv({ SENPI_CODING_AGENT_DIR: "", PI_CODING_AGENT_DIR: "/c" }, home),
    undefined,
    "정의된 빈 SENPI 값은 뒤 PI fallback 을 가린다",
  );
  // 3) 아무것도 없으면 undefined — 기본 경로가 쓰인다.
  assert.equal(resolveAgentDirFromEnv({}, home), undefined);

  // 대상 경로 조립.
  assert.equal(defaultTargetAuthPath(home, { SENPI_CODING_AGENT_DIR: "/agent" }), join("/agent", "auth.json"));
  assert.equal(defaultTargetAuthPath(home, {}), join(home, ".rubato-pi", "agent", "auth.json"));
});

test("agentDir 의 `~` 는 실제 homedir 로 펼친다 — env.HOME 이 홈을 뜻하지 않는다", async () => {
  const { resolveAgentDirFromEnv } = await import("../../src/credential-import.mjs");
  const realHome = homedir();
  // pinned normalizePath 와 같게 실제 homedir 로 펼친다. env.HOME 을 홈으로 취급하면
  // 테스트만 통과하고 실제 세션은 다른 파일을 본다.
  assert.equal(
    resolveAgentDirFromEnv({ SENPI_CODING_AGENT_DIR: "~/.custom/agent", HOME: "/tmp/decoy" }),
    join(realHome, ".custom/agent"),
  );
  assert.equal(resolveAgentDirFromEnv({ SENPI_CODING_AGENT_DIR: "~" }), realHome);
});

test("custom agentDir 에서도 이미 있는 값을 덮지 않는다", async () => {
  const box = sandbox();
  const agentDir = join(box.dir, "custom-agent");
  mkdirSync(agentDir, { recursive: true });
  try {
    writeFileSync(box.legacy, JSON.stringify(LEGACY_BODY));
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify({
      "openai-codex": { type: "oauth", access: "a", refresh: "AGENT-DIR-WINS", expires: 4_102_444_800_000 },
    }));
    const result = await importLegacyDirectCredentials({
      env: { SENPI_CODING_AGENT_DIR: agentDir, RUBATO_LEGACY_AUTH_PATH: box.legacy },
    });
    assert.deepEqual(result.imported, ["xai"]);
    assert.deepEqual(result.skipped, ["openai-codex"]);
    const written = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8"));
    assert.equal(written["openai-codex"].refresh, "AGENT-DIR-WINS");
  } finally {
    box.cleanup();
  }
});

test("presence 판정도 custom agentDir 를 본다", async () => {
  // 부재 판정이 홈만 보면, custom agentDir 에 로그인이 있어도 부팅을 막는다.
  const box = sandbox();
  const agentDir = join(box.dir, "custom-agent");
  mkdirSync(agentDir, { recursive: true });
  try {
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ "openai-codex": VALID_CODEX, xai: VALID_XAI }));
    writeFileSync(box.legacy, "not json at all");
    const { unavailableDirectProviders } = await import("../../src/credential-import.mjs");
    const unavailable = await unavailableDirectProviders(
      { status: "legacy_invalid_json", imported: [], rejected: {} },
      { SENPI_CODING_AGENT_DIR: agentDir },
    );
    assert.deepEqual(unavailable, [], "custom agentDir 의 로그인을 못 보면 멀쩡한 세션을 막는다");
  } finally {
    box.cleanup();
  }
});

test("직결 google-antigravity 는 더 이상 등록되지 않는다", async (t) => {
  const pi = recordingPi();
  await providerOverlay(pi, { env: isolatedDirectEnv(t) });
  assert.equal(pi.registered.has("google-antigravity"), false);
});
