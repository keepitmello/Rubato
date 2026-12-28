import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  AGY_USAGE_FAILURE_MAX_AGE_MS,
  AGY_USAGE_MAX_AGE_MS,
  agyUsageAccountKey,
  agyUsageWindows,
  forgetAgyUsage,
  readAgyUsage,
} from "../overlay/apps/server/src/provider/agyUsage.mjs";

const scratch = mkdtempSync(join(tmpdir(), "agy-usage-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const NOW = Date.parse("2026-12-08T15:30:00Z");

// Real `agy usage --json` output from agy 1.5.26 (description text trimmed).
const OUTPUT = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t45%\t2026-12-13T05:06:08Z\n",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", description: "You have used some of your weekly limit.", window: "weekly", remaining_fraction: 0.4536688029766083, reset_time: "2026-12-13T05:06:08Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "2026-12-08T20:22:22Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.5, reset_time: "1970-01-01T00:00:00Z" },
          ],
        },
      ],
    },
  },
});

let profiles = 0;
function profile({ signedIn = true } = {}) {
  const dir = join(scratch, `profile-${profiles++}`);
  mkdirSync(join(dir, "antigravity-acp"), { recursive: true });
  if (signedIn) writeFileSync(join(dir, "antigravity-acp", "antigravity-oauth-token"), '{"token":"original"}');
  return dir;
}

function fakeRun(result = { code: 0, stdout: OUTPUT, stderr: "" }) {
  const calls = [];
  const run = async (executable, args, env) => {
    calls.push({ executable, args, env, token: readTokenUnder(env.HOME) });
    return typeof result === "function" ? result(calls.length) : result;
  };
  return { run, calls };
}

