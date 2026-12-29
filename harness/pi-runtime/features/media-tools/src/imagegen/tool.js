import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { Type } from "typebox";
import { defineTool } from "../host-sdk.mjs";
import { latestImageResult, nextChain } from "./chain.js";
import { composePrompt, generateCodexImage, IMAGE_MODELS as CODEX_IMAGE_MODELS, LOGIN_REASON, resolveCodexImageModel } from "./codex.js";
import { GEMINI_KEY_REASON, OPENAI_KEY_REASON, resolveDefaultImageModel, resolveGeminiApiKey, resolveOpenAiApiKey } from "./credentials.js";
import {
    GEMINI_IMAGE_MODEL,
    GEMINI_VALID_RATIOS,
    generateGeminiImage,
    resolveGeminiSizeAndRatio,
} from "./gemini.js";
import { generateOpenAiImage, OPENAI_IMAGE_MODELS, validateOpenAiSize } from "./openai.js";
import { displayPath, resolveTarget } from "./paths.js";

export const IMAGE_CREATE_TOOL_NAME = "image_create";
export const IMAGE_EDIT_TOOL_NAME = "image_edit";
const IMAGE_TOOL_NAMES = [IMAGE_CREATE_TOOL_NAME, IMAGE_EDIT_TOOL_NAME];
const MAX_INPUT_IMAGES = 10;
const INPUT_MIME_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const CODEX_SIZES = new Set(["auto", "1024x1024", "1024x1536", "1536x1024"]);

const ModelParam = Type.Optional(Type.Union([
    Type.Literal("gpt"),
    Type.Literal("gpt-image-2.6-flare"),
    Type.Literal("gpt-image-2.6-sunburst"),
    Type.Literal("gpt-image-2.5-flare"),
    Type.Literal("gpt-image-2.5-sunburst"),
    Type.Literal("nano-banana-3"),
    Type.Literal("gemini-nano-banana-3"),
], {
    default: "gpt",
    description: "Image model family or explicit model ID. Defaults to `gpt` (GPT-Image-2.6 Flare/Sunburst via OpenAI API when an OpenAI key is configured, falling back to ChatGPT Codex login). Pass `nano-banana-3` to use Gemini Nano Banana 3 (1K-8K, native alpha, Search grounding) via Gemini API.",
}));

const shared = {
    prompt: Type.String({ minLength: 1, maxLength: 32_000, description: "Detailed description of the image, or of the change to make." }),
    model: ModelParam,
    size: Type.Optional(Type.String({
        default: "auto",
        description: "Output resolution. For GPT API: `auto`, `1024x1024`, `1024x1536`, `1536x1024`, or custom `WIDTHxHEIGHT` up to `3840x2160` (4K UHD, multiples of 16). For Nano Banana 3: `1K`, `2K` (default), `4K`, or `8K`.",
    })),
    aspect_ratio: Type.Optional(Type.Union(GEMINI_VALID_RATIOS.map((ratio) => Type.Literal(ratio)), {
        description: "Aspect ratio for Nano Banana 3 (e.g. `1:1`, `3:2`, `16:9`, `9:16`). Ignored for GPT models (use `size` instead).",
    })),
    quality: Type.Optional(Type.Union([
        Type.Literal("auto"),
        Type.Literal("low"),
        Type.Literal("medium"),
        Type.Literal("high"),
        Type.Literal("xhigh"),
        Type.Literal("max"),
    ], {
        default: "auto",
        description: "Rendering quality for GPT models (`xhigh` and `max` require OpenAI API; Codex fallback maps them to `high`). Ignored for Nano Banana 3.",
    })),
    complexity: Type.Optional(Type.Union([
        Type.Literal("low"),
        Type.Literal("medium"),
        Type.Literal("high"),
    ], {
        description: "Planning depth before rendering: `complexity` for GPT-Image-2.6 (`low`/`medium`/`high`), or `thinking_level` (`minimal`/`medium`/`high`) for Nano Banana 3.",
    })),
    moderation: Type.Optional(Type.Union([
        Type.Literal("low"),
        Type.Literal("auto"),
    ], {
        default: "low",
        description: "Content-moderation level for OpenAI Images API. Defaults to `low` (least restrictive setting supported by the API).",
    })),
    background: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("transparent"), Type.Literal("opaque")], {
        default: "auto",
        description: "Requested PNG background transparency. Use `transparent` for native RGBA cutouts on both GPT and Nano Banana 3. Defaults to auto.",
    })),
    output_path: Type.Optional(Type.String({ minLength: 1, description: "Where to write the PNG, relative to the working directory. Defaults to generated-images/." })),
};
const CreateParams = Type.Object(shared, { additionalProperties: false });
const EditParams = Type.Object({
    ...shared,
    images: Type.Optional(Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        maxItems: MAX_INPUT_IMAGES,
        description: "Image files to edit or follow as reference. Omit to keep editing the last image made in this session.",
    })),
}, { additionalProperties: false });

