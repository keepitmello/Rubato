import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { PRODUCT_MODEL_ORDER } from "../../../../packages/model-core/src/product-model-catalog.mjs";
import { CHAIN_LIMIT, nextChain } from "./src/imagegen/chain.js";
import { AUTH_MODEL_IDS, CODEX_PROVIDER, IMAGE_MODELS, imageEndpoint } from "./src/imagegen/codex.js";
import {
	hasAnyImageCredential,
	imageGenSettingsStatus,
	resolveDefaultImageModel,
	resolveGeminiApiKey,
	resolveOpenAiApiKey,
	updateImageGenSettings,
} from "./src/imagegen/credentials.js";
import { GEMINI_API_REVISION, GEMINI_IMAGE_MODEL, GEMINI_INTERACTIONS_URL, GEMINI_SAFETY_OFF } from "./src/imagegen/gemini.js";
import { OPENAI_IMAGE_MODELS, validateOpenAiSize } from "./src/imagegen/openai.js";
import { displayPath, resolveTarget, sanitizeImageStem } from "./src/imagegen/paths.js";
import { imageCreateTool, imageEditTool } from "./src/imagegen/tool.js";

const PNG_DATA = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const OTHER_PNG = Buffer.from("other source image").toString("base64");
const ACCOUNT_ID = "acct-fixture";
const TOKEN = ["header", Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT_ID } })).toString("base64url"), "sig"].join(".");

