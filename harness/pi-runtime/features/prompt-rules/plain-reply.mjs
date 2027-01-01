import { isCompanionEnv, isCoordinatedChildEnv, isRealUserMessage, messageTextOf } from "./elapsed-time.mjs";

const FILE = /(?<![\w./\\-])(?:[A-Za-z]:)?[\w./\\-]+\.(?:[cm]?[jt]sx?|py|jsonc?|mdx?|css|scss|html|ya?ml|toml|sh|go|rs|java|kt|swift|cpp|cs|sql)\b/gi;
const NAME = /\b(?:[a-z][a-z\d]+(?:[A-Z][a-z\d]+)+|[A-Za-z]\w*_[A-Za-z]\w*)\b|(?<![\w-])--[a-zA-Z][\w-]*/g;
const INLINE = /`([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)+(?:\(\))?|[A-Za-z]\w*\(\)|[a-z]+(?:-[a-z]+)+|(?:timeout|retries|verbose|debug|dryrun|force|port|config|output|enabled|disabled))`/g;
const TECHNICAL = /```|~~~|`[^`\n]+`|(?:파일|경로|코드|함수|변수|메서드|메소드|클래스|옵션|플래그|식별자|명령|커맨드|로그|오류|에러|스택|디프|스크립트|패치|설정\s*키)|\b(?:files?|filenames?|paths?|code|snippets?|functions?|methods?|classes|variables?|identifiers?|options?|flags?|commands?|cli|diffs?|patch(?:es)?|logs?|errors?|stack\s*trace|traceback|exceptions?|scripts?|[a-z]+(?:Error|Exception))\b/i;
const PASTED = /\bE[A-Z]{3,}\b|\b(?:const|let|var|def|import|export)\s+\w+|\b\w+\([^()\n]*\)|=>|^\s*(?:at \S+:\d+|[$>] \S|[+-]{3} )|(?:^|[\s(])(?:[A-Za-z]:[\\/]|(?:~|\.\.?)?\/)[\w./\\-]+|\b[\w-]+\.[a-zA-Z0-9]{1,8}\b/m;

function prose(text) {
  let fence;
  return text.split(/\r?\n/).filter(line => {
    const marker = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && !marker) return true;
    if (!fence) fence = marker[1];
    else if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
    return false;
  }).join("\n")
    .replace(/!?\[[^[\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g, " ")
    .replace(/(?:\b[a-z][\w+.-]{0,30}:\/\/|www\.)[^\s`<>]+/gi, " ");
}

export function rewriteTokens(input, reply) {
  if (!input.trim() || TECHNICAL.test(input) || PASTED.test(input) || input.match(FILE) || input.match(NAME)) return [];
  const text = prose(reply);
  // Consume the whole path / inline expression first: one token can't count
  // again because its basename also happens to be a camelCase identifier.
  const found = new Set();
  const collect = token => {
    if (token.length <= 160) found.add(token);
    return " ";
  };
  text.replace(INLINE, (_, token) => collect(token.replace(/\(\)$/, "")))
    .replace(FILE, collect).replace(NAME, collect);
  return found.size >= 4 ? [...found].slice(0, 6) : [];
}

export function createPlainReplyExtension(env) {
  return pi => {
    if (isCompanionEnv(env) || isCoordinatedChildEnv(env) || env?.RUBATO_PI_ROLE === "teammate") return;
    let pending;
    let aborted = false;
    pi.on("agent_start", () => { pending = undefined; aborted = false; });
    pi.on("session_abort", () => { aborted = true; });
    pi.on("agent_end", (event, ctx) => {
      pending = undefined;
      if (event.aborted || ctx?.signal?.aborted || event.error) return;
      // Pi supplies only this run's new messages. A hidden follow-up (including
      // this rewrite) has no fresh user input and cannot arm another rewrite.
      const messages = event.messages ?? [];
      const user = messages.findLast(isRealUserMessage);
      const answer = messages.at(-1);
      if (!user || answer?.role !== "assistant" || answer.stopReason !== "stop" || answer.errorMessage) return;
      const input = user.role === "custom" ? user.details.text ?? user.content : user.content;
      // ACP can return progress, tool calls and the final reply in one message.
      const content = answer.content;
      const final = Array.isArray(content) ? content.slice(content.findLastIndex(part => part?.type === "toolCall") + 1) : content;
      pending = { input: messageTextOf(input), reply: messageTextOf(final) };
    });
    pi.on("agent_settled", (event, ctx) => {
      const turn = pending;
      pending = undefined;
      if (!turn || aborted || event.aborted || event.error || ctx?.signal?.aborted) return;
      const tokens = rewriteTokens(turn.input, turn.reply);
      if (!tokens.length) return;
      pi.sendMessage({
        customType: "rubato-plain-reply",
        display: false,
        content: `Restate just your previous answer in the user's language. Explain what happens in plain words instead of internal file, function, variable, or flag names like ${JSON.stringify(tokens)}. Keep proper nouns, product or package names, and names needed to distinguish options. Keep all facts and qualifications. Do no new work or tool calls.`,
      }, { triggerTurn: true, deliverAs: "followUp" });
    });
  };
}