function failure(message, reason, base) {
    return { content: [{ type: "text", text: message }], details: { ...base, error: message, reason } };
}

async function readInputImage(cwd, path) {
    const absolute = isAbsolute(path) ? path : resolve(cwd, path);
    const mimeType = INPUT_MIME_TYPES[extname(absolute).toLowerCase()];
    if (mimeType === undefined)
        return { ok: false, error: `Error: ${path} is not a PNG, JPEG, WebP or GIF image.` };
    try {
        return { ok: true, absolute, image: { data: (await readFile(absolute)).toString("base64"), mimeType } };
    }
    catch (error) {
        return { ok: false, error: `Error: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}` };
    }
}

/** Picks the edit source: explicit images start a new chain, none continues the session's last image. */
async function editSources(params, ctx) {
    if (params.images !== undefined) {
        const loaded = [];
        for (const path of params.images) {
            const input = await readInputImage(ctx.cwd, path);
            if (!input.ok)
                return input;
            loaded.push(input);
        }
        return { ok: true, inputs: loaded, history: [] };
    }
    const previous = latestImageResult(ctx.sessionManager, IMAGE_TOOL_NAMES);
    if (previous === undefined)
        return { ok: false, error: "Error: no earlier image in this session to continue. Pass `images`, or make one with image_create first." };
    const input = await readInputImage(ctx.cwd, previous.absolutePath);
    if (!input.ok)
        return { ok: false, error: `Error: the last image ${previous.path} is no longer readable. Pass \`images\` instead.` };
    return { ok: true, inputs: [input], history: previous.chain, continued: true };
}

function isGeminiSelection(requestedModel) {
    return requestedModel === "nano-banana-3" || requestedModel === GEMINI_IMAGE_MODEL;
}

function isGpt26Selection(requestedModel) {
    return requestedModel === "gpt-image-2.6-flare" || requestedModel === "gpt-image-2.6-sunburst";
}

function codexQuality(quality) {
    return quality === "xhigh" || quality === "max" ? "high" : quality;
}

function codexSize(size) {
    return CODEX_SIZES.has(size) ? size : "auto";
}

function providerLabel(provider) {
    if (provider === "openai-api") return "OpenAI API";
    if (provider === "gemini-api") return "Gemini API";
    return "ChatGPT Codex";
}

