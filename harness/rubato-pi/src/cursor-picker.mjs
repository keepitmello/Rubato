// Cursor 피커에 우리가 쓰던 모델만 남긴다.
//
// GetUsableModels 는 계정 usable catalog 권위다. 여기서 모델을 만들지 않는다.
// 피커만 줄인다 — discovery 에 없는 id 는 등장하지 않는다.
//
import { CURSOR_GROK_ID, presentCursorGrokFast } from "./cursor-grok-fast.mjs";
import { keepPickerIds } from "./picker-catalog.mjs";

export const CURSOR_PICKER_IDS = Object.freeze([
  CURSOR_GROK_ID,
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "claude-fable-5-2",
  "claude-opus-5-5",
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-haiku-5-5",
  "gemini-4-hydrogen",
  "gemini-helium",
  "kimi-k3",
  "composer-2.5",
]);

// aside-cursor.mjs 가 참조하는 호환 상수.
export const CURSOR_GEMINI_38_FLASH_ID = "gemini-3.8-flash";
export const CURSOR_GEMINI_38_FLASH_HIGH_ID = "gemini-3.8-flash-high";

// pinned catalog-grouping 이 아직 모르는 최신 세대들은 discovery 에서 effort 변형으로 내려온다.
// exact-match 인 keepPickerIds 가 버리지 않도록 베이스 하나로 접는다.
const CURSOR_VARIANT_GROUPS = Object.freeze([
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    preferredVariantId: "gpt-6.3-astra-medium",
    variantPattern: /^gpt-6\.3-astra-(low|medium|high|xhigh|max)$/,
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    preferredVariantId: "gpt-6.2-sol-medium",
    variantPattern: /^gpt-6\.2-sol-(low|medium|high|xhigh|max)$/,
  },
  {
    id: "claude-fable-5-2",
    name: "Claude Fable 5.2 1M",
    preferredVariantId: "claude-fable-5-2-medium",
    variantPattern: /^claude-fable-5-2-(low|medium|high|xhigh|max)$/,
  },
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
  {
    id: "claude-sonnet-5-6",
    name: "Claude Sonnet 5.6",
    preferredVariantId: "claude-sonnet-5-6-medium",
    variantPattern: /^claude-sonnet-5-6-(low|medium|high|xhigh|max)$/,
  },
  {
    id: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    preferredVariantId: "claude-haiku-5-5-thinking-medium",
    variantPattern: /^claude-haiku-5-5-thinking-(low|medium|high|xhigh|max)$/,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    preferredVariantId: "gemini-4-hydrogen-medium",
    variantPattern: /^gemini-4-hydrogen-(low|medium|high|xhigh)$/,
  },
  {
    id: "gemini-helium",
    name: "Gemini Helium",
    preferredVariantId: "gemini-helium-medium",
    variantPattern: /^gemini-helium-(minimal|low|medium|high|xhigh)$/,
  },
]);

export function presentCursorVariantGroups(models) {
  if (!Array.isArray(models) || models.length === 0) return models;
  const buckets = new Map(CURSOR_VARIANT_GROUPS.map((gen) => [gen.id, { gen, base: undefined, variants: new Map() }]));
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

export const presentCursorOpus = presentCursorVariantGroups;

export function presentCursorPicker(models) {
  return keepPickerIds(
    presentCursorGrokFast(presentCursorVariantGroups(models)),
    CURSOR_PICKER_IDS,
  );
}
