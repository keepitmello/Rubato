import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { GEMINI_TASK_RUNNER } from "./src/research/jobs.mjs";

// A fake `defaults` prints a Gemini.app preferences plist, and a fake bridge answers.
function harness({ level, bridge: bridgeStatus = "ok" }) {
	const dir = mkdtempSync(join(tmpdir(), "gemini-task-run-"));
	const plist = level === undefined ? "" :
		`<key>user1_remy_com.google.Gemini.selectedThinkingLevel</key>\n<integer>${level}</integer>\n` +
		"<key>user1_com.google.Gemini.selectedThinkingLevel</key>\n<integer>4</integer>\n";
	const defaults = join(dir, "defaults");
	writeFileSync(defaults, `#!/bin/sh\ncat <<'PLIST'\n<plist><dict>\n${plist}</dict></plist>\nPLIST\n`);
	const bridge = join(dir, "gemini-task-bridge");
	writeFileSync(bridge, `#!/bin/sh
case "$1" in
  pair) case "$2" in
    list) echo '{"pairs":[]}' ;;
    init) echo '{"ok":true,"pair":{"pairId":"rt_test"}}' ;;
  esac ;;
  send) if [ "${bridgeStatus}" = ok ]; then echo '{"ok":true,"completed":true,"taskId":"t-1","status":"sent","message":"done"}'; else echo '{"ok":false,"taskId":"t-2","status":"needs_attention"}'; exit 1; fi ;;
esac
`);
	chmodSync(defaults, 0o755);
	chmodSync(bridge, 0o755);
	const log = join(dir, "gemini-task.jsonl");
	const run = (...args) => spawnSync(process.execPath, [GEMINI_TASK_RUNNER, ...args], {
		encoding: "utf8",
		env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GEMINI_TASK_BRIDGE_BIN: bridge, RUBATO_GEMINI_TASK_LOG: log },
	});
	const lines = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
	return { run, lines };
}

test("a Task run logs the app's Task thinking level setting", () => {
	const { run, lines } = harness({ level: 1 });
	const result = run("--model", "carbon", "--prompt", "hello");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(JSON.parse(result.stdout).effortSetting, "low");
	const [line] = lines();
	assert.equal(line.effortSetting, "low");
	assert.equal(line.model, "carbon");
	assert.equal(line.ok, true);
	assert.equal(line.promptChars, 5);
});

test("the effort comes from the Task key, not the Chat key, and maps medium and high", () => {
	for (const [level, effort] of [[4, "medium"], [2, "high"]]) {
		const { run } = harness({ level });
		assert.equal(JSON.parse(run("--prompt", "x").stdout).effortSetting, effort);
	}
});

test("no stored level means the app default, Low", () => {
	const { run } = harness({});
	assert.equal(JSON.parse(run("--prompt", "x").stdout).effortSetting, "low");
});

test("a run that needs attention still logs its effort setting and reason", () => {
	const { run, lines } = harness({ level: 1, bridge: "attention" });
	const result = run("--prompt", "x");
	assert.equal(result.status, 1);
	const [line] = lines();
	assert.equal(line.ok, false);
	assert.equal(line.status, "needs_attention");
	assert.equal(line.effortSetting, "low");
});

test("CLI output shows the effort next to the pair and task", () => {
	const { run } = harness({ level: 1 });
	const result = run("--cli", "--prompt", "x");
	assert.match(result.stderr, /effort setting: low/);
	assert.equal(result.stdout.trim(), "done");
});
