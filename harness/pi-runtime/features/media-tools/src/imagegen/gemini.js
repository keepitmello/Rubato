/**
 * Gemini Nano Banana 3 client via the Interactions API (`/v1beta/interactions`).
 * Supports 1K, 2K, 4K, and 8K outputs, explicit aspect ratios, native alpha transparency,
 * configurable visual thinking, and multi-image editing.
 */

export const GEMINI_IMAGE_MODEL = "gemini-nano-banana-3";
export const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const GEMINI_API_REVISION = "2026-05-20";
const REQUEST_TIMEOUT_MS = 300_000;

/** Turn off all adjustable Gemini safety filters by default (core built-in protections remain enforced by Google). */
export const GEMINI_SAFETY_OFF = Object.freeze([
	{ type: "harassment", threshold: "off" },
	{ type: "hate_speech", threshold: "off" },
	{ type: "sexually_explicit", threshold: "off" },
	{ type: "dangerous_content", threshold: "off" },
	{ type: "jailbreak", threshold: "off" },
]);

export const GEMINI_VALID_SIZES = Object.freeze(["1K", "2K", "4K", "8K"]);
export const GEMINI_VALID_RATIOS = Object.freeze([
	"1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4",
	"9:16", "16:9", "21:9", "1:4", "4:1", "1:8", "8:1",
]);

const VALID_SIZE_SET = new Set(GEMINI_VALID_SIZES);
const VALID_RATIO_SET = new Set(GEMINI_VALID_RATIOS);
const RATIO_VALUES = GEMINI_VALID_RATIOS.map((label) => {
	const [w, h] = label.split(":").map(Number);
	return { label, value: w / h };
});

function nearestRatio(width, height) {
	const target = width / height;
	let best = RATIO_VALUES[0];
	let bestDiff = Math.abs(target - best.value);
	for (const candidate of RATIO_VALUES.slice(1)) {
		const diff = Math.abs(target - candidate.value);
		if (diff < bestDiff) {
			best = candidate;
			bestDiff = diff;
		}
	}
	return best.label;
}

/** Maps "auto", "1K".."8K", or a WIDTHxHEIGHT string into a Nano Banana 3 size (and optional inferred aspect ratio). */
export function resolveGeminiSizeAndRatio(size, aspectRatio) {
	if (aspectRatio !== undefined && !VALID_RATIO_SET.has(aspectRatio)) {
		return { ok: false, error: `Invalid aspect_ratio "${aspectRatio}". Supported: ${GEMINI_VALID_RATIOS.join(", ")}.` };
	}
	if (size === undefined || size === "auto") {
		return { ok: true, imageSize: "2K", aspectRatio };
	}
	const upper = String(size).trim().toUpperCase();
	if (VALID_SIZE_SET.has(upper)) {
		return { ok: true, imageSize: upper, aspectRatio };
	}
	const dim = /^(\d+)x(\d+)$/i.exec(String(size).trim());
	if (dim) {
		const width = Number(dim[1]);
		const height = Number(dim[2]);
		if (width > 0 && height > 0) {
			const maxEdge = Math.max(width, height);
			const imageSize = maxEdge <= 1536 ? "1K" : maxEdge <= 2560 ? "2K" : maxEdge <= 4096 ? "4K" : "8K";
			return { ok: true, imageSize, aspectRatio: aspectRatio ?? nearestRatio(width, height) };
		}
	}
	return { ok: false, error: `Invalid Nano Banana 3 size "${size}". Use "1K", "2K", "4K", "8K", or "auto".` };
}

export function mapThinkingLevel(complexity) {
	if (complexity === "low") return "minimal";
	if (complexity === "high") return "high";
	return "medium";
}

export function geminiImageRequestBody({
	model = GEMINI_IMAGE_MODEL,
	prompt,
	images = [],
	imageSize = "2K",
	aspectRatio,
	background = "auto",
	complexity,
}) {
	const input = [];
	if (prompt) input.push({ type: "text", text: prompt });
	for (const image of images) {
		input.push({ type: "image", mime_type: image.mimeType, data: image.data });
	}
	const response_format = {
		type: "image",
		image_size: imageSize,
		mime_type: "image/png",
		...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
		...(background !== "auto" ? { background } : {}),
	};
	return {
		model,
		input,
		response_format,
		generation_config: {
			thinking_level: mapThinkingLevel(complexity),
		},
		safety_settings: GEMINI_SAFETY_OFF,
	};
}

export function extractGeminiImageData(body) {
	if (typeof body?.output_image?.data === "string" && body.output_image.data.length > 0) {
		return body.output_image.data;
	}
	if (Array.isArray(body?.steps)) {
		for (const step of body.steps) {
			if (!step || step.type !== "model_output" || !Array.isArray(step.content)) continue;
			for (const item of step.content) {
				if (item?.type === "image" && typeof item.data === "string" && item.data.length > 0) {
					return item.data;
				}
			}
		}
	}
	if (Array.isArray(body?.outputs)) {
		for (const item of body.outputs) {
			if (item?.type === "image" && typeof item.data === "string" && item.data.length > 0) {
				return item.data;
			}
		}
	}
	return undefined;
}

function describeGeminiFailure(status, body) {
	const error = body?.error;
	const detail = typeof error?.message === "string" ? error.message : typeof body?.message === "string" ? body.message : undefined;
	const statusCode = typeof error?.status === "string" ? error.status : "";
	const safetyBlocked = /SAFETY|PROHIBITED|BLOCKED/i.test(`${statusCode} ${detail ?? ""}`);
	if (safetyBlocked) {
		return {
			ok: false,
			reason: "moderation_blocked",
			message: `Gemini Nano Banana 3 rejected the prompt${detail ? `: ${detail}` : "."}`,
		};
	}
	return {
		ok: false,
		reason: "provider_error",
		message: `Gemini API returned HTTP ${status}${detail ? `: ${detail}` : "."}`,
	};
}

export async function generateGeminiImage({
	apiKey,
	model = GEMINI_IMAGE_MODEL,
	prompt,
	images = [],
	imageSize = "2K",
	aspectRatio,
	background = "auto",
	complexity,
	url = GEMINI_INTERACTIONS_URL,
	signal,
	fetch = globalThis.fetch,
}) {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	let response;
	try {
		response = await fetch(url, {
			method: "POST",
			headers: {
				"x-goog-api-key": apiKey,
				"content-type": "application/json",
				accept: "application/json",
				"Api-Revision": GEMINI_API_REVISION,
			},
			body: JSON.stringify(geminiImageRequestBody({ model, prompt, images, imageSize, aspectRatio, background, complexity })),
			signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
		});
	} catch (error) {
		if (signal?.aborted) return { ok: false, reason: "provider_error", message: "Image generation aborted." };
		if (timeout.aborted) return { ok: false, reason: "provider_error", message: `Gemini API did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds.` };
		return { ok: false, reason: "provider_error", message: `Gemini API request failed: ${error instanceof Error ? error.message : String(error)}` };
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
			? { ok: false, reason: "provider_error", message: `Gemini API returned HTTP ${response.status}: ${text.slice(0, 200).trim()}` }
			: describeGeminiFailure(response.status, body);
	}
	const data = extractGeminiImageData(body);
	if (!data) {
		return { ok: false, reason: "no_image", message: "Gemini Nano Banana 3 returned no image." };
	}
	return { ok: true, data };
}
