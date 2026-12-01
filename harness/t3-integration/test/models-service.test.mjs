import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createModelsService, handleModelsRequest } from "../src/models/service.mjs";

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
