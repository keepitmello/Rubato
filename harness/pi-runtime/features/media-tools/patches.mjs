import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { PI_VERSION as VERSION } from "../../pi-version.mjs";
const featureDir = dirname(fileURLToPath(import.meta.url));

function replaceOnce(source, before, after, label) {
	const first = source.indexOf(before);
	if (first === -1) throw new Error(`[media-tools:${label}] expected anchor is missing`);
	if (source.indexOf(before, first + before.length) !== -1) {
		throw new Error(`[media-tools:${label}] expected anchor is ambiguous`);
	}
	return source.slice(0, first) + after + source.slice(first + before.length);
}

// Re-evaluate the destination on every request: a transcript can outlive the model that read the file.
const OPENAI_MEDIA_PART = `import { hearsAudio, isNonImageMediaMimeType } from "../../../../../rubato-features/media-tools/src/read-media/index.mjs";
function nonImageInputPart(model, block) {
    if (!/^audio\\//i.test(block.mimeType))
        return { type: "input_text", text: "(" + block.mimeType + " omitted: not an image)" };
    if (!hearsAudio(model))
        return { type: "input_text", text: "(audio omitted: model does not support audio)" };
    return { type: "input_audio", audio_url: \`data:\${block.mimeType};base64,\${block.data}\` };
}
`;

