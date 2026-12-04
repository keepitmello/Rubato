import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CONDITION_OUTPUT_BYTES,
  EMPTY_CONDITION_FINGERPRINT,
  ScheduleError,
  appendConditionOutput,
  conditionSpawnSpec,
  evaluateCondition,
  fingerprintConditionOutput,
  validateCondition,
} from '../src/index.mjs';

const refusal = (fn) => {
  try { fn(); } catch (error) { return error; }
  throw new Error('expected a refusal');
};

describe('validateCondition', () => {
  test('null and undefined clear the condition', () => {
    expect(validateCondition(null)).toBeNull();
    expect(validateCondition(undefined)).toBeNull();
  });

  test('normalizes defaults cleanly', () => {
    expect(validateCondition({ command: '  echo ok  ' })).toEqual({
      command: 'echo ok',
      summary: null,
      mode: 'on_change',
      timeoutSec: 15,
      passOutput: true,
    });
    expect(validateCondition({
      command: 'test -f flag',
      summary: '  Flag file exists  ',
      mode: 'every_match',
      timeoutSec: 45,
      passOutput: false,
    })).toEqual({
      command: 'test -f flag',
      summary: 'Flag file exists',
      mode: 'every_match',
      timeoutSec: 45,
      passOutput: false,
    });
  });

  test('refuses invalid fields with exact field names', () => {
    expect(refusal(() => validateCondition('echo hi'))).toMatchObject({ code: 'invalid', field: 'condition' });
    expect(refusal(() => validateCondition({ command: '   ' }))).toMatchObject({ code: 'invalid', field: 'condition.command' });
    expect(refusal(() => validateCondition({ command: 'echo ok', summary: 'x'.repeat(161) }))).toMatchObject({ field: 'condition.summary' });
    expect(refusal(() => validateCondition({ command: 'echo ok', mode: 'always' }))).toMatchObject({ field: 'condition.mode' });
    expect(refusal(() => validateCondition({ command: 'echo ok', timeoutSec: 0 }))).toMatchObject({ field: 'condition.timeoutSec' });
    expect(refusal(() => validateCondition({ command: 'echo ok', timeoutSec: 61 }))).toMatchObject({ field: 'condition.timeoutSec' });
    expect(refusal(() => validateCondition({ command: 'echo ok', timeoutSec: Number.NaN }))).toMatchObject({ field: 'condition.timeoutSec' });
    expect(refusal(() => validateCondition({ command: 'echo ok', passOutput: 'yes' }))).toMatchObject({ field: 'condition.passOutput' });
  });
});

describe('evaluateCondition', () => {
  test('exit 0 matches, computes trimmed stdout fingerprint, and detects on_change vs unchanged', async () => {
    const first = await evaluateCondition({ command: 'printf "  PR #12\\nPR #15  \\n"' });
    expect(first).toMatchObject({
      matched: true,
      exitCode: 0,
      output: 'PR #12\nPR #15',
      outputPreview: 'PR #12 PR #15',
      truncated: false,
      fingerprint: fingerprintConditionOutput('PR #12\nPR #15'),
      changed: true,
      wouldTrigger: true,
      timedOut: false,
      aborted: false,
      error: null,
    });

    const unchanged = await evaluateCondition(
      { command: 'printf "PR #12\\nPR #15\\n"', mode: 'on_change' },
      { previousFingerprint: first.fingerprint },
    );
    expect(unchanged).toMatchObject({ matched: true, changed: false, wouldTrigger: false, error: null });

    const everyMatch = await evaluateCondition(
      { command: 'printf "PR #12\\nPR #15\\n"', mode: 'every_match' },
      { previousFingerprint: first.fingerprint },
    );
    expect(everyMatch).toMatchObject({ matched: true, changed: false, wouldTrigger: true, error: null });
  });

  test('non-zero exit is unmet without error', async () => {
    const result = await evaluateCondition({ command: 'echo "only 1 PR" >&2; exit 1' });
    expect(result).toMatchObject({
      matched: false,
      exitCode: 1,
      output: '',
      stderr: 'only 1 PR',
      outputPreview: 'only 1 PR',
      fingerprint: EMPTY_CONDITION_FINGERPRINT,
      changed: false,
      wouldTrigger: false,
      timedOut: false,
      error: null,
    });
  });

  test('bounds stdout capture to 4KB without crashing', async () => {
    const result = await evaluateCondition({
      command: `node -e "process.stdout.write('a'.repeat(${CONDITION_OUTPUT_BYTES * 3}))"`,
    });
    expect(result.matched).toBe(true);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.output, 'utf8')).toBe(CONDITION_OUTPUT_BYTES);
  });

  test('enforces timeout cleanly and reports an error without throwing', async () => {
    const result = await evaluateCondition({ command: 'sleep 10', timeoutSec: 1 });
    expect(result.matched).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.error).toContain('timed out');
    expect(result.durationMs).toBeLessThan(4000);
  });

  test('handles missing working directory and abort signals gracefully', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'cond-missing-'));
    const missing = path.join(tmp, 'nope');
    try {
      const res = await evaluateCondition({ command: 'echo ok' }, { cwd: missing });
      expect(res.matched).toBe(false);
      expect(res.error).toContain('Folder not found');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    const controller = new AbortController();
    controller.abort();
    const aborted = await evaluateCondition({ command: 'echo ok' }, { signal: controller.signal });
    expect(aborted.aborted).toBe(true);
    expect(aborted.matched).toBe(false);
    expect(aborted.error).toBe('Condition check aborted');
  });

  test('throws ScheduleError only for invalid condition definitions', async () => {
    await expect(evaluateCondition({ command: '' })).rejects.toBeInstanceOf(ScheduleError);
  });
});

describe('conditionSpawnSpec', () => {
  test('uses verbatim quoted cmd.exe invocation on win32 and detached /bin/sh on POSIX', () => {
    const cmd = 'gh pr list --label review --json number --jq "length >= 3"';
    expect(conditionSpawnSpec(cmd, { platform: 'win32', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' } })).toEqual({
      file: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', `"${cmd}"`],
      options: { detached: false, windowsHide: true, windowsVerbatimArguments: true },
    });
    expect(conditionSpawnSpec(cmd, { platform: 'darwin' })).toEqual({
      file: '/bin/sh',
      args: ['-c', cmd],
      options: { detached: true, windowsHide: true },
    });
  });
});

describe('appendConditionOutput', () => {
  test('appends [Condition output] when output is non-empty and respects maxTotalChars', () => {
    expect(appendConditionOutput('Review PRs', '')).toBe('Review PRs');
    expect(appendConditionOutput('Review PRs', '  #1\n#2  ')).toBe('Review PRs\n\n[Condition output]\n#1\n#2');
    const bounded = appendConditionOutput('Base', 'x'.repeat(200), { maxTotalChars: 60 });
    expect(bounded.length).toBeLessThanOrEqual(60);
    expect(bounded).toContain('[Condition output]');
    expect(bounded).toContain('…(truncated)');
  });
});
