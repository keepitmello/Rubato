// The settings "Providers" tab's server half. The T3 server loads this module from
// the Rubato checkout (next to bridge.mjs) and forwards one action per request.
//
// It stands on the `rubato auth --json` contract (harness/scripts/rubato-auth.mjs),
// not on credential files: the CLI that owns auth.json, the setup-token file and the
// pool state answers for them. A login is a child process that talks JSON lines; the
// page polls its state and answers its prompts. Secrets pass through the child's
// stdin and are never kept in a job snapshot.
// The page's thinking effort (`effort`, `set-effort`) is Pi settings, not auth: effort.mjs.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  agyHome as resolveAgyHome,
  installLeadAgent,
  installLeadMcp,
  installLeadSkills,
} from '../../agy-lead.mjs';
import { createProviderTools, providerToolIds } from './provider-tools.mjs';
import { createEffortSettings, EffortRequestError } from './effort.mjs';
import { createCustomModelStore, CustomModelRequestError } from './custom-models.mjs';
import { withStandardToolEnv } from '../../../rubato-pi/src/runtime-paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');

const PROVIDER = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const METHODS = new Set(['oauth', 'api_key', 'setup-token']);
const READ_ONLY_ACTIONS = new Set(['provider-status', 'status', 'effort', 'usage', 'login-state', 'custom-models']);
const FINISHED_JOB_TTL_MS = 10 * 60_000;
const CANCEL_GRACE_MS = 3_000;

export class AuthRequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const bad = (message) => new AuthRequestError(400, 'bad-request', message);

function need(value, pattern, name) {
  if (typeof value !== 'string' || !pattern.test(value)) throw bad(`${name} is missing or malformed.`);
  return value;
}

export function buildAuthChildEnv(env, { runAsNode = false, platform = process.platform } = {}) {
  return withStandardToolEnv(env, { runAsNode, platform });
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, auth?: readonly string[], providerTools?: ReturnType<typeof createProviderTools>, effort?: ReturnType<typeof createEffortSettings> }} [options]
 *   `auth` is the argv prefix that runs `rubato auth`; default: this checkout's script.
 */
