// The relay's HTTP surface. Two kinds of caller, two credentials:
//
//   phone  ── device secret ──▶ register its tokens, mint and revoke grants
//   Mac    ── grant         ──▶ push to the one phone that minted it
//
// A phone mints a grant for each Mac it pairs with and hands it over the paired, authenticated
// connection; a Mac holding no grant for a phone cannot push to it. The phone's APNs and VoIP
// tokens (an iPhone) or its FCM token (the Android app, fcm.mjs) go only to the relay, never to a
// Mac. The relay stores hashes of both secrets, the tokens, and nothing about what it pushed.
//
//   POST   /v1/devices                       { bundleId, environment, apnsToken?, voipToken?, fcmToken? } → { deviceId, deviceSecret }
//   PUT    /v1/devices/:id          (phone)  { apnsToken?, voipToken?, fcmToken? }   null clears a token
//   DELETE /v1/devices/:id          (phone)  forget the phone and every grant it made
//   POST   /v1/devices/:id/grants   (phone)  { label? } → { grantId, grant }
//   GET    /v1/devices/:id/grants   (phone)  → { grants: [{ grantId, label, createdAt, lastUsedAt }] }
//   DELETE /v1/devices/:id/grants/:grantId   (phone)
//   PUT    /v1/devices/:id/grants/:grantId/activity  (phone)  { activityToken }  the Live Activity the phone
//                                            started for that Mac; null when it ended it
//   POST   /v1/push                 (Mac)    { kind: 'alert', title, subtitle?, body, threadId?, collapseId?, data?, rubato?, category?, mutableContent?, sound? }
//                                            { kind: 'call.ring', callId, uuid, companion, title, reason?, ringUntil }
//                                            { kind: 'activity', state, end?, urgent? }   that Mac's Live Activity card
//   GET    /v1/health                        → { ok, configured, fcm }
//   POST   /v1/reports              (app)    an error report from a Rubato app (reports.mjs)
// An alert to an Android phone goes out through FCM; a ring or a Live Activity card has no Android
// form yet and answers { ok: false } as for a phone without that token.
import { activityPayload, alertPayload, apnsRequest, base64url, PROVIDER_TOKEN_TTL_S, providerTokenIsStale, ringPayload, signProviderToken, tokenIsDead } from './apns.mjs';
import { accessTokenRequest, FCM_TOKEN_TTL_S, fcmMessage, fcmRequest, fcmTokenIsDead, serviceAccount, signAssertion } from './fcm.mjs';
import { MAX_REPORT_BODY, readReport, storeReport } from './reports.mjs';

const MAX_BODY = 8 * 1024;
const MAX_GRANTS_PER_DEVICE = 20;
const MAX_PAYLOAD = { alert: 4096, voip: 5120, liveactivity: 4096 };
const TOKEN = /^[0-9a-f]{64,200}$/i;
const FCM_TOKEN = /^[A-Za-z0-9:_-]{100,4096}$/;

class HttpError extends Error {
  constructor(status, code, message = code) { super(message); this.status = status; this.code = code; }
}

const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return base64url(new Uint8Array(digest));
}

