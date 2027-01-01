import assert from "node:assert/strict";
import test from "node:test";
import { createPlainReplyExtension, rewriteTokens } from "./plain-reply.mjs";

const question = "왜 느려졌어?";
const dump = "src/readConfig.ts에서 `loadCache()`가 retry_count랑 --max-time을 읽어.";
const user = { role: "user", content: question };
const answer = { role: "assistant", content: dump, stopReason: "stop" };

test("four distinct names qualify; repeated or nested names do not inflate the count", () => {
  assert.deepEqual(new Set(rewriteTokens("Explain the change", dump)),
    new Set(["src/readConfig.ts", "loadCache", "retry_count", "--max-time"]));
  assert.equal(rewriteTokens(question, "`timeout`, `retries`, `verbose`, `debug`를 바꿨어.").length, 4);
  for (const text of [
    "저장이 끝났어. 캐시를 새로 만들었어.",
    "`cache` `context` `index` `lock` 10 20 30 40 iPhone iPad macOS YouTube",
    "a.js `loadCache` loadCache `loadCache()` retry_count",
    "src/getUser_name.ts --test --test `my.config`",
    "https://example.com/getUser/a.js https://example.org/b.json?retry_count=2 a.md b.css c.py",
  ]) assert.deepEqual(rewriteTokens(question, text), [], text);
});

test("prose excludes fenced code and link labels and destinations", () => {
  for (const text of [
    `정리했어.\n\`\`\`ts\n${dump}\n\`\`\`\n끝.`,
    `~~~\n${dump}\n~~~`,
    `> \`\`\`js\n> ${dump}\n> \`\`\``,
    `![${dump}](src/a.ts) [${dump}](https://example.org/foo(bar).md)`,
  ]) assert.deepEqual(rewriteTokens(question, text), []);
  assert.equal(rewriteTokens(question, `\`\`\`\nignore_me\n\`\`\`\n${dump}`).length, 4);
});

test("the user's technical request or pasted material takes precedence", () => {
  for (const input of [
    "파일 경로 알려줘", "함수 이름은?", "옵션명?", "변수 알려줘", "명령어 줘", "로그 보여줘", "오류가 나",
    "Show paths", "give me code", "which functions?", "variable names?", "list options", "diff please",
    "show the logs", "command?", "TypeError: undefined", "Traceback (most recent call last):",
    "ENOENT", "```js\nx\n```", "~~~\nx", "`debug`", "readConfig", "retry_count", "--quiet",
    "src/app.tsx 고쳐줘", "C:\\src\\lib.py", "photo.png", "/tmp/work", "const x = 1", "print(42)", "at main:10:5",
  ]) assert.deepEqual(rewriteTokens(input, dump), [], input);
});

function fixture(role = "lead") {
  const handlers = {};
  const sent = [];
  createPlainReplyExtension({ RUBATO_PI_ROLE: role })({
    on: (name, handler) => { handlers[name] = handler; },
    sendMessage: (...args) => sent.push(args),
  });
  const emit = (name, event = {}, ctx = {}) => handlers[name]?.(event, ctx);
  function run(messages, end = {}, settled = {}) {
    emit("agent_start");
    emit("agent_end", { messages, ...end });
    emit("agent_settled", settled);
  }
  return { run, sent, emit };
}

test("a hidden rewrite cannot rearm itself, but a fresh user turn can", () => {
  const { run, sent, emit } = fixture();
  run([user, answer]);
  assert.equal(sent.length, 1);
  const [[message, options]] = sent;
  assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
  assert.equal(message.display, false);
  assert.match(message.content, /Keep proper nouns, product or package names/);
  emit("agent_settled");
  run([{ role: "custom", ...message }, answer]);
  run([answer]);
  assert.equal(sent.length, 1);
  run([user, { role: "user", content: "로그는?" }, answer]);
  assert.equal(sent.length, 1);
  run([{ role: "user", content: "로그는?" }, user, answer]);
  assert.equal(sent.length, 2);
});

test("companion sessions never schedule plain-reply rewrites on private monologue", () => {
  const { run, sent } = fixture("companion");
  const channel = { role: "custom", customType: "rubato-session-message", content: "from_user",
    details: { kind: "channel", from: { isUser: true }, text: question } };
  run([{ ...channel, details: { ...channel.details, from: { isUser: false } } }, answer]);
  run([{ ...channel, details: { ...channel.details, text: "코드 보여줘" } }, answer]);
  run([channel, answer]);
  run([user, answer]);
  assert.equal(sent.length, 0, "companion plain text is invisible private monologue and must not trigger rewrite turns");
});

test("internal workers never schedule rewrites", () => {
  for (const role of ["agent", "teammate", "owner", "verifier"]) {
    const { run, sent } = fixture(role);
    run([user, answer]);
    assert.equal(sent.length, 0, role);
  }
});

test("ignore aborts, errors, empty replies, tools and pre-tool progress", () => {
  const { run, sent, emit } = fixture();
  for (const stopReason of ["aborted", "error", "length", "toolUse"]) run([user, { ...answer, stopReason }]);
  for (const flag of [{ aborted: true }, { error: "failed" }]) {
    run([user, answer], flag);
    run([user, answer], {}, flag);
  }
  emit("agent_end", { messages: [user, answer] });
  emit("session_abort");
  emit("agent_settled");
  run([user, answer, { role: "toolResult", content: dump }]);
  const tool = { type: "toolCall", name: "read", arguments: { path: dump } };
  for (const content of ["", " ", [], [tool], [{ type: "thinking", thinking: dump }],
    [{ type: "text", text: dump }, tool, { type: "text", text: "끝났어." }]]) {
    run([user, { ...answer, content }]);
  }
  assert.equal(sent.length, 0);
  run([user, { ...answer, content: [tool, { type: "text", text: dump }] }]);
  assert.equal(sent.length, 1);
});
