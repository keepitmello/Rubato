// Rate limiting and daily quota accounting for rubato-ai-gateway.
// Burst limits run on Cloudflare's native [[ratelimits]] bindings (per 60s).
// Daily anti-abuse budgets (generous per-device allowance, IPv6 /64 normalized per-IP cap, and global kill-switch)
// persist atomically in D1.

export class QuotaError extends Error {
  constructor(code, message, status = 429, retryAfter = 60) {
    super(message);
    this.name = 'QuotaError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export const DEFAULT_DAILY_LIMITS = Object.freeze({
  embeddings_chars: 100_000_000, // generous for multi-channel memory + session backfills (~$0.50-$1.00/day worst case)
  embeddings_requests: 10_000,
  translate_requests: 5_000,
  rerank_requests: 2_000,
  voice_transcribe_sec: 14_400, // 4 hours/day combined file + live voice budget (~$1.08 worst case on Scribe v3 Live)
  voice_transcribe_requests: 300,
  voice_live_sessions: 500, // generous for heavy daily dictation + warm() pre-connects
  voice_cleanup_requests: 500,
  voice_tts_chars: 50_000,
  voice_tts_requests: 1_000,
  voice_tts_sessions: 500,
  call_turn_detector_sessions: 500,
  title_requests: 500,
});

// Hard global daily kill-switch caps across all users combined to bound owner API spend.
export const DEFAULT_GLOBAL_DAILY_LIMITS = Object.freeze({
  embeddings_chars: 1_000_000_000,
  embeddings_requests: 100_000,
  translate_requests: 50_000,
  rerank_requests: 20_000,
  voice_transcribe_sec: 72_000, // 20 hours/day across all users (~$5.40 worst case on Scribe v3 Live)
  voice_transcribe_requests: 3_000,
  voice_live_sessions: 3_000,
  voice_cleanup_requests: 5_000,
  voice_tts_chars: 500_000,
  voice_tts_requests: 10_000,
  voice_tts_sessions: 5_000,
  call_turn_detector_sessions: 5_000,
  title_requests: 5_000,
});

const LIMIT_ENV_KEYS = Object.freeze({
  embeddings_chars: 'DAILY_EMBED_CHARS_LIMIT',
  embeddings_requests: 'DAILY_EMBED_REQUESTS_LIMIT',
  translate_requests: 'DAILY_TRANSLATE_LIMIT',
  rerank_requests: 'DAILY_RERANK_LIMIT',
  voice_transcribe_sec: 'DAILY_VOICE_TRANSCRIBE_SEC_LIMIT',
  voice_transcribe_requests: 'DAILY_VOICE_TRANSCRIBE_REQUESTS_LIMIT',
  voice_live_sessions: 'DAILY_VOICE_LIVE_LIMIT',
  voice_cleanup_requests: 'DAILY_VOICE_CLEANUP_LIMIT',
  voice_tts_chars: 'DAILY_VOICE_TTS_CHARS_LIMIT',
  voice_tts_requests: 'DAILY_VOICE_TTS_REQUESTS_LIMIT',
  voice_tts_sessions: 'DAILY_VOICE_TTS_SESSIONS_LIMIT',
  call_turn_detector_sessions: 'DAILY_CALL_TURN_DETECTOR_SESSIONS_LIMIT',
  title_requests: 'DAILY_TITLE_REQUESTS_LIMIT',
});

const GLOBAL_LIMIT_ENV_KEYS = Object.freeze({
  embeddings_chars: 'GLOBAL_DAILY_EMBED_CHARS_LIMIT',
  embeddings_requests: 'GLOBAL_DAILY_EMBED_REQUESTS_LIMIT',
  translate_requests: 'GLOBAL_DAILY_TRANSLATE_LIMIT',
  rerank_requests: 'GLOBAL_DAILY_RERANK_LIMIT',
  voice_transcribe_sec: 'GLOBAL_DAILY_VOICE_TRANSCRIBE_SEC_LIMIT',
  voice_transcribe_requests: 'GLOBAL_DAILY_VOICE_TRANSCRIBE_REQUESTS_LIMIT',
  voice_live_sessions: 'GLOBAL_DAILY_VOICE_LIVE_LIMIT',
  voice_cleanup_requests: 'GLOBAL_DAILY_VOICE_CLEANUP_LIMIT',
  voice_tts_chars: 'GLOBAL_DAILY_VOICE_TTS_CHARS_LIMIT',
  voice_tts_requests: 'GLOBAL_DAILY_VOICE_TTS_REQUESTS_LIMIT',
  voice_tts_sessions: 'GLOBAL_DAILY_VOICE_TTS_SESSIONS_LIMIT',
  call_turn_detector_sessions: 'GLOBAL_DAILY_CALL_TURN_DETECTOR_SESSIONS_LIMIT',
  title_requests: 'GLOBAL_DAILY_TITLE_REQUESTS_LIMIT',
});

// When a client presents a valid X-Rubato-Device-Id, the per-IP cap is 3x the per-device cap
// so a shared office/home NAT does not starve multiple users, while still capping spoofed IDs.
const SHARED_IP_MULTIPLIER = 3;
const DEVICE_ID_RE = /^[A-Za-z0-9._:-]{8,64}$/;

