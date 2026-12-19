import { isNonImageMediaMimeType, supportsMediaKind } from "../read-media/index.mjs";
import { loadPhoton } from "../host-sdk.mjs";
import { processImage } from "./image-process.mjs";
import { createHash } from "node:crypto";

/** Anthropic many-image requests (>20 image/document blocks) reject any side over this. */
export const MANY_IMAGE_MAX_DIMENSION = 2000;

/**
 * Anthropic downsizes any image whose long side is over 1568px before the model sees it, so
 * pixels past that are bytes the session carries for nothing. A tool-result screenshot is
 * stored once and re-sent on every later turn: 22 PNG screenshots were 22.6MB in one session,
 * and 5.0MB as 1568px JPEG. Bigger histories cross the request byte cap, and trimming old
 * images to fit changes the prompt prefix and throws away the cache.
 */
export const STORED_IMAGE_MAX_DIMENSION = 1568;
/** Base64 characters. Screenshots land well under this as JPEG and well over it as PNG. */
export const STORED_IMAGE_MAX_BASE64 = 512 * 1024;

/**
 * Photos the user attaches arrive as PNG: a 1447×1087 photo is 3.2MB of base64, so six of
 * them cross the request byte warning. The same pixels as JPEG 92 are about a sixth of that
 * at 41-44dB PSNR, which the eye cannot tell apart. Resolution is kept (up to the many-image
 * cap) and quality never steps below this floor; an image that does not shrink by half
 * (flat UI, text) stays lossless PNG.
 */
export const USER_IMAGE_JPEG_QUALITY = 92;

export function readImageDimensions(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.byteLength < 24) return null;
	return readPngDimensions(bytes) ?? readJpegDimensions(bytes) ?? readGifDimensions(bytes) ?? readWebpDimensions(bytes);
}

