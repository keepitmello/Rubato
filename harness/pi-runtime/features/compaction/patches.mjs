import {
  ANTHROPIC_SERVER_COMPACTION_ADAPTER_MARKER,
  ANTHROPIC_SERVER_COMPACTION_MODEL_IDS,
  serverCompactionMarkerStatement,
} from "./anthropic-server-compaction.mjs";
import {
  CLAUDE_CODE_USER_AGENT_NEEDLE,
  CLAUDE_CODE_USER_AGENT_REPLACEMENT,
  CLAUDE_CODE_VERSION_GETTER,
  CLAUDE_CODE_WIRE_TOOL_NAMES,
} from "../../../rubato-pi/src/transforms/misc-claude-code-version.mjs";

const PACKAGE_AGENT = "@earendil-works/pi-coding-agent";
const PACKAGE_AI = "@earendil-works/pi-ai";
import { PI_VERSION as PACKAGE_VERSION } from "../../pi-version.mjs";

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1) throw new Error(`[compaction:${label}] expected anchor is missing`);
  if (source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`[compaction:${label}] expected anchor is ambiguous`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function replaceOncePattern(source, pattern, after, label) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length === 0) throw new Error(`[compaction:${label}] expected anchor is missing`);
  if (matches.length > 1) throw new Error(`[compaction:${label}] expected anchor is ambiguous`);
  const [match] = matches;
  return source.slice(0, match.index) + after + source.slice(match.index + match[0].length);
}

function unpatched(source, marker, label) {
  if (source.includes(marker)) {
    throw new Error(`[compaction:${label}] expected pristine feature seam`);
  }
}

function replaceConstTemplate(source, constName, nextBody, label) {
  const startNeedle = "const " + constName + " = `";
  const start = source.indexOf(startNeedle);
  if (start === -1) throw new Error("[compaction:" + label + "] expected " + constName + " template");
  const end = source.indexOf("`;", start + startNeedle.length);
  if (end === -1) throw new Error("[compaction:" + label + "] expected " + constName + " terminator");
  if (source.indexOf(startNeedle, start + startNeedle.length) !== -1) {
    throw new Error("[compaction:" + label + "] " + constName + " template is ambiguous");
  }
  return source.slice(0, start) + startNeedle + nextBody + "`;" + source.slice(end + 2);
}

const GUIDANCE_IMPORT = 'import { COMPACTION_BRIEFING_GUIDANCE } from "../../rubato-features/compaction/guidance.mjs";';
const THRESHOLD_IMPORT = `import { resolveClientCompactionThresholdRatio } from "../../rubato-features/compaction/threshold.mjs";
import { usesAcpHistory } from "../../rubato-features/compaction/request-budget.mjs";`;
const PARAMS_IMPORT = 'import { applyAnthropicServerCompactionParams } from "../rubato-features/compaction/anthropic-server-compaction-wire.mjs";';
const CLAUDE_IDENTITY_IMPORT = 'import { claudeCodeBillingHeader, resolveClaudeCodeVersion, scheduleClaudeCodeAutoUpdate } from "../rubato-features/compaction/claude-code-identity.mjs";';

