import test from "node:test";
import assert from "node:assert/strict";
import {
  BAI_FLASH_MODEL_ID,
  BAI_PROVIDER_ID,
  DEFAULT_BAI_PROVIDER,
  DEFAULT_NANOGPT_PROVIDER,
  DEFAULT_OPENGATEWAY_PROVIDER,
  DISABLED_BUILTIN_EXTENSIONS,
  OPENGATEWAY_FLASH_ECO_MODEL_ID,
  OPENGATEWAY_FLASH_SANTA_MODEL_ID,
  OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID,
  OPENGATEWAY_PROVIDER_ID,
  openGatewayProviderLooksCurrent,
  NANOGPT_GLM_FLASH_UNCENSORED_MODEL_ID,
  NANOGPT_GLM_UNCENSORED_MODEL_ID,
  NANOGPT_PROVIDER_ID,
  nanoGptProviderLooksCurrent,
  baiProviderLooksCurrent,
  ensureModelsConfig,
  ensureSessionDefaults,
  modelsLookCurrent,
  PROMPT_CACHE_SAFETY_BUFFER_SECONDS,
  sessionDefaultsLookCurrent,
  settingsLookCurrent,
} from "../../src/session-defaults.mjs";
import { foreignProviderIds } from "../../src/provider-ids.mjs";
import { DEFAULT_MODEL_ID } from "../../src/defaults.mjs";
import { PRODUCT_MODEL_ORDER } from "../../../../packages/model-core/src/product-model-catalog.mjs";

test("session defaults preserve a selected model without dropping other settings", () => {
  const written = {};
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: (path) => path.endsWith("settings.json"),
    readFile: () => JSON.stringify({
      theme: "dark",
      defaultProvider: "openai-codex",
      defaultModel: "gpt-5.6-sol",
    }),
    writeFile: (path, text) => {
      written[path] = text;
    },
  });
  assert.equal(next.defaultProvider, "openai-codex");
  assert.equal(next.defaultModel, "gpt-5.6-sol");
  assert.equal(next.theme, "dark");
  assert.equal(next.hideThinkingBlock, true);
  assert.equal(next.tips, false);
  assert.ok(next.disabledBuiltinExtensions.includes("claude-sdk-oauth"));
  assert.ok(next.disabledBuiltinExtensions.includes("cursor-cli-oauth"));
  assert.ok(next.disabledBuiltinExtensions.includes("anthropic-web-search"));
  assert.ok(next.disabledBuiltinExtensions.includes("websearch"));
  assert.match(written["/tmp/agent/settings.json"], /gpt-5\.6-sol/);
});

test("session defaults initialize Opus only when no model was selected", () => {
  assert.equal(DEFAULT_MODEL_ID, PRODUCT_MODEL_ORDER.anthropic[1]);
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: () => false,
    readFile: () => "{}",
    writeFile: () => {},
  });
  assert.equal(next.defaultProvider, "anthropic");
  assert.equal(next.defaultModel, DEFAULT_MODEL_ID);
});

test("session defaults preserve an explicit thinking visibility preference", () => {
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: (path) => path.endsWith("settings.json"),
    readFile: () => JSON.stringify({ hideThinkingBlock: false }),
    writeFile: () => {},
  });
  assert.equal(next.hideThinkingBlock, false);
});

test("models.json disables vercel and other foreign builtins without dropping user providers", () => {
  let written = "";
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify({
      providers: { custom: { name: "mine" } },
      disabledProviders: ["already-off"],
    }),
    writeFile: (_path, text) => {
      written = text;
    },
  });
  assert.equal(next.providers.custom.name, "mine");
  assert.equal(next.providers[BAI_PROVIDER_ID].models[0].id, BAI_FLASH_MODEL_ID);
  assert.equal(next.providers[BAI_PROVIDER_ID].apiKey, "$BAI_API_KEY");
  assert.ok(next.disabledProviders.includes("already-off"));
  assert.ok(next.disabledProviders.includes("vercel-ai-gateway"));
  assert.ok(next.disabledProviders.includes("alibaba-token-plan"));
  // Codex 를 직접 물면서 브로커가 서비스하는 id 가 openai -> openai-codex 로 바뀌었다.
  for (const kept of ["anthropic", "openai-codex", "xai", "opencode"]) {
    assert.ok(!next.disabledProviders.includes(kept), `${kept} is served by the broker`);
  }
  assert.match(written, /vercel-ai-gateway/);
});

// 회귀: Codex 를 직접 물기 전에는 openai-codex 가 정당하게 disabled 로 박혔다.
// 그 뒤 우리 프로바이더가 되었는데도 파일에 남은 옛 항목 탓에 피커에서 사라졌다.
// 이제는 우리 것으로 돌아온 id 를 파일에서 회수한다.
test("이미 있는 b-ai 키는 기본 템플릿이 덮지 않는다", () => {
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify({
      providers: {
        [BAI_PROVIDER_ID]: {
          apiKey: "sk-local-keep",
          models: [{ id: BAI_FLASH_MODEL_ID }],
        },
      },
      disabledProviders: ["vercel-ai-gateway"],
    }),
    writeFile: () => {},
  });
  assert.equal(next.providers[BAI_PROVIDER_ID].apiKey, "sk-local-keep");
  assert.equal(next.providers[BAI_PROVIDER_ID].models[0].id, BAI_FLASH_MODEL_ID);
});