export function patchOpenAiResponsesShared(source) {
	let next = replaceOnce(
		source,
		`    if (images.length === 0 || !model.input.includes("image")) {
        return sanitizeSurrogates(hasText ? textResult : images.length > 0 ? "(see attached image)" : "(no tool output)");
    }
    const output = [];
    if (hasText) {
        output.push({ type: "input_text", text: sanitizeSurrogates(textResult) });
    }
    for (const image of images) {
        output.push({
            type: "input_image",
            detail: "auto",
            image_url: \`data:\${image.mimeType};base64,\${image.data}\`,
        });
    }`,
		`    const hasAudio = images.some((image) => /^audio\\//i.test(String(image.mimeType)));
    if (images.length === 0 || (!model.input.includes("image") && !hasAudio)) {
        return sanitizeSurrogates(hasText ? textResult : images.length > 0 ? "(see attached image)" : "(no tool output)");
    }
    const output = [];
    if (hasText) {
        output.push({ type: "input_text", text: sanitizeSurrogates(textResult) });
    }
    for (const image of images) {
        if (isNonImageMediaMimeType(image.mimeType)) {
            output.push(nonImageInputPart(model, image));
            continue;
        }
        if (!model.input.includes("image"))
            continue;
        output.push({
            type: "input_image",
            detail: "auto",
            image_url: \`data:\${image.mimeType};base64,\${image.data}\`,
        });
    }`,
		"openai-tool-result-media",
	);
	next = replaceOnce(
		next,
		`                const content = msg.content.map((item) => {
                    if (item.type === "text") {
                        return {
                            type: "input_text",
                            text: sanitizeSurrogates(item.text),
                        };
                    }
                    return {
                        type: "input_image",
                        detail: "auto",
                        image_url: \`data:\${item.mimeType};base64,\${item.data}\`,
                    };
                });`,
		`                const content = msg.content.map((item) => {
                    if (item.type === "text") {
                        return {
                            type: "input_text",
                            text: sanitizeSurrogates(item.text),
                        };
                    }
                    if (isNonImageMediaMimeType(item.mimeType)) {
                        return nonImageInputPart(model, item);
                    }
                    return {
                        type: "input_image",
                        detail: "auto",
                        image_url: \`data:\${item.mimeType};base64,\${item.data}\`,
                    };
                });`,
		"openai-user-media",
	);
	next = replaceOnce(
		next,
		`export async function processResponsesStream(openaiStream, output, stream, model, options) {`,
		`const MAX_NATIVE_IMAGE_BASE64_CHARS = 24 * 1024 * 1024;
function readNativeImageGenerationCall(value) {
    if (typeof value !== "object" || value === null || !("type" in value) || !("status" in value))
        return undefined;
    if (value.type !== "image_generation_call" || typeof value.status !== "string")
        return undefined;
    return {
        type: "image_generation_call",
        ...("id" in value && typeof value.id === "string" ? { id: value.id } : {}),
        status: value.status,
        ...("result" in value && (typeof value.result === "string" || value.result === null)
            ? { result: value.result }
            : {}),
        ...("revised_prompt" in value && typeof value.revised_prompt === "string"
            ? { revised_prompt: value.revised_prompt }
            : {}),
    };
}
function isValidBase64(value) {
    return value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value);
}
function reconcileNativeImageGenerationCall(item) {
    if (item.status !== "completed") {
        return {
            type: "image_generation_call",
            ...(item.id !== undefined ? { id: item.id } : {}),
            status: item.status,
        };
    }
    if (typeof item.result !== "string" || !isValidBase64(item.result)) {
        return {
            type: "image_generation_call",
            ...(item.id !== undefined ? { id: item.id } : {}),
            status: "malformed",
        };
    }
    return {
        type: "image_generation_call",
        ...(item.id !== undefined ? { id: item.id } : {}),
        status: "completed",
        result: item.result,
        ...(item.revised_prompt?.trim() ? { revised_prompt: item.revised_prompt } : {}),
    };
}
export async function processResponsesStream(openaiStream, output, stream, model, options) {`,
		"native-image-helpers",
	);
	next = replaceOnce(
		next,
		`    const reasoningBlocksById = new Map();`,
		`    const reasoningBlocksById = new Map();
    let nativeImageBase64Chars = 0;
    const nativeImageCharsByOutputIndex = new Map();
    const finalizedNativeImageOutputIndexes = new Set();`,
		"native-image-state",
	);
	next = replaceOnce(
		next,
		`            return slot;
        }
        return undefined;
    };
    const getOrCreateSlot = (outputIndex, item) => {
        return outputSlots.get(outputIndex) ?? createSlot(outputIndex, item);
    };`,
		`            return slot;
        }
        const imageItem = readNativeImageGenerationCall(item);
        const block = {
            type: "providerNative",
            subtype: item.type,
            raw: imageItem ? reconcileNativeImageGenerationCall(imageItem) : item,
        };
        const slot = {
            type: "providerNative",
            block,
            contentIndex: output.content.length,
        };
        if (imageItem)
            reconcileNativeImageSlot(outputIndex, slot, imageItem);
        output.content.push(block);
        outputSlots.set(outputIndex, slot);
        return slot;
    };
    const getOrCreateSlot = (outputIndex, item) => {
        return outputSlots.get(outputIndex) ?? createSlot(outputIndex, item);
    };
    function scrubNativeImageResults() {
        for (const block of output.content) {
            if (block.type !== "providerNative" || block.subtype !== "image_generation_call")
                continue;
            const item = readNativeImageGenerationCall(block.raw);
            if (typeof item?.result !== "string")
                continue;
            block.raw = {
                type: "image_generation_call",
                ...(item.id !== undefined ? { id: item.id } : {}),
                status: "malformed",
            };
        }
        nativeImageBase64Chars = 0;
        nativeImageCharsByOutputIndex.clear();
    }
    function reconcileNativeImageSlot(outputIndex, slot, item) {
        const reconciled = reconcileNativeImageGenerationCall(item);
        const previousChars = nativeImageCharsByOutputIndex.get(outputIndex) ?? 0;
        const nextChars = typeof reconciled.result === "string" ? reconciled.result.length : 0;
        const nextTotal = nativeImageBase64Chars - previousChars + nextChars;
        if (nextTotal > MAX_NATIVE_IMAGE_BASE64_CHARS) {
            scrubNativeImageResults();
            throw new Error("Native image generation results exceed the 24 MiB base64 limit");
        }
        nativeImageBase64Chars = nextTotal;
        if (nextChars > 0)
            nativeImageCharsByOutputIndex.set(outputIndex, nextChars);
        else
            nativeImageCharsByOutputIndex.delete(outputIndex);
        slot.block.subtype = "image_generation_call";
        slot.block.raw = reconciled;
    }
    const backfillNativeImageGenerationCalls = (responseOutput) => {
        for (const [outputIndex, outputItem] of responseOutput.entries()) {
            if (finalizedNativeImageOutputIndexes.has(outputIndex))
                continue;
            const imageItem = readNativeImageGenerationCall(outputItem);
            if (!imageItem)
                continue;
            const existingSlot = getSlot(outputIndex, "providerNative");
            if (existingSlot)
                reconcileNativeImageSlot(outputIndex, existingSlot, imageItem);
            else
                createSlot(outputIndex, outputItem);
            outputSlots.delete(outputIndex);
        }
    };`,
		"provider-native-slot",
	);
	next = replaceOnce(
		next,
		`        backfillReasoningSignatures(response.output ?? []);`,
		`        backfillReasoningSignatures(response.output ?? []);
        backfillNativeImageGenerationCalls(response.output ?? []);`,
		"native-image-backfill",
	);
	next = replaceOnce(
		next,
		`            const slot = getOrCreateSlot(event.output_index, item);
            if (item.type === "reasoning" && slot?.type === "thinking") {`,
		`            const slot = getOrCreateSlot(event.output_index, item);
            const imageItem = readNativeImageGenerationCall(item);
            if (imageItem && slot?.type === "providerNative") {
                reconcileNativeImageSlot(event.output_index, slot, imageItem);
                finalizedNativeImageOutputIndexes.add(event.output_index);
                outputSlots.delete(event.output_index);
            }
            else if (item.type === "reasoning" && slot?.type === "thinking") {`,
		"native-image-done",
	);
	next = replaceOnce(
		next,
		`                outputSlots.delete(event.output_index);
            }
        }
        else if (event.type === "response.completed" || event.type === "response.incomplete") {`,
		`                outputSlots.delete(event.output_index);
            }
            else if (slot?.type === "providerNative") {
                slot.block.subtype = item.type;
                slot.block.raw = item;
                outputSlots.delete(event.output_index);
            }
        }
        else if (event.type === "response.completed" || event.type === "response.incomplete") {`,
		"provider-native-done",
	);
	next = replaceOnce(
		next,
		"    const transformedMessages = transformMessages(normalizedContext.messages, model, normalizeToolCallId);",
		"    const transformedMessages = transformMessages(normalizedContext.messages, model, normalizeToolCallId, options);",
		"transform-messages-options",
	);
	return OPENAI_MEDIA_PART + next;
}

