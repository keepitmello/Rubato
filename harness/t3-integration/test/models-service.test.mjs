import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createModelsService, handleModelsRequest } from "../src/models/service.mjs";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SETTINGS_DIR = join(TEST_DIR, "../overlay/apps/web/src/components/settings");

test("models service reads/writes guide model and resets to auto on null", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rubato-models-svc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, "guide.json");
  const service = createModelsService({ configPath, env: { HOME: dir } });

  const s0 = await service.handle("guide-status");
  assert.equal(s0.model, null);
  assert.equal(s0.effectiveModel, null);

  const s1 = await service.handle("guide-update", { model: "openai-codex/gpt-6-luna" });
  assert.equal(s1.model, "openai-codex/gpt-6-luna");
  assert.equal(s1.effectiveModel, "openai-codex/gpt-6-luna");

  const res = await handleModelsRequest(
    service,
    new Request("http://local/rubato/models/guide-update", {
      method: "POST",
      body: JSON.stringify({ model: null }),
    }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.model, null);
});

test("RubatoModelsPage and RubatoOnboardingPage use ProviderModelPicker + TraitsPicker for default model and show computer-use auto model name", () => {
  const modelsPage = readFileSync(join(SETTINGS_DIR, "RubatoModelsPage.tsx"), "utf8");
  const onboardingPage = readFileSync(join(SETTINGS_DIR, "RubatoOnboardingPage.tsx"), "utf8");

  for (const [name, source] of [
    ["RubatoModelsPage.tsx", modelsPage],
    ["RubatoOnboardingPage.tsx", onboardingPage],
  ]) {
    assert.match(source, /<ProviderModelPicker\b/, `${name} must use ProviderModelPicker`);
    assert.match(source, /<TraitsPicker\b/, `${name} must use TraitsPicker for effort adjustment`);
    assert.doesNotMatch(
      source,
      /defaultModelSelection:\s*\{\s*instanceId:\s*["']rubato["']/,
      `${name} must not hardcode instanceId: "rubato" for defaultModelSelection`,
    );
  }

  assert.match(modelsPage, /const updateComputerUse = async/, "RubatoModelsPage must define updateComputerUse");
  const cuSectionIdx = modelsPage.indexOf('id="rubato-computer-use-models"');
  assert.ok(cuSectionIdx > 0, "Computer use models section must exist");
  const nextSectionIdx = modelsPage.indexOf('id="rubato-worker-models"', cuSectionIdx);
  assert.ok(nextSectionIdx > cuSectionIdx, "Helper workers section must follow Computer use section");
  const cuSection = modelsPage.slice(cuSectionIdx, nextSectionIdx);
  assert.match(cuSection, /Auto · \$\{nameOf\(autoSlug\)\}/, "Computer use trigger must show resolved auto model name");
  assert.match(cuSection, /Auto \(\$\{nameOf\(autoSlug\)\}\)/, "Computer use Auto option must show resolved auto model name");
});
