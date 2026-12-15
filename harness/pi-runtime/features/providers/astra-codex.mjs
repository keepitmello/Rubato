import { ASTRA_CODEX_PRELUDE } from "../../../rubato-pi/src/transforms/misc-astra-codex.mjs";

function replaceOnce(source, before, after, label) {
	const first = source.indexOf(before);
	if (first === -1) throw new Error(`[astra-codex:${label}] expected anchor is missing`);
	if (source.indexOf(before, first + before.length) !== -1) {
		throw new Error(`[astra-codex:${label}] expected anchor is ambiguous`);
	}
	return source.slice(0, first) + after + source.slice(first + before.length);
}

const BUILD_NEEDLE = `function buildRequestBody(model, context, options, cacheSessionId, grammarToolInputProperties = createGrammarToolInputProperties(getDeclaredTools(context.messages), model.compat?.supportsOpenAIGrammarTools ?? false)) {`;

// Starting with GPT-6.2 (including GPT-6.2/6.3 Astra & Sol), Responses API appends
// top-level `instructions` AFTER `input`, outside the cacheable prefix, billing
// those tokens as uncached on every turn. Moving the leading system prompt into
// `input[0]` (`role: "developer"`) restores prompt caching on 6.2+ while staying
// cache-compatible on 6.0/6.1 and older Codex models.
const SYSTEM_PROMPT_NEEDLE = `    const messages = convertResponsesMessages(model, context, CODEX_TOOL_CALL_PROVIDERS, {
        includeSystemPrompt: false,
        grammarToolInputProperties,
        supportsMidConvoSystemMessages: model.compat?.supportsMidConvoSystemMessages ?? false,
        supportsAdditionalTools,
        supportsToolSearch,
        toolOptions: { strict: null, supportsStrictMode, supportsOpenAIGrammarTools },
    });
    const initialSystemMessage = getInitialSystemMessage(context.messages);
    const instructions = initialSystemMessage ? getSystemMessageText(initialSystemMessage) : "";
    const body = {
        model: model.id,
        store: false,
        stream: true,
        instructions: instructions || "You are a helpful assistant.",`;

const SYSTEM_PROMPT_REPLACEMENT = `    const messages = convertResponsesMessages(model, context, CODEX_TOOL_CALL_PROVIDERS, {
        includeSystemPrompt: true,
        grammarToolInputProperties,
        supportsMidConvoSystemMessages: model.compat?.supportsMidConvoSystemMessages ?? false,
        supportsAdditionalTools,
        supportsToolSearch,
        toolOptions: { strict: null, supportsStrictMode, supportsOpenAIGrammarTools },
    });
    // Rubato: keep reusable system prompt in leading developer message (inside input)
    // so GPT-6.2+ models do not append top-level instructions after input uncached.
    const body = {
        model: model.id,
        store: false,
        stream: true,
        instructions: "",`;

const TEMP_NEEDLE = `    if (options?.temperature !== undefined) {
        body.temperature = options.temperature;
    }`;

const TEMP_REPLACEMENT = `    // Rubato: Astra lists temperature/top_p as unsupported — never send it.
    // Other models keep the passthrough below.
    if (options?.temperature !== undefined && !isAstraConfigurationUpdateModel(model)) {
        body.temperature = options.temperature;
    }`;

// 0.86 builds request-level reasoning from `buildCodexReasoning` and adds an `off`
// branch after it, so the old tail anchor is gone. The intent is unchanged: the Astra
// configuration_update marks must be spliced in before the body leaves the builder.
const REASON_NEEDLE = `    else if (model.reasoning && model.thinkingLevelMap?.off !== null) {
        body.reasoning = { effort: model.thinkingLevelMap?.off ?? "none" };
    }
    return body;`;

const REASON_REPLACEMENT = `    else if (model.reasoning && model.thinkingLevelMap?.off !== null) {
        body.reasoning = { effort: model.thinkingLevelMap?.off ?? "none" };
    }
    applyAstraConfigurationUpdate(body, model, cacheSessionId, options?.reasoningEffort);
    return body;`;

// 0.86 passes a normalized transcript here instead of a bare `{ messages: [output] }`.
const WS_NEEDLE = `            const responseItems = convertResponsesMessages(model, normalizeContext({ messages: [output] }), CODEX_TOOL_CALL_PROVIDERS, {
                includeSystemPrompt: false,
                grammarToolInputProperties,
            }).filter((item) => item.type !== "function_call_output" && item.type !== "custom_tool_call_output");`;

const WS_REPLACEMENT = `            const responseItems = convertResponsesMessages(model, { messages: [output] }, CODEX_TOOL_CALL_PROVIDERS, {
                includeSystemPrompt: false,
                preserveThinking: !!fullBody.reasoning,
                preserveTextSignatures: true,
                grammarToolInputProperties,
            }).filter((item) => item.type !== "function_call_output" && item.type !== "custom_tool_call_output");`;

export function patchOpenAiCodexResponsesAstra(source) {
	let next = replaceOnce(source, BUILD_NEEDLE, `${ASTRA_CODEX_PRELUDE}${BUILD_NEEDLE}`, "helpers");
	next = replaceOnce(next, SYSTEM_PROMPT_NEEDLE, SYSTEM_PROMPT_REPLACEMENT, "developer-system-prompt");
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
		`                    if (isSameModel && block.thinkingSignature)
                        return block;
                    // Skip empty thinking blocks, convert others to plain text
                    if (!block.thinking || block.thinking.trim() === "")
                        return [];
                    if (isSameModel)
                        return block;`,
		`                    const hasUsableSignature = typeof block.thinkingSignature === "string" && block.thinkingSignature.trim().length > 0;
                    if (isSameModel && hasUsableSignature && (preserveProviderState || block.thinking.trim() === ""))
                        return block;
                    // Skip empty thinking blocks, convert others to plain text
                    if (!block.thinking || block.thinking.trim() === "")
                        return [];
                    if (isSameModel)
                        return preserveProviderState ? block : [];`,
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