export function patchPiAiTypes(source) {
	let next = replaceOnce(
		source,
		`export interface Usage {`,
		`/** Provider-owned Responses content retained for extension handling. */
export interface ProviderNativeContent {
    type: "providerNative";
    subtype: string;
    raw: unknown;
}
export interface Usage {`,
		"provider-native-type",
	);
	next = replaceOnce(
		next,
		`    content: (TextContent | ThinkingContent | ToolCall)[];`,
		`    content: (TextContent | ThinkingContent | ToolCall | ProviderNativeContent)[];`,
		"assistant-content-union",
	);
	return next;
}

export function patchAnthropicMessagesNative(source) {
	// Use stock's wire-index map: skipped and interleaved blocks need not have
	// the same index in output.content. Never publish unfinished JSON on partials.
	let next = replaceOnce(
		source,
		`import { parseJsonWithRepair } from "../utils/json-parse.js";`,
		`import { parseJsonWithRepair, parseStreamingJson } from "../utils/json-parse.js";`,
		"native-block-import",
	);
	next = replaceOnce(
		next,
		`                        stream.push({ type: "toolcall_start", contentIndex: output.content.length - 1, partial: output });
                    }`,
		`                        stream.push({ type: "toolcall_start", contentIndex: output.content.length - 1, partial: output });
                    }
                    else {
                        output.content.push({
                            type: "providerNative",
                            subtype: event.content_block.type,
                            raw: event.content_block,
                        });
                        openBlocks.set(event.index, { contentIndex: output.content.length - 1 });
                    }`,
		"native-block-start",
	);
	next = replaceOnce(
		next,
		`                        if (open?.block.type === "toolCall" && open.arguments !== undefined) {`,
		`                        if (open?.block.type === "providerNative" && (open.block.subtype === "server_tool_use" || open.block.subtype === "mcp_tool_use")) {
                            const state = openBlocks.get(event.index);
                            state.partialJson = (state.partialJson ?? "") + event.delta.partial_json;
                        }
                        else if (open?.block.type === "toolCall" && open.arguments !== undefined) {`,
		"native-block-delta",
	);
	next = replaceOnce(
		next,
		`                        else if (block.type === "toolCall" && open.arguments !== undefined) {`,
		`                        else if (block.type === "providerNative" && open.partialJson !== undefined) {
                            block.raw = { ...block.raw, input: parseStreamingJson(open.partialJson) };
                        }
                        else if (block.type === "toolCall" && open.arguments !== undefined) {`,
		"native-block-stop",
	);
	next = replaceOnce(
		next,
		`nativeToolChanges ? convertToolDefinitions : undefined);`,
		`nativeToolChanges ? convertToolDefinitions : undefined, model);`,
		"convert-messages-model",
	);
	next = replaceOnce(
		next,
		`function convertMessages(transformedMessages, claudeCodeToolNames, cacheControl, allowEmptySignature = false, managedProvider, \n/** Converts tool definitions for native \`tool_addition\` blocks; undefined when tool changes are not native. */\nconvertToolDefinitions) {`,
		`const REPLAYABLE_ANTHROPIC_PROVIDER_NATIVE_TYPES = new Set([
    "server_tool_use",
    "web_search_tool_result",
    "web_fetch_tool_result",
    "code_execution_tool_result",
    "bash_code_execution_tool_result",
    "text_editor_code_execution_tool_result",
    "tool_search_tool_result",
    "container_upload",
]);
function pairedAnthropicNativeIds(content) {
    const uses = new Set();
    const results = new Set();
    for (const block of content) {
        if (block.type !== "providerNative" || typeof block.raw !== "object" || block.raw === null)
            continue;
        const raw = block.raw;
        if (raw.type === "server_tool_use" && typeof raw.id === "string")
            uses.add(raw.id);
        if (typeof raw.tool_use_id === "string")
            results.add(raw.tool_use_id);
    }
    const paired = new Set();
    for (const id of uses) {
        if (results.has(id))
            paired.add(id);
    }
    return paired;
}
function isAnthropicWebSearchReplayBlock(raw) {
    if (!raw || typeof raw !== "object")
        return false;
    if (raw.type === "web_search_tool_result")
        return true;
    return raw.type === "server_tool_use" && raw.name === "web_search";
}
function convertMessages(transformedMessages, claudeCodeToolNames, cacheControl, allowEmptySignature = false, managedProvider, \n/** Converts tool definitions for native \`tool_addition\` blocks; undefined when tool changes are not native. */\nconvertToolDefinitions, model) {`,
		"convert-messages-helpers",
	);
	next = replaceOnce(
		next,
		`            const blocks = [];
            for (const block of msg.content) {`,
		`            const blocks = [];
            const pairedNativeIds = pairedAnthropicNativeIds(msg.content);
            for (const block of msg.content) {`,
		"convert-messages-paired",
	);
	next = replaceOnce(
		next,
		`                else if (block.type === "toolCall") {
                    blocks.push({
                        type: "tool_use",
                        id: block.id,
                        name: claudeCodeToolNames ? toClaudeCodeName(block.name) : block.name,
                        input: block.arguments ?? {},
                    });
                }
            }
            if (blocks.length === 0)
                continue;`,
		`                else if (block.type === "toolCall") {
                    blocks.push({
                        type: "tool_use",
                        id: block.id,
                        name: claudeCodeToolNames ? toClaudeCodeName(block.name) : block.name,
                        input: block.arguments ?? {},
                    });
                }
                else if (block.type === "providerNative") {
                    const raw = block.raw;
                    if (model &&
                        msg.provider === model.provider &&
                        msg.api === model.api &&
                        msg.model === model.id &&
                        typeof raw === "object" && raw !== null &&
                        typeof raw.type === "string" &&
                        REPLAYABLE_ANTHROPIC_PROVIDER_NATIVE_TYPES.has(raw.type) &&
                        !( !model.compat?.supportsWebSearch && isAnthropicWebSearchReplayBlock(raw) )) {
                        const useId = raw.type === "server_tool_use" ? raw.id : raw.tool_use_id;
                        if (typeof useId !== "string" || pairedNativeIds.has(useId))
                            blocks.push(raw);
                    }
                }
            }
            if (blocks.length === 0)
                continue;`,
		"convert-messages-replay",
	);
	return next;
}

