import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CURSOR_GROK_FAST_NAME,
  CURSOR_GROK_ID,
} from "../../src/cursor-grok-fast.mjs";
import {
  CURSOR_PICKER_IDS,
  presentCursorPicker,
} from "../../src/cursor-picker.mjs";

// 피커 목록의 현재 세대 id 는 `cursor-picker.mjs` 가 소유한다 — 여기서 손으로 적으면
// 세대가 바뀔 때마다 깨진다. fable 행은 export 된 상수가 없어 목록에서 찾는다.
const CURSOR_FABLE_ID = CURSOR_PICKER_IDS.find((id) => id.startsWith("claude-fable"));

// discovery 는 베이스 id 를 주지 않는다 — alias 표가 묶어야 피커에 행이 생긴다.
// 런타임에 실리는 표(vendored)를 읽는다. 워크스페이스 stock 사본은 다른 세대다.
const { normalizeCursorCatalog } = await import(fileURLToPath(new URL(
  "../../../pi-runtime/features/providers/vendor/pi-ai/cursor/catalog-grouping.js",
  import.meta.url,
)));

function cursor(id, extra = {}) {
  return { id, name: id, provider: "cursor", ...extra };
}

/** raw discovery 행 → provider 가 내보내는 모양. grouping 이 끝난 뒤의 변환만 흉내낸다. */
function discovered(rawIds) {
  return normalizeCursorCatalog(rawIds.map((id) => ({ id, name: id, input: ["text"], cursorMaxMode: false })))
    .map((entry) => cursor(entry.id, {
      name: entry.name,
      contextWindow: entry.window,
      ...(entry.thinkingLevelMap ? { thinkingLevelMap: entry.thinkingLevelMap } : {}),
      ...(entry.representativeVariantId ? { upstreamModelId: entry.representativeVariantId } : {}),
      ...(entry.capabilityId ? { compat: { cursorReasoning: { capabilityId: entry.capabilityId, representativeVariantId: entry.representativeVariantId } } } : {}),
    }));
}

test("discovery 의 fable 5.2 변형이 베이스 하나로 접혀 피커에 남는다", () => {
  const presented = presentCursorPicker([
    cursor(`${CURSOR_FABLE_ID}-high`),
    cursor(`${CURSOR_FABLE_ID}-low`),
    cursor(`${CURSOR_FABLE_ID}-medium`),
    cursor(`${CURSOR_FABLE_ID}-xhigh`),
    cursor(`${CURSOR_FABLE_ID}-max`),
    cursor("claude-fable-5-1"),
    cursor("composer-2.5"),
  ]);
  assert.deepEqual(presented.map((model) => model.id), [CURSOR_FABLE_ID, "composer-2.5"]);
  assert.equal(presented[0].upstreamModelId, `${CURSOR_FABLE_ID}-medium`);
  assert.deepEqual(presented[0].thinkingLevelMap, {
    high: "high",
    low: "low",
    medium: "medium",
    xhigh: "xhigh",
    max: "max",
  });
});

test("discovery 의 grok 변형도 베이스 하나로 묶여 피커에 남는다", () => {
  const presented = presentCursorPicker(discovered([
    `${CURSOR_GROK_ID}-high`,
    `${CURSOR_GROK_ID}-low`,
    `${CURSOR_GROK_ID}-medium`,
    `${CURSOR_GROK_ID}-xhigh`,
    `${CURSOR_GROK_ID}-high-fast`,
    "composer-2.5",
  ]));
  const grok = presented.filter((model) => String(model.id).includes("grok"));
  assert.equal(grok.length, 1);
  assert.equal(grok[0].id, CURSOR_GROK_ID);
  assert.equal(grok[0].name, CURSOR_GROK_FAST_NAME);
});