// 회귀(2026-09-23~25): 같은 B.AI 키로 Opus 5.5 가 과금돼 크레딧이 바닥났다.
// b-ai 목록에 끼어든 DeepSeek 아닌 행은 다음 기동에 걷히고, 키와 DeepSeek 행은 남는다.
test("b-ai 목록에 끼어든 DeepSeek 아닌 모델은 다음 기동에 걷힌다", () => {
  const current = {
    providers: {
      [BAI_PROVIDER_ID]: {
        apiKey: "sk-local-keep",
        models: [
          { id: "claude-opus-5-5", api: "anthropic-messages" },
          { id: BAI_FLASH_MODEL_ID, input: ["text", "image"] },
        ],
      },
    },
    disabledProviders: ["vercel-ai-gateway"],
  };
  assert.equal(baiProviderLooksCurrent(current.providers), false);
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify(current),
    writeFile: () => {},
  });
  assert.deepEqual(next.providers[BAI_PROVIDER_ID].models.map((model) => model.id), [BAI_FLASH_MODEL_ID]);
  assert.equal(next.providers[BAI_PROVIDER_ID].apiKey, "sk-local-keep");
  assert.equal(baiProviderLooksCurrent(next.providers), true);
});

// 회귀: 설치된 파일이 `input: ["text"]` 로 굳어 있으면 read 툴이 이미지를 빼고
// pi-ai 가 요청에서 자리표시자로 바꾼다 — 붙여넣은 스크린샷이 조용히 사라지고
// 모델은 그게 왜 왔는지도 모른다. 실측으로 이 모델은 이미지를 읽으므로 능력은
// 템플릿이 소유한다. id 만 보고 현재라고 판정하던 동안에는 능력을 고쳐도
// 이미 설치된 기기가 영원히 안 바뀌었다.
test("b-ai 이미지 능력은 템플릿이 소유하고 굳은 설치는 다음 기동에 고쳐진다", () => {
  assert.deepEqual([...DEFAULT_BAI_PROVIDER.models[0].input], ["text", "image"]);
  assert.equal(baiProviderLooksCurrent({
    [BAI_PROVIDER_ID]: { models: [{ id: BAI_FLASH_MODEL_ID, input: ["text"] }] },
  }), false);
  assert.equal(baiProviderLooksCurrent({
    [BAI_PROVIDER_ID]: { models: [{ id: BAI_FLASH_MODEL_ID, input: ["text", "image"] }] },
  }), true);
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify({
      providers: { [BAI_PROVIDER_ID]: { apiKey: "sk-local-keep", models: [{ id: BAI_FLASH_MODEL_ID, input: ["text"] }] } },
      disabledProviders: ["vercel-ai-gateway"],
    }),
    writeFile: () => {},
  });
  assert.deepEqual(next.providers[BAI_PROVIDER_ID].models[0].input, ["text", "image"]);
  assert.equal(next.providers[BAI_PROVIDER_ID].apiKey, "sk-local-keep");
});

test("models.json reclaims a provider that became ours after it was disabled", () => {
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify({
      providers: {},
      disabledProviders: ["openai-codex", "vercel-ai-gateway"],
    }),
    writeFile: () => {},
  });
  assert.ok(!next.disabledProviders.includes("openai-codex"), "stale openai-codex must be reclaimed");
  assert.ok(next.disabledProviders.includes("vercel-ai-gateway"), "genuinely foreign ids stay disabled");
});

test("already-current session files are left untouched", () => {
  const written = {};
  const settings = {
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-5",
    hideThinkingBlock: true,
    tips: false,
    retry: { maxRetries: 5, modelFallback: false },
    promptCache: { cacheAwareTimeouts: true, safetyBufferSeconds: 300 },
    disabledBuiltinExtensions: [...DISABLED_BUILTIN_EXTENSIONS],
    theme: "dark",
  };
  const models = {
    providers: {
      [BAI_PROVIDER_ID]: DEFAULT_BAI_PROVIDER,
      [OPENGATEWAY_PROVIDER_ID]: DEFAULT_OPENGATEWAY_PROVIDER,
      [NANOGPT_PROVIDER_ID]: DEFAULT_NANOGPT_PROVIDER,
    },
    disabledProviders: foreignProviderIds(),
  };
  const files = {
    "/tmp/agent/settings.json": JSON.stringify(settings),
    "/tmp/agent/models.json": JSON.stringify(models),
  };
  const hooks = {
    exists: (path) => path in files,
    readFile: (path) => files[path],
    writeFile: (path, text) => {
      written[path] = text;
    },
  };
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", hooks), true);
  const next = ensureSessionDefaults("/tmp/agent", hooks);
  assert.equal(next.theme, "dark");
  assert.deepEqual(written, {});
});

