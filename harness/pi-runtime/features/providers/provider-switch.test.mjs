import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  currentDisabledProviders,
  readDisabledProviders,
  setProviderDisabled,
  withoutDisabledProviders,
  applyAvailableModelPolicy,
  currentConfiguredCustomModels,
  withConfiguredCustomModels,
  readAccountLoadBalancing,
  setAccountLoadBalancing,
  readMessageThreadsSetting,
  currentMessageThreadsEnabled,
} from "./provider-switch.mjs";
import { PRODUCT_MODEL_ORDER } from "../model-picker/product-model-catalog.mjs";

function home(text) {
  const dir = mkdtempSync(join(tmpdir(), "rb-provider-switch-"));
  if (text !== undefined) {
    mkdirSync(join(dir, ".rubato"));
    writeFileSync(join(dir, ".rubato", "rubato.jsonc"), text);
  }
  return dir;
}

const models = [
  { provider: "anthropic", id: "claude-opus-5-5" },
  { provider: "cursor", id: "composer-2.5" },
  { provider: "cursor", id: "kimi-k3" },
];

test("a disabled provider's models leave the available list; the rest stay", () => {
  assert.deepEqual(withoutDisabledProviders(models, new Set(["cursor"])).map((m) => m.id), ["claude-opus-5-5"]);
  assert.equal(withoutDisabledProviders(models, new Set()), models);
});

