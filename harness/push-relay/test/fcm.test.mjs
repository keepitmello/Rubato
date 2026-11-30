// The Android app's alerts through Firebase Cloud Messaging (fcm.mjs): a phone registered with its FCM
// token gets a Mac's alert as an HTTP v1 message, signed in as the relay's service account.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRelay } from '../src/relay.mjs';
import { ANDROID_CHANNEL } from '../src/fcm.mjs';
import { fakeD1 } from './d1.mjs';

const BUNDLE = 'com.keepitmello.rubato';
const fcmA = `fcm-${'a'.repeat(140)}:APA91b`;
const fcmB = `fcm-${'b'.repeat(140)}:APA91b`;

async function serviceAccount() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
  return { json: JSON.stringify({ type: 'service_account', project_id: 'rubato-test', client_email: 'relay@rubato-test.iam.gserviceaccount.com',
    private_key: pem, token_uri: 'https://oauth2.googleapis.com/token' }), publicKey: pair.publicKey, pem };
}

async function setup({ fcm = () => ({ status: 200, body: { name: 'projects/rubato-test/messages/1' } }) } = {}) {
  const account = await serviceAccount();
  const db = fakeD1();
  const sent = [];
  let clock = Date.UTC(2026, 11, 1, 6);
  const fetch = async (url, init) => {
    sent.push({ url, init });
    if (url.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: `ya29.token-${sent.length}`, expires_in: 3599 });
    const { status, body } = fcm(sent.filter(item => item.url.includes('fcm.googleapis.com')).length);
    return Response.json(body ?? {}, { status });
  };
  // An Android-only relay: no APNs key at all.
  const env = { DB: db, FCM_SERVICE_ACCOUNT: account.json, BUNDLE_IDS: BUNDLE };
  const handle = createRelay(env, { fetch, now: () => clock });
  const call = async (method, path, { auth, body } = {}) => {
    const response = await handle(new Request(`https://relay.test${path}`, { method,
      headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { status: response.status, body: await response.json() };
  };
  const android = async (token = fcmA) => (await call('POST', '/v1/devices', { body: { bundleId: BUNDLE, environment: 'production', fcmToken: token } })).body;
  const grantFor = async (device) => (await call('POST', `/v1/devices/${device.deviceId}/grants`, { auth: device.deviceSecret, body: { label: 'wy-pc' } })).body;
  return { db, account, sent, call, android, grantFor, tick: ms => { clock += ms; } };
}

const companionAlert = { kind: 'alert', title: '세뇨', body: '다 했어', threadId: 'companion:segno', collapseId: 'companion-segno',
  data: { environmentId: 'env' }, rubato: { kind: 'companion-message', companionId: 'segno', threadId: 't1' }, category: 'rubato.companion', sound: 'rubato-completion.caf' };

test('an Android phone gets an alert as an FCM v1 message on the app channel, its ids as data', async () => {
  const { call, android, grantFor, sent, account } = await setup();
  assert.deepEqual((await call('GET', '/v1/health')).body, { ok: true, configured: true, fcm: true });
  const device = await android();
  const { grant } = await grantFor(device);
  const response = await call('POST', '/v1/push', { auth: grant, body: companionAlert });
  assert.deepEqual(response.body, { ok: true, fcmId: 'projects/rubato-test/messages/1' });
  const [token, push] = sent;
  // Signed in as the service account: an RS256 assertion for the messaging scope, verifiable with its key.
  assert.equal(token.url, 'https://oauth2.googleapis.com/token');
  const assertion = new URLSearchParams(token.init.body).get('assertion');
  const [head, claims, signature] = assertion.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  const claimed = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.equal(claimed.iss, 'relay@rubato-test.iam.gserviceaccount.com');
  assert.equal(claimed.scope, 'https://www.googleapis.com/auth/firebase.messaging');
  assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', account.publicKey, Buffer.from(signature, 'base64url'), new TextEncoder().encode(`${head}.${claims}`)));
  assert.equal(push.url, 'https://fcm.googleapis.com/v1/projects/rubato-test/messages:send');
  assert.equal(push.init.headers.authorization, 'Bearer ya29.token-1');
  // A data message expo-notifications draws itself, so the tap reaches the app; `body` is the app's data.
  assert.deepEqual(JSON.parse(push.init.body), { message: {
    token: fcmA,
    data: { title: '세뇨', message: '다 했어',
      body: JSON.stringify({ environmentId: 'env', rubato: { kind: 'companion-message', companionId: 'segno', threadId: 't1' } }),
      // Stacked per companion and replaced per card, as APNs' thread-id and collapse id do on the iPhone.
      channelId: ANDROID_CHANNEL, threadIdentifier: 'companion:segno', tag: 'companion-segno' },
    android: { priority: 'HIGH', collapse_key: 'companion-segno' },
  } });
});

test("one access token serves until it ages out; a refused one is fetched again", async () => {
  let refuse = false;
  const { call, android, grantFor, sent, tick } = await setup({ fcm: () => (refuse ? (refuse = false, { status: 401 }) : { status: 200, body: { name: 'm' } }) });
  const { grant } = await grantFor(await android());
  await call('POST', '/v1/push', { auth: grant, body: companionAlert });
  await call('POST', '/v1/push', { auth: grant, body: companionAlert });
  assert.equal(sent.filter(item => item.url.includes('oauth2')).length, 1);
  tick(51 * 60_000);
  await call('POST', '/v1/push', { auth: grant, body: companionAlert });
  assert.equal(sent.filter(item => item.url.includes('oauth2')).length, 2);
  refuse = true;
  assert.equal((await call('POST', '/v1/push', { auth: grant, body: companionAlert })).body.ok, true);
  assert.equal(sent.filter(item => item.url.includes('oauth2')).length, 3);
});

test('a token FCM no longer knows is forgotten; a reinstall moves the token; a ring has no Android form yet', async () => {
  const { call, android, grantFor, db, sent } = await setup({ fcm: n => (n === 1 ? { status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } } : { status: 200 }) });
  const device = await android();
  const { grant } = await grantFor(device);
  assert.deepEqual((await call('POST', '/v1/push', { auth: grant, body: companionAlert })).body, { ok: false, reason: 'token-unregistered', fcmStatus: 404 });
  assert.equal(await db.prepare('SELECT fcm_token FROM devices WHERE id = ?').bind(device.deviceId).first('fcm_token'), null);
  // The phone hands its new token over; a second install of the same token takes it away from the first.
  assert.equal((await call('PUT', `/v1/devices/${device.deviceId}`, { auth: device.deviceSecret, body: { fcmToken: fcmB } })).status, 200);
  const other = await android(fcmB);
  assert.equal(await db.prepare('SELECT fcm_token FROM devices WHERE id = ?').bind(device.deviceId).first('fcm_token'), null);
  assert.equal(await db.prepare('SELECT fcm_token FROM devices WHERE id = ?').bind(other.deviceId).first('fcm_token'), fcmB);
  const before = sent.length;
  const ring = await call('POST', '/v1/push', { auth: grant, body: { kind: 'call.ring', callId: 'c1', uuid: 'u1', companion: 'segno', title: '세뇨', ringUntil: Date.UTC(2026, 11, 1, 7) } });
  assert.equal(ring.body.ok, false);
  assert.equal(sent.length, before, 'nothing sent for a ring');
  assert.equal((await call('POST', '/v1/devices', { body: { bundleId: BUNDLE, environment: 'production', fcmToken: 'short' } })).status, 400);
});

test("the service account's key stays in the secret: no row or response carries it", async () => {
  const { call, android, grantFor, db, account } = await setup();
  const { grant } = await grantFor(await android());
  const bodies = [(await call('POST', '/v1/push', { auth: grant, body: companionAlert })).body, (await call('GET', '/v1/health')).body];
  const keyBody = account.pem.split('\n').slice(1, -2).join('');
  for (const text of [JSON.stringify(db.dump()), JSON.stringify(bodies)]) {
    assert.ok(!text.includes(keyBody.slice(0, 40)), 'key material leaked');
    assert.ok(!text.includes('PRIVATE KEY'));
  }
});
