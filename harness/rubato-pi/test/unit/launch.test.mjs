import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPiArgs, sameNodeBinary } from "../../src/launch.mjs";
import { skillMarkdownBody } from "../../src/system-prompt.mjs";

const promptsRoot = fileURLToPath(new URL("../../../prompts", import.meta.url));
const promptEnv = { RUBATO_PROMPTS_DIR: promptsRoot };
const basePrompt = readFileSync(join(promptsRoot, "base.pi.md"), "utf8").trim();
const coreLead = readFileSync(join(promptsRoot, "core-lead.pi.md"), "utf8").trim();
const coreTeammate = readFileSync(join(promptsRoot, "core-teammate.pi.md"), "utf8").trim();
const voicePrompt = readFileSync(join(promptsRoot, "voice.md"), "utf8").trim();
const dispatchedBody = skillMarkdownBody(
  readFileSync(fileURLToPath(new URL("../../../skills/dispatched/SKILL.md", import.meta.url)), "utf8"),
);
const returnBody = skillMarkdownBody(
  readFileSync(fileURLToPath(new URL("../../../skills/return/SKILL.md", import.meta.url)), "utf8"),
);

test("pi argv replaces the system prompt and lets profile settings choose the default model", () => {
  const args = buildPiArgs(["--mode", "rpc"], { env: promptEnv });
  const promptAt = args.indexOf("--system-prompt");
  assert.ok(promptAt >= 0);
  const prompt = args[promptAt + 1];
  assert.ok(prompt.includes(basePrompt));
  // 생성물이 통째로 argv 에 실렸는지를 본다: 리드 조각과 말투 조각까지.
  assert.ok(prompt.includes(coreLead));
  assert.ok(prompt.trimEnd().endsWith(voicePrompt));
  assert.doesNotMatch(prompt, /## Tool Guidelines/);
  assert.doesNotMatch(prompt, /operating inside pi/);
  assert.doesNotMatch(prompt, /## Rails — fx/);
  assert.doesNotMatch(prompt, /Run `fx models`/);
  assert.doesNotMatch(prompt, /# Dispatching/);
  assert.equal(prompt.includes(dispatchedBody), false);
  assert.equal(prompt.includes(returnBody), false);
  assert.equal(args.includes("--model"), false);
  assert.equal(args.includes("-e"), false);
});

test("member argv gets the teammate prompt", () => {
  const args = buildPiArgs(["--mode", "rpc"], { env: { ...promptEnv, SENPI_TASK_MEMBER: "alpha" } });
  const prompt = args[args.indexOf("--system-prompt") + 1];
  assert.ok(prompt.includes(coreTeammate));
  assert.equal(prompt.includes(coreLead), false);
  assert.doesNotMatch(prompt, /# Dispatching/);
  assert.equal(prompt.includes(dispatchedBody), false);
  assert.equal(prompt.includes(returnBody), false);
});

test("an explicit --model is not overwritten", () => {
  const args = buildPiArgs(["--model", "xai/grok-4.7"]);
  assert.equal(args.filter((token) => token === "--model").length, 1);
  assert.equal(args[args.indexOf("--model") + 1], "xai/grok-4.7");
});

test("resuming a session does not override its persisted model", () => {
  const args = buildPiArgs(["--session", "/tmp/session.jsonl"]);
  assert.equal(args.includes("--model"), false);
  assert.deepEqual(args.slice(-2), ["--session", "/tmp/session.jsonl"]);
});

test("an explicit model still overrides a resumed session", () => {
  const args = buildPiArgs(["--session", "/tmp/session.jsonl", "--model", "xai/grok-4.7"]);
  assert.equal(args.filter((token) => token === "--model").length, 1);
  assert.equal(args[args.indexOf("--model") + 1], "xai/grok-4.7");
});

test("interactive sessions default to fullscreen without overriding explicit modes", () => {
  const interactive = buildPiArgs([]);
  assert.equal(interactive[interactive.indexOf("--tui-mode") + 1], "fullscreen");

  const regular = buildPiArgs(["--tui-mode", "regular"]);
  assert.equal(regular.filter((token) => token === "--tui-mode").length, 1);
  assert.equal(regular[regular.indexOf("--tui-mode") + 1], "regular");

  assert.equal(buildPiArgs(["--mode", "rpc"]).includes("--tui-mode"), false);
  assert.equal(buildPiArgs(["--mode=print"]).includes("--tui-mode"), false);
});

test("print and json sessions inline the dispatched contract; interactive and rpc do not", () => {
  const promptOf = (userArgs) => {
    const args = buildPiArgs(userArgs, { env: promptEnv });
    return args[args.indexOf("--system-prompt") + 1];
  };
  const printed = promptOf(["--print", "hello"]);
  assert.ok(printed.includes(dispatchedBody));
  assert.ok(printed.includes(returnBody));
  assert.match(printed, /This run's detail file:/);

  const json = promptOf(["--mode", "json"]);
  assert.ok(json.includes(dispatchedBody));
  assert.ok(json.includes(returnBody));

  assert.equal(promptOf([]).includes(dispatchedBody), false);
  assert.equal(promptOf([]).includes(returnBody), false);
  assert.equal(promptOf(["--mode", "rpc"]).includes(dispatchedBody), false);
  assert.equal(promptOf(["--mode", "rpc"]).includes(returnBody), false);
});

test("the current process is treated as the same Node the launcher resolved", () => {
  assert.equal(sameNodeBinary(process.execPath), true);
  assert.equal(sameNodeBinary("/not/this/node"), false);
});