function textOf(result) {
	return result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

function jsonReply(status, body) {
	return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

const imageReply = () => jsonReply(200, { data: [{ b64_json: PNG_DATA, generation_id: "gen_1" }], usage: { input_tokens: 5, output_tokens: 9 } });

function fakeRegistry({ oauth = true, baseUrl = "https://chatgpt.com/backend-api", registered = true, authModelId = AUTH_MODEL_IDS[0] } = {}) {
	const model = { provider: CODEX_PROVIDER, id: authModelId, api: "openai-codex-responses", baseUrl };
	return {
		find: (provider, id) => (registered && provider === CODEX_PROVIDER && id === authModelId ? model : undefined),
		isUsingOAuth: (candidate) => candidate === model && oauth,
		getApiKeyAndHeaders: async (candidate) => (candidate === model ? { ok: true, apiKey: TOKEN, headers: { "x-provider": "codex" } } : { ok: false, error: "unknown model" }),
		complete: async () => {
			throw new Error("image tools must not call a chat model");
		},
	};
}

function fixture(t, { reply = imageReply, env = {}, authJson, configJson, ...registryOptions } = {}) {
	const cwd = mkdtempSync(join(tmpdir(), "rubato-imagegen-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const authPath = join(cwd, "auth.json");
	const configPath = join(cwd, "imagegen.json");
	const voiceConfigPath = join(cwd, "voice.json");
	const memoryEnvPath = join(cwd, "memory.env");
	if (authJson !== undefined) writeFileSync(authPath, JSON.stringify(authJson));
	if (configJson !== undefined) writeFileSync(configPath, JSON.stringify(configJson));
	const calls = [];
	const realFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
		return reply(calls.length, url, init);
	};
	t.after(() => {
		globalThis.fetch = realFetch;
	});
	const branch = [];
	const ctx = {
		cwd,
		modelRegistry: fakeRegistry(registryOptions),
		sessionManager: { getBranch: () => branch },
		imagegenAuth: { env, authPath, configPath, voiceConfigPath, memoryEnvPath },
	};
	let callCount = 0;
	const run = async (tool, params) => {
		callCount += 1;
		const result = await tool.execute(`call-${callCount}`, params, undefined, undefined, ctx);
		branch.push({ type: "message", message: { role: "toolResult", toolName: tool.name, details: result.details } });
		return result;
	};
	return { cwd, calls, run };
}

test("image tools read the login through the picker's Codex flagship and name the two Images 2.5 tiers", () => {
	assert.deepEqual(AUTH_MODEL_IDS, PRODUCT_MODEL_ORDER["openai-codex"]);
	assert.deepEqual(IMAGE_MODELS, { create: "gpt-image-2.5-flare", edit: "gpt-image-2.5-sunburst" });
});

test("image requests go to the Codex image endpoints whatever form the provider base URL takes", () => {
	for (const base of ["https://chatgpt.com/backend-api", "https://chatgpt.com/backend-api/", "https://chatgpt.com/backend-api/codex", "https://chatgpt.com/backend-api/codex/responses"]) {
		assert.equal(imageEndpoint(base, "generations"), "https://chatgpt.com/backend-api/codex/images/generations", base);
		assert.equal(imageEndpoint(base, "edits"), "https://chatgpt.com/backend-api/codex/images/edits", base);
	}
});

test("image tools refuse every credential except the ChatGPT login, before any request", async (t) => {
	for (const [label, options] of [
		["no Codex model", { registered: false }],
		["gateway base URL", { baseUrl: "https://api.b.ai/v1" }],
		["API key instead of OAuth", { oauth: false }],
	]) {
		const { cwd, calls, run } = fixture(t, options);
		for (const tool of [imageCreateTool, imageEditTool]) {
			const refused = await run(tool, { prompt: "refuse me", output_path: "refused.png" });
			assert.equal(refused.details.reason, "missing_config", label);
		}
		assert.equal(calls.length, 0, label);
		assert.equal(existsSync(join(cwd, "refused.png")), false, label);
	}
	const { run } = fixture(t, { oauth: false });
	assert.match(textOf(await run(imageCreateTool, { prompt: "x" })), /OpenAI ChatGPT login/);
});

test("a registry without the flagship borrows the login from the next Codex picker row", async (t) => {
	const { calls, run } = fixture(t, { authModelId: AUTH_MODEL_IDS[1] });
	const created = await run(imageCreateTool, { prompt: "x", output_path: "next-row.png" });
	assert.equal(created.details.isError, undefined);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].headers.Authorization ?? calls[0].headers.authorization, `Bearer ${TOKEN}`);
});

test("image_create sends the prompt unchanged straight to the image endpoint and saves the PNG", async (t) => {
	const { cwd, calls, run } = fixture(t);
	const prompt = "a bakery sign that reads \"OPEN\", flat vector, no shadow";
	const created = await run(imageCreateTool, { prompt: `  ${prompt}  `, size: "1536x1024", output_path: "art/sign" });

	const [call] = calls;
	assert.equal(call.url, "https://chatgpt.com/backend-api/codex/images/generations");
	assert.deepEqual(call.body, { model: "gpt-image-2.5-flare", prompt, n: 1, output_format: "png", size: "1536x1024" });
	assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
	assert.equal(call.headers["chatgpt-account-id"], ACCOUNT_ID);
	assert.equal(call.headers["x-provider"], "codex");

	assert.deepEqual(readFileSync(join(cwd, "art/sign.png")), Buffer.from(PNG_DATA, "base64"));
	assert.equal(created.details.path, "art/sign.png");
	assert.equal(created.details.imageModel, "gpt-image-2.5-flare");
	assert.equal(created.details.prompt, prompt);
	assert.equal(created.details.background, "auto");
	assert.equal("revisedPrompt" in created.details, false);
	assert.doesNotMatch(textOf(created), /Revised prompt/);
	assert.deepEqual(created.details.chain, [{ prompt }]);
	assert.equal(created.content.find((part) => part.type === "image")?.data, PNG_DATA);
	assert.equal(created.usage.input, 5);
	assert.equal(created.usage.output, 9);
	assert.equal(created.usage.cost.total, 0);
});

test("image_create and image_edit forward explicit background transparency and omit auto", async (t) => {
	const { calls, run } = fixture(t);
	const cutout = await run(imageCreateTool, { prompt: "isolated earbud cutaway, zero text", background: "transparent", output_path: "cutout.png" });
	assert.equal(calls.at(-1).body.background, "transparent");
	assert.equal(cutout.details.background, "transparent");

	const edited = await run(imageEditTool, { prompt: "tint coil blue", background: "transparent", output_path: "cutout-blue.png" });
	assert.equal(calls.at(-1).body.background, "transparent");
	assert.equal(edited.details.background, "transparent");

	const opaque = await run(imageEditTool, { prompt: "add white studio ground", background: "opaque", output_path: "cutout-opaque.png" });
	assert.equal(calls.at(-1).body.background, "opaque");
	assert.equal(opaque.details.background, "opaque");
});

test("image_edit continues the session's last image with Sunburst and the earlier requests", async (t) => {
	const { cwd, calls, run } = fixture(t);
	await run(imageCreateTool, { prompt: "a red bicycle", output_path: "bike.png" });
	const continued = await run(imageEditTool, { prompt: "make it blue", quality: "high", output_path: "bike-blue.png" });

	const call = calls.at(-1);
	assert.equal(call.url, "https://chatgpt.com/backend-api/codex/images/edits");
	assert.equal(call.body.model, "gpt-image-2.5-sunburst");
	assert.equal(call.body.quality, "high");
	assert.match(call.body.prompt, /1\. a red bicycle/);
	assert.match(call.body.prompt, /make it blue$/);
	assert.deepEqual(call.body.images, [{ image_url: `data:image/png;base64,${PNG_DATA}` }]);
	assert.equal(continued.details.continued, true);
	assert.deepEqual(continued.details.inputs, ["bike.png"]);
	assert.deepEqual(continued.details.chain, [{ prompt: "a red bicycle" }, { prompt: "make it blue" }]);
	assert.match(textOf(continued), /Continued from bike\.png/);

	await run(imageEditTool, { prompt: "add a basket", output_path: "bike-basket.png" });
	assert.match(calls.at(-1).body.prompt, /1\. a red bicycle\n2\. make it blue/);

	writeFileSync(join(cwd, "photo.jpg"), Buffer.from(OTHER_PNG, "base64"));
	const fresh = await run(imageEditTool, { prompt: "remove the background", images: ["photo.jpg"], output_path: "cutout.png" });
	assert.equal(calls.at(-1).body.prompt, "remove the background");
	assert.deepEqual(calls.at(-1).body.images, [{ image_url: `data:image/jpeg;base64,${OTHER_PNG}` }]);
	assert.equal(fresh.details.continued, false);
	assert.deepEqual(fresh.details.chain, [{ prompt: "remove the background" }]);
});

test("image_edit refuses without a source, and failures leave no file", async (t) => {
	const { cwd, calls, run } = fixture(t);
	const nothing = await run(imageEditTool, { prompt: "edit what?" });
	assert.equal(nothing.details.reason, "invalid_params");
	assert.match(textOf(nothing), /no earlier image/);
	assert.equal((await run(imageEditTool, { prompt: "x", images: ["missing.png"] })).details.reason, "invalid_params");
	writeFileSync(join(cwd, "notes.txt"), "not an image");
	assert.match(textOf(await run(imageEditTool, { prompt: "x", images: ["notes.txt"] })), /not a PNG, JPEG, WebP or GIF/);
	writeFileSync(join(cwd, "taken.png"), "owned");
	assert.match(textOf(await run(imageCreateTool, { prompt: "x", output_path: "taken.png" })), /already exists/);
	assert.equal((await run(imageCreateTool, { prompt: "   " })).details.reason, "invalid_params");
	assert.equal(calls.length, 0);

	const failing = fixture(t, { reply: () => jsonReply(500, { error: { message: "backend said no" } }) });
	const errored = await failing.run(imageCreateTool, { prompt: "x", output_path: "error.png" });
	assert.equal(errored.details.reason, "provider_error");
	assert.match(textOf(errored), /HTTP 500: backend said no/);
	assert.equal(existsSync(join(failing.cwd, "error.png")), false);

	const blocked = fixture(t, {
		reply: () => jsonReply(400, { error: { code: "moderation_blocked", message: "rejected", moderation_details: { moderation_stage: "input", categories: ["sexual"] } } }),
	});
	const refused = await blocked.run(imageCreateTool, { prompt: "x", output_path: "refused.png" });
	assert.equal(refused.details.reason, "moderation_blocked");
	assert.match(textOf(refused), /stage: input; categories: sexual/);
	assert.match(textOf(refused), /sent exactly as written/);
	assert.equal(existsSync(join(blocked.cwd, "refused.png")), false);
	// A failed edit does not become the next continuation source.
	assert.equal((await blocked.run(imageEditTool, { prompt: "continue" })).details.reason, "invalid_params");

	const empty = fixture(t, { reply: () => jsonReply(200, { data: [] }) });
	assert.equal((await empty.run(imageCreateTool, { prompt: "x", output_path: "empty.png" })).details.reason, "no_image");
});

test("edit chains keep the most recent requests", () => {
	let chain = [];
	for (let index = 1; index <= CHAIN_LIMIT + 2; index += 1) chain = nextChain(chain, { prompt: `step ${index}` });
	assert.equal(chain.length, CHAIN_LIMIT);
	assert.equal(chain[0].prompt, "step 3");
});

test("image output paths stay deterministic, PNG-only, and tool-call-id safe", () => {
	const cwd = resolve(tmpdir(), "rubato-image-path-fixture");
	assert.equal(sanitizeImageStem("../unsafe/id"), "___unsafe_id");
	assert.deepEqual(resolveTarget(cwd, "../unsafe/id"), { ok: true, path: join(cwd, "generated-images/___unsafe_id.png") });
	assert.deepEqual(resolveTarget(cwd, "call", "artifacts/result"), { ok: true, path: join(cwd, "artifacts/result.png") });
	assert.match(resolveTarget(cwd, "call", "artifacts/result.jpg").error, /must end in \.png/);
	assert.equal(displayPath(cwd, join(cwd, "artifacts/result.png")), "artifacts/result.png");
});

test("default gpt model prefers OpenAI Platform API (GPT-Image-2.6, 4K, moderation=low) when an OpenAI API key is configured", async (t) => {
	const { cwd, calls, run } = fixture(t, {
		authJson: { openai: { type: "api_key", key: "sk-proj-test" } },
		registered: false,
	});
	const created = await run(imageCreateTool, {
		prompt: "studio product shot of a brass espresso machine",
		size: "3840x2160",
		quality: "max",
		complexity: "high",
		background: "transparent",
		output_path: "out/espresso.png",
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, "https://api.openai.com/v1/images/generations");
	assert.equal(calls[0].headers.Authorization, "Bearer sk-proj-test");
	assert.deepEqual(calls[0].body, {
		model: OPENAI_IMAGE_MODELS.create,
		prompt: "studio product shot of a brass espresso machine",
		n: 1,
		output_format: "png",
		moderation: "low",
		size: "3840x2160",
		quality: "max",
		complexity: "high",
		background: "transparent",
	});
	assert.equal(created.details.provider, "openai-api");
	assert.equal(created.details.imageModel, OPENAI_IMAGE_MODELS.create);
	assert.equal(created.details.moderation, "low");
	assert.match(textOf(created), /gpt-image-2\.6-flare via OpenAI API/);
	assert.equal(existsSync(join(cwd, "out/espresso.png")), true);

	const edited = await run(imageEditTool, { prompt: "make the brass brushed titanium", quality: "xhigh", output_path: "out/espresso-ti.png" });
	assert.equal(calls.length, 2);
	assert.equal(calls[1].url, "https://api.openai.com/v1/images/edits");
	assert.equal(calls[1].body.model, OPENAI_IMAGE_MODELS.edit);
	assert.equal(calls[1].body.moderation, "low");
	assert.equal(calls[1].body.quality, "xhigh");
	assert.equal(edited.details.continued, true);
});

test("default gpt model falls back to ChatGPT Codex when OpenAI API credits are exhausted", async (t) => {
	const { calls, run } = fixture(t, {
		env: { OPENAI_API_KEY: "sk-empty" },
		reply: (attempt) => (attempt === 1
			? jsonReply(429, { error: { code: "credit_balance_exhausted", message: "No credits left" } })
			: imageReply()),
	});
	const res = await run(imageCreateTool, { prompt: "neon alley", size: "3840x2160", quality: "max", output_path: "alley.png" });
	assert.equal(calls.length, 2);
	assert.equal(calls[0].url, "https://api.openai.com/v1/images/generations");
	assert.equal(calls[1].url, "https://chatgpt.com/backend-api/codex/images/generations");
	assert.equal(calls[1].body.model, IMAGE_MODELS.create);
	assert.equal(calls[1].body.size, undefined);
	assert.equal(calls[1].body.quality, "high");
	assert.equal(res.details.provider, "openai-codex");
	assert.match(textOf(res), /fell back to ChatGPT Codex/);
});

test("explicit gpt-image-2.6 model fails closed without an OpenAI API key", async (t) => {
	const { calls, run } = fixture(t);
	const res = await run(imageCreateTool, { model: "gpt-image-2.6-sunburst", prompt: "x", output_path: "no-key.png" });
	assert.equal(res.details.reason, "missing_config");
	assert.equal(calls.length, 0);
});

test("OpenAI custom size validation enforces multiples of 16 and 4K UHD pixel cap", () => {
	assert.equal(validateOpenAiSize("3840x2160").ok, true);
	assert.equal(validateOpenAiSize("2048x2048").ok, true);
	assert.equal(validateOpenAiSize("3840x2161").ok, false);
	assert.equal(validateOpenAiSize("4096x2160").ok, false);
	assert.equal(validateOpenAiSize("3840x3840").ok, false);
});

test("nano-banana-3 routes to Gemini Interactions API with 1K-8K sizing, aspect ratio, alpha, and edit chain", async (t) => {
	const geminiReply = () => jsonReply(200, {
		steps: [{ type: "model_output", content: [{ type: "image", mime_type: "image/png", data: PNG_DATA }] }],
	});
	const { cwd, calls, run } = fixture(t, {
		authJson: { google: { slots: [{ type: "api_key", key: "AIza-test-key" }] } },
		registered: false,
		reply: geminiReply,
	});
	const created = await run(imageCreateTool, {
		model: "nano-banana-3",
		prompt: "isometric cutaway of a mechanical watch",
		size: "4K",
		aspect_ratio: "16:9",
		background: "transparent",
		complexity: "high",
		output_path: "watch.png",
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, GEMINI_INTERACTIONS_URL);
	assert.equal(calls[0].headers["x-goog-api-key"], "AIza-test-key");
	assert.equal(calls[0].headers["Api-Revision"], GEMINI_API_REVISION);
	assert.deepEqual(calls[0].body, {
		model: GEMINI_IMAGE_MODEL,
		input: [{ type: "text", text: "isometric cutaway of a mechanical watch" }],
		response_format: {
			type: "image",
			image_size: "4K",
			mime_type: "image/png",
			aspect_ratio: "16:9",
			background: "transparent",
		},
		generation_config: { thinking_level: "high" },
		safety_settings: GEMINI_SAFETY_OFF,
	});
	assert.equal(created.details.provider, "gemini-api");
	assert.equal(created.details.imageModel, GEMINI_IMAGE_MODEL);
	assert.match(textOf(created), /gemini-nano-banana-3 via Gemini API/);
	assert.equal(existsSync(join(cwd, "watch.png")), true);

	const edited = await run(imageEditTool, {
		model: "gemini-nano-banana-3",
		prompt: "add sapphire glass sheen",
		size: "3840x2160",
		output_path: "watch-2.png",
	});
	assert.equal(calls.length, 2);
	assert.equal(calls[1].body.response_format.image_size, "4K");
	assert.equal(calls[1].body.response_format.aspect_ratio, "16:9");
	assert.equal(calls[1].body.input[1].type, "image");
	assert.equal(calls[1].body.input[1].data, PNG_DATA);
	assert.equal(edited.details.continued, true);
});

test("nano-banana-3 refuses without Gemini API key and maps safety blocks cleanly", async (t) => {
	const missing = fixture(t, { registered: false });
	const res = await missing.run(imageCreateTool, { model: "nano-banana-3", prompt: "x" });
	assert.equal(res.details.reason, "missing_config");
	assert.match(textOf(res), /Gemini API key/);
	assert.equal(missing.calls.length, 0);

	const blocked = fixture(t, {
		configJson: { geminiApiKey: "AIza-from-config" },
		registered: false,
		reply: () => jsonReply(400, { error: { status: "INVALID_ARGUMENT", message: "Request blocked by SAFETY filters" } }),
	});
	const bres = await blocked.run(imageCreateTool, { model: "nano-banana-3", prompt: "x", output_path: "blocked.png" });
	assert.equal(bres.details.reason, "moderation_blocked");
});

test("credential lookup checks auth.json, imagegen.json, and env; skill activates when any credential exists", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "rubato-imagegen-cred-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const authPath = join(cwd, "auth.json");
	const configPath = join(cwd, "imagegen.json");
	const voiceConfigPath = join(cwd, "voice.json");
	const memoryEnvPath = join(cwd, "memory.env");
	const emptyReg = fakeRegistry({ registered: false });
	const opts = (env = {}) => ({ env, authPath, configPath, voiceConfigPath, memoryEnvPath });

	assert.equal(hasAnyImageCredential(emptyReg, opts()), false);
	assert.equal(resolveOpenAiApiKey(opts({ OPENAI_API_KEY: "sk-env" })).apiKey, "sk-env");
	assert.equal(resolveGeminiApiKey(opts({ GEMINI_API_KEY: "AIza-env" })).apiKey, "AIza-env");
	assert.equal(hasAnyImageCredential(emptyReg, opts({ GEMINI_API_KEY: "AIza-env" })), true);

	writeFileSync(memoryEnvPath, 'OPENAI_API_KEY="sk-mem"\n');
	assert.deepEqual(resolveOpenAiApiKey(opts()), { ok: true, apiKey: "sk-mem", source: "memory" });

	writeFileSync(voiceConfigPath, JSON.stringify({ openaiApiKey: "sk-voice" }));
	assert.deepEqual(resolveOpenAiApiKey(opts()), { ok: true, apiKey: "sk-voice", source: "voice" });

	writeFileSync(authPath, JSON.stringify({ openai: { key: "sk-auth" }, google: { key: "AIza-auth" } }));
	assert.deepEqual(resolveOpenAiApiKey(opts()), { ok: true, apiKey: "sk-auth", source: "auth" });
	assert.deepEqual(resolveGeminiApiKey(opts()), { ok: true, apiKey: "AIza-auth", source: "auth" });

	const saved = updateImageGenSettings({ defaultModel: "nano-banana-3", openaiApiKey: "sk-proj-12345678", geminiApiKey: "AIzaSy12345678" }, opts());
	assert.equal(saved.defaultModel, "nano-banana-3");
	assert.equal(saved.openaiApiKey.source, "settings");
	assert.equal(saved.openaiApiKey.preview, "sk-p…5678");
	assert.equal(saved.geminiApiKey.source, "settings");
	assert.equal(saved.geminiApiKey.preview, "AIza…5678");
	assert.equal(resolveDefaultImageModel(opts()), "nano-banana-3");
	assert.equal(resolveOpenAiApiKey(opts()).apiKey, "sk-proj-12345678");

	const cleared = updateImageGenSettings({ defaultModel: "gpt", openaiApiKey: null }, opts());
	assert.equal(cleared.defaultModel, "gpt");
	assert.equal(cleared.openaiApiKey.source, "auth");
	assert.equal(imageGenSettingsStatus(opts()).geminiApiKey.source, "settings");
});