function readTokenUnder(home) {
  const file = join(home ?? "", ".gemini", "antigravity-cli", "antigravity-oauth-token");
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

test("agy usage output becomes the usage page's windows", () => {
  assert.deepEqual(agyUsageWindows(OUTPUT), [
    { id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: (1 - 0.4536688029766083) * 100, resetsAt: "2026-12-13T05:06:08.000Z", windowDurationMins: 10080 },
    // A full bucket nobody has touched has no reset yet.
    { id: "gemini-5h", label: "Gemini · 5-hour", kind: "session", usedPercent: 0, windowDurationMins: 300 },
    // The epoch is not a reset time.
    { id: "3p-weekly", label: "Claude & GPT (shared) · Weekly", kind: "weekly", usedPercent: 50, windowDurationMins: 10080 },
  ]);
  assert.throws(() => agyUsageWindows(JSON.stringify({ status: "ERROR", response: "quota unavailable" })), /quota unavailable/);
});

test("a profile is read by agy itself, from a copy of its sign-in under a private HOME", async () => {
  const dir = profile();
  const { run, calls } = fakeRun();
  const usage = await readAgyUsage({ executable: "/opt/agy", profileDirectory: dir, env: { PATH: "/bin", GEMINI_HOME: "/elsewhere" }, now: () => NOW, run });
  assert.equal(usage.checkedAt, new Date(NOW).toISOString());
  assert.equal(usage.windows[0].id, "gemini-weekly");
  assert.equal(calls.length, 1);
  const [{ executable, args, env, token }] = calls;
  assert.equal(executable, "/opt/agy");
  assert.deepEqual(args, ["usage", "--json"]);
  assert.equal(env.HOME, join(dir, "usage-home"));
  assert.equal(env.USERPROFILE, join(dir, "usage-home"));
  assert.equal(env.GEMINI_HOME, undefined);
  assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
  assert.equal(env.PATH, "/bin");
  // agy got the profile's current sign-in as its own file, not a link to the sessions' file.
  assert.equal(token, '{"token":"original"}');
});

test("one account runs agy usage at most once per five minutes, however many ask", async () => {
  const dir = profile();
  const { run, calls } = fakeRun();
  let now = NOW;
  const read = () => readAgyUsage({ profileDirectory: dir, env: {}, now: () => now, run });
  // Aliases on one login asking at once share one run.
  await Promise.all([read(), read(), read()]);
  assert.equal(calls.length, 1);
  now += AGY_USAGE_MAX_AGE_MS - 1;
  assert.equal((await read()).checkedAt, new Date(NOW).toISOString());
  assert.equal(calls.length, 1);
  now += 1;
  await read();
  assert.equal(calls.length, 2);
});

test("a signed-out profile never starts agy and drops an older account's copy", async () => {
  const dir = profile();
  const first = fakeRun();
  await readAgyUsage({ profileDirectory: dir, env: {}, now: () => NOW, run: first.run });
  rmSync(join(dir, "antigravity-acp", "antigravity-oauth-token"));
  await forgetAgyUsage({ profileDirectory: dir });
  const { run, calls } = fakeRun();
  const usage = await readAgyUsage({ profileDirectory: dir, env: {}, now: () => NOW, run });
  assert.equal(calls.length, 0);
  assert.deepEqual(usage.unavailable, { reason: "unsupported", message: "Sign in with Google to see Antigravity limits." });
  assert.equal(readTokenUnder(join(dir, "usage-home")), undefined);
});

test("a failed read says why and is retried after a minute, not five", async () => {
  const dir = profile();
  const { run, calls } = fakeRun((n) => n === 1
    ? { code: 1, stdout: "", stderr: "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n" }
    : { code: 0, stdout: OUTPUT, stderr: "" });
  let now = NOW;
  const read = () => readAgyUsage({ profileDirectory: dir, env: {}, now: () => now, run });
  assert.deepEqual((await read()).unavailable, { reason: "unsupported", message: "Sign in with Google to see Antigravity limits." });
  now += AGY_USAGE_FAILURE_MAX_AGE_MS - 1;
  await read();
  assert.equal(calls.length, 1);
  now += 1;
  assert.equal((await read()).windows.length, 3);
  assert.equal(calls.length, 2);
});

test("a sign-in change forgets the previous account's answer", async () => {
  const dir = profile();
  const { run, calls } = fakeRun();
  await readAgyUsage({ profileDirectory: dir, env: {}, now: () => NOW, run });
  await forgetAgyUsage({ profileDirectory: dir });
  await readAgyUsage({ profileDirectory: dir, env: {}, now: () => NOW, run });
  assert.equal(calls.length, 2);
});

test("without a profile, agy reads the login it already holds, with HOME untouched", async () => {
  const home = join(scratch, "home");
  const { run, calls } = fakeRun();
  await readAgyUsage({ env: { HOME: home }, home, now: () => NOW, run });
  assert.equal(calls[0].env.HOME, home);
  assert.equal(calls[0].env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);
  assert.ok(existsSync(join(home, ".rubato", "agy-usage.json")));
});

test("instances on one login share a usage key; another login does not", () => {
  assert.equal(agyUsageAccountKey("/state/a"), agyUsageAccountKey("/state/a"));
  assert.notEqual(agyUsageAccountKey("/state/a"), agyUsageAccountKey("/state/b"));
  assert.notEqual(agyUsageAccountKey(undefined), agyUsageAccountKey("/state/a"));
});

test("a profile signed in with agy 1.6+ unified token files is read and cleaned on forget", async () => {
  const dir = profile({ signedIn: false });
  writeFileSync(join(dir, "antigravity-acp", "antigravity-oauth-token-unified"), '{"token":"unified"}');
  writeFileSync(join(dir, "antigravity-acp", "antigravity-oauth-token-unified-session"), "");
  const { run, calls } = fakeRun();
  const usage = await readAgyUsage({ profileDirectory: dir, env: {}, now: () => NOW, run });
  assert.equal(calls.length, 1);
  assert.equal(usage.windows.length, 3);
  const copiedUnified = join(dir, "usage-home", ".gemini", "antigravity-cli", "antigravity-oauth-token-unified");
  const copiedSession = join(dir, "usage-home", ".gemini", "antigravity-cli", "antigravity-oauth-token-unified-session");
  assert.equal(readFileSync(copiedUnified, "utf8"), '{"token":"unified"}');
  assert.equal(existsSync(copiedSession), true);
  await forgetAgyUsage({ profileDirectory: dir });
  assert.equal(existsSync(copiedUnified), false);
  assert.equal(existsSync(copiedSession), false);
});