// FX bridge 삭제 전에는 이 판정이 살아 있는 catalog 를 받았다. 그때는 bridge 가 우리가
// 모르는 provider 를 열 수 있었으므로 "지금 무엇이 우리 것인가"를 런타임에 물어야 했다.
// 이제 지원 목록이 정적이라 판정도 그 목록만 본다.
test("지원하지 않는 id 를 끈 파일은 그대로 현재로 본다", () => {
  assert.equal(modelsLookCurrent({
    providers: {
      [BAI_PROVIDER_ID]: DEFAULT_BAI_PROVIDER,
      [OPENGATEWAY_PROVIDER_ID]: DEFAULT_OPENGATEWAY_PROVIDER,
      [NANOGPT_PROVIDER_ID]: DEFAULT_NANOGPT_PROVIDER,
    },
    disabledProviders: [...foreignProviderIds(), "newco"],
  }), true);
});

test("b-ai flash 가 없으면 models.json 은 현재가 아니다", () => {
  assert.equal(modelsLookCurrent({
    providers: {},
    disabledProviders: foreignProviderIds(),
  }), false);
});

test("openai API 가 disabledProviders 에 없으면 현재가 아니다", () => {
  assert.equal(modelsLookCurrent({ disabledProviders: ["vercel-ai-gateway", "alibaba-token-plan"] }), false);
  assert.ok(foreignProviderIds().includes("openai"));
});

test("stale models that still disable a supported provider are not treated as current", () => {
  assert.equal(
    modelsLookCurrent(
      { disabledProviders: ["vercel-ai-gateway", "openai-codex"] },
      [{ id: "openai-codex/gpt-5.6-sol" }],
    ),
    false,
  );
  assert.equal(
    settingsLookCurrent({
      defaultProvider: "anthropic",
      defaultModel: "claude-opus-5",
      hideThinkingBlock: true,
      tips: false,
      disabledBuiltinExtensions: ["claude-sdk-oauth"],
      retry: { maxRetries: 5 },
    }),
    false,
  );
});

// 거절을 만났을 때 모델을 갈아타지 않고 턴을 멈추게 하는 스위치다.
// 엔진 기본값이 true 라 명시로 꺼야 한다.
test("model fallback 은 기본으로 꺼진 채로 쓴다", () => {
  const written = {};
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: () => false,
    readFile: () => "{}",
    writeFile: (path, text) => {
      written[path] = text;
    },
  });
  assert.equal(next.retry.modelFallback, false);
  assert.equal(JSON.parse(written["/tmp/agent/settings.json"]).retry.modelFallback, false);
  // 불안정한 회선에서 5회(약 62초)는 턴마다 바닥났다. 새 설치는 8회(약 4분)다.
  assert.equal(next.retry.maxRetries, 8);
});

// 사용자가 직접 켜 둔 값은 우리 기본값이 덮지 않는다.
test("사용자가 적어 둔 modelFallback 은 그대로 둔다", () => {
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: () => true,
    readFile: (path) =>
      path.endsWith("settings.json")
        ? JSON.stringify({ retry: { modelFallback: true } })
        : JSON.stringify({ providers: {}, disabledProviders: [] }),
    writeFile: () => {},
  });
  assert.equal(next.retry.modelFallback, true);
});

// 회수 대상은 정적 지원 목록이다. bridge catalog 가 사라지면서 두 가지가 같이 바뀐다:
// catalog 에 없어서 회수되지 않던 cursor/kiro 는 이제 회수되고,
// bridge 가 서비스해서 회수됐던 `openai` 는 우리 id 가 아니므로 disabled 로 남는다.
// google-antigravity 는 직결이 끊겨(9b0a4eda0) 지원 목록에서 빠졌으므로 foreign 으로 남는다.
test("models.json reclaims every supported provider and leaves foreign ids disabled", () => {
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify({
      providers: {},
      disabledProviders: ["openai", "cursor", "kiro", "google-antigravity", "opencode", "vercel-ai-gateway"],
    }),
    writeFile: () => {},
  });
  for (const id of ["cursor", "kiro", "opencode"]) {
    assert.ok(!next.disabledProviders.includes(id), `${id} 는 직결 소유이므로 회수해야 한다`);
  }
  assert.ok(next.disabledProviders.includes("google-antigravity"), "직결이 끊긴 google-antigravity 는 끈다");
  assert.ok(next.disabledProviders.includes("openai"), "우리가 등록하지 않는 openai 는 계속 끈다");
  assert.ok(next.disabledProviders.includes("vercel-ai-gateway"), "foreign builtin 은 계속 끈다");
});

