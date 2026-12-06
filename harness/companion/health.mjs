// Companion subsystem health ledger (<home>/health.json): tracks lastOkAt, status
// (ok | degraded | failing), consecutiveFailures, and lastError across dream, docs,
// and future channel adapters / triage / sweeper without silent multi-day failures.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { companionHomeFor, landsInside } from './home.mjs';

export const HEALTH_STATUSES = Object.freeze(['ok', 'degraded', 'failing']);
/** A dream with no successful run for longer than 36 hours is judged failing. */
export const DREAM_STALE_MS = 36 * 60 * 60_000;

export function healthPath(env = process.env) {
  return path.join(companionHomeFor(env), 'health.json');
}

function emptyHealth() {
  return { v: 1, updatedAt: null, components: {} };
}

export function readHealth(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(healthPath(env), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyHealth();
    const components = parsed.components && typeof parsed.components === 'object' && !Array.isArray(parsed.components)
      ? parsed.components : {};
    return {
      v: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      components: { ...components },
    };
  } catch {
    return emptyHealth();
  }
}

export function writeHealth(health, env = process.env) {
  const file = healthPath(env);
  const home = companionHomeFor(env);
  if (!landsInside(home, file)) {
    throw new Error(`refusing to write health ledger outside companion home: ${file}`);
  }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(health, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
  return health;
}

/**
 * Updates one subsystem entry in `<home>/health.json` atomically.
 * `ok: true` resets consecutiveFailures and stamps `lastOkAt` (status `ok`, or `degraded` if flagged).
 * `ok: false` increments consecutiveFailures while preserving `lastOkAt`. A single isolated failure
 * stays `degraded` (avoiding noisy single-night alerts) unless `lastOkAt` is already >36h stale or
 * `consecutiveFailures >= 2`, at which point status becomes `failing`.
 */
export function recordComponentHealth(component, { ok, degraded = false, error = null, at = Date.now(), details } = {}, env = process.env) {
  if (typeof component !== 'string' || !component.trim()) throw new TypeError('component must be a non-empty string');
  const key = component.trim();
  const iso = new Date(at).toISOString();
  const current = readHealth(env);
  const prev = current.components[key] && typeof current.components[key] === 'object' ? current.components[key] : {};
  const prevFailures = Number.isInteger(prev.consecutiveFailures) && prev.consecutiveFailures >= 0 ? prev.consecutiveFailures : 0;
  const prevLastOkAt = typeof prev.lastOkAt === 'string' ? prev.lastOkAt : null;
  const nextFailures = ok ? 0 : prevFailures + 1;
  const lastOkMs = prevLastOkAt ? Date.parse(prevLastOkAt) : Number.NaN;
  const stalePastThreshold = !ok && Number.isFinite(lastOkMs) && at - lastOkMs > DREAM_STALE_MS;
  const status = ok
    ? (degraded ? 'degraded' : 'ok')
    : (stalePastThreshold || nextFailures >= 2 ? 'failing' : 'degraded');
  const next = {
    status,
    lastOkAt: ok ? iso : prevLastOkAt,
    lastRunAt: iso,
    consecutiveFailures: nextFailures,
    lastError: ok ? (degraded && error ? String(error) : null) : String(error ?? 'failed'),
    ...(details && typeof details === 'object' ? { details } : {}),
  };
  const updated = {
    v: 1,
    updatedAt: iso,
    components: { ...current.components, [key]: next },
  };
  writeHealth(updated, env);
  return next;
}

function dreamFallbackLastOkAt(dreamState) {
  if (!dreamState || typeof dreamState !== 'object') return null;
  if (['done', 'partial', 'noop'].includes(dreamState.lastStatus) && typeof dreamState.lastRunAt === 'string') {
    return dreamState.lastRunAt;
  }
  if (typeof dreamState.blocks?.distill?.lastAt === 'string') return dreamState.blocks.distill.lastAt;
  return null;
}

/**
 * Computes effective health per component at `now`.
 * When `dreamEnabled` is true, `dream` is judged `failing` if its `lastOkAt` is older than 36h
 * (or if armed for >36h with no successful run yet).
 */
export function evaluateHealth({ env = process.env, now = Date.now(), dreamEnabled = true, dreamState, dreamArmedAt } = {}) {
  const stored = readHealth(env).components;
  const evaluated = {};
  for (const [name, entry] of Object.entries(stored)) {
    if (!entry || typeof entry !== 'object') continue;
    evaluated[name] = {
      status: HEALTH_STATUSES.includes(entry.status) ? entry.status : 'ok',
      lastOkAt: typeof entry.lastOkAt === 'string' ? entry.lastOkAt : null,
      lastRunAt: typeof entry.lastRunAt === 'string' ? entry.lastRunAt : null,
      consecutiveFailures: Number.isInteger(entry.consecutiveFailures) ? entry.consecutiveFailures : 0,
      lastError: typeof entry.lastError === 'string' ? entry.lastError : null,
    };
  }

  if (dreamEnabled) {
    const prev = evaluated.dream ?? { status: 'ok', lastOkAt: null, lastRunAt: null, consecutiveFailures: 0, lastError: null };
    const effectiveLastOkAt = prev.lastOkAt ?? dreamFallbackLastOkAt(dreamState);
    const lastOkMs = effectiveLastOkAt ? Date.parse(effectiveLastOkAt) : Number.NaN;
    let stale = false;
    let staleError = null;
    if (Number.isFinite(lastOkMs) && now - lastOkMs > DREAM_STALE_MS) {
      stale = true;
      staleError = `dream has not succeeded in ${Math.floor((now - lastOkMs) / 3_600_000)}h (>36h)`;
    } else if (!Number.isFinite(lastOkMs) && Number.isFinite(dreamArmedAt) && now - dreamArmedAt > DREAM_STALE_MS) {
      stale = true;
      staleError = `dream has not succeeded in ${Math.floor((now - dreamArmedAt) / 3_600_000)}h (>36h)`;
    }
    if (evaluated.dream || stale) {
      evaluated.dream = {
        ...prev,
        lastOkAt: effectiveLastOkAt,
        status: stale ? 'failing' : prev.status,
        lastError: stale ? (prev.lastError || staleError) : prev.lastError,
        ...(stale ? { stale: true } : {}),
      };
    }
  }
  return evaluated;
}

/**
 * Returns only status transitions crossing into or out of `failing` (`ok | degraded → failing`,
 * or `failing → ok`), so alerts fire once per transition and never repeat on every tick.
 */
export function healthTransitions(evaluated, lastAlerted = {}) {
  const transitions = [];
  for (const component of Object.keys(evaluated).sort()) {
    const entry = evaluated[component];
    const prev = typeof lastAlerted?.[component] === 'string' ? lastAlerted[component] : 'ok';
    const next = entry.status;
    if (prev !== 'failing' && next === 'failing') {
      transitions.push({ component, from: prev, to: 'failing', entry });
    } else if (prev === 'failing' && next === 'ok') {
      transitions.push({ component, from: 'failing', to: 'ok', entry });
    }
  }
  return transitions;
}

function localIsoStamp(at) {
  const date = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  const mins = -date.getTimezoneOffset();
  const sign = mins >= 0 ? '+' : '-';
  const abs = Math.abs(mins);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Single-line `HEALTH` alert text per transitioning component. */
export function healthAlertText(transitions, at = Date.now()) {
  const stamp = localIsoStamp(at);
  return transitions.map(({ component, to, entry }) => {
    if (to === 'failing') {
      const parts = [
        `HEALTH component=${component} status=failing`,
        `failures=${entry.consecutiveFailures ?? 0}`,
        ...(entry.lastOkAt ? [`lastOkAt="${entry.lastOkAt}"`] : ['lastOkAt=never']),
        `error=${JSON.stringify(entry.lastError || 'failing')}`,
        `now="${stamp}"`,
      ];
      return parts.join(' ');
    }
    return [
      `HEALTH component=${component} status=ok recovered=true`,
      ...(entry.lastOkAt ? [`lastOkAt="${entry.lastOkAt}"`] : []),
      `now="${stamp}"`,
    ].join(' ');
  }).join('\n');
}
