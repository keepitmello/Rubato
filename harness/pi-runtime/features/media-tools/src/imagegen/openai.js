/**
 * Direct OpenAI Platform Images API client (`/v1/images/generations` and `/v1/images/edits`).
 * Supports GPT-Image-2.6 (default) and GPT-Image-2.5 with custom sizes up to 3840x2160 (4K UHD),
 * `xhigh`/`max` quality, `complexity`, transparent PNGs, and `moderation: "low"` by default.
 */

export const OPENAI_IMAGE_API_BASE = "https://api.openai.com/v1";
const REQUEST_TIMEOUT_MS = 300_000;

export const OPENAI_IMAGE_MODELS = Object.freeze({
	create: "gpt-image-2.6-flare",
	edit: "gpt-image-2.6-sunburst",
});

export const OPENAI_ALLOWED_MODELS = Object.freeze([
	"gpt-image-2.6-flare",
	"gpt-image-2.6-sunburst",
	"gpt-image-2.5-flare",
	"gpt-image-2.5-sunburst",
]);

const STANDARD_SIZES = new Set(["auto", "1024x1024", "1024x1536", "1536x1024", "1792x1024", "1024x1792"]);
const MIN_CUSTOM_PIXELS = 655_360;
const MAX_CUSTOM_PIXELS = 8_294_400; // 3840x2160 (16:9 4K UHD)
const MAX_CUSTOM_EDGE = 3840;

/** Validates standard presets or custom WIDTHxHEIGHT sizes (multiples of 16, <=3840, 1:3..3:1, <=8,294,400 px). */
export function validateOpenAiSize(size) {
	if (size === undefined || STANDARD_SIZES.has(size)) return { ok: true, size: size ?? "auto" };
	const match = /^(\d+)x(\d+)$/i.exec(String(size).trim());
	if (!match) {
		return { ok: false, error: `Invalid GPT image size "${size}". Use "auto", "1024x1024", "1024x1536", "1536x1024", or custom WIDTHxHEIGHT (e.g. "3840x2160" for 4K).` };
	}
	const width = Number(match[1]);
	const height = Number(match[2]);
	if (width <= 0 || height <= 0 || width % 16 !== 0 || height % 16 !== 0 || width > MAX_CUSTOM_EDGE || height > MAX_CUSTOM_EDGE) {
		return { ok: false, error: `Invalid GPT image size "${size}". Both edges must be multiples of 16 and at most ${MAX_CUSTOM_EDGE}px.` };
	}
	const ratio = width / height;
	if (ratio < 1 / 3 || ratio > 3) {
		return { ok: false, error: `Invalid GPT image size "${size}". Aspect ratio must be between 1:3 and 3:1.` };
	}
	const pixels = width * height;
	if (pixels < MIN_CUSTOM_PIXELS || pixels > MAX_CUSTOM_PIXELS) {
		return { ok: false, error: `Invalid GPT image size "${size}". Total pixels (${pixels}) must be between ${MIN_CUSTOM_PIXELS} and ${MAX_CUSTOM_PIXELS} (max 3840x2160).` };
	}
	return { ok: true, size: `${width}x${height}` };
}

export function openaiImageEndpoint(kind, baseUrl = OPENAI_IMAGE_API_BASE) {
	const root = baseUrl.replace(/\/+$/, "");
	return `${root}/images/${kind}`;
}

export function openaiImageRequestBody({
	imageModel,
	prompt,
	images = [],
	size = "auto",
	quality = "auto",
	complexity,
	background = "auto",
	moderation = "low",
}) {
	return {
		model: imageModel,
		prompt,
		n: 1,
		output_format: "png",
		moderation,
		...(size === "auto" ? {} : { size }),
		...(quality === "auto" ? {} : { quality }),
		...(complexity !== undefined ? { complexity } : {}),
		...(background === "auto" ? {} : { background }),
		...(images.length === 0 ? {} : { images: images.map((image) => ({ image_url: `data:${image.mimeType};base64,${image.data}` })) }),
	};
}

function toUsage(usage) {
	if (typeof usage?.input_tokens !== "number" || typeof usage?.output_tokens !== "number") return undefined;
	return {
		input: usage.input_tokens,
		output: usage.output_tokens,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: usage.input_tokens + usage.output_tokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function describeOpenAiFailure(status, body) {
	const error = body?.error;
	const code = typeof error?.code === "string" ? error.code : undefined;
	if (code === "moderation_blocked") {
		const details = error.moderation_details ?? {};
		const categories = Array.isArray(details.categories) && details.categories.length > 0 ? details.categories.join(", ") : "unspecified";
		const stage = typeof details.moderation_stage === "string" ? details.moderation_stage : "unspecified";
		return {
			ok: false,
			reason: "moderation_blocked",
			message: `OpenAI Images API rejected the prompt (stage: ${stage}; categories: ${categories}). The prompt was sent exactly as written with moderation="low".`,
		};
	}
	const quotaExhausted = status === 429 && (code === "credit_balance_exhausted" || code === "insufficient_quota");
	const detail = typeof error?.message === "string" ? error.message : typeof body?.detail === "string" ? body.detail : undefined;
	return {
		ok: false,
		reason: quotaExhausted ? "quota_exhausted" : "provider_error",
		quotaExhausted,
		message: `OpenAI Images API returned HTTP ${status}${detail ? `: ${detail}` : "."}`,
	};
}

export async function generateOpenAiImage({
	apiKey,
	imageModel,
	prompt,
	images = [],
	size = "auto",
	quality = "auto",
	complexity,
	background = "auto",
	moderation = "low",
	baseUrl = OPENAI_IMAGE_API_BASE,
	signal,
	fetch = globalThis.fetch,
}) {
	const kind = images.length === 0 ? "generations" : "edits";
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	let response;
	try {
		response = await fetch(openaiImageEndpoint(kind, baseUrl), {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"content-type": "application/json",
				accept: "application/json",
			},
			body: JSON.stringify(openaiImageRequestBody({ imageModel, prompt, images, size, quality, complexity, background, moderation })),
			signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
		});
	} catch (error) {
		if (signal?.aborted) return { ok: false, reason: "provider_error", message: "Image generation aborted." };
		if (timeout.aborted) return { ok: false, reason: "provider_error", message: `OpenAI Images API did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds.` };
		return { ok: false, reason: "provider_error", message: `OpenAI Images API request failed: ${error instanceof Error ? error.message : String(error)}` };
	}
	const text = await response.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		body = undefined;
	}
	if (!response.ok) {
		return body === undefined
			? { ok: false, reason: "provider_error", message: `OpenAI Images API returned HTTP ${response.status}: ${text.slice(0, 200).trim()}` }
			: describeOpenAiFailure(response.status, body);
	}
	const data = body?.data?.[0]?.b64_json;
	if (typeof data !== "string" || data.length === 0) {
		return { ok: false, reason: "no_image", message: "OpenAI Images API returned no image." };
	}
	const usage = toUsage(body.usage);
	return { ok: true, data, ...(usage === undefined ? {} : { usage }) };
}