// Senpi 엔진 기본 safety buffer 는 30초다. Rubato 는 5분 여유를 settings.json 에
// 박아서 Codex GPT-5.6+ 가 25분, Anthropic long 이 55분 대기하게 한다.
test("새 설치의 promptCache 는 cache-aware 와 5분 safety buffer 를 받는다", () => {
  const written = {};
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: () => false,
    readFile: () => "{}",
    writeFile: (path, text) => {
      written[path] = text;
    },
  });
  assert.equal(next.promptCache.cacheAwareTimeouts, true);
  assert.equal(next.promptCache.safetyBufferSeconds, PROMPT_CACHE_SAFETY_BUFFER_SECONDS);
  assert.equal(next.promptCache.safetyBufferSeconds, 300);
  const saved = JSON.parse(written["/tmp/agent/settings.json"]);
  assert.equal(saved.promptCache.cacheAwareTimeouts, true);
  assert.equal(saved.promptCache.safetyBufferSeconds, 300);
});

test("promptCache 사용자 하위키는 남기고 policy-owned 키만 현재로 맞춘다", () => {
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: (path) => path.endsWith("settings.json") || path.endsWith("models.json"),
    readFile: (path) =>
      path.endsWith("settings.json")
        ? JSON.stringify({
            promptCache: {
              cacheAwareTimeouts: false,
              safetyBufferSeconds: 30,
              keepAlive: { enabled: true, marginSeconds: 12 },
              goalBackstopMaxSeconds: 900,
            },
          })
        : JSON.stringify({ providers: {}, disabledProviders: ["vercel-ai-gateway"] }),
    writeFile: () => {},
  });
  assert.equal(next.promptCache.cacheAwareTimeouts, true);
  assert.equal(next.promptCache.safetyBufferSeconds, 300);
  assert.deepEqual(next.promptCache.keepAlive, { enabled: true, marginSeconds: 12 });
  assert.equal(next.promptCache.goalBackstopMaxSeconds, 900);
});

test("나머지가 현재여도 옛 promptCache 설정은 다음 launch 에서 다시 쓴다", () => {
  const settings = {
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-5",
    hideThinkingBlock: true,
    tips: false,
    retry: { maxRetries: 5, modelFallback: false },
    promptCache: {
      cacheAwareTimeouts: true,
      safetyBufferSeconds: 30,
      keepAlive: { enabled: true },
    },
    disabledBuiltinExtensions: [...DISABLED_BUILTIN_EXTENSIONS],
  };
  const models = {
    providers: {},
    disabledProviders: ["vercel-ai-gateway", "alibaba-token-plan"],
  };
  const files = {
    "/tmp/agent/settings.json": JSON.stringify(settings),
    "/tmp/agent/models.json": JSON.stringify(models),
  };
  const written = {};
  const hooks = {
    exists: (path) => path in files,
    readFile: (path) => files[path],
    writeFile: (path, text) => {
      written[path] = text;
    },
  };

  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", hooks), false);
  const next = ensureSessionDefaults("/tmp/agent", hooks);
  assert.equal(next.promptCache.safetyBufferSeconds, 300);
  assert.deepEqual(next.promptCache.keepAlive, { enabled: true });
  assert.equal(JSON.parse(written["/tmp/agent/settings.json"]).promptCache.safetyBufferSeconds, 300);
});

test("직결이 끊긴 google-antigravity 는 꺼 둔 채로 두고 cursor-cli-oauth 를 꺼 둔다", () => {
  const written = {};
  const next = ensureSessionDefaults("/tmp/agent", {
    exists: () => true,
    readFile: (path) =>
      path.endsWith("settings.json")
        ? JSON.stringify({
            defaultProvider: "anthropic",
            defaultModel: "claude-opus-5",
            disabledBuiltinExtensions: [],
          })
        : JSON.stringify({
            providers: {},
            disabledProviders: ["google-antigravity", "vercel-ai-gateway"],
          }),
    writeFile: (path, text) => {
      written[path] = text;
    },
  });
  assert.ok(next.disabledBuiltinExtensions.includes("cursor-cli-oauth"));
  const models = JSON.parse(written["/tmp/agent/models.json"]);
  assert.ok(models.disabledProviders.includes("google-antigravity"));
  assert.ok(JSON.parse(written["/tmp/agent/settings.json"]).disabledBuiltinExtensions.includes("cursor-cli-oauth"));
});

test("옛 safety buffer 만 있는 설정은 현재가 아니다", () => {
  const base = {
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-5",
    hideThinkingBlock: true,
    tips: false,
    retry: { maxRetries: 5, modelFallback: false },
    disabledBuiltinExtensions: [...DISABLED_BUILTIN_EXTENSIONS],
  };
  assert.equal(settingsLookCurrent({ ...base, promptCache: { cacheAwareTimeouts: true, safetyBufferSeconds: 30 } }), false);
  assert.equal(settingsLookCurrent({ ...base, promptCache: { cacheAwareTimeouts: true, safetyBufferSeconds: 300 } }), true);
});