export function patchCompactionPromptsAndThreshold(source) {
  unpatched(source, GUIDANCE_IMPORT, "compaction-js");
  let next = replaceOnce(
    source,
    'import { computeFileLists, createFileOps, extractFileOpsFromMessage, formatFileOperations, SUMMARIZATION_SYSTEM_PROMPT, serializeConversation, } from "./utils.js";',
    'import { computeFileLists, createFileOps, extractFileOpsFromMessage, formatFileOperations, SUMMARIZATION_SYSTEM_PROMPT, serializeConversation, } from "./utils.js";\n' + GUIDANCE_IMPORT + "\n" + THRESHOLD_IMPORT,
    "compaction-imports",
  );
  // Pi journals provider-executed results after the assistant message even though
  // ACP's final usage already includes them. Keep estimating unpaired/new inputs.
  next = replaceOnce(
    next,
    `    let trailingTokens = 0;
    for (let i = usageInfo.index + 1; i < messages.length; i++) {
        trailingTokens += estimateTokens(messages[i]);`,
    `    let trailingTokens = 0;
    const reply = messages[usageInfo.index];
    const counted = usesAcpHistory(reply.api) && usageTokens > 0
        ? new Set(reply.content.filter(b => b.type === "toolCall" && b.id).map(b => b.id))
        : null;
    for (let i = usageInfo.index + 1; i < messages.length; i++) {
        if (messages[i].role === "toolResult" && counted?.delete(messages[i].toolCallId)) continue;
        trailingTokens += estimateTokens(messages[i]);`,
    "acp-final-usage",
  );
  next = replaceConstTemplate(
    next,
    "SUMMARIZATION_PROMPT",
    "The messages above are a conversation to summarize.\n\n${COMPACTION_BRIEFING_GUIDANCE}",
    "summarization-prompt",
  );
  next = replaceConstTemplate(
    next,
    "UPDATE_SUMMARIZATION_INSTRUCTIONS",
    "Write a single updated briefing that merges the previous briefing with the new messages. Nothing from the previous briefing that the guidance below asks to preserve may be dropped.\n\n${COMPACTION_BRIEFING_GUIDANCE}",
    "update-instructions",
  );
  next = replaceOnce(
    next,
    "export function shouldCompact(contextTokens, contextWindow, settings) {\n    if (!settings.enabled)\n        return false;\n    return contextTokens > contextWindow - settings.reserveTokens;\n}",
    "export function shouldCompact(contextTokens, contextWindow, settings) {\n    if (!settings.enabled)\n        return false;\n    if (!(contextWindow > 0)) return false;\n    const ratio = resolveClientCompactionThresholdRatio({ model: settings.model, settings });\n    return contextTokens >= Math.floor(contextWindow * ratio);\n}",
    "should-compact-ratio",
  );
  next = replaceOnce(
    next,
    "    const llmMessages = convertToLlm(currentMessages);",
    "    const llmMessages = convertToLlm(model?.provider === \"cursor\"\n        ? currentMessages.map((msg) => msg.role === \"assistant\" && Array.isArray(msg.content)\n            ? { ...msg, content: msg.content.filter((block) => block.type !== \"thinking\") }\n            : msg)\n        : currentMessages);",
    "strip-cursor-thinking",
  );
  next = replaceOnce(
    next,
    "    if (response.content.some((block) => block.type === \"toolCall\")) {\n        throw new Error(\"Summarization attempted to call a tool\");\n    }",
    "    if (response.content.some((block) => block.type === \"toolCall\")) {\n        const retried = await completeSummarization(model, buildSummarizationContext(promptText), completionOptions, streamFn, retry, callbacks);\n        if (retried.content.some((block) => block.type === \"toolCall\")) {\n            const budget = Math.min(20000, Math.max(2000, Math.floor(maxTokens * 3)));\n            const marker = \"[Automatic compaction summary unavailable: the summarization request returned a tool call instead of text, twice in a row. Preserving bounded raw context below instead of losing this segment.]\";\n            const body = conversationText.length <= budget ? conversationText : `${conversationText.slice(0, Math.floor((budget - 24) / 2))}\\n\\n[... elided ...]\\n\\n${conversationText.slice(conversationText.length - Math.floor((budget - 24) / 2))}`;\n            return { text: `${marker}\\n\\n<conversation-excerpt>\\n${body}\\n</conversation-excerpt>`, usage: retried.usage };\n        }\n        const textContent = contentText(retried.content);\n        return { text: textContent, usage: retried.usage };\n    }",
    "summary-toolcall-fallback",
  );
  return replaceOnce(
    next,
    "    if (response.content.some((block) => block.type === \"toolCall\")) {\n        throw new Error(\"Turn prefix summarization attempted to call a tool\");\n    }",
    "    if (response.content.some((block) => block.type === \"toolCall\")) {\n        const retried = await completeSummarization(model, buildSummarizationContext(promptText), createSummarizationOptions(model, maxTokens, apiKey, headers, env, signal, thinkingLevel, sessionId), streamFn, retry, callbacks);\n        if (retried.content.some((block) => block.type === \"toolCall\")) {\n            const budget = Math.min(20000, Math.max(2000, Math.floor(maxTokens * 3)));\n            const marker = \"[Automatic turn-prefix summary unavailable: the summarization request returned a tool call instead of text, twice in a row. The retained suffix below is authoritative; preserving a bounded raw excerpt of the discarded prefix instead of losing it.]\";\n            const body = conversationText.length <= budget ? conversationText : `${conversationText.slice(0, Math.floor((budget - 24) / 2))}\\n\\n[... elided ...]\\n\\n${conversationText.slice(conversationText.length - Math.floor((budget - 24) / 2))}`;\n            return { text: `${marker}\\n\\n<turn-prefix-excerpt>\\n${body}\\n</turn-prefix-excerpt>`, usage: retried.usage };\n        }\n        return { text: contentText(retried.content), usage: retried.usage };\n    }",
    "turn-prefix-toolcall-fallback",
  );
}