async function runImageTool(kind, toolCallId, params, signal, ctx) {
    const authOptions = ctx.imagegenAuth ?? {};
    const requestedModel = params.model ?? resolveDefaultImageModel(authOptions);
    const size = params.size ?? "auto";
    const quality = params.quality ?? "auto";
    const complexity = params.complexity;
    const moderation = params.moderation ?? "low";
    const background = params.background ?? "auto";
    const aspectRatio = params.aspect_ratio;
    const base = {
        tool: kind === "create" ? IMAGE_CREATE_TOOL_NAME : IMAGE_EDIT_TOOL_NAME,
        requestedModel,
        size,
        quality,
        background,
        ...(complexity !== undefined ? { complexity } : {}),
        ...(aspectRatio !== undefined ? { aspectRatio } : {}),
    };
    const prompt = params.prompt.trim();
    if (prompt.length === 0)
        return failure("Error: prompt must contain non-whitespace text.", "invalid_params", base);

    const geminiSelected = isGeminiSelection(requestedModel);
    let geminiPlan;
    let openAiSize = size;
    if (geminiSelected) {
        geminiPlan = resolveGeminiSizeAndRatio(size, aspectRatio);
        if (!geminiPlan.ok)
            return failure(`Error: ${geminiPlan.error}`, "invalid_params", base);
    }
    else {
        const validated = validateOpenAiSize(size);
        if (!validated.ok)
            return failure(`Error: ${validated.error}`, "invalid_params", base);
        openAiSize = validated.size;
    }

    // Resolve credentials before touching paths or reading source images.
    const geminiKey = geminiSelected ? resolveGeminiApiKey(authOptions) : undefined;
    const openAiKey = geminiSelected ? undefined : resolveOpenAiApiKey(authOptions);
    const codexResolved = geminiSelected || isGpt26Selection(requestedModel) ? undefined : resolveCodexImageModel(ctx.modelRegistry);

    if (geminiSelected && !geminiKey.ok) {
        return failure(geminiKey.reason, "missing_config", { ...base, provider: "gemini-api", imageModel: GEMINI_IMAGE_MODEL });
    }
    if (!geminiSelected && isGpt26Selection(requestedModel) && !openAiKey.ok) {
        return failure(`${requestedModel} requires an OpenAI Platform API key. ${OPENAI_KEY_REASON}`, "missing_config", { ...base, provider: "openai-api", imageModel: requestedModel });
    }
    if (!geminiSelected && !openAiKey.ok && !codexResolved?.ok) {
        return failure(`No OpenAI image credentials found. ${OPENAI_KEY_REASON} Alternatively, ${LOGIN_REASON}`, "missing_config", base);
    }

    const target = resolveTarget(ctx.cwd, toolCallId, params.output_path);
    if (!target.ok)
        return failure(target.error, "invalid_params", base);
    const absolutePath = target.path;
    if (existsSync(absolutePath))
        return failure(`Error: ${displayPath(ctx.cwd, absolutePath)} already exists. Choose another output_path.`, "invalid_params", base);
    const sources = kind === "edit" ? await editSources(params, ctx) : { ok: true, inputs: [], history: [] };
    if (!sources.ok)
        return failure(sources.error, "invalid_params", base);

    const effectivePrompt = composePrompt(prompt, sources.history);
    const inputImages = sources.inputs.map((input) => input.image);
    let provider;
    let imageModel;
    let fallbackNote;
    let result;

    if (geminiSelected) {
        provider = "gemini-api";
        imageModel = GEMINI_IMAGE_MODEL;
        result = await generateGeminiImage({
            apiKey: geminiKey.apiKey,
            model: imageModel,
            prompt: effectivePrompt,
            images: inputImages,
            imageSize: geminiPlan.imageSize,
            aspectRatio: geminiPlan.aspectRatio,
            background,
            complexity,
            signal,
        });
    }
    else if (openAiKey.ok) {
        provider = "openai-api";
        imageModel = requestedModel === "gpt" ? OPENAI_IMAGE_MODELS[kind] : requestedModel;
        result = await generateOpenAiImage({
            apiKey: openAiKey.apiKey,
            imageModel,
            prompt: effectivePrompt,
            images: inputImages,
            size: openAiSize,
            quality,
            complexity,
            background,
            moderation,
            signal,
        });
        if (!result.ok && result.quotaExhausted && requestedModel === "gpt" && codexResolved?.ok) {
            fallbackNote = "OpenAI API credits exhausted; fell back to ChatGPT Codex subscription.";
            provider = "openai-codex";
            imageModel = CODEX_IMAGE_MODELS[kind];
            result = await generateCodexImage({
                registry: ctx.modelRegistry,
                model: codexResolved.model,
                imageModel,
                prompt: effectivePrompt,
                images: inputImages,
                size: codexSize(openAiSize),
                quality: codexQuality(quality),
                background,
                signal,
            });
        }
    }
    else {
        provider = "openai-codex";
        imageModel = requestedModel === "gpt" ? CODEX_IMAGE_MODELS[kind] : requestedModel;
        result = await generateCodexImage({
            registry: ctx.modelRegistry,
            model: codexResolved.model,
            imageModel,
            prompt: effectivePrompt,
            images: inputImages,
            size: codexSize(openAiSize),
            quality: codexQuality(quality),
            background,
            signal,
        });
    }

    if (!result.ok)
        return failure(`Error: ${result.message}`, result.reason, { ...base, provider, imageModel });
    try {
        await mkdir(dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, Buffer.from(result.data, "base64"), { flag: "wx" });
    }
    catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return failure(`Error: failed to write the image to ${displayPath(ctx.cwd, absolutePath)}: ${reason}`, "write_failed", { ...base, provider, imageModel });
    }
    const path = displayPath(ctx.cwd, absolutePath);
    const details = {
        ...base,
        provider,
        imageModel,
        ...(provider === "openai-api" ? { moderation } : {}),
        ...(fallbackNote ? { fallback: fallbackNote } : {}),
        path,
        absolutePath,
        inputs: sources.inputs.map((input) => displayPath(ctx.cwd, input.absolute)),
        continued: sources.continued === true,
        prompt,
        chain: nextChain(sources.history, { prompt }),
    };
    const summary = [
        `Saved ${path} (${imageModel} via ${providerLabel(provider)}).`,
        ...(details.continued ? [`Continued from ${details.inputs[0]}.`] : []),
        ...(fallbackNote ? [fallbackNote] : []),
    ].join("\n");
    return {
        content: [{ type: "text", text: summary }, { type: "image", data: result.data, mimeType: "image/png" }],
        details,
        ...(result.usage === undefined ? {} : { usage: result.usage }),
    };
}