// OpenGateway: 피커 카탈로그와 models.json 템플릿이 같은 모델 id 를 가리켜야 피커에 행이 뜬다.
test("opengateway 템플릿의 모델 id 는 피커 카탈로그가 소유한 id 와 같다", () => {
  const ids = [OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID, OPENGATEWAY_FLASH_ECO_MODEL_ID, OPENGATEWAY_FLASH_SANTA_MODEL_ID];
  assert.deepEqual([...PRODUCT_MODEL_ORDER[OPENGATEWAY_PROVIDER_ID]], ids);
  assert.deepEqual(DEFAULT_OPENGATEWAY_PROVIDER.models.map((model) => model.id), ids);
  const santa = DEFAULT_OPENGATEWAY_PROVIDER.models.find((model) => model.id === OPENGATEWAY_FLASH_SANTA_MODEL_ID);
  assert.equal(santa.name, "v4.1 Flash Santa");
  assert.deepEqual([...santa.input], ["text"]);
  assert.equal(santa.contextWindow, 1_000_000);
  assert.equal(santa.maxTokens, 131_072);
  assert.equal(santa.reasoning, true);
  assert.equal("cost" in santa, false);
});

test("ultrafast 만 있는 옛 models.json 은 현재가 아니고, 다음 기동에 eco 행이 더해진다", () => {
  // 회귀 방지: 첫 행만 보는 현재성 판정이면 이미 설치된 기기는 eco 를 영영 못 받는다.
  const ultrafastOnly = {
    ...DEFAULT_OPENGATEWAY_PROVIDER,
    models: DEFAULT_OPENGATEWAY_PROVIDER.models.filter((model) => model.id === OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID),
  };
  const stale = {
    providers: {
      [BAI_PROVIDER_ID]: DEFAULT_BAI_PROVIDER,
      [OPENGATEWAY_PROVIDER_ID]: ultrafastOnly,
      [NANOGPT_PROVIDER_ID]: DEFAULT_NANOGPT_PROVIDER,
    },
    disabledProviders: foreignProviderIds(),
  };
  assert.equal(openGatewayProviderLooksCurrent(stale.providers), false);
  assert.equal(modelsLookCurrent(stale), false);
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify(stale),
    writeFile: () => {},
  });
  const models = next.providers[OPENGATEWAY_PROVIDER_ID].models;
  assert.deepEqual(models.map((model) => model.id), [OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID, OPENGATEWAY_FLASH_ECO_MODEL_ID, OPENGATEWAY_FLASH_SANTA_MODEL_ID]);
  const eco = models[1];
  assert.equal(eco.name, "v4.1 Flash Eco");
  assert.deepEqual(eco.input, ["text", "image"]);
  assert.deepEqual(eco.compat, models[0].compat);
  const santa = models[2];
  assert.equal(santa.name, "v4.1 Flash Santa");
  assert.deepEqual(santa.input, ["text"]);
  assert.equal(santa.maxTokens, 131_072);
  assert.deepEqual(santa.compat, models[0].compat);
  assert.equal(modelsLookCurrent(next), true);
});

test("opengateway 를 foreign 으로 끈 옛 파일은 다음 기동에 회수되고 행이 생긴다", () => {
  // 회귀: opengateway 는 Pi builtin id 와 같아 foreign 목록에 있었다. 끈 채로 두면 등록한 provider 가 숨는다.
  const stale = {
    providers: { [BAI_PROVIDER_ID]: DEFAULT_BAI_PROVIDER },
    disabledProviders: [...foreignProviderIds(), OPENGATEWAY_PROVIDER_ID],
  };
  assert.equal(modelsLookCurrent(stale), false);
  let next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify(stale),
    writeFile: () => {},
  });
  assert.equal(next.disabledProviders.includes(OPENGATEWAY_PROVIDER_ID), false);
  const provider = next.providers[OPENGATEWAY_PROVIDER_ID];
  assert.equal(provider.baseUrl, "https://apis.opengateway.ai/v1");
  assert.equal(provider.api, "openai-completions");
  assert.equal(provider.models[0].id, OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID);
  assert.ok(provider.models[0].input.includes("image"));
  assert.equal(modelsLookCurrent(next), true);
  assert.equal(foreignProviderIds().includes(OPENGATEWAY_PROVIDER_ID), false);
});

