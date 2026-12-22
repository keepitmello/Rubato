import assert from "node:assert/strict";
import test from "node:test";
import {
  CLAUDE_CODE_MIN_VERSION,
  CLAUDE_CODE_USER_AGENT_REPLACEMENT,
  CLAUDE_CODE_VERSION_GETTER,
  checkAndUpdateClaudeCode,
  claudeCodeBillingHeader,
  compareSemver,
  injectClaudeCodeBillingHeader,
  injectClaudeCodeVersion,
  parseClaudeCodeVersion,
  resetClaudeCodeVersionCache,
  resolveClaudeCodeVersion,
  scheduleClaudeCodeAutoUpdate,
} from "../../src/transforms/misc-claude-code-version.mjs";

test("Claude Code dynamic version getter, user-agent, and billing header are injected once", () => {
  const source = [
    'const claudeCodeVersion = "2.1.251";',
    '    "user-agent": `claude-cli/${claudeCodeVersion}`,',
    "    if (isOAuthToken) {",
    "        params.system = [",
    "            {",
    '                type: "text",',
    '                text: "You are Claude Code, Anthropic\'s official CLI for Claude.",',
    "            },",
    "        ];",
    "    }",
  ].join("\n");

  const next = injectClaudeCodeBillingHeader(injectClaudeCodeVersion(source));
  assert.equal(next.includes(CLAUDE_CODE_VERSION_GETTER), true);
  assert.equal(next.includes(CLAUDE_CODE_USER_AGENT_REPLACEMENT), true);
  assert.equal(next.includes("claudeCodeBillingHeader(getClaudeCodeVersion())"), true);
  assert.equal(next.includes("2.1.251"), false);
  assert.equal(next.split("You are Claude Code, Anthropic's official CLI for Claude.").length, 2);
  assert.ok(next.indexOf("claudeCodeBillingHeader(getClaudeCodeVersion())") < next.indexOf("You are Claude Code"));
});

test("resolveClaudeCodeVersion prefers installed local CLI when >= floor and falls back to floor otherwise", () => {
  assert.equal(parseClaudeCodeVersion("2.1.334 (Claude Code)\n"), "2.1.334");
  assert.equal(parseClaudeCodeVersion("not a version"), null);
  assert.equal(CLAUDE_CODE_MIN_VERSION, "2.1.354");
  assert.ok(compareSemver("2.1.355", CLAUDE_CODE_MIN_VERSION) > 0);
  assert.ok(compareSemver("2.1.280", CLAUDE_CODE_MIN_VERSION) < 0);

  assert.equal(
    resolveClaudeCodeVersion({ detect: () => "2.1.355" }),
    "2.1.355",
  );
  assert.equal(
    resolveClaudeCodeVersion({ detect: () => "2.1.353" }),
    CLAUDE_CODE_MIN_VERSION,
  );
  assert.equal(
    resolveClaudeCodeVersion({ detect: () => null }),
    CLAUDE_CODE_MIN_VERSION,
  );
  assert.equal(
    claudeCodeBillingHeader("2.1.346"),
    "x-anthropic-billing-header: cc_version=2.1.346; cc_entrypoint=cli;",
  );
});

test("checkAndUpdateClaudeCode runs update when installed < latest and skips when already up to date", async () => {
  resetClaudeCodeVersionCache();
  let installed = "2.1.334";
  let updateCalls = 0;
  const updated = await checkAndUpdateClaudeCode({
    detect: () => ({ command: "/usr/local/bin/claude", version: installed }),
    fetchImpl: async () => new Response("2.1.346\n", { status: 200 }),
    runUpdate: async (cmd) => {
      updateCalls++;
      assert.equal(cmd, "/usr/local/bin/claude");
      installed = "2.1.346";
      return { ok: true };
    },
    onWarn: () => { throw new Error("must not warn on successful update"); },
  });
  assert.deepEqual(updated, {
    status: "updated",
    previous: "2.1.334",
    current: "2.1.346",
    latest: "2.1.346",
  });
  assert.equal(updateCalls, 1);

  // Already on latest: never triggers update.
  const current = await checkAndUpdateClaudeCode({
    detect: () => ({ command: "/usr/local/bin/claude", version: "2.1.346" }),
    fetchImpl: async () => new Response("2.1.346\n", { status: 200 }),
    runUpdate: async () => { throw new Error("must not update when already latest"); },
  });
  assert.deepEqual(current, { status: "up_to_date", installed: "2.1.346", latest: "2.1.346" });

  // Update failure warns once and returns update_failed cleanly.
  const warnings = [];
  const failed = await checkAndUpdateClaudeCode({
    detect: () => ({ command: "claude", version: "2.1.300" }),
    fetchImpl: async () => new Response("2.1.346\n", { status: 200 }),
    runUpdate: async () => ({ ok: false, error: "exit 1" }),
    onWarn: (msg) => warnings.push(msg),
  });
  assert.equal(failed.status, "update_failed");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /claude update/);
  resetClaudeCodeVersionCache();
});

test("scheduleClaudeCodeAutoUpdate stays inactive under test/disabled env and throttles repeat runs", async () => {
  resetClaudeCodeVersionCache();
  assert.equal(scheduleClaudeCodeAutoUpdate({ env: { RUBATO_CLAUDE_AUTO_UPDATE: "0" } }), null);
  assert.equal(scheduleClaudeCodeAutoUpdate({ env: { NODE_TEST_CONTEXT: "child-v8" } }), null);

  let checks = 0;
  let now = 1_000_000;
  const pending = scheduleClaudeCodeAutoUpdate({
    force: true,
    now: () => now,
    detect: () => ({ command: "claude", version: "2.1.346" }),
    fetchImpl: async () => { checks++; return new Response("2.1.346", { status: 200 }); },
  });
  assert.ok(pending);
  await pending;
  assert.equal(checks, 1);

  // Within interval: skipped.
  assert.equal(scheduleClaudeCodeAutoUpdate({ env: {}, now: () => now + 60_000 }), null);
  assert.equal(checks, 1);
  resetClaudeCodeVersionCache();
});