export const imageCreateTool = defineTool({
    name: IMAGE_CREATE_TOOL_NAME,
    label: "Create Image",
    description: "Create a new image from a text prompt and save it as a PNG. Two model families are available via `model`: `gpt` (default — GPT-Image-2.6 Flare via OpenAI API with 4K custom sizes, `xhigh`/`max` quality, and `moderation: low` by default, falling back to ChatGPT Codex login when no OpenAI key is set) and `nano-banana-3` (Gemini Nano Banana 3 via Gemini API with 1K-8K output, explicit aspect ratios, native alpha, and Google Search grounding). Prompt reaches the service unchanged. To edit an existing image, use image_edit.",
    promptSnippet: "Create new images (`model`: `gpt` default [GPT-Image-2.6 API / Codex fallback] or `nano-banana-3` [Gemini API 1K-8K]).",
    parameters: CreateParams,
    execute: (toolCallId, params, signal, _onUpdate, ctx) => runImageTool("create", toolCallId, params, signal, ctx),
});

export const imageEditTool = defineTool({
    name: IMAGE_EDIT_TOOL_NAME,
    label: "Edit Image",
    description: "Edit or continue an image and save the result as a new PNG. Two model families are available via `model`: `gpt` (default — GPT-Image-2.6 Sunburst via OpenAI API with 4K custom sizes, `xhigh`/`max` quality, and `moderation: low` by default, falling back to ChatGPT Codex login) and `nano-banana-3` (Gemini Nano Banana 3 via Gemini API with 1K-8K output and native alpha). Pass `images` to edit or reference files; omit `images` to continue editing the last image made in this session.",
    promptSnippet: "Edit or continue images (`model`: `gpt` default [GPT-Image-2.6 API / Codex fallback] or `nano-banana-3` [Gemini API 1K-8K]).",
    parameters: EditParams,
    execute: (toolCallId, params, signal, _onUpdate, ctx) => runImageTool("edit", toolCallId, params, signal, ctx),
});