const READ_MEDIA_IMPORT = 'import { readMediaFile, mediaKind, usesNativeFileRead } from "../../../../../../rubato-features/media-tools/src/read-media/index.mjs";\n';

/** `read` hands video and audio to read-media before its image and text paths. */
export function patchReadMedia(source) {
	let next = replaceOnce(
		source,
		'import { processImage } from "../../utils/image-process.js";\n',
		`${READ_MEDIA_IMPORT}import { processImage } from "../../utils/image-process.js";\n`,
		"read-media-import",
	);
	next = replaceOnce(
		next,
		'    offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),\n    limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),',
		`    offset: Type.Optional(Type.Number({ description: "First line (1-indexed), or media start in seconds" })),
    limit: Type.Optional(Type.Number({ description: "Line count, or media duration in seconds" })),
    fps: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "Video samples/second up to the original rate, including fractional fps" })),
    resolution: Type.Optional(Type.String({ enum: ["low", "standard", "high", "source"], description: "Frame bounds: 640x360, 1366x768 (default frame view), 1920x1080 or original pixels. No upscaling." })),
    layers: Type.Optional(Type.String({ enum: ["frames", "audio", "both"], description: "Video tracks to include (default both)" })),
    audioFormat: Type.Optional(Type.String({ enum: ["mp3", "wav"], description: "192kbps MP3 or PCM WAV preserving channels. Omit for compact video sound or original supported audio files." })),
    estimateOnly: Type.Optional(Type.Boolean({ description: "Video/audio: return metadata, estimated tokens and remaining context without attaching media" })),`,
		"read-media-schema",
	);
	next = replaceOnce(
		next,
		"Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments.",
		"Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. Gemini supports video, audio and PDF. OpenAI Codex Astra 6.3+: video as timestamped frames and native audio. Choose any media settings on the first call. Fractional seconds; large reads page at the selected quality and report the next offset.",
		"read-media-description",
	);
	next = replaceOnce(
		next,
		"        async execute(_toolCallId, { path, offset, limit }, signal, _onUpdate, ctx) {",
		"        async execute(_toolCallId, { path, offset, limit, fps, resolution, layers, audioFormat, estimateOnly, prepareVideo }, signal, _onUpdate, ctx) {",
		"read-media-execute-args",
	);
	return replaceOnce(
		next,
		"                        const mimeType = ops.detectImageMimeType ? await ops.detectImageMimeType(absolutePath) : undefined;\n",
		`                        const requireNative = () => {
                            if (usesNativeFileRead(ctx))
                                throw new Error("This cell reads text only. Open the original media with read_file outside the cell: " + absolutePath);
                        };
                        if ((estimateOnly || audioFormat || prepareVideo) && (ops !== defaultReadOperations || !["video", "audio"].includes(mediaKind(absolutePath))))
                            throw new Error("Media options require a local video or audio file.");
                        if (mediaKind(absolutePath) === "pdf") requireNative();
                        const media = ops === defaultReadOperations
                            ? await readMediaFile(absolutePath, ctx?.model, { offset, limit, fps, resolution, layers, audioFormat, estimateOnly, prepareVideo, ctx, signal })
                            : undefined;
                        if (aborted)
                            return;
                        if (media) {
                            signal?.removeEventListener("abort", onAbort);
                            resolve({ content: media.content, details: media.details });
                            return;
                        }
                        const mimeType = ops.detectImageMimeType ? await ops.detectImageMimeType(absolutePath) : undefined;
                        if (mimeType) requireNative();\n`,
		"read-media-dispatch",
	);
}