test("opengateway 키와 사용자가 추가한 행은 템플릿이 덮지 않고, 우리 행의 능력은 템플릿이 고친다", () => {
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify({
      providers: {
        [OPENGATEWAY_PROVIDER_ID]: {
          apiKey: "local-keep",
          models: [
            { id: "z-ai/glm-5.3-ultrafast", name: "mine" },
            { id: OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID, input: ["text"] },
            { id: OPENGATEWAY_FLASH_SANTA_MODEL_ID, input: ["text", "image"], maxTokens: 384_000 },
          ],
        },
      },
      disabledProviders: ["vercel-ai-gateway"],
    }),
    writeFile: () => {},
  });
  const provider = next.providers[OPENGATEWAY_PROVIDER_ID];
  assert.equal(provider.apiKey, "local-keep");
  assert.deepEqual(provider.models.map((model) => model.id), [
    "z-ai/glm-5.3-ultrafast",
    OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID,
    OPENGATEWAY_FLASH_SANTA_MODEL_ID,
    OPENGATEWAY_FLASH_ECO_MODEL_ID,
  ]);
  assert.deepEqual(provider.models[1].input, ["text", "image"]);
  assert.deepEqual(provider.models[2].input, ["text"]);
  assert.equal(provider.models[2].maxTokens, 131_072);
  assert.equal(openGatewayProviderLooksCurrent(next.providers), true);
});

test("opengateway 행이 없으면 models.json 은 현재가 아니다", () => {
  assert.equal(openGatewayProviderLooksCurrent({}), false);
  assert.equal(modelsLookCurrent({
    providers: { [BAI_PROVIDER_ID]: DEFAULT_BAI_PROVIDER },
    disabledProviders: foreignProviderIds(),
  }), false);
});

// NanoGPT: GLM 5.3 Uncensored 와 Flash Uncensored 두 행을 쓴다. 피커 카탈로그와 템플릿이 같은 id 를 가리켜야 행이 뜬다.
test("nanogpt 템플릿의 모델 id 는 피커 카탈로그가 소유한 id 와 같다", () => {
  const ids = [NANOGPT_GLM_UNCENSORED_MODEL_ID, NANOGPT_GLM_FLASH_UNCENSORED_MODEL_ID];
  assert.deepEqual([...PRODUCT_MODEL_ORDER[NANOGPT_PROVIDER_ID]], ids);
  assert.deepEqual(DEFAULT_NANOGPT_PROVIDER.models.map((model) => model.id), ids);
});

test("nanogpt 가 없는 models.json 에 api 호스트로 나가는 행이 생기고 꺼짐 목록에는 들지 않는다", () => {
  const stale = {
    providers: { [BAI_PROVIDER_ID]: DEFAULT_BAI_PROVIDER, [OPENGATEWAY_PROVIDER_ID]: DEFAULT_OPENGATEWAY_PROVIDER },
    disabledProviders: foreignProviderIds(),
  };
  assert.equal(modelsLookCurrent(stale), false);
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify(stale),
    writeFile: () => {},
  });
  const provider = next.providers[NANOGPT_PROVIDER_ID];
  assert.equal(provider.baseUrl, "https://api.nano-gpt.com/api/v1");
  assert.equal(provider.api, "openai-completions");
  assert.equal(provider.apiKey, "$NANOGPT_API_KEY");
  const [row, flash] = provider.models;
  assert.equal(row.id, "z-ai/glm-5.3-uncensored");
  assert.equal(flash.id, "z-ai/glm-5.3-flash-uncensored");
  // Flash 는 이미지를 읽는다.
  assert.deepEqual(flash.input, ["text", "image"]);
  // 이 모델은 이미지를 못 읽는다. image 를 열어 두면 붙여넣은 스크린샷이 그대로 나가 요청이 깨진다.
  assert.deepEqual(row.input, ["text"]);
  assert.equal(row.compat.thinkingFormat, "openai");
  assert.equal(row.compat.supportsReasoningEffort, true);
  assert.equal(next.disabledProviders.includes(NANOGPT_PROVIDER_ID), false);
  assert.equal(modelsLookCurrent(next), true);
});

test("nanogpt 키와 사용자가 추가한 행은 템플릿이 덮지 않고, 우리 행의 능력은 템플릿이 고친다", () => {
  const next = ensureModelsConfig("/tmp/agent", {
    exists: () => true,
    readFile: () => JSON.stringify({
      providers: {
        [NANOGPT_PROVIDER_ID]: {
          apiKey: "local-keep",
          models: [
            { id: "z-ai/glm-5.3", name: "mine" },
            { id: NANOGPT_GLM_UNCENSORED_MODEL_ID, input: ["text", "image"], maxTokens: 1 },
          ],
        },
      },
      disabledProviders: ["vercel-ai-gateway"],
    }),
    writeFile: () => {},
  });
  const provider = next.providers[NANOGPT_PROVIDER_ID];
  assert.equal(provider.apiKey, "local-keep");
  assert.deepEqual(provider.models.map((model) => model.id), [
    "z-ai/glm-5.3",
    NANOGPT_GLM_UNCENSORED_MODEL_ID,
    NANOGPT_GLM_FLASH_UNCENSORED_MODEL_ID,
  ]);
  assert.deepEqual(provider.models[1].input, ["text"]);
  assert.equal(provider.models[1].maxTokens, DEFAULT_NANOGPT_PROVIDER.models[0].maxTokens);
  assert.equal(nanoGptProviderLooksCurrent(next.providers), true);
});