function secret(prefix) {
  return `${prefix}_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

function bearer(request) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) throw new HttpError(401, 'unauthorized');
  return match[1];
}

async function readJson(request, max = MAX_BODY) {
  const text = await request.text();
  if (text.length > max) throw new HttpError(413, 'too-large');
  try {
    const value = JSON.parse(text || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new HttpError(400, 'invalid-json'); }
}

function text(value, name, max, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'invalid', `${name} is required`);
  return value.trim().slice(0, max);
}

function token(value, name) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || !TOKEN.test(value)) throw new HttpError(400, 'invalid', `${name} is not an APNs token`);
  return value.toLowerCase();
}

function fcmToken(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || !FCM_TOKEN.test(value)) throw new HttpError(400, 'invalid', 'fcmToken is not an FCM token');
  return value;
}

/** Flat string fields an alert carries to the app, e.g. environmentId, threadId, deepLink. */
function alertData(value, name = 'data') {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'invalid', `${name} must be an object`);
  const entries = Object.entries(value);
  if (entries.length > 8) throw new HttpError(400, 'invalid', 'data has too many fields');
  return Object.fromEntries(entries.map(([key, item]) => {
    if (key === 'aps' || key === 'rubato' || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) || typeof item !== 'string' || item.length > 512)
      throw new HttpError(400, 'invalid', `${name}.${key} is not allowed`);
    return [key, item];
  }));
}

/** The app's own notification categories only. */
function category(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^rubato\.[a-z][a-z.-]{0,47}$/.test(value)) throw new HttpError(400, 'invalid', 'category is not one of the app\'s');
  return value;
}

/** 'default', or a sound file the app keeps in Library/Sounds. */
function sound(value) {
  if (value === undefined || value === null || value === 'default') return 'default';
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}\.(caf|wav|aiff)$/.test(value)) throw new HttpError(400, 'invalid', 'sound must be default or a .caf, .wav or .aiff file name');
  return value;
}

/** What a Live Activity card shows: the widget's props, an object, small enough for APNs. */
function activityState(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'invalid', 'state must be an object');
  return value;
}

/** APNs takes a collapse id of at most 64 bytes. */
function collapseId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9:_-]{1,64}$/.test(value)) throw new HttpError(400, 'invalid', 'collapseId must be 1-64 of A-Z a-z 0-9 : _ -');
  return value;
}

/**
 * `env`: DB (D1), APNS_TEAM_ID, APNS_KEY_ID, APNS_PRIVATE_KEY (secret), FCM_SERVICE_ACCOUNT (secret, the
 * Firebase service account JSON), BUNDLE_IDS (comma list),
 * optional PUSH_LIMIT, REGISTER_LIMIT and REPORT_LIMIT rate limiters. `fetch` reaches APNs; `now` is injectable for tests.
 */
export function createRelay(env, { fetch: send = globalThis.fetch, now = Date.now } = {}) {
  const db = env.DB;
  const bundles = new Set(String(env.BUNDLE_IDS ?? '').split(',').map(item => item.trim()).filter(Boolean));
  const apnsConfigured = () => Boolean(env.APNS_TEAM_ID && env.APNS_KEY_ID && env.APNS_PRIVATE_KEY);
  const fcmAccount = serviceAccount(env.FCM_SERVICE_ACCOUNT);
  const configured = () => apnsConfigured() || fcmAccount !== null;

  async function limited(limiter, key) {
    if (!limiter) return;
    const { success } = await limiter.limit({ key });
    if (!success) throw new HttpError(429, 'rate-limited');
  }

  async function device(request, id) {
    const presented = bearer(request);
    const row = await db.prepare('SELECT * FROM devices WHERE id = ?').bind(id).first();
    if (!row || row.secret_hash !== await sha256(presented)) throw new HttpError(401, 'unauthorized');
    return row;
  }

  // A token belongs to one phone. Re-registering it (a reinstall, a restored backup) moves it, and
  // that is safe because only the phone and the relay ever see it.
  async function setTokens(id, { apnsToken, voipToken, fcmToken: fcm }) {
    const statements = [];
    if (apnsToken) statements.push(db.prepare('UPDATE devices SET apns_token = NULL WHERE apns_token = ? AND id <> ?').bind(apnsToken, id));
    if (voipToken) statements.push(db.prepare('UPDATE devices SET voip_token = NULL WHERE voip_token = ? AND id <> ?').bind(voipToken, id));
    if (fcm) statements.push(db.prepare('UPDATE devices SET fcm_token = NULL WHERE fcm_token = ? AND id <> ?').bind(fcm, id));
    if (apnsToken !== undefined) statements.push(db.prepare('UPDATE devices SET apns_token = ?, updated_at = ? WHERE id = ?').bind(apnsToken, now(), id));
    if (voipToken !== undefined) statements.push(db.prepare('UPDATE devices SET voip_token = ?, updated_at = ? WHERE id = ?').bind(voipToken, now(), id));
    if (fcm !== undefined) statements.push(db.prepare('UPDATE devices SET fcm_token = ?, updated_at = ? WHERE id = ?').bind(fcm, now(), id));
    if (statements.length) await db.batch(statements);
  }

  async function providerToken({ fresh = false } = {}) {
    const issuedNow = Math.floor(now() / 1000);
    if (!fresh) {
      const cached = await db.prepare('SELECT issued_at, jwt FROM provider_tokens WHERE key_id = ?').bind(env.APNS_KEY_ID).first();
      if (cached && issuedNow - cached.issued_at < PROVIDER_TOKEN_TTL_S) return cached.jwt;
    }
    const jwt = await signProviderToken({ teamId: env.APNS_TEAM_ID, keyId: env.APNS_KEY_ID, privateKey: env.APNS_PRIVATE_KEY, issuedAt: issuedNow });
    await db.prepare('INSERT INTO provider_tokens (key_id, issued_at, jwt) VALUES (?, ?, ?) ON CONFLICT (key_id) DO UPDATE SET issued_at = excluded.issued_at, jwt = excluded.jwt')
      .bind(env.APNS_KEY_ID, issuedNow, jwt).run();
    return jwt;
  }

  /** Google's access token for the service account, shared by every isolate like the APNs one. */
  async function fcmAccessToken({ fresh = false } = {}) {
    const key = `fcm:${fcmAccount.client_email}`;
    const issuedNow = Math.floor(now() / 1000);
    if (!fresh) {
      const cached = await db.prepare('SELECT issued_at, jwt FROM provider_tokens WHERE key_id = ?').bind(key).first();
      if (cached && issuedNow - cached.issued_at < FCM_TOKEN_TTL_S) return cached.jwt;
    }
    const { url, init } = accessTokenRequest(fcmAccount, await signAssertion(fcmAccount, issuedNow));
    const response = await send(url, init);
    const answer = await response.json().catch(() => null);
    if (!response.ok || typeof answer?.access_token !== 'string') throw new HttpError(502, 'fcm-auth-failed', `Google token ${response.status}`);
    await db.prepare('INSERT INTO provider_tokens (key_id, issued_at, jwt) VALUES (?, ?, ?) ON CONFLICT (key_id) DO UPDATE SET issued_at = excluded.issued_at, jwt = excluded.jwt')
      .bind(key, issuedNow, answer.access_token).run();
    return answer.access_token;
  }

  /** An alert to an Android phone (fcm.mjs); a dead token is forgotten as an APNs one is. */
  async function deliverFcm(row, alert) {
    if (!fcmAccount) throw new HttpError(503, 'not-configured');
    const message = fcmMessage({ token: row.fcm_token, ...alert });
    const attempt = async accessToken => {
      const { url, init } = fcmRequest(fcmAccount, accessToken, message);
      const response = await send(url, init);
      const answer = response.ok ? await response.json().catch(() => ({})) : await response.json().catch(() => null);
      return { status: response.status, error: answer?.error ?? null, name: answer?.name ?? null };
    };
    let result = await attempt(await fcmAccessToken());
    if (result.status === 401) result = await attempt(await fcmAccessToken({ fresh: true }));
    if (result.status >= 200 && result.status < 300) return { ok: true, fcmId: result.name };
    if (fcmTokenIsDead(result.status, result.error)) {
      await db.prepare('UPDATE devices SET fcm_token = NULL, updated_at = ? WHERE id = ? AND fcm_token = ?').bind(now(), row.id, row.fcm_token).run();
      return { ok: false, reason: 'token-unregistered', fcmStatus: result.status };
    }
    if (result.status === 429 || result.status >= 500) throw new HttpError(502, 'fcm-unavailable', `FCM ${result.status}`);
    return { ok: false, reason: result.error?.status ?? `fcm-${result.status}` };
  }

  /**
   * One push to one phone. The token is the phone's own for an alert or a ring; a Live Activity update
   * passes the card's token and `forget`, which drops it once APNs says it is dead.
   */
  async function deliver(row, kind, payload, { expiration = 0, collapse = null, priority = 10, token: cardToken, forget } = {}) {
    const deviceToken = kind === 'liveactivity' ? cardToken : kind === 'voip' ? row.voip_token : row.apns_token;
    if (!deviceToken) return { ok: false, reason: kind === 'liveactivity' ? 'no-activity' : kind === 'voip' ? 'no-voip-token' : 'no-apns-token' };
    if (!apnsConfigured()) throw new HttpError(503, 'not-configured');
    if (new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PAYLOAD[kind]) throw new HttpError(413, 'payload-too-large');
    const attempt = async jwt => {
      const { url, init } = apnsRequest({ environment: row.environment, bundleId: row.bundle_id, token: deviceToken, kind, payload, jwt, expiration, collapseId: collapse, priority });
      const response = await send(url, init);
      const reason = response.ok ? null : (await response.json().catch(() => null))?.reason ?? null;
      return { status: response.status, reason, apnsId: response.headers.get('apns-id') };
    };
    let result = await attempt(await providerToken());
    if (providerTokenIsStale(result.status, result.reason)) result = await attempt(await providerToken({ fresh: true }));
    if (result.status >= 200 && result.status < 300) return { ok: true, apnsId: result.apnsId };
    if (tokenIsDead(result.status, result.reason)) {
      if (forget) await forget(deviceToken);
      else {
        const column = kind === 'voip' ? 'voip_token' : 'apns_token';
        await db.prepare(`UPDATE devices SET ${column} = NULL, updated_at = ? WHERE id = ? AND ${column} = ?`).bind(now(), row.id, deviceToken).run();
      }
      return { ok: false, reason: 'token-unregistered', apnsStatus: result.status, apnsReason: result.reason };
    }
    if (result.status === 429 || result.status >= 500) throw new HttpError(502, 'apns-unavailable', result.reason ?? `APNs ${result.status}`);
    return { ok: false, reason: result.reason ?? `apns-${result.status}` };
  }

  async function push(request) {
    if (!configured()) throw new HttpError(503, 'not-configured');
    const grantHash = await sha256(bearer(request));
    const grant = await db.prepare('SELECT * FROM grants WHERE token_hash = ?').bind(grantHash).first();
    // The phone revoked it, or forgot itself: the Mac should drop the grant.
    if (!grant) throw new HttpError(410, 'grant-revoked');
    await limited(env.PUSH_LIMIT, grant.id);
    const row = await db.prepare('SELECT * FROM devices WHERE id = ?').bind(grant.device_id).first();
    if (!row) throw new HttpError(410, 'grant-revoked');
    const body = await readJson(request);
    let result;
    if (body.kind === 'alert') {
      const fields = { title: text(body.title, 'title', 120), subtitle: text(body.subtitle, 'subtitle', 120, { optional: true }),
        body: text(body.body, 'body', 300),
        threadId: text(body.threadId, 'threadId', 128, { optional: true }), data: alertData(body.data),
        rubato: body.rubato === undefined || body.rubato === null ? null : alertData(body.rubato, 'rubato'),
        category: category(body.category), mutableContent: body.mutableContent === true, sound: sound(body.sound),
        urgency: ['silent', 'urgent'].includes(body.urgency) ? body.urgency : 'normal' };
      const collapse = collapseId(body.collapseId);
      // An Android phone has its FCM token and no APNs one.
      result = row.fcm_token && !row.apns_token
        ? await deliverFcm(row, { title: fields.title, subtitle: fields.subtitle, body: fields.body, threadId: fields.threadId, data: fields.data, rubato: fields.rubato, urgency: fields.urgency, collapseId: collapse })
        : await deliver(row, 'alert', alertPayload(fields), { collapse });
    } else if (body.kind === 'call.ring') {
      const ringUntil = Number(body.ringUntil);
      if (!Number.isFinite(ringUntil)) throw new HttpError(400, 'invalid', 'ringUntil is required');
      if (ringUntil <= now()) return json({ ok: false, reason: 'ring-over' });
      const payload = ringPayload({ callId: text(body.callId, 'callId', 128), uuid: text(body.uuid, 'uuid', 64),
        companion: text(body.companion, 'companion', 64), title: text(body.title, 'title', 80),
        reason: text(body.reason, 'reason', 300, { optional: true }), ringUntil });
      result = await deliver(row, 'voip', payload, { expiration: Math.ceil(ringUntil / 1000) });
    } else if (body.kind === 'activity') {
      // The card's token is the phone's to hand over (PUT .../activity); until then there is no card.
      const end = body.end === true;
      const state = activityState(body.state);
      const card = grant.activity_token;
      const forget = dead => db.prepare('UPDATE grants SET activity_token = NULL WHERE id = ? AND activity_token = ?').bind(grant.id, dead).run();
      result = await deliver(row, 'liveactivity', activityPayload({ state, end, nowS: Math.floor(now() / 1000) }),
        { priority: end || body.urgent === true ? 10 : 5, token: card, forget });
      // An ended card takes no more updates; the next one the phone starts brings its own token.
      if (end && result.ok) await forget(card);
    } else {
      throw new HttpError(400, 'invalid', 'unknown kind');
    }
    await db.prepare('UPDATE grants SET last_used_at = ? WHERE id = ?').bind(now(), grant.id).run();
    return json(result);
  }

  async function register(request) {
    await limited(env.REGISTER_LIMIT, request.headers.get('cf-connecting-ip') ?? 'unknown');
    const body = await readJson(request);
    const bundleId = text(body.bundleId, 'bundleId', 128);
    if (!bundles.has(bundleId)) throw new HttpError(403, 'unknown-app');
    if (!['sandbox', 'production'].includes(body.environment)) throw new HttpError(400, 'invalid', 'environment must be sandbox or production');
    const tokens = { apnsToken: token(body.apnsToken, 'apnsToken'), voipToken: token(body.voipToken, 'voipToken'), fcmToken: fcmToken(body.fcmToken) };
    const deviceId = crypto.randomUUID();
    const deviceSecret = secret('rpd');
    await db.prepare('INSERT INTO devices (id, secret_hash, bundle_id, environment, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(deviceId, await sha256(deviceSecret), bundleId, body.environment, now(), now()).run();
    await setTokens(deviceId, tokens);
    return json({ deviceId, deviceSecret }, 201);
  }

  async function update(request, id) {
    await device(request, id);
    const body = await readJson(request);
    await setTokens(id, { apnsToken: token(body.apnsToken, 'apnsToken'), voipToken: token(body.voipToken, 'voipToken'), fcmToken: fcmToken(body.fcmToken) });
    return json({ ok: true });
  }

  async function forget(request, id) {
    await device(request, id);
    await db.batch([db.prepare('DELETE FROM grants WHERE device_id = ?').bind(id), db.prepare('DELETE FROM devices WHERE id = ?').bind(id)]);
    return json({ ok: true });
  }

  async function mint(request, id) {
    await device(request, id);
    const body = await readJson(request);
    const { count } = await db.prepare('SELECT COUNT(*) AS count FROM grants WHERE device_id = ?').bind(id).first();
    if (count >= MAX_GRANTS_PER_DEVICE) throw new HttpError(409, 'too-many-grants');
    const grantId = crypto.randomUUID();
    const grant = secret('rpg');
    await db.prepare('INSERT INTO grants (id, device_id, token_hash, label, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(grantId, id, await sha256(grant), text(body.label, 'label', 80, { optional: true }), now()).run();
    return json({ grantId, grant }, 201);
  }

  async function list(request, id) {
    await device(request, id);
    const { results } = await db.prepare('SELECT id, label, created_at, last_used_at FROM grants WHERE device_id = ? ORDER BY created_at').bind(id).all();
    return json({ grants: results.map(row => ({ grantId: row.id, label: row.label, createdAt: row.created_at, lastUsedAt: row.last_used_at })) });
  }

  async function setActivity(request, id, grantId) {
    await device(request, id);
    const body = await readJson(request);
    const activityToken = token(body.activityToken, 'activityToken') ?? null;
    const { meta } = await db.prepare('UPDATE grants SET activity_token = ? WHERE id = ? AND device_id = ?').bind(activityToken, grantId, id).run();
    if (!meta.changes) throw new HttpError(404, 'not-found');
    return json({ ok: true });
  }

  async function revoke(request, id, grantId) {
    await device(request, id);
    await db.prepare('DELETE FROM grants WHERE id = ? AND device_id = ?').bind(grantId, id).run();
    return json({ ok: true });
  }

  async function report(request) {
    await limited(env.REPORT_LIMIT, request.headers.get('cf-connecting-ip') ?? 'unknown');
    const value = readReport(await readJson(request, MAX_REPORT_BODY), (status, code, message) => { throw new HttpError(status, code, message); });
    return json({ reportId: await storeReport(db, value, now()) });
  }

  return async function handle(request) {
    try {
      const { pathname } = new URL(request.url);
      const parts = pathname.split('/').filter(Boolean);
      const method = request.method;
      if (parts[0] !== 'v1') throw new HttpError(404, 'not-found');
      if (parts.length === 2 && parts[1] === 'health' && method === 'GET') return json({ ok: true, configured: configured(), fcm: fcmAccount !== null });
      if (parts.length === 2 && parts[1] === 'push' && method === 'POST') return await push(request);
      if (parts.length === 2 && parts[1] === 'reports' && method === 'POST') return await report(request);
      if (parts[1] === 'devices') {
        const [, , id, sub, grantId] = parts;
        if (parts.length === 2 && method === 'POST') return await register(request);
        if (parts.length === 3 && method === 'PUT') return await update(request, id);
        if (parts.length === 3 && method === 'DELETE') return await forget(request, id);
        if (parts.length === 4 && sub === 'grants' && method === 'POST') return await mint(request, id);
        if (parts.length === 4 && sub === 'grants' && method === 'GET') return await list(request, id);
        if (parts.length === 5 && sub === 'grants' && method === 'DELETE') return await revoke(request, id, grantId);
        if (parts.length === 6 && sub === 'grants' && parts[5] === 'activity' && method === 'PUT') return await setActivity(request, id, grantId);
      }
      throw new HttpError(404, 'not-found');
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.code, message: error.message }, error.status);
      // Never echo an internal error: it could carry key or token material.
      console.error('relay error', error?.name ?? 'Error');
      return json({ error: 'internal' }, 500);
    }
  };
}
