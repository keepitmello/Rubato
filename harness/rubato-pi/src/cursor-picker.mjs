// Cursor 피커에 우리가 쓰던 모델만 남긴다.
//
// GetUsableModels 는 계정 usable catalog 권위다. 여기서 모델을 만들지 않는다.
// 피커만 줄인다 — discovery 에 없는 id 는 등장하지 않는다.
//
// 일곱은 OpenCodex 시절 실사용 목록이다
// (`case-studies/provider-routing/cursor-route-verdict`: grok, gpt-5.6-sol,
// claude-fable-5-1, claude-opus-5, gemini-3.8-flash, kimi-k3, composer-2.5).
// live id 는 `grok-4.7` 이다 — 4.6 까지는 `cursor-grok-4.6` 이었다.

import { CURSOR_GROK_ID, presentCursorGrokFast } from "./cursor-grok-fast.mjs";
import { keepPickerIds } from "./picker-catalog.mjs";

export const CURSOR_PICKER_IDS = Object.freeze([
  CURSOR_GROK_ID,
  "gpt-5.6-sol",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5-6",
  "gemini-3.8-flash",
  "kimi-k3",
  "composer-2.5",
]);

// pinned catalog-grouping 은 claude-opus-5-5 / claude-opus-5-6 을 모르므로
// discovery 변형(-low/-medium/-high/-xhigh/-max)이 그대로 내려온다.
// exact-match 인 keepPickerIds 가 버리지 않도록 gemini-3.8-flash 처럼 베이스 하나로 접는다.
const CURSOR_OPUS_GENERATIONS = Object.freeze([
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5 1M",
    preferredVariantId: "claude-opus-5-5-medium",
    variantPattern: /^claude-opus-5-5-(low|medium|high|xhigh|max)$/,
  },
  {
    id: "claude-opus-5-6",
    name: "Claude Opus 5.6",
    preferredVariantId: "claude-opus-5-6-medium",
    variantPattern: /^claude-opus-5-6-(low|medium|high|xhigh|max)$/,
  },
]);

export function presentCursorOpus(models) {
  if (!Array.isArray(models) || models.length === 0) return models;
  const buckets = new Map(CURSOR_OPUS_GENERATIONS.map((gen) => [gen.id, { gen, base: undefined, variants: new Map() }]));
  const kept = [];
  for (const model of models) {
    const id = model?.id ?? "";
    let matched = false;
    if (model?.provider === "cursor") {
      for (const bucket of buckets.values()) {
        if (id === bucket.gen.id) {
          if (!bucket.base) bucket.base = model;
          matched = true;
          break;
        }
        const hit = bucket.gen.variantPattern.exec(id);
        if (hit) {
          if (!bucket.variants.has(hit[1])) bucket.variants.set(hit[1], model);
          matched = true;
          break;
        }
      }
    }
    if (!matched) kept.push(model);
  }
  for (const { gen, base, variants } of buckets.values()) {
    const firstVariant = variants.values().next().value;
    const source = base ?? variants.get("medium") ?? variants.get("high") ?? firstVariant;
    if (!source) continue;
    const representativeVariantId = variants.get("medium")?.id
      ?? variants.get("high")?.id
      ?? firstVariant?.id
      ?? gen.preferredVariantId;
    const thinkingLevelMap = variants.size > 0
      ? Object.fromEntries([...variants.keys()].map((level) => [level, level]))
      : source.thinkingLevelMap;
    kept.push({
      ...source,
      id: gen.id,
      name: base?.name ?? gen.name,
      reasoning: true,
      upstreamModelId: representativeVariantId,
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      compat: {
        ...(source.compat ?? {}),
        cursorReasoning: {
          ...(source.compat?.cursorReasoning ?? {}),
          capabilityId: gen.id,
          representativeVariantId,
        },
      },
    });
  }
  return kept;
}

// pinned catalog-grouping 은 gemini-3.8-flash 를 모른다 — alias 테이블과
// capability 에 3.7 까지만 있어서 discovery 변형(`gemini-3.8-flash-medium` 등)이
// 베이스로 묶이지 않고 variant id 그대로 나온다. exact-match 인 keepPickerIds 는
// 그것을 버리므로, Grok Fast 처럼 여기서 베이스 하나로 접는다. upstream 이
// grouping 을 배우면 베이스가 그대로 와서 이 접기는 no-op 이다.
export const CURSOR_GEMINI_38_FLASH_ID = "gemini-3.8-flash";
export const CURSOR_GEMINI_38_FLASH_HIGH_ID = "gemini-3.8-flash-high";
const GEMINI_38_FLASH_VARIANT = /^gemini-3\.8-flash(-.+)?$/;

export function presentCursorGemini38Flash(models) {
  if (!Array.isArray(models) || models.length === 0) return models;
  const kept = [];
  let base;
  let template;
  for (const model of models) {
    const id = model?.id ?? "";
    if (model?.provider === "cursor" && GEMINI_38_FLASH_VARIANT.test(id)) {
      if (id === CURSOR_GEMINI_38_FLASH_ID && !base) base = model;
      template ??= model;
      continue;
    }
    kept.push(model);
  }
  const source = base ?? template;
  if (source) {
    // display id 는 베이스로 두되 wire 는 high 변형으로 고정한다 — 베어 id 는
    // 캐시 0% (selection-descriptor 가 bare capability id 를 suffix 변형으로
    // 풀지 못해 fallback 이 베어를 그대로 wire 에 싣는다). high 는 실측 65%
    // prefix hit 가 나는 실 catalog variant 다. effort 를 바꿔도 high 로 나간다.
    kept.push({
      ...source,
      id: CURSOR_GEMINI_38_FLASH_ID,
      reasoning: typeof source.reasoning === "boolean" ? source.reasoning : true,
      upstreamModelId: CURSOR_GEMINI_38_FLASH_HIGH_ID,
      contextWindow: 1_048_576,
      maxTokens: 65_536,
      compat: {
        ...(source.compat ?? {}),
        cursorReasoning: {
          capabilityId: CURSOR_GEMINI_38_FLASH_ID,
          representativeVariantId: CURSOR_GEMINI_38_FLASH_HIGH_ID,
        },
      },
    });
  }
  return kept;
}

export function presentCursorPicker(models) {
  return keepPickerIds(
    presentCursorGrokFast(presentCursorOpus(presentCursorGemini38Flash(models))),
    CURSOR_PICKER_IDS,
  );
}