function readU16be(bytes, offset) {
	return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU16le(bytes, offset) {
	return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU24le(bytes, offset) {
	return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readU32be(bytes, offset) {
	return bytes[offset] * 2 ** 24 + ((bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]);
}

function ascii(bytes, offset, length) {
	return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function readPngDimensions(bytes) {
	if (bytes[0] !== 0x89 || ascii(bytes, 1, 3) !== "PNG") return null;
	if (ascii(bytes, 12, 4) !== "IHDR") return null;
	const width = readU32be(bytes, 16);
	const height = readU32be(bytes, 20);
	if (width < 1 || height < 1) return null;
	return { width, height };
}

function readJpegDimensions(bytes) {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let offset = 2;
	while (offset + 8 < bytes.byteLength) {
		if (bytes[offset] !== 0xff) return null;
		const marker = bytes[offset + 1];
		if (marker === 0xff) {
			offset += 1;
			continue;
		}
		if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
			offset += 2;
			continue;
		}
		const length = readU16be(bytes, offset + 2);
		if (length < 2) return null;
		const isSof =
			(marker >= 0xc0 && marker <= 0xc3) ||
			(marker >= 0xc5 && marker <= 0xc7) ||
			(marker >= 0xc9 && marker <= 0xcb) ||
			(marker >= 0xcd && marker <= 0xcf);
		if (isSof && offset + 8 < bytes.byteLength) {
			const height = readU16be(bytes, offset + 5);
			const width = readU16be(bytes, offset + 7);
			if (width < 1 || height < 1) return null;
			return { width, height };
		}
		offset += 2 + length;
	}
	return null;
}

function readGifDimensions(bytes) {
	if (ascii(bytes, 0, 3) !== "GIF") return null;
	const width = readU16le(bytes, 6);
	const height = readU16le(bytes, 8);
	if (width < 1 || height < 1) return null;
	return { width, height };
}

function readWebpDimensions(bytes) {
	if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return null;
	const kind = ascii(bytes, 12, 4);
	if (kind === "VP8X" && bytes.byteLength >= 30) {
		return { width: readU24le(bytes, 24) + 1, height: readU24le(bytes, 27) + 1 };
	}
	if (kind === "VP8 " && bytes.byteLength >= 30) {
		return { width: readU16le(bytes, 26) & 0x3fff, height: readU16le(bytes, 28) & 0x3fff };
	}
	if (kind === "VP8L" && bytes.byteLength >= 25) {
		const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
	}
	return null;
}

function exceedsLimit(dimensions, maxDimension) {
	return dimensions !== null && (dimensions.width > maxDimension || dimensions.height > maxDimension);
}

/** True when any pixel is not fully opaque. RGBA screenshots are usually opaque throughout. */
function hasTransparentPixel(rgba) {
	for (let index = 3; index < rgba.length; index += 4) if (rgba[index] !== 255) return true;
	return false;
}

/**
 * Re-encode at one fixed quality; downscale only past the many-image cap. Returns null for
 * an image with transparent pixels, which JPEG would flatten.
 */
export function encodePhotoJpeg(bytes, maxDimension = MANY_IMAGE_MAX_DIMENSION, quality = USER_IMAGE_JPEG_QUALITY) {
	const photon = loadPhoton();
	const image = photon.PhotonImage.new_from_byteslice(bytes);
	let target = image;
	try {
		if (hasTransparentPixel(image.get_raw_pixels())) return null;
		const width = image.get_width();
		const height = image.get_height();
		const scale = Math.min(1, maxDimension / Math.max(width, height));
		if (scale < 1) {
			target = photon.resize(image, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)),
				photon.SamplingFilter.Lanczos3);
		}
		return target.get_bytes_jpeg(quality);
	} finally {
		if (target !== image) target.free();
		image.free();
	}
}

/**
 * Shrink one user-attached PNG before it enters the session. Anything else, anything small,
 * with transparent pixels, or not at least halved by JPEG, and any codec failure keeps the
 * original.
 */
export async function compactUserImage(block, options = {}) {
	if (block?.type !== "image" || typeof block.data !== "string") return block;
	if (block.mimeType?.split(";")[0]?.trim().toLowerCase() !== "image/png") return block;
	if (block.data.length < (options.minBase64 ?? STORED_IMAGE_MAX_BASE64)) return block;
	const bytes = Buffer.from(block.data, "base64");
	if (readPngDimensions(bytes) === null) return block;
	let encoded;
	try {
		encoded = await (options.encode ?? encodePhotoJpeg)(bytes);
	} catch {
		return block;
	}
	if (!(encoded?.byteLength > 0) || encoded.byteLength * 2 > bytes.byteLength) return block;
	return { type: "image", data: Buffer.from(encoded).toString("base64"), mimeType: "image/jpeg" };
}

async function defaultProcess(bytes, mimeType, maxDimension) {
	return processImage(bytes, mimeType, {
		autoResizeImages: true,
		resizeOptions: { maxWidth: maxDimension, maxHeight: maxDimension },
	});
}

async function storedProcess(bytes, mimeType) {
	return processImage(bytes, mimeType, {
		autoResizeImages: true,
		resizeOptions: {
			maxWidth: STORED_IMAGE_MAX_DIMENSION,
			maxHeight: STORED_IMAGE_MAX_DIMENSION,
			maxBytes: STORED_IMAGE_MAX_BASE64,
		},
	});
}

/**
 * Shrink one tool-result image to what the model can actually see before it is stored.
 * Unlike the request-time limit, a failure keeps the original: this copy is the record.
 */
export async function compactStoredImage(block, options = {}) {
	if (block?.type !== "image" || typeof block.data !== "string" || block.data.length === 0) return block;
	if (isNonImageMediaMimeType(block.mimeType)) return block;
	const bytes = Buffer.from(block.data, "base64");
	const dimensions = readImageDimensions(bytes);
	if (dimensions && !exceedsLimit(dimensions, STORED_IMAGE_MAX_DIMENSION) && block.data.length < STORED_IMAGE_MAX_BASE64) {
		return block;
	}
	const processed = await (options.process ?? storedProcess)(bytes, block.mimeType);
	if (processed?.ok !== true || typeof processed.data !== "string" || processed.data.length === 0) return block;
	if (processed.data.length >= block.data.length) return block;
	const image = { type: "image", data: processed.data, mimeType: processed.mimeType ?? block.mimeType };
	const hints = Array.isArray(processed.hints) ? processed.hints.filter((hint) => typeof hint === "string" && hint.length > 0) : [];
	return hints.length === 0 ? image : [image, { type: "text", text: hints.join("\n") }];
}

/**
 * Downscale one ImageContent block so neither side exceeds Anthropic's
 * many-image cap. Video and audio attachments stay untouched. If resize fails, replace
 * the block with a text note so one oversized image cannot 400 the request.
 */
export async function limitImageBlock(block, options = {}) {
	if (block?.type !== "image" || typeof block.data !== "string" || block.data.length === 0) return block;
	if (isNonImageMediaMimeType(block.mimeType)) return block;
	const maxDimension = options.maxDimension ?? MANY_IMAGE_MAX_DIMENSION;
	const cache = options.cache;
	if (cache?.has(block.data)) return cache.get(block.data);
	const bytes = Buffer.from(block.data, "base64");
	const dimensions = readImageDimensions(bytes);
	if (dimensions && !exceedsLimit(dimensions, maxDimension)) {
		cache?.set(block.data, block);
		return block;
	}
	const processed = await (options.process ?? defaultProcess)(bytes, block.mimeType, maxDimension);
	if (processed?.ok === true && typeof processed.data === "string" && processed.data.length > 0) {
		const image = { type: "image", data: processed.data, mimeType: processed.mimeType ?? block.mimeType };
		const hints = Array.isArray(processed.hints) ? processed.hints.filter((hint) => typeof hint === "string" && hint.length > 0) : [];
		const result = hints.length === 0 ? image : [image, { type: "text", text: hints.join("\n") }];
		cache?.set(block.data, result);
		return result;
	}
	const size = dimensions ? `${dimensions.width}×${dimensions.height}` : "unknown size";
	const result = {
		type: "text",
		text: `[Image omitted: ${size} exceeds the ${maxDimension}px many-image limit and could not be resized.]`,
	};
	cache?.set(block.data, result);
	return result;
}

function pushLimited(content, limited) {
	if (Array.isArray(limited)) content.push(...limited);
	else content.push(limited);
}

/** Request-time walk: user and toolResult image blocks, plus any nested content arrays. */
export async function limitInlineImages(messages, options = {}) {
	if (!Array.isArray(messages) || messages.length === 0) return messages;
	let changed = false;
	const next = [];
	for (const message of messages) {
		if (!Array.isArray(message?.content) || (options.preserveVideo && message.role === "toolResult" &&
			message.toolName === "read" && message.details?.videoFrames)) {
			next.push(message);
			continue;
		}
		const content = [];
		let messageChanged = false;
		for (const block of message.content) {
			const limited = await (options.project ?? limitImageBlock)(block, options);
			if (limited !== block) messageChanged = true;
			pushLimited(content, limited);
		}
		next.push(messageChanged ? { ...message, content } : message);
		changed ||= messageChanged;
	}
	return changed ? next : messages;
}

export const IMAGE_PROJECTION_ENTRY = "rubato.image-projection.v1";

// Persist request-only normalization alongside (never instead of) the original. Otherwise a
// codec failure/success after restart can silently replace pixels already sent (or
// resurrect a previously omitted image). No codec invocation is needed to replay a pin.
export async function pinnedImageBlock(block, pins = new Map(), options = {}) {
	if (block?.type !== "image" || !block.data || isNonImageMediaMimeType(block.mimeType)) return block;
	const dimensions = readImageDimensions(Buffer.from(block.data, "base64"));
	if (dimensions && !exceedsLimit(dimensions, options.maxDimension ?? MANY_IMAGE_MAX_DIMENSION)) return block;
	const hash = (value) => createHash("sha256").update(value).digest("hex");
	const source = hash(JSON.stringify([block.mimeType, block.data, options.maxDimension ?? MANY_IMAGE_MAX_DIMENSION]));
	if (pins.has(source)) {
		const saved = pins.get(source);
		if (saved.source !== source || saved.sha256 !== hash(JSON.stringify(saved.result))) {
			throw new Error("Stored image projection is corrupt; original image is retained in session history.");
		}
		return saved.result;
	}
	const result = await limitImageBlock(block, options);
	const record = { source, result, sha256: hash(JSON.stringify(result)) };
	await options.savePin?.(record);
	pins.set(source, record);
	return result;
}

export function installImageLimit(pi, options = {}) {
	const cache = new Map();
	for (const event of ["session_start", "session_shutdown"]) {
		pi.on(event, () => cache.clear());
	}
	pi.on("input", async (event) => {
		if (!Array.isArray(event.images) || event.images.length === 0) return;
		const images = [];
		let changed = false;
		for (const block of event.images) {
			const compacted = await compactUserImage(block, options);
			if (compacted !== block) changed = true;
			images.push(compacted);
		}
		if (changed) return { action: "transform", text: event.text, images };
	});
	pi.on("tool_result", async (event) => {
		// The reader already budgeted these frames as a page. Screenshot compaction
		// would turn 1080p PNGs back into smaller JPEGs before the first request.
		if (event.toolName === "read" && event.details?.videoFrames) return;
		if (!Array.isArray(event.content) || !event.content.some((block) => block?.type === "image")) return;
		const content = [];
		let changed = false;
		for (const block of event.content) {
			const compacted = await compactStoredImage(block);
			if (compacted !== block) changed = true;
			pushLimited(content, compacted);
		}
		if (changed) return { content };
	});
	pi.on("context", async (event, ctx) => {
		const manager = ctx?.sessionManager;
		const branch = manager?.getBranch?.() ?? [];
		const pins = new Map(branch.filter((entry) => entry.customType === IMAGE_PROJECTION_ENTRY)
			.map((entry) => [entry.data.source, entry.data]));
		const savePin = manager ? (record) => {
			pi.appendEntry(IMAGE_PROJECTION_ENTRY, record);
			const saved = manager.getBranch().findLast((entry) => entry.customType === IMAGE_PROJECTION_ENTRY &&
				entry.data?.source === record.source);
			if (!saved || saved.data.sha256 !== record.sha256) {
				throw new Error("Image projection was not saved; request not sent. Original image is retained.");
			}
		} : undefined;
		const messages = await limitInlineImages(event.messages, { ...options, cache, savePin,
			preserveVideo: supportsMediaKind(ctx?.model, "video") && !options.maxDimension,
			project: (block, settings) => pinnedImageBlock(block, pins, settings) });
		if (messages === event.messages) return;
		return { messages };
	});
}