export function patchSettingsCompactionKeys(source) {
  return replaceOnce(
    source,
    "    getCompactionSettings(model) {\n        return {\n            enabled: this.getCompactionEnabled(),\n            reserveTokens: this.getCompactionReserveTokens(model),\n            keepRecentTokens: this.getCompactionKeepRecentTokens(model),\n        };\n    }",
    "    getCompactionSettings(model) {\n        return {\n            enabled: this.getCompactionEnabled(),\n            reserveTokens: this.getCompactionReserveTokens(model),\n            keepRecentTokens: this.getCompactionKeepRecentTokens(model),\n            model,\n            thresholdRatio: this.settings.compaction?.thresholdRatio,\n            models: this.settings.compaction?.models ?? this.settings.compaction?.thresholdByModel,\n        };\n    }",
    "settings-threshold-keys",
  );
}

export function patchAnthropicMessagesServerCompaction(source) {
  unpatched(source, PARAMS_IMPORT, "anthropic-messages");
  // 1.0.1 imports the SDK as `import Anthropic, {} from ...` (type-only names erased).
  let next = replaceOnce(
    source,
    'import Anthropic, {} from "@anthropic-ai/sdk";',
    'import Anthropic, {} from "@anthropic-ai/sdk";\n' + PARAMS_IMPORT + "\n" + CLAUDE_IDENTITY_IMPORT,
    "anthropic-import",
  );
  // Claude Code 신원(버전·billing header)은 빌드 시점에 리터럴로 고정하지 않고,
  // 각 사용자 기기에 설치된 공식 Claude Code CLI 버전을 런타임에 읽어 쓴다
  // (`rubato-pi/src/claude-code-identity.mjs`, 하한 CLAUDE_CODE_MIN_VERSION).
  // 로컬 CLI 가 최신보다 뒤처져 있으면 백그라운드에서 `claude update` 를 실행해
  // 다음 요청부터 최신 버전을 보내도록 갱신한다.
  next = replaceOncePattern(
    next,
    /const claudeCodeVersion = "[^"\n]*";/g,
    CLAUDE_CODE_VERSION_GETTER,
    "claude-code-version",
  );
  next = replaceOnce(
    next,
    CLAUDE_CODE_USER_AGENT_NEEDLE,
    CLAUDE_CODE_USER_AGENT_REPLACEMENT,
    "claude-code-user-agent",
  );
  next = replaceOnce(
    next,
    'text: "You are Claude Code, Anthropic\'s official CLI for Claude.",',
    `text: claudeCodeBillingHeader(getClaudeCodeVersion()),\n            },\n            {\n                type: "text",\n                text: "You are Claude Code, Anthropic's official CLI for Claude.",`,
    "claude-code-billing-header",
  );
  next = replaceOnce(
    next,
    '    "WebSearch",\n];',
    `    "WebSearch",\n${CLAUDE_CODE_WIRE_TOOL_NAMES.map((name) => `    ${JSON.stringify(name)},\n`).join("")}];`,
    "claude-code-wire-tool-names",
  );
  next = replaceOnce(
    next,
    "    if (allowedFallbackModels && allowedFallbackModels.length > 0) {\n        params.fallbacks = allowedFallbackModels.map((fallback) => ({ model: fallback.model }));\n    }\n    return params;\n}",
    "    if (allowedFallbackModels && allowedFallbackModels.length > 0) {\n        params.fallbacks = allowedFallbackModels.map((fallback) => ({ model: fallback.model }));\n    }\n    return applyAnthropicServerCompactionParams(params, model);\n}",
    "anthropic-params",
  );
  const nativeElse = `                    else {
                        const block = {
                            type: "providerNative",
                            subtype: event.content_block.type,
                            raw: event.content_block,
                            index: event.index,
                        };
                        output.content.push(block);
                    }`;
  // Compaction-only staging is legitimate: without the media-tools native
  // adapter there is no providerNative lane to extend, so the params seam is
  // the whole job. Anything past this point must land, and replaceOnce says so
  // out loud - a silently skipped adapter is how server compaction stayed off
  // on stock 0.85.1 after upstream moved the helper insertion point.
  if (!next.includes(nativeElse)) {
    return next;
  }
  const modelIdsLiteral = JSON.stringify([...ANTHROPIC_SERVER_COMPACTION_MODEL_IDS]);
  next = replaceOnce(
    next,
    "    return paired;\n}\n",
    `    return paired;
}
function applyAnthropicCompactionUsage(usage, rawUsage) {
    const iterations = rawUsage?.iterations;
    if (!Array.isArray(iterations))
        return;
    const compaction = iterations.find((it) => it && it.type === "compaction");
    if (!compaction) {
        delete usage.compaction;
        return;
    }
    usage.compaction = {
        input: compaction.input_tokens || 0,
        output: compaction.output_tokens || 0,
        cacheRead: compaction.cache_read_input_tokens || 0,
        cacheWrite: compaction.cache_creation_input_tokens || 0,
        cacheWrite1h: compaction.cache_creation?.ephemeral_1h_input_tokens || 0,
    };
}
const ANTHROPIC_SERVER_COMPACTION_MODEL_IDS = new Set(${modelIdsLiteral});
function supportsAnthropicServerCompactionModel(model) {
    return model?.provider === "anthropic" && ANTHROPIC_SERVER_COMPACTION_MODEL_IDS.has(model.id);
}
function addAnthropicCompactionCost(model, usage) {
    const compaction = usage.compaction;
    if (!compaction)
        return;
    const extra = {
        input: compaction.input,
        output: compaction.output,
        cacheRead: compaction.cacheRead,
        cacheWrite: compaction.cacheWrite,
        cacheWrite1h: compaction.cacheWrite1h || 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    calculateCost(model, extra);
    usage.cost.input += extra.cost.input;
    usage.cost.output += extra.cost.output;
    usage.cost.cacheRead += extra.cost.cacheRead;
    usage.cost.cacheWrite += extra.cost.cacheWrite;
    usage.cost.total += extra.cost.total;
}
function lastReplayableAnthropicCompactionCut(messages, model) {
    if (!Array.isArray(messages) || !supportsAnthropicServerCompactionModel(model))
        return undefined;
    for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
        const msg = messages[messageIndex];
        if (msg.role !== "assistant" || !Array.isArray(msg.content))
            continue;
        if (msg.provider !== model.provider || msg.api !== model.api)
            continue;
        for (let blockIndex = msg.content.length - 1; blockIndex >= 0; blockIndex--) {
            const block = msg.content[blockIndex];
            if (block?.type !== "providerNative" || block.subtype !== "compaction")
                continue;
            const raw = block.raw;
            if (!raw || typeof raw !== "object" || raw.type !== "compaction")
                continue;
            if (typeof raw.content !== "string" || raw.content.length === 0)
                continue;
            return { messageIndex, blockIndex };
        }
    }
    return undefined;
}
function shouldOmitThinkingBeforeCompaction(cut, messageIndex, blockIndex) {
    return !!cut && (messageIndex < cut.messageIndex || (messageIndex === cut.messageIndex && blockIndex < cut.blockIndex));
}
`,
    "anthropic-compaction-helpers",
  );
  next = replaceOnce(
    next,
    `                    else {
                        const block = {
                            type: "providerNative",
                            subtype: event.content_block.type,
                            raw: event.content_block,
                            index: event.index,
                        };
                        output.content.push(block);
                    }`,
    `                    else if (event.content_block.type === "compaction") {
                        const startContent = event.content_block.content;
                        const block = {
                            type: "providerNative",
                            subtype: "compaction",
                            raw: {
                                type: "compaction",
                                content: typeof startContent === "string" || startContent === null ? startContent : null,
                            },
                            index: event.index,
                        };
                        output.content.push(block);
                    }
                    else {
                        const block = {
                            type: "providerNative",
                            subtype: event.content_block.type,
                            raw: event.content_block,
                            index: event.index,
                        };
                        output.content.push(block);
                    }`,
    "anthropic-compaction-start",
  );
  next = replaceOnce(
    next,
    `                    else if (event.delta.type === "signature_delta") {
                        const index = blocks.findIndex((b) => b.index === event.index);
                        const block = blocks[index];
                        if (block && block.type === "thinking") {
                            block.thinkingSignature = block.thinkingSignature || "";
                            block.thinkingSignature += event.delta.signature;
                        }
                    }`,
    `                    else if (event.delta.type === "signature_delta") {
                        const index = blocks.findIndex((b) => b.index === event.index);
                        const block = blocks[index];
                        if (block && block.type === "thinking") {
                            block.thinkingSignature = block.thinkingSignature || "";
                            block.thinkingSignature += event.delta.signature;
                        }
                    }
                    else if (event.delta.type === "compaction_delta") {
                        const index = blocks.findIndex((b) => b.index === event.index);
                        const block = blocks[index];
                        if (block && block.type === "providerNative" && block.subtype === "compaction" && block.raw && typeof block.raw === "object") {
                            block.raw.content = event.delta.content ?? event.delta.summary ?? block.raw.content;
                        }
                    }`,
    "anthropic-compaction-delta",
  );
  next = replaceOnce(
    next,
    `                    output.usage.cacheWrite1h = event.message.usage.cache_creation?.ephemeral_1h_input_tokens || 0;
                    // Anthropic doesn't provide total_tokens, compute from components
                    output.usage.totalTokens =
                        output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
                    calculateCost(usageModel, output.usage);`,
    `                    output.usage.cacheWrite1h = event.message.usage.cache_creation?.ephemeral_1h_input_tokens || 0;
                    // Anthropic doesn't provide total_tokens, compute from components
                    output.usage.totalTokens =
                        output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
                    applyAnthropicCompactionUsage(output.usage, event.message.usage);
                    calculateCost(usageModel, output.usage);
                    addAnthropicCompactionCost(usageModel, output.usage);`,
    "anthropic-compaction-start-usage",
  );
  next = replaceOnce(
    next,
    `                        if (thinkingTokens != null) {
                            output.usage.reasoning = thinkingTokens;
                        }
                    }
                    // Anthropic doesn't provide total_tokens, compute from components
                    output.usage.totalTokens =
                        output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
                    calculateCost(usageModel, output.usage);`,
    `                        if (thinkingTokens != null) {
                            output.usage.reasoning = thinkingTokens;
                        }
                    }
                    // Anthropic doesn't provide total_tokens, compute from components
                    output.usage.totalTokens =
                        output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
                    applyAnthropicCompactionUsage(output.usage, event.usage);
                    calculateCost(usageModel, output.usage);
                    addAnthropicCompactionCost(usageModel, output.usage);`,
    "anthropic-compaction-delta-usage",
  );
  next = replaceOnce(
    next,
    `    for (let i = 0; i < transformedMessages.length; i++) {
        const msg = transformedMessages[i];`,
    `    const compactionCut = lastReplayableAnthropicCompactionCut(transformedMessages, model);
    for (let i = 0; i < transformedMessages.length; i++) {
        const msg = transformedMessages[i];`,
    "anthropic-compaction-cut",
  );
  next = replaceOnce(
    next,
    `            const pairedNativeIds = pairedAnthropicNativeIds(msg.content);
            for (const block of msg.content) {
                if (block.type === "text") {`,
    `            const pairedNativeIds = pairedAnthropicNativeIds(msg.content);
            for (let blockIndex = 0; blockIndex < msg.content.length; blockIndex++) {
                const block = msg.content[blockIndex];
                if (block.type === "text") {`,
    "anthropic-compaction-block-index",
  );
  next = replaceOnce(
    next,
    `                else if (block.type === "thinking") {
                    // Redacted thinking: pass the opaque payload back as redacted_thinking`,
    `                else if (block.type === "thinking") {
                    // Fable 5.1: 최신 compaction 이전 thinking/redacted_thinking 은 재전송하면 400.
                    if (shouldOmitThinkingBeforeCompaction(compactionCut, i, blockIndex))
                        continue;
                    // Redacted thinking: pass the opaque payload back as redacted_thinking`,
    "anthropic-compaction-omit-thinking",
  );
  next = replaceOnce(
    next,
    `                else if (block.type === "providerNative") {
                    const raw = block.raw;
                    if (model &&`,
    `                else if (block.type === "providerNative") {
                    const raw = block.raw;
                    if (block.subtype === "compaction" && raw && typeof raw === "object" && raw.type === "compaction") {
                        const content = raw.content;
                        if (typeof content === "string" && content.length > 0 &&
                            model && msg.provider === model.provider && msg.api === model.api &&
                            supportsAnthropicServerCompactionModel(model)) {
                            blocks.push({ type: "compaction", content });
                        }
                    }
                    // Only the head of media-tools' replay guard is matched:
                    // its condition keeps growing (web-search replay, e12ce4f2e)
                    // and copying the whole thing here made this patch stale.
                    else if (model &&`,
    "anthropic-compaction-replay",
  );
  return next + serverCompactionMarkerStatement(ANTHROPIC_SERVER_COMPACTION_ADAPTER_MARKER);
}

function patch(packageName, path, preimageSha256, apply, id) {
  return Object.freeze({
    id,
    packageName,
    version: PACKAGE_VERSION,
    path,
    preimageSha256,
    apply,
  });
}

export const patches = Object.freeze([
  patch(PACKAGE_AGENT, "dist/core/compaction/compaction.js", "573f0321e9a93a4e8dca8c327f6459082ac438d1bc8b6c3c171d90894dd1543c", patchCompactionPromptsAndThreshold, "compaction:prompts-threshold"),
  patch(PACKAGE_AGENT, "dist/core/settings-manager.js", "b3a424ac1af9bd0c380796f9e5d812e2c61755ed3b31dd39982a57bbe0d5a391", patchSettingsCompactionKeys, "compaction:settings-threshold-keys"),
  patch(PACKAGE_AI, "dist/api/anthropic-messages.js", "beb7ec1ad646151f73ee0199c2b30b944d4066e9ba0fa47421aa446ab3d7ec96", patchAnthropicMessagesServerCompaction, "compaction:anthropic-server-params"),
]);

export default patches;
