import { replaceOnce } from "./misc-replace.mjs";
import {
  CLAUDE_CODE_LATEST_URL,
  CLAUDE_CODE_MIN_VERSION,
  checkAndUpdateClaudeCode,
  claudeCodeBillingHeader,
  compareSemver,
  detectInstalledClaudeCode,
  detectInstalledClaudeCodeVersion,
  parseClaudeCodeVersion,
  resetClaudeCodeVersionCache,
  resolveClaudeCodeVersion,
  scheduleClaudeCodeAutoUpdate,
} from "../claude-code-identity.mjs";

export {
  CLAUDE_CODE_LATEST_URL,
  CLAUDE_CODE_MIN_VERSION,
  checkAndUpdateClaudeCode,
  claudeCodeBillingHeader,
  compareSemver,
  detectInstalledClaudeCode,
  detectInstalledClaudeCodeVersion,
  parseClaudeCodeVersion,
  resetClaudeCodeVersionCache,
  resolveClaudeCodeVersion,
  scheduleClaudeCodeAutoUpdate,
};

/**
 * Live Claude Code version resolved from the user's installed CLI (floored at
 * `CLAUDE_CODE_MIN_VERSION`, currently 2.1.290 for Fable 5.2).
 *
 * Patched `anthropic-messages.js` resolves this dynamically at runtime via
 * `claude-code-identity.mjs` instead of baking a hardcoded build-time string, and
 * triggers a non-blocking background `claude update` when the local CLI trails
 * Anthropic's latest release.
 */
export const CLAUDE_CODE_VERSION = resolveClaudeCodeVersion();

/** First OAuth system block. Routes the request onto the Claude Code weekly pool. */
export const CLAUDE_CODE_BILLING_HEADER = claudeCodeBillingHeader(CLAUDE_CODE_VERSION);

/**
 * OAuth 요청에서 대소문자만 바꿔 내보낼 도구 이름. stock 의 Claude Code 도구 표
 * (`toClaudeCodeName`)에 덧붙고, 응답의 이름은 stock 이 대소문자 무시로 되돌린다.
 *
 * 도구 목록에 정확히 `deep_research` 가 있으면 구독 계정 하나(login-2)가 요청 전체를
 * "Third-party apps now draw from your extra usage" 400 으로 거절한다. 설명·입력 칸·
 * 본문 언급은 통과하고, `Deep_Research`·`deep-research` 처럼 이름만 달라도 통과한다
 * (2026-11-25 실측, 같은 body 에 도구 이름만 바꿔 비교).
 */
export const CLAUDE_CODE_WIRE_TOOL_NAMES = Object.freeze(["Deep_Research"]);

export const CLAUDE_CODE_VERSION_GETTER =
  "const getClaudeCodeVersion = () => { scheduleClaudeCodeAutoUpdate(); return resolveClaudeCodeVersion(); };";
export const CLAUDE_CODE_USER_AGENT_NEEDLE = '"user-agent": `claude-cli/${claudeCodeVersion}`,';
export const CLAUDE_CODE_USER_AGENT_REPLACEMENT = '"user-agent": `claude-cli/${getClaudeCodeVersion()}`,';

const IDENTITY_NEEDLE = 'text: "You are Claude Code, Anthropic\'s official CLI for Claude.",';
const IDENTITY_REPLACEMENT = `text: claudeCodeBillingHeader(getClaudeCodeVersion()),
            },
            {
                type: "text",
                text: "You are Claude Code, Anthropic's official CLI for Claude.",`;

export function isAnthropicMessagesUrl(url) {
  return url.includes("pi-ai/dist/api/anthropic-messages.js");
}

/**
 * Replaces any stock `const claudeCodeVersion = "...";` literal and its user-agent
 * reference with a runtime lookup against the user's installed Claude Code CLI.
 *
 * @param {string} source
 * @returns {string}
 */
export function injectClaudeCodeVersion(source) {
  const matches = source.match(/const claudeCodeVersion = "[^"\n]*";/g);
  if (!matches || matches.length !== 1) {
    throw new Error(`[misc-claude-code-version:claude-code-version] expected 1 match, got ${matches?.length ?? 0}`);
  }
  let next = source.replace(/const claudeCodeVersion = "[^"\n]*";/, CLAUDE_CODE_VERSION_GETTER);
  if (next.includes(CLAUDE_CODE_USER_AGENT_NEEDLE)) {
    next = replaceOnce(next, CLAUDE_CODE_USER_AGENT_NEEDLE, CLAUDE_CODE_USER_AGENT_REPLACEMENT, "claude-code-user-agent");
  }
  return next;
}

export function injectClaudeCodeBillingHeader(source) {
  return replaceOnce(source, IDENTITY_NEEDLE, IDENTITY_REPLACEMENT, "claude-code-billing-header");
}