/** Video, audio and PDF ride in image blocks; the terminal draws only real images. */
export function patchToolExecutionMedia(source) {
	return replaceOnce(
		source,
		'            const imageBlocks = this.result.content.filter((c) => c.type === "image");',
		'            const imageBlocks = this.result.content.filter((c) => c.type === "image" && !/^(video|audio)\\//i.test(String(c.mimeType)) && !/^application\\/pdf$/i.test(String(c.mimeType)));',
		"tool-execution-media",
	);
}

/**
 * Gemini function responses take images, PDF and text only (Vertex function calling docs,
 * 2026-10-10). Video next to a functionResponse in the same turn makes Vertex answer 400
 * "Requests ending with a model turn are not supported" (measured 2026-10-15, Gemini 4 Argon),
 * so video and audio wait until the run of function responses ends and follow as their own user
 * turn. Video asks for high media resolution: 280 tokens a frame instead of 70, which Google
 * names as the setting for reading on-screen text.
 */
export function patchGoogleSharedMedia(source) {
	let next = replaceOnce(
		source,
		`    const transformedMessages = transformMessages(conversation, model, normalizeToolCallId);
    for (const msg of transformedMessages) {
`,
		`    const transformedMessages = transformMessages(conversation, model, normalizeToolCallId);
    let pendingMediaParts = [];
    const flushMediaParts = () => {
        if (pendingMediaParts.length === 0)
            return;
        contents.push({ role: "user", parts: [{ text: "Tool result media:" }, ...pendingMediaParts] });
        pendingMediaParts = [];
    };
    for (const msg of transformedMessages) {
        if (msg.role !== "toolResult")
            flushMediaParts();
`,
		"google-media-pending",
	);
	next = replaceOnce(
		next,
		`            const imageParts = imageContent.map((imageBlock) => ({
                inlineData: {
                    mimeType: imageBlock.mimeType,
                    data: imageBlock.data,
                },
            }));`,
		`            const isTimedMedia = (block) => /^(video|audio)\\//i.test(String(block.mimeType));
            const imageParts = imageContent.filter((block) => !isTimedMedia(block)).map((imageBlock) => ({
                inlineData: {
                    mimeType: imageBlock.mimeType,
                    data: imageBlock.data,
                },
            }));
            const mediaParts = imageContent.filter(isTimedMedia).map((block) => ({
                inlineData: {
                    mimeType: block.mimeType,
                    data: block.data,
                },
                ...(/^video\\//i.test(block.mimeType) ? { mediaResolution: { level: "MEDIA_RESOLUTION_HIGH" } } : {}),
            }));`,
		"google-media-parts",
	);
	next = replaceOnce(
		next,
		"                    ...(hasImages && modelSupportsMultimodalFunctionResponse && { parts: imageParts }),",
		"                    ...(imageParts.length > 0 && modelSupportsMultimodalFunctionResponse && { parts: imageParts }),",
		"google-media-nested-images",
	);
	next = replaceOnce(
		next,
		`            // For Gemini < 3, add images in a separate user message
            if (hasImages && !modelSupportsMultimodalFunctionResponse) {`,
		`            pendingMediaParts.push(...mediaParts);
            // For Gemini < 3, add images in a separate user message
            if (imageParts.length > 0 && !modelSupportsMultimodalFunctionResponse) {`,
		"google-media-queue",
	);
	return replaceOnce(
		next,
		"    return contents;\n}",
		"    flushMediaParts();\n    return contents;\n}",
		"google-media-flush",
	);
}