test("nanogpt 두 행 중 하나라도 빠지면 models.json 은 현재가 아니다", () => {
  const [base, flash] = DEFAULT_NANOGPT_PROVIDER.models;
  assert.equal(nanoGptProviderLooksCurrent({ [NANOGPT_PROVIDER_ID]: { ...DEFAULT_NANOGPT_PROVIDER, models: [base] } }), false);
  assert.equal(nanoGptProviderLooksCurrent({ [NANOGPT_PROVIDER_ID]: { ...DEFAULT_NANOGPT_PROVIDER, models: [flash] } }), false);
  assert.equal(nanoGptProviderLooksCurrent({ [NANOGPT_PROVIDER_ID]: DEFAULT_NANOGPT_PROVIDER }), true);
});

test("ensureModelsConfig and sessionDefaultsLookCurrent materialize rubato.jsonc customModels for opengateway and nanogpt", () => {
  const customModels = {
    [OPENGATEWAY_PROVIDER_ID]: [
      { id: "deepseek/deepseek-v4.1-flash-custom", baseId: OPENGATEWAY_FLASH_SANTA_MODEL_ID, name: "Custom Santa" },
      { id: OPENGATEWAY_FLASH_ECO_MODEL_ID, baseId: OPENGATEWAY_FLASH_ECO_MODEL_ID, name: "Shadowed Eco" },
    ],
    [NANOGPT_PROVIDER_ID]: [
      { id: "z-ai/glm-5.4-preview", baseId: NANOGPT_GLM_UNCENSORED_MODEL_ID, name: "GLM 5.4 Preview" },
    ],
  };
  const files = new Map();
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", {
    exists: (p) => files.has(p),
    readFile: (p) => files.get(p),
    customModels,
  }), false);

  const next = ensureModelsConfig("/tmp/agent", {
    exists: (p) => files.has(p),
    readFile: (p) => files.get(p),
    writeFile: (p, text) => { files.set(p, text); },
    customModels,
  });
  const ogModels = next.providers[OPENGATEWAY_PROVIDER_ID].models;
  const customSanta = ogModels.find((m) => m.id === "deepseek/deepseek-v4.1-flash-custom");
  const eco = ogModels.find((m) => m.id === OPENGATEWAY_FLASH_ECO_MODEL_ID);
  assert.ok(customSanta, "custom opengateway model must be materialized even when models.json was missing");
  assert.equal(customSanta.name, "Custom Santa");
  assert.deepEqual(customSanta.input, ["text"]);
  assert.equal(customSanta.maxTokens, 131_072);
  assert.equal(customSanta.customModel, true);
  assert.equal(eco.name, "v4.1 Flash Eco");

  const ngCustom = next.providers[NANOGPT_PROVIDER_ID].models.find((m) => m.id === "z-ai/glm-5.4-preview");
  assert.ok(ngCustom, "custom nanogpt model must be materialized");
  assert.equal(ngCustom.name, "GLM 5.4 Preview");
  assert.equal(ngCustom.customModel, true);

  // Now verify ensureSessionDefaults considers it stale if custom entry is missing, and current after sync.
  files.set("/tmp/agent/settings.json", JSON.stringify({
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-5-6",
    tips: false,
    hideThinkingBlock: true,
    disabledBuiltinExtensions: [...DISABLED_BUILTIN_EXTENSIONS],
    retry: { maxRetries: 5, modelFallback: false },
    promptCache: { cacheAwareTimeouts: true, safetyBufferSeconds: PROMPT_CACHE_SAFETY_BUFFER_SECONDS },
  }));
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", {
    exists: (p) => files.has(p),
    readFile: (p) => files.get(p),
    customModels,
  }), true);
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", {
    exists: (p) => files.has(p),
    readFile: (p) => files.get(p),
    customModels: {
      ...customModels,
      [OPENGATEWAY_PROVIDER_ID]: [
        ...customModels[OPENGATEWAY_PROVIDER_ID],
        { id: "deepseek/another-custom", baseId: OPENGATEWAY_FLASH_ECO_MODEL_ID },
      ],
    },
  }), false);
});