test("the same list and settings give back the same array", () => {
  const dir = home('{ "providers": { "disabled": ["cursor"] } }');
  try {
    const disabled = currentDisabledProviders(dir);
    assert.equal(withoutDisabledProviders(models, disabled), withoutDisabledProviders(models, disabled));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("everything stays on without a config file or with a broken one", () => {
  const none = home();
  const broken = home("{ providers: ");
  try {
    assert.equal(readDisabledProviders({ home: none }).size, 0);
    assert.equal(readDisabledProviders({ home: broken }).size, 0);
  } finally {
    rmSync(none, { recursive: true, force: true });
    rmSync(broken, { recursive: true, force: true });
  }
});

test("disable and enable edit providers.disabled and keep the user's comments and keys", () => {
  const dir = home('{\n  // my titles\n  "titles": { "models": ["anthropic/claude-haiku-5-5"] }\n}\n');
  const file = join(dir, ".rubato", "rubato.jsonc");
  try {
    assert.deepEqual(setProviderDisabled("cursor", true, { home: dir }), ["cursor"]);
    assert.deepEqual(setProviderDisabled("b-ai", true, { home: dir }), ["b-ai", "cursor"]);
    let text = readFileSync(file, "utf8");
    assert.match(text, /\/\/ my titles/);
    assert.deepEqual([...readDisabledProviders({ home: dir })], ["b-ai", "cursor"]);
    setProviderDisabled("cursor", false, { home: dir });
    assert.deepEqual(setProviderDisabled("b-ai", false, { home: dir }), []);
    text = readFileSync(file, "utf8");
    // An empty list removes the key, and the empty providers object with it.
    assert.doesNotMatch(text, /providers/);
    assert.match(text, /claude-haiku-5-5/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a change to the file is seen without a restart", () => {
  const dir = home('{ "providers": { "disabled": ["cursor"] } }');
  const file = join(dir, ".rubato", "rubato.jsonc");
  try {
    assert.deepEqual([...currentDisabledProviders(dir)], ["cursor"]);
    writeFileSync(file, '{ "providers": { "disabled": ["cursor", "kiro"] } }');
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    assert.deepEqual([...currentDisabledProviders(dir)], ["cursor", "kiro"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("account load balancing is opt-in, persists, and keeps other provider settings", () => {
  const dir = home('{\n // keep me\n "providers": { "disabled": ["cursor"] }\n}');
  try {
    assert.equal(readAccountLoadBalancing({ home: dir }).has("anthropic"), false);
    setAccountLoadBalancing("anthropic", true, { home: dir });
    assert.equal(readAccountLoadBalancing({ home: dir }).has("anthropic"), true);
    assert.deepEqual([...readDisabledProviders({ home: dir })], ["cursor"]);
    setAccountLoadBalancing("anthropic", false, { home: dir });
    assert.equal(readAccountLoadBalancing({ home: dir }).has("anthropic"), false);
    assert.match(readFileSync(join(dir, ".rubato", "rubato.jsonc"), "utf8"), /keep me/);
    assert.throws(() => setAccountLoadBalancing("cursor", true, { home: dir }), /supported for Anthropic/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Anthropic message threads stay on unless providers.messageThreads is false, and a change is seen without a restart", () => {
  const missing = home();
  const broken = home("{ nope");
  const off = home('{\n  // keep requests whole\n  "providers": { "messageThreads": false }\n}');
  try {
    assert.equal(readMessageThreadsSetting({ home: missing }), true);
    assert.equal(readMessageThreadsSetting({ home: broken }), true);
    assert.equal(readMessageThreadsSetting({ home: off }), false);
    assert.equal(currentMessageThreadsEnabled(off), false);
    const file = join(off, ".rubato", "rubato.jsonc");
    writeFileSync(file, '{ "providers": { "messageThreads": true } }');
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    assert.equal(currentMessageThreadsEnabled(off), true);
  } finally {
    for (const dir of [missing, broken, off]) rmSync(dir, { recursive: true, force: true });
  }
});

test("withConfiguredCustomModels re-tags models.json rows and lets upstream catalog rows win", () => {
  const ogEco = PRODUCT_MODEL_ORDER.opengateway[1];
  const ngBase = PRODUCT_MODEL_ORDER.nanogpt[0];
  const dir = home(JSON.stringify({
    providers: {
      disabled: ["cursor"],
      customModels: {
        opengateway: [
          { id: "deepseek/deepseek-v4.1-flash-custom", baseId: ogEco, name: "Custom Flash" },
          { id: ogEco, baseId: ogEco, name: "Old Custom Eco" },
        ],
        nanogpt: [
          { id: "z-ai/glm-5.4-preview", baseId: ngBase, name: "GLM 5.4 Preview" },
        ],
        agy: [
          { id: "gemini-9", baseId: "gemini-4-neon", name: "Unsupported" },
        ],
      },
    },
  }));
  try {
    const custom = currentConfiguredCustomModels(dir);
    const raw = [
      { provider: "cursor", id: "composer-2.5", name: "Composer" },
      { provider: "opengateway", id: ogEco, name: "Old Custom Eco", customModel: true },
      { provider: "opengateway", id: "deepseek/deepseek-v4.1-flash-custom", name: "deepseek/deepseek-v4.1-flash-custom" },
      { provider: "nanogpt", id: "z-ai/glm-5.4-preview", name: "z-ai/glm-5.4-preview" },
      { provider: "opengateway", id: "unregistered/extra", name: "Extra" },
      { provider: "agy", id: "gemini-9", name: "Gemini 9" },
    ];
    const result = applyAvailableModelPolicy(raw, currentDisabledProviders(dir), custom);
    assert.deepEqual(result.map((m) => `${m.provider}/${m.id}`), [
      `opengateway/${ogEco}`,
      "opengateway/deepseek/deepseek-v4.1-flash-custom",
      "nanogpt/z-ai/glm-5.4-preview",
      "opengateway/unregistered/extra",
      "agy/gemini-9",
    ]);
    assert.equal(result[0].customModel, undefined);
    assert.equal(result[1].customModel, true);
    assert.equal(result[1].name, "Custom Flash");
    assert.equal(result[2].customModel, true);
    assert.equal(result[2].name, "GLM 5.4 Preview");
    assert.equal(result[3].customModel, undefined);
    assert.equal(result[4].customModel, undefined);
    assert.equal(withConfiguredCustomModels([], custom).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