function walk(directory) {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? walk(path) : [path];
	});
}

const runtimeSources = [
	join(featureDir, "LICENSE"),
	join(featureDir, "THIRD_PARTY_NOTICES.md"),
	...walk(join(featureDir, "src")),
].sort();

// src/model-core holds source-tree shims; the stage gets the real modules from packages/model-core.
const modelCoreDir = fileURLToPath(new URL("../../../../packages/model-core/src/", import.meta.url));
function stagedSourceOf(sourcePath) {
	const fromSrc = relative(join(featureDir, "src", "model-core"), sourcePath);
	return fromSrc.startsWith("..") ? sourcePath : join(modelCoreDir, fromSrc);
}

export const patches = Object.freeze([
	Object.freeze({
		id: "openai-responses-provider-native",
		packageName: "@earendil-works/pi-ai",
		version: VERSION,
		path: "dist/api/openai-responses-shared.js",
		preimageSha256: "b3a84cba157b7284d56ecf1b32d5204076d93e41668a7f05a747d069bbff9e43",
		apply: patchOpenAiResponsesShared,
	}),
	Object.freeze({
		id: "provider-native-types",
		packageName: "@earendil-works/pi-ai",
		version: VERSION,
		path: "dist/types.d.ts",
		preimageSha256: "00a1cb4f061b4a9191b680311bc36582936d77ef3e1b6ef884141e201a6f4959",
		apply: patchPiAiTypes,
	}),
	Object.freeze({
		id: "anthropic-messages-provider-native",
		packageName: "@earendil-works/pi-ai",
		version: VERSION,
		path: "dist/api/anthropic-messages.js",
		preimageSha256: "88582e72b2243d94ee7483530b60c5c85dbe0e15abdbc3267148f02d6d9712bf",
		apply: patchAnthropicMessagesNative,
	}),
	Object.freeze({
		id: "google-shared-media",
		packageName: "@earendil-works/pi-ai",
		version: VERSION,
		path: "dist/api/google-shared.js",
		preimageSha256: "0d621e846d7a06ae2079ce0627591083111e7c6b0d6610d4f9d1271d6af68a08",
		apply: patchGoogleSharedMedia,
	}),
	Object.freeze({
		id: "read-media",
		packageName: "@earendil-works/pi-coding-agent",
		version: VERSION,
		path: "dist/core/tools/read.js",
		preimageSha256: "0fa71ef3202dbb88ad002d14cc211ab12ed1a6d2336ff07441810016027122bb",
		apply: patchReadMedia,
	}),
	Object.freeze({
		id: "preserve-budgeted-video-frames",
		packageName: "@earendil-works/pi-coding-agent",
		version: VERSION,
		path: "dist/core/agent-session.js",
		preimageSha256: "a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f",
		// The page already has a pixel and byte budget. Keep normalizing if an
		// extension replaces it, or the destination specifies its own limits.
		apply: (source) => replaceOnce(
			source,
			"        const normalizedContent = await normalizeToolResultImages(content, {",
			`        const budgetedFrames = toolCall.name === "read" && result.details?.videoFrames && content === result.content && !resizeOptions;
        const normalizedContent = budgetedFrames ? content : await normalizeToolResultImages(content, {`,
			"preserve-budgeted-video-frames",
		),
	}),
	Object.freeze({
		id: "tool-execution-media",
		packageName: "@earendil-works/pi-coding-agent",
		version: VERSION,
		path: "dist/modes/interactive/components/tool-execution.js",
		preimageSha256: "d3a8bafd64d526ad1ace264b0d6e75a7fe099c1ad9ac0ccbd9eb8845235a29c9",
		apply: patchToolExecutionMedia,
	}),
]);
export const files = Object.freeze(
	runtimeSources.map((sourcePath) =>
		Object.freeze({
			target: "runtime",
			version: VERSION,
			path: `rubato-features/media-tools/${relative(featureDir, sourcePath).split(sep).join("/")}`,
			sourcePath: stagedSourceOf(sourcePath),
		}),
	),
);

export const feature = Object.freeze({ id: "media-tools", patches, files });
