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
	const body = mod.__testBuildRequestBody(model, context, { reasoningEffort: "low", temperature: 0.5 }, "sess-1");
	assert.equal(body.temperature, undefined);
	assert.equal(body.instructions, undefined);
	assert.equal(body.input[0]?.role, "developer");
	assert.equal(body.input[0]?.content, "Stable system instructions for caching.");
	assert.equal(body.input[1]?.role, "user");
	context.messages.push({
		role: "assistant", provider: model.provider, api: model.api, model: model.id,
		content: [{ type: "text", text: "ok" }], providerThinkingLevel: "low", stopReason: "stop", timestamp: 3,
	}, { role: "user", content: "continue", timestamp: 4 });
	const changed = mod.__testBuildRequestBody(model, context, { reasoningEffort: "high" }, "sess-1", new Map(), "high");
	assert.deepEqual(changed.input.slice(0, body.input.length), body.input);
	assert.equal(changed.reasoning.effort, "low");
	assert.deepEqual(changed.input.filter((item) => item.type === "configuration_update"), [
		{ type: "configuration_update", reasoning: { effort: "high" } },
	]);
});

test("thinking and signatures survive only for compatible replies", async () => {
	const patched = patchTransformMessagesPreserve(readFileSync(join(stockPiAi, "api/transform-messages.js"), "utf8"));
	const { transformMessages } = await import(`data:text/javascript;base64,${Buffer.from(patched).toString("base64")}`);
	const model = { provider: "test", api: "test", id: "one", input: ["text"] };
	const content = [
		{ type: "thinking", thinking: "reason", thinkingSignature: "signed" },
		{ type: "text", text: "answer", textSignature: "id" },
	];
	const message = { role: "assistant", provider: model.provider, api: model.api, model: model.id, content };
	const replay = (target, options) => transformMessages([message], target, undefined, options)[0].content;
	assert.deepEqual(replay(model), content);
	assert.deepEqual(replay(model, { preserveThinking: false, preserveTextSignatures: true }), [content[1]]);
	assert.deepEqual(replay({ ...model, id: "two" }, { preserveThinking: true, preserveTextSignatures: true }), [
		{ type: "text", text: "answer" },
	]);
});
