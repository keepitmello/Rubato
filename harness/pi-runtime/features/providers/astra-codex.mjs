import { ASTRA_CODEX_PRELUDE } from "../../../rubato-pi/src/transforms/misc-astra-codex.mjs";

function replaceOnce(source, before, after, label) {
	const first = source.indexOf(before);
	if (first === -1) throw new Error(`[astra-codex:${label}] expected anchor is missing`);
	if (source.indexOf(before, first + before.length) !== -1) {
		throw new Error(`[astra-codex:${label}] expected anchor is ambiguous`);
	}
	return source.slice(0, first) + after + source.slice(first + before.length);
}

const BUILD_NEEDLE = `function buildRequestBody(model, context, options, cacheSessionId, grammarToolInputProperties, configurationUpdateEffort) {`;

const TEMP_NEEDLE = `    if (options?.temperature !== undefined) {
        body.temperature = options.temperature;
    }`;

const TEMP_REPLACEMENT = `    // Rubato: Astra lists temperature/top_p as unsupported — never send it.
    // Other models keep the passthrough below.
    if (options?.temperature !== undefined && !isAstraConfigurationUpdateModel(model)) {
        body.temperature = options.temperature;
    }`;

// Stock now pins the initial effort and replays changes from the transcript. Keep the
// Rubato fallback only for Astra model definitions without native effort support.
const REASON_NEEDLE = `    return body;
}
function getServiceTierCostMultiplier`;
const REASON_REPLACEMENT = `    if (configurationUpdateEffort === undefined)
        applyAstraConfigurationUpdate(body, model, cacheSessionId, options?.reasoningEffort);
    return body;
}
function getServiceTierCostMultiplier`;

const WS_NEEDLE = `normalizeContext({ messages: [output] }), CODEX_TOOL_CALL_PROVIDERS, { grammarToolInputProperties }`;
const WS_REPLACEMENT = `normalizeContext({ messages: [output] }), CODEX_TOOL_CALL_PROVIDERS, {
                preserveThinking: !!fullBody.reasoning,
                preserveTextSignatures: true,
                grammarToolInputProperties,
            }`;

export function patchOpenAiCodexResponsesAstra(source) {
	let next = replaceOnce(source, BUILD_NEEDLE, `${ASTRA_CODEX_PRELUDE}${BUILD_NEEDLE}`, "helpers");
	next = replaceOnce(next, TEMP_NEEDLE, TEMP_REPLACEMENT, "temperature");
	next = replaceOnce(next, REASON_NEEDLE, REASON_REPLACEMENT, "configuration-update");
	next = replaceOnce(next, WS_NEEDLE, WS_REPLACEMENT, "ws-thinking");
	next = replaceOnce(
		next,
		"const SESSION_WEBSOCKET_CACHE_TTL_MS = 5 * 60 * 1000;",
		"const SESSION_WEBSOCKET_CACHE_TTL_MS = 30 * 60 * 1000;",
		"ws-ttl",
	);
	return replaceOnce(
		next,
		"    }, SESSION_WEBSOCKET_CACHE_TTL_MS);",
		"    }, SESSION_WEBSOCKET_CACHE_TTL_MS);\n    entry.idleTimer.unref?.();",
		"ws-ttl-unref",
	);
}

export function patchTransformMessagesPreserve(source) {
	let next = replaceOnce(
		source,
		"export function transformMessages(messages, model, normalizeToolCallId) {",
		"export function transformMessages(messages, model, normalizeToolCallId, options = {}) {",
		"options-arg",
	);
	next = replaceOnce(
		next,
		"    if (model.input.includes(\"image\")) {",
		"    if (model.input?.includes(\"image\")) {",
		"input-guard",
	);
	next = replaceOnce(
		next,
		"    const imageAwareMessages = downgradeUnsupportedImages(normalizedMessages, model);\n    // First pass: transform messages (unsupported image downgrade, thinking blocks, tool call ID normalization)",
		`    const imageAwareMessages = downgradeUnsupportedImages(normalizedMessages, model);
    const preserveThinking = options.preserveThinking ?? true;
    const preserveTextSignatures = options.preserveTextSignatures ?? false;
    // First pass: transform messages (unsupported image downgrade, thinking blocks, tool call ID normalization)`,
		"preserve-flags",
	);
	next = replaceOnce(
		next,
		`            const isSameModel = assistantMsg.provider === model.provider &&
                assistantMsg.api === model.api &&
                assistantMsg.model === model.id;
            const transformedContent = assistantMsg.content.flatMap((block) => {`,
		`            const isSameModel = assistantMsg.provider === model.provider &&
                assistantMsg.api === model.api &&
                assistantMsg.model === model.id;
            const hasToolCalls = assistantMsg.content.some((block) => block.type === "toolCall");
            const preserveProviderState = preserveThinking || hasToolCalls;
            const transformedContent = assistantMsg.content.flatMap((block) => {`,
		"preserve-provider-state",
	);
	next = replaceOnce(
		next,
		`                    if (block.redacted || block.thinkingSignature)
                        return block;
                    if (!block.thinking || block.thinking.trim() === "")
                        return [];
                    return block;`,
		`                    if (block.redacted)
                        return block;
                    const hasUsableSignature = typeof block.thinkingSignature === "string" && block.thinkingSignature.trim().length > 0;
                    if (hasUsableSignature && (preserveProviderState || !block.thinking?.trim()))
                        return block;
                    if (!block.thinking?.trim() || !preserveProviderState)
                        return [];
                    return block;`,
		"thinking-preserve",
	);
	return replaceOnce(
		next,
		`                if (block.type === "text") {
                    if (isSameModel)
                        return block;
                    return {
                        type: "text",
                        text: block.text,
                    };
                }`,
		`                if (block.type === "text") {
                    if (isSameModel && (preserveProviderState || preserveTextSignatures))
                        return block;
                    return {
                        type: "text",
                        text: block.text,
                    };
                }`,
		"text-signatures",
	);
}