test("피커에는 지정된 모델만, 목록 순서로 남는다", () => {
  const presented = presentCursorPicker([
    cursor("claude-opus-4-7"),
    cursor("claude-opus-5"),
    cursor("claude-fable-5-1"),
    cursor("gpt-5.6-sol"),
    cursor("gemini-3.8-flash-high"),
    cursor("composer-2.5"),
    cursor("gpt-6.3-astra-medium"),
    cursor("gpt-6.2-sol-medium"),
    cursor("claude-fable-5-2-medium"),
    cursor("claude-opus-5-5-medium"),
    cursor("claude-opus-5-6-medium"),
    cursor("claude-sonnet-5-6-medium"),
    cursor("claude-haiku-5-5-thinking-medium"),
    cursor("gemini-4-hydrogen-medium"),
    cursor("gemini-helium-medium"),
    cursor("kimi-k3"),
    cursor(CURSOR_GROK_ID),
    cursor("default"),
  ]);
  assert.deepEqual(presented.map((model) => model.id), [...CURSOR_PICKER_IDS]);
});

test("opus 5.5·5.6 변형은 베이스 하나로 접히고 opus 5는 빠진다", () => {
  const presented = presentCursorPicker([
    cursor("claude-opus-5"),
    cursor("claude-opus-5-5-low"),
    cursor("claude-opus-5-5-medium"),
    cursor("claude-opus-5-5-high"),
    cursor("claude-opus-5-5-high-fast"),
    cursor("claude-opus-5-6-medium"),
    cursor("claude-opus-5-6-xhigh"),
    cursor("composer-2.5"),
  ]);
  assert.deepEqual(presented.map((model) => model.id), ["claude-opus-5-5", "claude-opus-5-6", "composer-2.5"]);
  assert.equal(presented[0].upstreamModelId, "claude-opus-5-5-medium");
  assert.equal(presented[0].compat?.cursorReasoning?.representativeVariantId, "claude-opus-5-5-medium");
  assert.equal(presented[0].reasoning, true);
  assert.deepEqual(presented[0].thinkingLevelMap, { low: "low", medium: "medium", high: "high" });
  assert.equal(presented[1].upstreamModelId, "claude-opus-5-6-medium");
  assert.deepEqual(presented[1].thinkingLevelMap, { medium: "medium", xhigh: "xhigh" });
});

test("haiku 5.5 는 thinking 변형을 베이스로 접는다", () => {
  const presented = presentCursorPicker([
    cursor("claude-haiku-5-5-medium"),
    cursor("claude-haiku-5-5-thinking-medium"),
    cursor("claude-haiku-5-5-thinking-high"),
  ]);
  assert.deepEqual(presented.map((model) => model.id), ["claude-haiku-5-5"]);
  assert.equal(presented[0].upstreamModelId, "claude-haiku-5-5-thinking-medium");
});

test("discovery 에 없는 id 는 만들지 않는다", () => {
  const presented = presentCursorPicker([
    cursor("composer-2.5"),
    cursor("gpt-6.2-sol-medium"),
  ]);
  assert.deepEqual(presented.map((model) => model.id), ["gpt-6.2-sol", "composer-2.5"]);
});

test("gemini 4 hydrogen·helium 변형이 접혀 남고 3.8 flash 는 빠진다", () => {
  const presented = presentCursorPicker([
    cursor("gemini-3.8-flash-high"),
    cursor("gemini-4-hydrogen-medium"),
    cursor("gemini-4-hydrogen-high"),
    cursor("gemini-helium-medium"),
    cursor("gemini-helium-xhigh"),
    cursor("composer-2.5"),
  ]);
  assert.deepEqual(presented.map((model) => model.id), ["gemini-4-hydrogen", "gemini-helium", "composer-2.5"]);
  assert.equal(presented[0].upstreamModelId, "gemini-4-hydrogen-medium");
  assert.equal(presented[1].upstreamModelId, "gemini-helium-medium");
});

test("Grok Fast 변형은 베이스 하나로 접힌 뒤 남는다", () => {
  const presented = presentCursorPicker([
    cursor("composer-2.5"),
    cursor(`${CURSOR_GROK_ID}-high-fast`),
    cursor(`${CURSOR_GROK_ID}-low-fast`),
  ]);
  assert.equal(presented.length, 2);
  assert.equal(presented[0].id, CURSOR_GROK_ID);
  assert.equal(presented[0].name, CURSOR_GROK_FAST_NAME);
  assert.equal(presented[1].id, "composer-2.5");
});
