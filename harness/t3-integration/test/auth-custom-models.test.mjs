import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createCustomModelStore, CustomModelRequestError } from "../src/auth/custom-models.mjs";
import { createAuthService, handleAuthRequest } from "../src/auth/service.mjs";

describe("auth custom models store & service", () => {
  it("adds, lists, and removes custom models in rubato.jsonc while preserving comments and syncing default agentDir models.json", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "rubato-auth-custom-models-"));
    const home = path.join(root, "home");
    const defaultAgentDir = path.join(home, ".rubato-pi", "agent");
    try {
      mkdirSync(path.join(home, ".rubato"), { recursive: true });
      mkdirSync(defaultAgentDir, { recursive: true });
      const configPath = path.join(home, ".rubato", "rubato.jsonc");
      writeFileSync(configPath, `{\n  // keep my comment\n  "providers": {\n    "disabled": []\n  }\n}\n`, "utf8");
      const modelsJsonPath = path.join(defaultAgentDir, "models.json");
      writeFileSync(
        modelsJsonPath,
        JSON.stringify({
          providers: {
            opengateway: {
              name: "OpenGateway",
              baseUrl: "https://apis.opengateway.ai/v1",
              models: [
                {
                  id: "deepseek/deepseek-v4.1-flash-eco",
                  name: "v4.1 Flash Eco",
                  contextWindow: 131072,
                  maxTokens: 16384,
                },
                {
                  id: "manual/user-model",
                  name: "Manually Configured",
                  contextWindow: 65536,
                  maxTokens: 8192,
                },
              ],
            },
          },
        }, null, 2),
        "utf8",
      );

      // Omit agentDir and env overrides to verify fallback to <home>/.rubato-pi/agent
      const store = createCustomModelStore({ home, env: { HOME: home } });
      const service = createAuthService({ customModels: store });

      // GET must be rejected for mutating actions
      const getMut = await handleAuthRequest(
        service,
        new Request("http://local/rubato/auth/remove-custom-model?provider=openai-codex&id=gpt-6.3-sol", { method: "GET" }),
      );
      assert.equal(getMut.status, 405);

      // constructor / __proto__ return 400 (never 500)
      const protoRes = await handleAuthRequest(
        service,
        new Request("http://local/rubato/auth/add-custom-model", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider: "constructor", id: "gpt-6.3-sol", baseId: "gpt-6.2-sol" }),
        }),
      );
      assert.equal(protoRes.status, 400);

      // Add Codex custom model via POST
      const added = await handleAuthRequest(
        service,
        new Request("http://local/rubato/auth/add-custom-model", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "openai-codex",
            id: "gpt-6.3-sol",
            baseId: "gpt-6.2-sol",
            name: "Sol 6.3",
          }),
        }),
      );
      assert.equal(added.status, 200);
      assert.deepEqual(await added.json(), {
        providers: {
          "openai-codex": [{ id: "gpt-6.3-sol", baseId: "gpt-6.2-sol", name: "Sol 6.3" }],
        },
      });
      assert.match(readFileSync(configPath, "utf8"), /keep my comment/);

      // Duplicate returns 409
      const dup = await handleAuthRequest(
        service,
        new Request("http://local/rubato/auth/add-custom-model", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "openai-codex",
            id: "gpt-6.3-sol",
            baseId: "gpt-6.2-sol",
          }),
        }),
      );
      assert.equal(dup.status, 409);

      // Removing a model NOT tracked in customModels must NOT delete a manually configured models.json row
      store.remove({ provider: "opengateway", id: "manual/user-model" });
      const afterManualRemoveAttempt = JSON.parse(readFileSync(modelsJsonPath, "utf8")).providers.opengateway.models;
      assert.equal(afterManualRemoveAttempt.some((m) => m.id === "manual/user-model"), true);

      // Adding an id that already exists in models.json returns 409 instead of hijacking ownership
      assert.throws(
        () => store.add({ provider: "opengateway", id: "manual/user-model", baseId: "deepseek/deepseek-v4.1-flash-eco" }),
        (err) => err instanceof CustomModelRequestError && err.status === 409,
      );

      // Syncs OpenGateway models.json via default agentDir on add and remove
      const ogAdded = store.add({
        provider: "opengateway",
        id: "deepseek/deepseek-v4.2-flash",
        baseId: "deepseek/deepseek-v4.1-flash-eco",
        name: "v4.2 Flash",
      });
      assert.equal(ogAdded.providers.opengateway.length, 1);
      const afterAddModels = JSON.parse(readFileSync(modelsJsonPath, "utf8")).providers.opengateway.models;
      assert.equal(afterAddModels.some((m) => m.id === "deepseek/deepseek-v4.2-flash" && m.contextWindow === 131072), true);

      store.remove({ provider: "opengateway", id: "deepseek/deepseek-v4.2-flash" });
      const afterRemoveModels = JSON.parse(readFileSync(modelsJsonPath, "utf8")).providers.opengateway.models;
      assert.equal(afterRemoveModels.some((m) => m.id === "deepseek/deepseek-v4.2-flash"), false);
      assert.equal(afterRemoveModels.some((m) => m.id === "deepseek/deepseek-v4.1-flash-eco"), true);
      assert.equal(afterRemoveModels.some((m) => m.id === "manual/user-model"), true);

      // Reject reserved -sub/-sub2 suffixes, unsupported providers, and malformed IDs
      assert.throws(() => store.add({ provider: "openai-codex", id: "gpt-6.3-sol-sub", baseId: "gpt-6.2-sol" }), CustomModelRequestError);
      assert.throws(() => store.add({ provider: "agy", id: "gemini-5", baseId: "gemini-4-neon" }), CustomModelRequestError);
      assert.throws(() => store.add({ provider: "openai-codex", id: "gpt-6.2-sol", baseId: "gpt-6.2-sol" }), CustomModelRequestError);
      assert.throws(() => store.add({ provider: "openai-codex", id: "../evil", baseId: "gpt-6.2-sol" }), CustomModelRequestError);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to write over a malformed rubato.jsonc instead of reporting false success", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rubato-auth-malformed-"));
    const home = path.join(root, "home");
    try {
      mkdirSync(path.join(home, ".rubato"), { recursive: true });
      writeFileSync(path.join(home, ".rubato", "rubato.jsonc"), "{ broken jsonc !!!", "utf8");
      const store = createCustomModelStore({ home, env: { HOME: home } });
      assert.throws(
        () => store.add({ provider: "openai-codex", id: "gpt-6.3-sol", baseId: "gpt-6.2-sol" }),
        (err) => err instanceof CustomModelRequestError && err.code === "invalid-config",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