export function parseDeviceId(headerValue) {
  if (typeof headerValue !== 'string') return null;
  const trimmed = headerValue.trim();
  return DEVICE_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Normalizes IPv6 addresses to their /64 network prefix so rotating interface IDs inside
 * a single residential /64 cannot mint unlimited daily quotas. IPv4 passes through as-is.
 */
export function normalizeIpForQuota(ipRaw) {
  if (typeof ipRaw !== 'string') return 'unknown';
  let ip = ipRaw.trim().toLowerCase();
  if (!ip) return 'unknown';
  // Strip IPv6 zone index or brackets if present.
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  if (!ip.includes(':')) return ip;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:203.0.113.10
  const v4Mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
  if (v4Mapped) return v4Mapped[1];

  const [leftRaw, rightRaw] = ip.split('::');
  const left = leftRaw ? leftRaw.split(':').filter(Boolean) : [];
  const right = rightRaw !== undefined && rightRaw !== '' ? rightRaw.split(':').filter(Boolean) : [];
  const missing = rightRaw !== undefined ? Math.max(0, 8 - left.length - right.length) : 0;
  const groups = [...left, ...Array(missing).fill('0'), ...right].slice(0, 8);
  while (groups.length < 8) groups.push('0');
  const prefix = groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+/, '') || '0')
    .join(':');
  return `${prefix}::/64`;
}

export async function hashSubject(prefix, raw) {
  const bytes = new TextEncoder().encode(`${prefix}:${raw}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}:${hex}`;
}

export function utcDateBucket(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function secondsUntilNextUtcDay(nowMs) {
  const nextDay = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((nextDay - nowMs) / 1000));
}

export function dailyLimitFor(env, metric) {
  const key = LIMIT_ENV_KEYS[metric];
  const raw = key ? env?.[key] : undefined;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return DEFAULT_DAILY_LIMITS[metric];
}

export function globalDailyLimitFor(env, metric) {
  const key = GLOBAL_LIMIT_ENV_KEYS[metric];
  const raw = key ? env?.[key] : undefined;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return DEFAULT_GLOBAL_DAILY_LIMITS[metric];
}

export async function extractSubjects(request, fallbackDeviceId) {
  const ipRaw = request.headers.get('cf-connecting-ip')
    ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown';
  const normalizedIp = normalizeIpForQuota(ipRaw);
  const deviceRaw = parseDeviceId(
    request.headers.get('x-rubato-device-id') ?? request.headers.get('x-rubato-device'),
  ) ?? parseDeviceId(fallbackDeviceId);
  const ipSubject = await hashSubject('ip', normalizedIp);
  const deviceSubject = deviceRaw ? await hashSubject('dev', deviceRaw) : null;
  return { ipSubject, deviceSubject };
}

/** Check Cloudflare's native per-minute [[ratelimits]] binding when configured. */
export async function enforceBurstLimit(limiter, subjects) {
  if (!limiter || typeof limiter.limit !== 'function') return;
  const keys = subjects.deviceSubject ? [subjects.deviceSubject, subjects.ipSubject] : [subjects.ipSubject];
  for (const key of keys) {
    const result = await limiter.limit({ key });
    if (!result?.success) {
      throw new QuotaError('rate-limited', 'Too many requests; try again shortly.', 429, 60);
    }
  }
}

/**
 * Atomically check and consume daily quota rows in D1 using conditional upserts
 * (`WHERE used + excluded.used <= limit`). Rolls back earlier increments in the same call
 * if a subsequent bucket rejects, so rejected requests never burn another bucket.
 */
export async function enforceDailyQuota(db, env, subjects, consumptions, nowMs = Date.now()) {
  if (!db || !consumptions.length) return;
  const bucketDate = utcDateBucket(nowMs);
  const retryAfter = secondsUntilNextUtcDay(nowMs);

  const checks = [];
  for (const { metric, amount } of consumptions) {
    const delta = Math.max(1, Math.floor(amount));
    const baseLimit = dailyLimitFor(env, metric);
    const globalLimit = globalDailyLimitFor(env, metric);
    if (subjects.deviceSubject) {
      checks.push({ subject: subjects.deviceSubject, metric, delta, limit: baseLimit });
      checks.push({ subject: subjects.ipSubject, metric, delta, limit: baseLimit * SHARED_IP_MULTIPLIER });
    } else {
      checks.push({ subject: subjects.ipSubject, metric, delta, limit: baseLimit });
    }
    checks.push({ subject: 'global', metric, delta, limit: globalLimit });
  }

  // Fast reject any single call larger than a bucket's entire daily limit before touching D1.
  for (const check of checks) {
    if (check.delta > check.limit) {
      throw new QuotaError(
        'rate-limited',
        `Daily quota exceeded for ${check.metric}. Use a personal provider key to bypass gateway limits.`,
        429,
        retryAfter,
      );
    }
  }

  const applied = [];
  try {
    for (const check of checks) {
      const res = await db
        .prepare(
          `INSERT INTO daily_usage (bucket_date, subject, metric, used, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (bucket_date, subject, metric)
           DO UPDATE SET used = used + excluded.used, updated_at = excluded.updated_at
           WHERE daily_usage.used + excluded.used <= ?`,
        )
        .bind(bucketDate, check.subject, check.metric, check.delta, nowMs, check.limit)
        .run();
      if (!res?.meta || res.meta.changes === 0) {
        throw new QuotaError(
          'rate-limited',
          `Daily quota exceeded for ${check.metric}. Use a personal provider key to bypass gateway limits.`,
          429,
          retryAfter,
        );
      }
      applied.push(check);
    }
  } catch (error) {
    // Best-effort rollback of buckets already incremented in this request.
    for (const prev of applied) {
      await db
        .prepare(
          `UPDATE daily_usage
           SET used = MAX(0, used - ?), updated_at = ?
           WHERE bucket_date = ? AND subject = ? AND metric = ?`,
        )
        .bind(prev.delta, nowMs, bucketDate, prev.subject, prev.metric)
        .run()
        .catch(() => {});
    }
    throw error;
  }
}