export function createAuthService(options = {}) {
  const env = options.env ?? process.env;
  const usesDefaultAuth = !options.auth;
  const auth = options.auth ?? [process.execPath, path.join(repoRoot, 'harness', 'scripts', 'rubato-auth.mjs')];
  const effort = options.effort ?? createEffortSettings({ env });
  const customModels = options.customModels ?? createCustomModelStore({ env });
  // The app is often launched from the Dock/Start menu with a minimal PATH.
  // Running rubato-auth.mjs directly on process.execPath avoids /bin/sh (missing on Windows)
  // and works inside packaged Electron apps via ELECTRON_RUN_AS_NODE=1.
  const childEnv = buildAuthChildEnv(env, { runAsNode: usesDefaultAuth && Boolean(process.versions.electron) });
  const jobs = new Map();
  const tools = options.providerTools ?? createProviderTools({ env });
  const verifiedDirs = new Map();

  function loginEnv(provider) {
    const dir = verifiedDirs.get(provider);
    if (!dir) return childEnv;
    const key = Object.keys(childEnv).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
    return { ...childEnv, [key]: [dir, childEnv[key]].filter(Boolean).join(path.delimiter) };
  }

  function runJson(args, timeoutMs = 60_000) {
    return new Promise((resolve, reject) => {
      const child = spawn(auth[0], [...auth.slice(1), ...args, '--json'], {
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(new AuthRequestError(500, 'auth-unavailable', `rubato auth could not start: ${error.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const line = stdout.trim().split('\n').at(-1) ?? '';
        let value;
        try { value = JSON.parse(line); } catch { value = undefined; }
        if (value?.error) {
          reject(new AuthRequestError(value.error.code === 'usage' ? 400 : 500, value.error.code ?? 'failed', value.error.message ?? 'rubato auth failed.'));
        } else if (value === undefined) {
          reject(new AuthRequestError(500, 'failed', (stderr.trim() || `rubato auth exited with ${code}`).slice(-2000)));
        } else resolve(value);
      });
    });
  }

  function snapshot(job) {
    return {
      id: job.id,
      provider: job.provider,
      method: job.method,
      status: job.status,
      authUrl: job.authUrl,
      deviceCode: job.deviceCode,
      info: job.info,
      prompt: job.prompt,
      message: job.message,
    };
  }

  function finish(job, status, message) {
    if (job.status !== 'running') return;
    job.status = status;
    job.prompt = null;
    job.message = message ?? null;
    clearTimeout(job.killTimer);
    setTimeout(() => jobs.delete(job.id), FINISHED_JOB_TTL_MS).unref?.();
  }

  function onEvent(job, event) {
    if (event.type === 'auth_url') job.authUrl = { url: event.url, instructions: event.instructions ?? null };
    else if (event.type === 'device_code') job.deviceCode = { userCode: event.userCode, verificationUri: event.verificationUri };
    else if (event.type === 'info' && typeof event.message === 'string') job.info = [...job.info, event.message].slice(-8);
    else if (event.type === 'prompt') {
      job.prompt = {
        id: event.id,
        kind: event.kind,
        message: event.message ?? '',
        placeholder: event.placeholder ?? null,
        options: event.options ?? null,
      };
    } else if (event.type === 'prompt_closed' && job.prompt?.id === event.id) job.prompt = null;
    else if (event.type === 'done') finish(job, 'done', event.message);
    else if (event.type === 'cancelled') finish(job, 'cancelled', null);
    else if (event.type === 'error') finish(job, 'error', event.message);
  }

  function startLogin(provider, method) {
    // One login at a time: a second one would race the first for the same callback port.
    for (const job of jobs.values()) if (job.status === 'running') cancelJob(job);
    const child = spawn(auth[0], [...auth.slice(1), 'login', provider, method, '--json'], {
      env: loginEnv(provider),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const job = {
      id: randomUUID(), provider, method, status: 'running',
      authUrl: null, deviceCode: null, info: [], prompt: null, message: null,
      child, stderr: '', killTimer: undefined,
    };
    jobs.set(job.id, job);
    let buffered = '';
    child.stdout.on('data', (chunk) => {
      buffered += chunk;
      let newline;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        try { onEvent(job, JSON.parse(line)); } catch { /* not ours: engines sometimes print */ }
      }
    });
    child.stderr.on('data', (chunk) => { job.stderr = (job.stderr + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    child.on('error', (error) => finish(job, 'error', `rubato auth could not start: ${error.message}`));
    child.on('close', (code) => finish(job, 'error', job.stderr.trim() || `rubato auth exited with ${code}`));
    return job;
  }

  function jobOf(input) {
    const job = jobs.get(input?.job);
    if (!job) throw new AuthRequestError(404, 'no-job', 'That login is gone. Start it again.');
    return job;
  }

  function send(job, message) {
    if (job.child.stdin.writable) job.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function cancelJob(job) {
    if (job.status !== 'running') return;
    send(job, { type: 'cancel' });
    job.killTimer = setTimeout(() => job.child.kill('SIGTERM'), CANCEL_GRACE_MS);
    job.killTimer.unref?.();
  }

  async function handle(action, input = {}) {
    if (action === 'status') return runJson(['status']);
    if (action === 'effort') return effort.read();
    if (action === 'set-effort') return effort.write(input);
    if (action === 'custom-models') return customModels.list();
    if (action === 'add-custom-model') return customModels.add(input);
    if (action === 'remove-custom-model') return customModels.remove(input);
    // The Usage page's Rubato rows (overlay/apps/server/src/usage/RubatoUsageLimits.ts).
    if (action === 'usage') return runJson(['usage']);
    if (action === 'check') {
      return runJson(['check', need(input.provider, PROVIDER, 'provider'), need(input.account, ACCOUNT, 'account')], 120_000);
    }
    if (action === 'pin') {
      const provider = need(input.provider, PROVIDER, 'provider');
      if (input.account === null) return runJson(['unpin', provider]);
      return runJson(['pin', provider, need(input.account, ACCOUNT, 'account')]);
    }
    // Switch a provider off or on: its login stays, its models leave or rejoin the lists
    // the pickers and the Agent/team model lists read (pi-runtime providers/provider-switch.mjs).
    if (action === 'enabled') {
      const provider = need(input.provider, PROVIDER, 'provider');
      if (typeof input.enabled !== 'boolean') throw bad('enabled must be true or false.');
      return runJson([input.enabled ? 'enable' : 'disable', provider]);
    }
    if (action === 'load-balancing') {
      const provider = need(input.provider, PROVIDER, 'provider');
      if (provider !== 'anthropic') throw bad('Account load balancing is supported for Anthropic.');
      if (typeof input.enabled !== 'boolean') throw bad('enabled must be true or false.');
      return runJson(['balance', provider, input.enabled ? 'on' : 'off']);
    }
    if (action === 'remove') {
      return runJson(['remove', need(input.provider, PROVIDER, 'provider'), need(input.account, ACCOUNT, 'account')]);
    }
    if (action === 'login') {
      const provider = need(input.provider, PROVIDER, 'provider');
      if (!METHODS.has(input.method)) throw bad('method is missing or malformed.');
      return snapshot(startLogin(provider, input.method));
    }
    if (action === 'login-state') return snapshot(jobOf(input));
    if (action === 'answer') {
      const job = jobOf(input);
      if (job.status !== 'running' || job.prompt?.id !== input.prompt) throw new AuthRequestError(409, 'stale-prompt', 'That question is no longer open.');
      if (typeof input.value !== 'string') throw bad('value must be a string.');
      send(job, { id: job.prompt.id, value: input.value });
      job.prompt = null;
      return snapshot(job);
    }
    if (action === 'cancel') {
      const job = jobOf(input);
      cancelJob(job);
      return snapshot(job);
    }
    if (action === 'provider-status' || action === 'install-provider') {
      const provider = input?.provider;
      if (!providerToolIds.includes(provider)) throw bad(`provider must be one of ${providerToolIds.join(', ')}.`);
      if (action === 'provider-status') return tools.status(provider);
      const verified = await tools.ensure(provider);
      if (verified.binaryPath && !verified.binaryPath.endsWith('.js')) {
        verifiedDirs.set(provider, path.dirname(verified.binaryPath));
      }
      return verified;
    }
    if (action === 'prepare-agy') {
      const detected = await tools.locateAgy();
      const setupWarnings = [];
      const homeDir = resolveAgyHome(env);
      if (homeDir && path.isAbsolute(homeDir)) {
        for (const [label, step] of [
          ['lead agent', () => installLeadAgent(homeDir)],
          ['lead skills', () => installLeadSkills(homeDir)],
          ['lead MCP config', () => installLeadMcp(homeDir)],
        ]) {
          try {
            await step();
          } catch (error) {
            setupWarnings.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      return {
        ok: true,
        agyBinaryPath: detected ?? null,
        ...(setupWarnings.length > 0 ? { setupWarnings } : {}),
      };
    }
    throw new AuthRequestError(404, 'unknown-action', `Unknown action: ${action}`);
  }

  return { handle };
}

export async function handleAuthRequest(service, request) {
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input = {};
  if (request.method === 'POST') {
    try { input = await request.json(); } catch { return Response.json({ error: { code: 'bad-request', message: 'Request body must be JSON.' } }, { status: 400 }); }
  } else if (request.method === 'GET') {
    if (!READ_ONLY_ACTIONS.has(action)) {
      return Response.json({ error: { code: 'method', message: 'Use POST for this action.' } }, { status: 405 });
    }
    input = Object.fromEntries(new URL(request.url).searchParams);
  } else {
    return Response.json({ error: { code: 'method', message: 'Use GET or POST.' } }, { status: 405 });
  }
  try {
    return Response.json(await service.handle(action, input));
  } catch (error) {
    const known =
      error instanceof AuthRequestError ||
      error instanceof EffortRequestError ||
      error instanceof CustomModelRequestError;
    const status = known ? error.status : 500;
    const code = known ? error.code : 'failed';
    return Response.json({ error: { code, message: error instanceof Error ? error.message : String(error) } }, { status });
  }
}

let shared;
/** The instance the T3 server uses. */
export function authService() {
  shared ??= createAuthService();
  return shared;
}
