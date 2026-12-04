import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { ScheduleError } from './errors.mjs';

export const CONDITION_MODES = Object.freeze(['on_change', 'every_match']);
export const CONDITION_DEFAULT_TIMEOUT_SEC = 15;
export const CONDITION_MIN_TIMEOUT_SEC = 1;
export const CONDITION_MAX_TIMEOUT_SEC = 60;
export const CONDITION_COMMAND_CHARS = 4000;
export const CONDITION_SUMMARY_CHARS = 160;
export const CONDITION_OUTPUT_BYTES = 4096;
export const CONDITION_PREVIEW_CHARS = 240;
export const EMPTY_CONDITION_FINGERPRINT = createHash('sha256').update('', 'utf8').digest('hex');

const invalid = (message, field) => new ScheduleError('invalid', message, { field });

/** SHA-256 hex digest of trimmed condition stdout. */
export function fingerprintConditionOutput(output) {
  return createHash('sha256').update(String(output ?? '').trim(), 'utf8').digest('hex');
}

/** Compact single-line preview for UI/status cards. */
export function previewConditionOutput(text, maxChars = CONDITION_PREVIEW_CHARS) {
  const normalized = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.length > maxChars ? `${normalized.slice(0, maxChars - 1).trimEnd()}…` : normalized;
}

/**
 * Validates and normalizes an optional pre-run condition gate.
 * Passing null or undefined clears the condition.
 */
export function validateCondition(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('Condition must be an object or null.', 'condition');
  }
  const command = typeof value.command === 'string' ? value.command.trim() : '';
  if (!command) throw invalid('Write a shell command to check the condition.', 'condition.command');
  if (command.length > CONDITION_COMMAND_CHARS) {
    throw invalid(`Keep the condition command under ${CONDITION_COMMAND_CHARS.toLocaleString('en-US')} characters.`, 'condition.command');
  }

  let summary = null;
  if (value.summary !== undefined && value.summary !== null) {
    if (typeof value.summary !== 'string') throw invalid('Condition summary must be text.', 'condition.summary');
    const trimmed = value.summary.trim();
    if (trimmed.length > CONDITION_SUMMARY_CHARS) {
      throw invalid(`Keep the condition summary under ${CONDITION_SUMMARY_CHARS} characters.`, 'condition.summary');
    }
    summary = trimmed || null;
  }

  const mode = value.mode === undefined || value.mode === null ? 'on_change' : value.mode;
  if (typeof mode !== 'string' || !CONDITION_MODES.includes(mode)) {
    throw invalid(`Condition mode must be ${CONDITION_MODES.join(' or ')}.`, 'condition.mode');
  }

  let timeoutSec = CONDITION_DEFAULT_TIMEOUT_SEC;
  if (value.timeoutSec !== undefined && value.timeoutSec !== null) {
    const raw = typeof value.timeoutSec === 'number' ? value.timeoutSec : Number(value.timeoutSec);
    if (!Number.isFinite(raw) || raw < CONDITION_MIN_TIMEOUT_SEC || raw > CONDITION_MAX_TIMEOUT_SEC) {
      throw invalid(
        `Condition timeout must be between ${CONDITION_MIN_TIMEOUT_SEC} and ${CONDITION_MAX_TIMEOUT_SEC} seconds.`,
        'condition.timeoutSec',
      );
    }
    timeoutSec = Math.round(raw);
  }

  let passOutput = true;
  if (value.passOutput !== undefined && value.passOutput !== null) {
    if (typeof value.passOutput !== 'boolean') {
      throw invalid('passOutput must be true or false.', 'condition.passOutput');
    }
    passOutput = value.passOutput;
  }

  return { command, summary, mode, timeoutSec, passOutput };
}

/** Appends bounded condition stdout to a prompt or message text. */
export function appendConditionOutput(baseText, output, { maxTotalChars = null, truncated = false } = {}) {
  const trimmed = typeof output === 'string' ? output.trim() : '';
  if (!trimmed) return baseText;
  const header = '\n\n[Condition output]\n';
  const suffix = truncated ? '\n…(truncated)' : '';
  if (maxTotalChars !== null) {
    const budget = maxTotalChars - baseText.length - header.length;
    if (budget <= 16) return baseText;
    if (trimmed.length + suffix.length > budget) {
      const clipped = trimmed.slice(0, Math.max(0, budget - '\n…(truncated)'.length)).trimEnd();
      return clipped ? `${baseText}${header}${clipped}\n…(truncated)` : baseText;
    }
  }
  return `${baseText}${header}${trimmed}${suffix}`;
}

function boundedCollector(maxBytes) {
  const chunks = [];
  let bytes = 0;
  let truncated = false;
  return {
    push(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (bytes >= maxBytes) {
        if (buf.length > 0) truncated = true;
        return;
      }
      const remaining = maxBytes - bytes;
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining));
        bytes = maxBytes;
        truncated = true;
      } else {
        chunks.push(buf);
        bytes += buf.length;
      }
    },
    text() {
      return Buffer.concat(chunks, bytes).toString('utf8').trim();
    },
    get truncated() {
      return truncated;
    },
  };
}

