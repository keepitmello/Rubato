import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { patchOpenAiCodexResponsesAstra, patchTransformMessagesPreserve } from "./astra-codex.mjs";

// 0.86.1 nested pi-ai under pi-coding-agent; 1.0.1 hoists it as a sibling.
const runtimeModules = join(dirname(fileURLToPath(import.meta.url)), "../../node_modules/@earendil-works");
const stockPiAi = [
	join(runtimeModules, "pi-coding-agent/node_modules/@earendil-works/pi-ai/dist"),
	join(runtimeModules, "pi-ai/dist"),
].find(existsSync);

test("Codex Responses freezes Astra effort as configuration_update and keeps WS thinking", () => {
	const stock = readFileSync(join(stockPiAi, "api/openai-codex-responses.js"), "utf8");
	const patched = patchOpenAiCodexResponsesAstra(stock);
	assert.match(patched, /applyAstraConfigurationUpdate\(body, model, cacheSessionId/);
	assert.match(patched, /type: "configuration_update"/);
	assert.match(patched, /preserveThinking: !!fullBody\.reasoning/);
	assert.match(patched, /preserveTextSignatures: true/);
	assert.match(patched, /isAstraConfigurationUpdateModel\(model\)/);
	assert.match(patched, /SESSION_WEBSOCKET_CACHE_TTL_MS = 30 \* 60 \* 1000/);
	assert.match(patched, /entry\.idleTimer\.unref\?/);
	assert.match(patched, /includeSystemPrompt: true,/);
	assert.match(patched, /instructions: "",/);
	assert.doesNotMatch(patched, /instructions: instructions \|\| "You are a helpful assistant\."/);
});

test("patched Codex buildRequestBody places system prompt in leading developer item", async () => {
	const stock = readFileSync(join(stockPiAi, "api/openai-codex-responses.js"), "utf8");
	const patched = patchOpenAiCodexResponsesAstra(stock);
	// Rewrite relative imports to absolute file URLs and expose buildRequestBody for direct execution.
	const apiDir = join(stockPiAi, "api");
	const runnable = `${patched.replace(
		/(from\s+["'])(\.[^"']+)(["'])/g,
		(_m, pre, rel, post) => `${pre}${pathToFileURL(join(apiDir, rel)).href}${post}`,
	)}\nexport { buildRequestBody as __testBuildRequestBody };\n`;
	const mod = await import(`data:text/javascript;base64,${Buffer.from(runnable).toString("base64")}`);
	const model = {
		id: "gpt-6.3-astra",
		api: "openai-codex-responses",
		provider: "openai-codex",
		reasoning: true,
		input: ["text"],
		compat: { supportsMidConvoSystemMessages: true },
	};
	const context = {
		messages: [
			{ role: "system", content: "Stable system instructions for caching.", timestamp: 1 },
			{ role: "user", content: "Hello", timestamp: 2 },
		],
	};
	const body = mod.__testBuildRequestBody(model, context, { reasoningEffort: "low" }, "sess-1");
	assert.equal(body.instructions, "");
	assert.equal(body.input[0]?.role, "developer");
	assert.equal(body.input[0]?.content, "Stable system instructions for caching.");
	assert.equal(body.input[1]?.role, "user");
});

test("transformMessages accepts senpi preserveThinking / preserveTextSignatures options", () => {
	const stock = readFileSync(join(stockPiAi, "api/transform-messages.js"), "utf8");
	const patched = patchTransformMessagesPreserve(stock);
	assert.match(patched, /normalizeToolCallId, options = \{\}/);
	assert.match(patched, /options\.preserveThinking \?\? true/);
	assert.match(patched, /preserveProviderState \|\| preserveTextSignatures/);
});
