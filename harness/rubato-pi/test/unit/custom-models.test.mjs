import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  deriveCustomModels,
  isValidCustomModelProvider,
  isValidModelId,
  readCustomModels,
  stripJsonc,
  withCustomModels,
} from "../../src/custom-models.mjs";
import { withPickerIds } from "../../src/picker-catalog.mjs";

const SOL_62 = Object.freeze({
  id: "gpt-6.2-sol",
  name: "Sol 6.2",
  api: "openai-codex-responses",
  contextWindow: 272_000,
  maxTokens: 128_000,
  cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  thinkingLevelMap: { off: "none", low: "low", high: "high", max: "max" },
  compat: { supportsOpenAIGrammarTools: true },
  upstreamModelId: "gpt-6.2-sol-fast",
  serviceTier: "priority",
});

const ASTRA_63 = Object.freeze({
  id: "gpt-6.3-astra",
  name: "Astra 6.3",
  api: "openai-codex-responses",
  contextWindow: 272_000,
  maxTokens: 128_000,
  thinkingLevelMap: { off: null, low: "low", high: "high", max: "max" },
});

describe("custom-models", () => {
  it("strips JSONC comments and trailing commas while preserving URLs inside strings", () => {
    const raw = `{
      // user config comment
      "providers": {
        /* block comment */
        "customModels": {
          "openai-codex": [
            { "id": "gpt-6.3-sol", "baseId": "gpt-6.2-sol", "name": "Sol 6.3 // https://example.com" },
          ],
        },
      },
    }`;
    const parsed = JSON.parse(stripJsonc(raw));
    assert.equal(parsed.providers.customModels["openai-codex"][0].name, "Sol 6.3 // https://example.com");
  });

  it("rejects reserved account-lane suffixes (-sub, -sub2) and unsupported/prototype provider keys", () => {
    assert.equal(isValidModelId("gpt-6.3-sol"), true);
    assert.equal(isValidModelId("deepseek/deepseek-v4.2"), true);
    assert.equal(isValidModelId("gpt-6.3-sol-sub"), false);
    assert.equal(isValidModelId("gpt-6.3-sol-sub2"), false);
    assert.equal(isValidCustomModelProvider("openai-codex"), true);
    assert.equal(isValidCustomModelProvider("opengateway"), true);
    assert.equal(isValidCustomModelProvider("nanogpt"), true);
    assert.equal(isValidCustomModelProvider("agy"), false);
    assert.equal(isValidCustomModelProvider("b-ai"), false);
    assert.equal(isValidCustomModelProvider("constructor"), false);
    assert.equal(isValidCustomModelProvider("__proto__"), false);
  });

  it("clones base model capabilities, strips fast routing overrides, and lets upstream official rows win", () => {
    const derived = deriveCustomModels([SOL_62, ASTRA_63], [
      { id: "gpt-6.3-sol", baseId: "gpt-6.2-sol", name: "Sol 6.3" },
      { id: "gpt-6.3-astra", baseId: "gpt-6.2-sol", name: "Fake Astra" },
      { id: "gpt-6.3-sol-sub", baseId: "gpt-6.2-sol", name: "Reserved Sub" },
    ]);

    assert.equal(derived.length, 1);
    const [sol63] = derived;
    assert.equal(sol63.id, "gpt-6.3-sol");
    assert.equal(sol63.name, "Sol 6.3");
    assert.equal(sol63.contextWindow, 272_000);
    assert.deepEqual(sol63.cost, SOL_62.cost);
    assert.deepEqual(sol63.thinkingLevelMap, SOL_62.thinkingLevelMap);
    assert.equal("upstreamModelId" in sol63, false);
    assert.equal("serviceTier" in sol63, false);
  });

  it("falls back to a non-sub template when baseId is retired", () => {
    const subRow = { ...SOL_62, id: "gpt-6.2-sol-sub", name: "Sol 6.2 [sub]" };
    const derived = deriveCustomModels([subRow, ASTRA_63], [
      { id: "gpt-6.4-sol", baseId: "gpt-5.0-retired" },
    ]);
    assert.equal(derived.length, 1);
    assert.equal(derived[0].id, "gpt-6.4-sol");
    assert.equal(derived[0].name, "gpt-6.4-sol");
    assert.deepEqual(derived[0].thinkingLevelMap, ASTRA_63.thinkingLevelMap);
  });

  it("passes custom models through withPickerIds allowlist filters without reviving account-lane rows", () => {
    const subRow = { ...SOL_62, id: "gpt-6.2-sol-sub", name: "Sol 6.2 [sub]" };
    const baseProvider = withPickerIds(
      {
        id: "openai-codex",
        getModels: () => [SOL_62, ASTRA_63, subRow],
      },
      ["gpt-6.2-sol"],
    );
    const wrapped = withCustomModels(baseProvider, {
      readCustomModels: () => ({
        "openai-codex": [
          { id: "gpt-6.3-sol", baseId: "gpt-6.2-sol", name: "Sol 6.3" },
          { id: "gpt-6.3-astra", baseId: "gpt-6.2-sol", name: "Custom Astra" },
          { id: "gpt-6.2-sol-sub", baseId: "gpt-6.2-sol", name: "Injected Sub" },
        ],
      }),
    });

    const all = wrapped.getModels();
    assert.deepEqual(all.map((m) => m.id), ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.2-sol-sub", "gpt-6.3-sol"]);
    assert.equal(all.find((m) => m.id === "gpt-6.3-astra").name, "Astra 6.3");

    const picker = wrapped.filterModels(all);
    assert.deepEqual(picker.map((m) => m.id), ["gpt-6.2-sol", "gpt-6.3-sol", "gpt-6.3-astra"]);
  });

  it("reads normalized custom models from rubato.jsonc and ignores malformed entries", () => {
    const home = mkdtempSync(path.join(tmpdir(), "rubato-custom-models-"));
    try {
      mkdirSync(path.join(home, ".rubato"), { recursive: true });
      writeFileSync(
        path.join(home, ".rubato", "rubato.jsonc"),
        `{
          // comment
          "providers": {
            "customModels": {
              "openai-codex": [
                { "id": "gpt-6.3-sol", "baseId": "gpt-6.2-sol", "name": "Sol 6.3" },
                { "id": "bad id with space", "baseId": "gpt-6.2-sol" },
                { "id": "gpt-6.3-sol-sub", "baseId": "gpt-6.2-sol" },
                { "id": "gpt-6.3-sol", "baseId": "gpt-6.2-sol" }
              ],
              "opengateway": [
                { "id": "deepseek/deepseek-v4.2", "baseId": "deepseek/deepseek-v4.1-flash-eco" }
              ],
              "agy": [
                { "id": "gemini-5", "baseId": "gemini-4-neon" }
              ]
            }
          }
        }`,
        "utf8",
      );
      const map = readCustomModels({ home });
      assert.deepEqual(map, {
        "openai-codex": [{ id: "gpt-6.3-sol", baseId: "gpt-6.2-sol", name: "Sol 6.3" }],
        opengateway: [{ id: "deepseek/deepseek-v4.2", baseId: "deepseek/deepseek-v4.1-flash-eco" }],
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