test("ensureModelsConfig reconciles changed baseId/name and removed custom rows while preserving hand-authored rows", () => {
  const files = new Map();
  const initialCustom = {
    [OPENGATEWAY_PROVIDER_ID]: [
      { id: "deepseek/deepseek-v4.1-flash-custom", baseId: OPENGATEWAY_FLASH_SANTA_MODEL_ID, name: "Custom Santa" },
      { id: "deepseek/removed-later", baseId: OPENGATEWAY_FLASH_ECO_MODEL_ID, name: "Temp" },
    ],
  };
  files.set("/tmp/agent/models.json", JSON.stringify({
    providers: {
      [OPENGATEWAY_PROVIDER_ID]: {
        apiKey: "local-keep",
        models: [
          ...DEFAULT_OPENGATEWAY_PROVIDER.models,
          { id: "manual/keep-me", name: "Hand Authored", input: ["text"], contextWindow: 64_000, maxTokens: 4_096 },
        ],
      },
    },
  }));
  files.set("/tmp/agent/settings.json", JSON.stringify({
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-5-6",
    tips: false,
    hideThinkingBlock: true,
    disabledBuiltinExtensions: [...DISABLED_BUILTIN_EXTENSIONS],
    retry: { maxRetries: 5, modelFallback: false },
    promptCache: { cacheAwareTimeouts: true, safetyBufferSeconds: PROMPT_CACHE_SAFETY_BUFFER_SECONDS },
  }));
  const io = (customModels) => ({
    exists: (p) => files.has(p),
    readFile: (p) => files.get(p),
    writeFile: (p, text) => { files.set(p, text); },
    customModels,
  });

  let next = ensureModelsConfig("/tmp/agent", io(initialCustom));
  let ogModels = next.providers[OPENGATEWAY_PROVIDER_ID].models;
  assert.equal(ogModels.find((m) => m.id === "deepseek/deepseek-v4.1-flash-custom").maxTokens, 131_072);
  assert.deepEqual(ogModels.find((m) => m.id === "deepseek/deepseek-v4.1-flash-custom").input, ["text"]);
  assert.ok(ogModels.some((m) => m.id === "deepseek/removed-later"));
  assert.ok(ogModels.some((m) => m.id === "manual/keep-me"));
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", io(initialCustom)), true);

  // Change baseId (santa -> eco) + name, and remove the second custom entry.
  const updatedCustom = {
    [OPENGATEWAY_PROVIDER_ID]: [
      { id: "deepseek/deepseek-v4.1-flash-custom", baseId: OPENGATEWAY_FLASH_ECO_MODEL_ID, name: "Custom Eco" },
    ],
  };
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", io(updatedCustom)), false);
  next = ensureModelsConfig("/tmp/agent", io(updatedCustom));
  ogModels = next.providers[OPENGATEWAY_PROVIDER_ID].models;
  const updatedRow = ogModels.find((m) => m.id === "deepseek/deepseek-v4.1-flash-custom");
  assert.equal(updatedRow.name, "Custom Eco");
  assert.equal(updatedRow.maxTokens, 384_000);
  assert.deepEqual(updatedRow.input, ["text", "image"]);
  assert.equal(ogModels.some((m) => m.id === "deepseek/removed-later"), false);
  assert.ok(ogModels.some((m) => m.id === "manual/keep-me"));
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", io(updatedCustom)), true);

  // Removing all custom entries drops the remaining customModel row and keeps manual/keep-me.
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", io({})), false);
  next = ensureModelsConfig("/tmp/agent", io({}));
  ogModels = next.providers[OPENGATEWAY_PROVIDER_ID].models;
  assert.equal(ogModels.some((m) => m.id === "deepseek/deepseek-v4.1-flash-custom"), false);
  assert.ok(ogModels.some((m) => m.id === "manual/keep-me"));
  assert.equal(sessionDefaultsLookCurrent("/tmp/agent", io({})), true);
});

test("ensureModelsConfig and ensureSessionDefaults bail out without overwriting malformed models.json", () => {
  const badCases = [
    "{not json",
    "[]",
    JSON.stringify({ providers: [] }),
    JSON.stringify({ providers: { [OPENGATEWAY_PROVIDER_ID]: "bad" } }),
    JSON.stringify({ providers: { [OPENGATEWAY_PROVIDER_ID]: { models: {} } } }),
  ];
  for (const raw of badCases) {
    const writes = [];
    const files = new Map([
      ["/tmp/agent/models.json", raw],
      ["/tmp/agent/settings.json", JSON.stringify({
        defaultProvider: "anthropic",
        defaultModel: "claude-opus-5-6",
        tips: false,
        hideThinkingBlock: true,
        disabledBuiltinExtensions: [...DISABLED_BUILTIN_EXTENSIONS],
        retry: { maxRetries: 5, modelFallback: false },
        promptCache: { cacheAwareTimeouts: true, safetyBufferSeconds: PROMPT_CACHE_SAFETY_BUFFER_SECONDS },
      })],
    ]);
    const io = {
      exists: (p) => files.has(p),
      readFile: (p) => files.get(p),
      writeFile: (p, text) => { writes.push([p, text]); files.set(p, text); },
      customModels: {},
    };
    assert.equal(sessionDefaultsLookCurrent("/tmp/agent", io), true, `should bail cleanly for ${raw}`);
    assert.equal(ensureModelsConfig("/tmp/agent", io), null, `ensureModelsConfig must not overwrite ${raw}`);
    ensureSessionDefaults("/tmp/agent", io);
    assert.deepEqual(writes, [], `no writes allowed for ${raw}`);
    assert.equal(files.get("/tmp/agent/models.json"), raw);
  }
});
