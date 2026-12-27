import { describe, expect, test } from "bun:test"

import {
  AGY_GEMINI_MODEL,
  CURSOR_GROK_BASE_ID,
  CURSOR_GROK_DEFAULT_FAST_ID,
  CURSOR_GROK_PRESENTED_ID,
  PRODUCT_MODEL_ORDER,
  admitProductCatalogItems,
  availableProductModelIds,
  catalogSlugs,
  expandProductCatalogVisibility,
  isProductCatalogSlug,
  isSupportedAgyModel,
  launchProductModel,
  productCatalogIdentity,
  productCatalogLabel,
  sortProductCatalogItems,
} from "./product-model-catalog"

// 세대 id 는 카탈로그가 소유한다. 여기서 손으로 다시 적으면 세대가 바뀔 때마다
// 테스트가 먼저 깨지고, 고치는 일은 값을 다시 베끼는 일이 된다.
const XAI_GROK = PRODUCT_MODEL_ORDER.xai[0]
const BAI_FLASH = PRODUCT_MODEL_ORDER["b-ai"][0]
const [OPENGATEWAY_FLASH, OPENGATEWAY_FLASH_ECO, OPENGATEWAY_FLASH_SANTA] = PRODUCT_MODEL_ORDER.opengateway
const [FABLE, OPUS, SONNET] = PRODUCT_MODEL_ORDER.anthropic
const [SOL] = PRODUCT_MODEL_ORDER["openai-codex"]
const pick = (item: { provider: string; id: string }) => `${item.provider}/${item.id}`