export function conditionSpawnSpec(command, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    return {
      file: env?.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${command}"`],
      options: {
        detached: false,
        windowsHide: true,
        windowsVerbatimArguments: true,
      },
    };
  }
  return {
    file: '/bin/sh',
    args: ['-c', command],
    options: {
      detached: true,
      windowsHide: true,
    },
  };
}

function killTree(child, signalName, { platform = process.platform } = {}) {
  if (!child?.pid) return;
  if (platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try { child.kill('SIGKILL'); } catch {}
      });
      killer.unref?.();
    } catch {
      try { child.kill('SIGKILL'); } catch {}
    }
    return;
  }
  try { process.kill(-child.pid, signalName); } catch {
    try { child.kill(signalName); } catch {}
  }
}

const firstLine = (value) => String(value ?? 'Unknown error').split('\n')[0].trim().slice(0, 300);

/**
 * Executes a validated pre-run condition shell command locally with bounded output capture
 * and strict timeout enforcement. Never throws unhandled runtime errors (only throws
 * ScheduleError if `condition` itself is invalid).
 */
export async function evaluateCondition(condition, { cwd, env = process.env, signal, previousFingerprint = null } = {}) {
  const validated = validateCondition(condition);
  if (!validated) throw invalid('Condition is required.', 'condition');

  const started = Date.now();
  const makeResult = (fields) => {
    const durationMs = Math.max(0, Date.now() - started);
    const output = fields.output ?? '';
    const stderr = fields.stderr ?? '';
    const fingerprint = fields.fingerprint ?? fingerprintConditionOutput(output);
    const matched = Boolean(fields.matched);
    const changed = matched && (previousFingerprint === null || previousFingerprint === undefined || fingerprint !== previousFingerprint);
    const wouldTrigger = matched && !fields.error && (validated.mode === 'every_match' || changed);
    return {
      matched,
      exitCode: fields.exitCode ?? null,
      output,
      outputPreview: previewConditionOutput(output || (!matched ? stderr : '')),
      stderr,
      truncated: Boolean(fields.truncated),
      fingerprint,
      changed,
      wouldTrigger,
      timedOut: Boolean(fields.timedOut),
      aborted: Boolean(fields.aborted),
      error: fields.error ?? null,
      durationMs,
    };
  };

  if (signal?.aborted) {
    return makeResult({ matched: false, aborted: true, error: 'Condition check aborted' });
  }

  const defaultHome = env?.HOME ?? env?.USERPROFILE ?? homedir();
  const workDir = typeof cwd === 'string' && cwd.trim() ? path.resolve(cwd.trim()) : defaultHome;
  try {
    if (!statSync(workDir).isDirectory()) {
      return makeResult({ matched: false, error: `Folder not found: ${workDir}` });
    }
  } catch {
    return makeResult({ matched: false, error: `Folder not found: ${workDir}` });
  }

  return new Promise((resolve) => {
    const stdoutBuf = boundedCollector(CONDITION_OUTPUT_BYTES);
    const stderrBuf = boundedCollector(CONDITION_OUTPUT_BYTES);
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let spawnError = null;
    let timeoutTimer;
    let killTimer;
    let forceResolveTimer;
    let child;

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      clearTimeout(forceResolveTimer);
      signal?.removeEventListener?.('abort', onAbort);
    };

    const finish = (exitCode, termSignal) => {
      if (settled) return;
      settled = true;
      cleanup();
      const output = stdoutBuf.text();
      const stderr = stderrBuf.text();
      let error = null;
      if (aborted) error = 'Condition check aborted';
      else if (timedOut) error = `Condition timed out after ${validated.timeoutSec}s`;
      else if (spawnError) error = firstLine(spawnError.message);
      else if (exitCode === null) error = `Condition terminated by signal ${termSignal || 'unknown'}`;
      resolve(makeResult({
        matched: !error && exitCode === 0,
        exitCode,
        output,
        stderr,
        truncated: stdoutBuf.truncated,
        timedOut,
        aborted,
        error,
      }));
    };

    const stopChild = () => {
      if (!child) return;
      killTree(child, 'SIGTERM');
      if (process.platform !== 'win32') {
        killTimer = setTimeout(() => { killTree(child, 'SIGKILL'); }, 250);
        killTimer.unref?.();
      }
      forceResolveTimer = setTimeout(() => { finish(null, 'SIGKILL'); }, 1000);
      forceResolveTimer.unref?.();
    };

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      stopChild();
    };

    try {
      const spec = conditionSpawnSpec(validated.command, { env });
      child = spawn(spec.file, spec.args, {
        cwd: workDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...spec.options,
      });
    } catch (error) {
      spawnError = error;
      finish(null, null);
      return;
    }

    signal?.addEventListener?.('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk) => stdoutBuf.push(chunk));
    child.stderr?.on('data', (chunk) => stderrBuf.push(chunk));
    child.on('error', (error) => {
      spawnError = error;
      finish(null, null);
    });
    child.on('close', (code, termSignal) => {
      finish(code, termSignal);
    });

    timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      stopChild();
    }, validated.timeoutSec * 1000);
    timeoutTimer.unref?.();
  });
}