describe("product model catalog", () => {
  test("only the current Opus and Sonnet generations is offered on each Anthropic account", () => {
    expect(OPUS).toBe("claude-opus-5-6")
    expect(SONNET).toBe("claude-sonnet-5-6")
    for (const suffix of ["", "-sub", "-sub2"]) {
      expect(isProductCatalogSlug(`anthropic/${OPUS}${suffix}`)).toBe(true)
      expect(isProductCatalogSlug(`anthropic/claude-opus-5-5${suffix}`)).toBe(false)
      expect(isProductCatalogSlug(`anthropic/${SONNET}${suffix}`)).toBe(true)
      expect(isProductCatalogSlug(`anthropic/claude-sonnet-5-5${suffix}`)).toBe(false)
    }
  })

  test("#given the Vertex Argon row #when sorted and labeled #then it follows xai, keeps its full name, and direct Antigravity is excluded", () => {
    const argon = { provider: "google-vertex", id: PRODUCT_MODEL_ORDER["google-vertex"][0] }
    const xai = { provider: "xai", id: XAI_GROK }
    const kiro = { provider: "kiro", id: PRODUCT_MODEL_ORDER.kiro[0] }
    expect(sortProductCatalogItems([kiro, argon, xai]).map(pick)).toEqual([pick(xai), pick(argon), pick(kiro)])
    expect(isProductCatalogSlug(pick(argon))).toBe(true)
    expect(isProductCatalogSlug("google-antigravity/gemini-4-neon")).toBe(false)
    expect(productCatalogLabel(argon)).toBe("Gemini 4 Argon")
  })

  test("#given live extras #when admitted #then only curated rows remain unless kept as current", () => {
    const models = [
      { provider: "openai", id: "gpt-6-astra" },
      { provider: "openai-codex", id: SOL },
      { provider: "cursor", id: CURSOR_GROK_BASE_ID },
      { provider: "cursor", id: `${CURSOR_GROK_BASE_ID}-high-fast` },
      { provider: "unknown-lab", id: "secret" },
      { provider: "openai-codex", id: "gpt-5.4" },
    ]

    expect(admitProductCatalogItems(models).map(pick)).toEqual([
      `openai-codex/${SOL}`,
      CURSOR_GROK_PRESENTED_ID,
    ])
    expect(admitProductCatalogItems([
      { provider: "cursor", id: `${CURSOR_GROK_BASE_ID}-high-fast` },
    ]).map(pick)).toEqual([CURSOR_GROK_PRESENTED_ID])
    expect(
      admitProductCatalogItems(models, { keep: (item: { provider: string; id: string }) => item.provider === "openai-codex" && item.id === "gpt-5.4" })
        .map(pick),
    ).toEqual([
      `openai-codex/${SOL}`,
      CURSOR_GROK_PRESENTED_ID,
      "openai-codex/gpt-5.4",
    ])
  })

  test("#given a live Fast-only cursor row #when listed for spawn surfaces #then the picker identity is the available slug", () => {
    // 옛 버전을 그 버전 그대로 서브에이전트로 띄울 수 있어야 한다 — 대체 버전으로 바꿔 내지 않는다.
    expect(availableProductModelIds([
      { provider: "anthropic", id: "claude-fable-5" },
      { provider: "anthropic", id: "claude-opus-4-6" },
      { provider: "anthropic", id: "claude-opus-4-7" },
    ])).toEqual(["anthropic/claude-fable-5", "anthropic/claude-opus-4-6"])
    expect(availableProductModelIds([
      { provider: "cursor", id: `${CURSOR_GROK_BASE_ID}-high-fast` },
      { provider: "xai", id: XAI_GROK },
      { provider: "cursor", id: "secret-lab" },
    ])).toEqual([`xai/${XAI_GROK}`, CURSOR_GROK_PRESENTED_ID])
    expect(isProductCatalogSlug(CURSOR_GROK_DEFAULT_FAST_ID)).toBe(true)
    expect(isProductCatalogSlug("cursor/secret-lab")).toBe(false)
  })

  test("#given the picker identity #when launching a child #then --model is the live Fast row", () => {
    expect(productCatalogIdentity(CURSOR_GROK_DEFAULT_FAST_ID)).toBe(CURSOR_GROK_PRESENTED_ID)
    expect(launchProductModel(CURSOR_GROK_PRESENTED_ID)).toBe(CURSOR_GROK_DEFAULT_FAST_ID)
    expect(launchProductModel(`xai/${XAI_GROK}`)).toBe(`xai/${XAI_GROK}`)
    const visible = expandProductCatalogVisibility(new Set([CURSOR_GROK_DEFAULT_FAST_ID]))
    expect(visible.has(CURSOR_GROK_PRESENTED_ID)).toBe(true)
  })

  test("#given mixed providers #when sorted #then Sol leads and cursor stays after xai", () => {
    const sorted = sortProductCatalogItems([
      { provider: "cursor", id: "composer-2.5" },
      { provider: "xai", id: XAI_GROK },
      { provider: "openai-codex", id: SOL },
    ])
    expect(sorted.map(pick)).toEqual([
      `openai-codex/${SOL}`,
      `xai/${XAI_GROK}`,
      "cursor/composer-2.5",
    ])
    // 라벨 텍스트는 세대별 사실이다 — 세대가 바뀌면 사람이 한 번 확인한다.
    expect(productCatalogLabel({ provider: "cursor", id: CURSOR_GROK_BASE_ID })).toBe("Grok 4.7 fast")
    expect(productCatalogLabel({ provider: "cursor", id: "composer-2.5" })).toBe("Composer 2.5")
    expect(productCatalogLabel({ provider: "openai-codex", id: "gpt-6-astra" })).toBe("Astra 6")
    const astra = PRODUCT_MODEL_ORDER["openai-codex"].find((id: string) => id.endsWith("6.3-astra"))
    if (!astra) throw new Error("Astra 6.3 is missing from the product catalog")
    expect(productCatalogLabel({ provider: "openai-codex", id: astra })).toBe("Astra 6.3")
    expect(productCatalogLabel({ provider: "openai-codex", id: SOL })).toBe("Sol 6.2")
    expect(productCatalogLabel({ provider: "xai", id: XAI_GROK })).toBe("Grok 4.7")
    expect(catalogSlugs()[0]).toBe(`openai-codex/${SOL}`)
    expect(catalogSlugs()).toContain(`b-ai/${BAI_FLASH}`)
    expect(productCatalogLabel({ provider: "b-ai", id: BAI_FLASH })).toBe("v4.1 Flash")
    // OpenGateway 의 모델 id 는 슬래시를 품는다: 슬러그에서 프로바이더는 첫 슬래시까지다.
    expect(catalogSlugs()).toContain(`opengateway/${OPENGATEWAY_FLASH}`)
    expect(isProductCatalogSlug(`opengateway/${OPENGATEWAY_FLASH}`)).toBe(true)
    expect(productCatalogLabel({ provider: "opengateway", id: OPENGATEWAY_FLASH })).toBe("v4.1 Flash Ultrafast")
    expect(productCatalogLabel({ provider: "opengateway", id: OPENGATEWAY_FLASH_ECO })).toBe("v4.1 Flash Eco")
    expect(productCatalogLabel({ provider: "opengateway", id: OPENGATEWAY_FLASH_SANTA })).toBe("v4.1 Flash Santa")
    expect(admitProductCatalogItems([
      { provider: "opengateway", id: OPENGATEWAY_FLASH },
      { provider: "opengateway", id: OPENGATEWAY_FLASH_ECO },
      { provider: "opengateway", id: OPENGATEWAY_FLASH_SANTA },
      { provider: "opengateway", id: "z-ai/glm-5.3" },
    ]).map(pick)).toEqual([
      `opengateway/${OPENGATEWAY_FLASH}`,
      `opengateway/${OPENGATEWAY_FLASH_ECO}`,
      `opengateway/${OPENGATEWAY_FLASH_SANTA}`,
    ])
    // NanoGPT 는 GLM 5.3 Uncensored 와 Flash Uncensored 두 행만 피커에 들인다.
    const [NANOGPT_GLM, NANOGPT_GLM_FLASH] = PRODUCT_MODEL_ORDER.nanogpt
    expect(productCatalogLabel({ provider: "nanogpt", id: NANOGPT_GLM })).toBe("GLM 5.3 Uncensored")
    expect(productCatalogLabel({ provider: "nanogpt", id: NANOGPT_GLM_FLASH })).toBe("GLM 5.3 Flash Uncensored")
    expect(admitProductCatalogItems([{ provider: "nanogpt", id: NANOGPT_GLM }, { provider: "nanogpt", id: NANOGPT_GLM_FLASH }, { provider: "nanogpt", id: "z-ai/glm-5.3" }]).map(pick)).toEqual([
      `nanogpt/${NANOGPT_GLM}`,
      `nanogpt/${NANOGPT_GLM_FLASH}`,
    ])
    expect(PRODUCT_MODEL_ORDER.cursor).toContain("composer-2.5")
  })

  test("#given anthropic account rows #when labeled #then sub is a picker suffix not a different model family", () => {
    // 라벨 텍스트는 세대별 사실이다 (Opus/Fable 의 현재 세대 이름).
    expect(productCatalogLabel({ provider: "anthropic", id: OPUS })).toBe("Opus 5.6")
    expect(productCatalogLabel({ provider: "anthropic", id: `${OPUS}-sub` })).toBe("Opus 5.6 [sub]")
    expect(productCatalogLabel({ provider: "anthropic", id: `${FABLE}-sub` })).toBe("Fable 5.2 [sub]")
    expect(isProductCatalogSlug(`anthropic/${OPUS}-sub`)).toBe(true)
    expect(isProductCatalogSlug(`anthropic/${FABLE}-sub`)).toBe(true)
    expect(admitProductCatalogItems([
      { provider: "anthropic", id: OPUS },
      { provider: "anthropic", id: `${OPUS}-sub` },
      { provider: "anthropic", id: FABLE },
      { provider: "anthropic", id: `${FABLE}-sub` },
    ]).map(pick)).toEqual([
      `anthropic/${OPUS}`,
      `anthropic/${OPUS}-sub`,
      `anthropic/${FABLE}`,
      `anthropic/${FABLE}-sub`,
    ])
    expect(availableProductModelIds([
      { provider: "anthropic", id: FABLE },
      { provider: "anthropic", id: `${FABLE}-sub` },
      { provider: "anthropic", id: OPUS },
      { provider: "openai-codex", id: SOL },
      { provider: "openai-codex", id: `${SOL}-sub` },
    ])).toEqual([
      `openai-codex/${SOL}`,
      `anthropic/${FABLE}`,
      `anthropic/${OPUS}`,
      `openai-codex/${SOL}-sub`,
      `anthropic/${FABLE}-sub`,
    ])
  })

  test("#given a third anthropic account #when labeled and listed #then sub2 rows follow their sub rows", () => {
    expect(productCatalogLabel({ provider: "anthropic", id: `${OPUS}-sub2` })).toBe("Opus 5.6 [sub2]")
    expect(isProductCatalogSlug(`anthropic/${OPUS}-sub2`)).toBe(true)
    expect(isProductCatalogSlug(`anthropic/${OPUS}-sub3`)).toBe(false)
    expect(sortProductCatalogItems([
      { provider: "anthropic", id: `${OPUS}-sub2` },
      { provider: "anthropic", id: `${FABLE}-sub2` },
      { provider: "anthropic", id: OPUS },
      { provider: "anthropic", id: `${OPUS}-sub` },
      { provider: "anthropic", id: FABLE },
    ]).map(pick)).toEqual([
      `anthropic/${FABLE}`,
      `anthropic/${OPUS}`,
      `anthropic/${FABLE}-sub2`,
      `anthropic/${OPUS}-sub`,
      `anthropic/${OPUS}-sub2`,
    ])
    expect(availableProductModelIds([
      { provider: "anthropic", id: OPUS },
      { provider: "anthropic", id: `${OPUS}-sub` },
      { provider: "anthropic", id: `${OPUS}-sub2` },
    ])).toEqual([`anthropic/${OPUS}`, `anthropic/${OPUS}-sub`, `anthropic/${OPUS}-sub2`])
  })

  test("#given base and sub models across providers #when sorted #then every sub row comes last", () => {
    const [cursor] = PRODUCT_MODEL_ORDER.cursor
    expect(sortProductCatalogItems([
      { provider: "anthropic", id: `${OPUS}-sub` },
      { provider: "cursor", id: cursor },
      { provider: "openai-codex", id: `${SOL}-sub` },
      { provider: "anthropic", id: OPUS },
    ]).map(pick)).toEqual([
      `anthropic/${OPUS}`,
      `cursor/${cursor}`,
      `openai-codex/${SOL}-sub`,
      `anthropic/${OPUS}-sub`,
    ])
  })

  test("#given unified AGY multi-account Gemini rows #when admitted, sorted, and labeled #then they match Opus 5.6 / Opus 5.6 [sub] conventions", () => {
    expect(productCatalogLabel({ provider: "agy", id: "main/gemini-4-neon" })).toBe("Neon 4")
    expect(productCatalogLabel({ provider: "agy", id: "sub/gemini-4-neon" })).toBe("Neon 4 [sub]")
    expect(productCatalogLabel({ provider: "agy", id: "sub2/gemini-4-neon" })).toBe("Neon 4 [sub2]")
    expect(productCatalogLabel({ provider: "agy", id: "main/gemini-4-carbon" })).toBe("Carbon 4")
    expect(productCatalogLabel({ provider: "agy", id: "sub/gemini-4-carbon" })).toBe("Carbon 4 [sub]")
    expect(productCatalogLabel({ provider: "agy", id: "main/gemini-4-argon" })).toBe("Argon 4")
    expect(productCatalogLabel({ provider: "agy", id: "sub/gemini-4-argon" })).toBe("Argon 4 [sub]")
    expect(productCatalogLabel({ provider: "agy", id: "main/gemini-helium" })).toBe("Helium 4")
    expect(productCatalogLabel({ provider: "agy", id: "sub/gemini-helium" })).toBe("Helium 4 [sub]")
    expect(productCatalogLabel({ provider: "agy", id: "main/gemini-4-hydrogen" })).toBe("Hydrogen 4")
    expect(productCatalogLabel({ provider: "agy", id: "main/claude-opus-5-5" })).toBe("Opus 5.5 (Antigravity)")
    expect(productCatalogLabel({ provider: "agy", id: "sub/claude-opus-5-5" })).toBe("Opus 5.5 (Antigravity) [sub]")
    expect(productCatalogLabel({ provider: "agy", id: "sub2/claude-opus-5-5" })).toBe("Opus 5.5 (Antigravity) [sub2]")
    expect(productCatalogLabel({ provider: "agy", id: "main/claude-sonnet-5-5" })).toBe("Sonnet 5.5 (Antigravity)")
    expect(productCatalogLabel({ provider: "agy", id: "sub/claude-sonnet-5-5" })).toBe("Sonnet 5.5 (Antigravity) [sub]")
    expect(productCatalogLabel({
      provider: "agy",
      id: "agy-rubato-lead-work/gemini-4-neon",
      agyAccount: { primary: false, label: "회사" },
    })).toBe("Neon 4 [회사]")
    expect(productCatalogLabel({
      provider: "agy",
      id: "agy-rubato-lead-work/claude-opus-5-5",
      agyAccount: { primary: false, label: "회사" },
    })).toBe("Opus 5.5 (Antigravity) [회사]")
    expect(isProductCatalogSlug("agy/main/gemini-4-neon")).toBe(true)
    expect(isProductCatalogSlug("agy/main/gemini-4-carbon")).toBe(true)
    expect(isProductCatalogSlug("agy/main/gemini-helium")).toBe(true)
    expect(isProductCatalogSlug("agy/gemini-helium")).toBe(true)
    expect(isProductCatalogSlug("agy/sub/gemini-4-neon")).toBe(true)
    expect(isProductCatalogSlug("agy/gemini-4-neon")).toBe(true)
    expect(isProductCatalogSlug("agy/gemini-4-carbon")).toBe(true)
    expect(isProductCatalogSlug("agy/claude-opus-5-5")).toBe(true)
    expect(isProductCatalogSlug("agy/main/claude-opus-5-5")).toBe(true)
    expect(isProductCatalogSlug("agy/sub/claude-opus-5-5")).toBe(true)
    expect(isProductCatalogSlug("agy/claude-sonnet-5-5")).toBe(true)
    expect(isProductCatalogSlug("agy/main/claude-sonnet-5-5")).toBe(true)
    expect(isProductCatalogSlug("agy/sub/claude-sonnet-5-5")).toBe(true)
    expect(isProductCatalogSlug("agy/main/claude-opus-4-6")).toBe(false)
    expect(isProductCatalogSlug("agy/main/claude-opus-5-6")).toBe(false)
    expect(AGY_GEMINI_MODEL.test("gemini-4-neon")).toBe(true)
    expect(AGY_GEMINI_MODEL.test("claude-opus-5-5")).toBe(false)
    expect(isSupportedAgyModel("claude-opus-5-5")).toBe(true)
    expect(isSupportedAgyModel("claude-sonnet-5-5")).toBe(true)
    expect(isSupportedAgyModel("claude-opus-5-5-high")).toBe(true)
    expect(isSupportedAgyModel("claude-opus-5-5-xhigh")).toBe(false)
    expect(isSupportedAgyModel("claude-sonnet-5-5-minimal")).toBe(false)
    expect(isSupportedAgyModel("claude-opus-5-6")).toBe(false)
    expect(isProductCatalogSlug("google-antigravity/gemini-4-neon")).toBe(false)

    const rows = [
      { provider: "agy", id: "sub2/gemini-4-neon" },
      { provider: "agy", id: "sub/claude-opus-5-5" },
      { provider: "agy", id: "sub/gemini-4-argon" },
      { provider: "anthropic", id: `${OPUS}-sub` },
      { provider: "agy", id: "main/claude-sonnet-5-5" },
      { provider: "agy", id: "main/claude-opus-5-5" },
      { provider: "agy", id: "main/gemini-4-hydrogen" },
      { provider: "agy", id: "main/gemini-helium" },
      { provider: "agy", id: "sub/gemini-4-neon" },
      { provider: "agy", id: "main/gemini-4-carbon" },
      { provider: "agy", id: "main/gemini-4-neon" },
      { provider: "anthropic", id: OPUS },
    ]
    expect(admitProductCatalogItems(rows).map(pick)).toEqual(rows.map(pick))
    expect(sortProductCatalogItems(rows).map(pick)).toEqual([
      `anthropic/${OPUS}`,
      "agy/main/gemini-4-neon",
      "agy/main/gemini-4-carbon",
      "agy/main/gemini-helium",
      "agy/main/gemini-4-hydrogen",
      "agy/main/claude-opus-5-5",
      "agy/main/claude-sonnet-5-5",
      `anthropic/${OPUS}-sub`,
      "agy/sub/gemini-4-neon",
      "agy/sub2/gemini-4-neon",
      "agy/sub/gemini-4-argon",
      "agy/sub/claude-opus-5-5",
    ])
  })

  test("admits rows the user registered as custom models and still drops unmarked extras", () => {
    const custom = { provider: "anthropic", id: "claude-custom-9", name: "Custom 9", customModel: true }
    const extra = { provider: "anthropic", id: "claude-unlisted-9", name: "Unlisted 9" }
    const catalogRow = { provider: "anthropic", id: OPUS, name: "Stale Custom Name", customModel: true }
    expect(availableProductModelIds([custom, extra, catalogRow])).toEqual([`anthropic/${OPUS}`, "anthropic/claude-custom-9"])
    expect(admitProductCatalogItems([custom, extra])).toEqual([custom])
    expect(admitProductCatalogItems([{ provider: "anthropic", id: custom.id, model: custom }])).toHaveLength(1)
    expect(productCatalogLabel(custom)).toBe("Custom 9")
    expect(productCatalogLabel(catalogRow)).toBe("Opus 5.6")
  })
})
