// Talking to Firebase Cloud Messaging for the Android app: the service account signs a JWT, Google
// trades it for an hour's access token, and each push is one HTTP v1 message. Only this module reads
// the service account's key, and only to sign; it never leaves the function that signs.
import { base64url } from './apns.mjs';

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
/** Google's access tokens live an hour; the relay asks for a new one a little before. */
export const FCM_TOKEN_TTL_S = 50 * 60;
/** The Android notification channel the app creates (rubato-push RubatoPushHost.tsx). */
export const ANDROID_CHANNEL = 'rubato';

const encoder = new TextEncoder();

/** The service account JSON (the FCM_SERVICE_ACCOUNT secret), or null when it is missing or not one. */
export function serviceAccount(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.client_email && parsed?.private_key && parsed?.project_id ? parsed : null;
  } catch { return null; }
}

function pkcs8(pem) {
  const match = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(String(pem).replace(/\\n/g, '\n'));
  if (!match) throw new Error('FCM key is not a PKCS#8 PEM');
  return Uint8Array.from(atob(match[1].replace(/\s+/g, '')), char => char.charCodeAt(0));
}

/** RS256 JWT the service account presents to Google's token endpoint. */
export async function signAssertion(account, issuedAt) {
  const key = await crypto.subtle.importKey('pkcs8', pkcs8(account.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const head = base64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = base64url(encoder.encode(JSON.stringify({ iss: account.client_email, scope: SCOPE,
    aud: account.token_uri ?? 'https://oauth2.googleapis.com/token', iat: issuedAt, exp: issuedAt + 3600 })));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(`${head}.${claims}`));
  return `${head}.${claims}.${base64url(new Uint8Array(signature))}`;
}

/** The token request: the signed assertion traded for an access token. */
export function accessTokenRequest(account, assertion) {
  return {
    url: account.token_uri ?? 'https://oauth2.googleapis.com/token',
    init: { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString() },
  };
}

/**
 * An alert as an FCM data message in the shape expo-notifications presents itself (title, message,
 * subtitle, and `body` as the JSON it hands the app as the notification's data), so a tap reaches the
 * app's notification routing as on the iPhone. A message with an FCM `notification` part would be drawn
 * by Firebase instead, and its tap would not reach the app. As on the iPhone, `threadId` stacks alerts
 * (APNs thread-id; expo-notifications' threadIdentifier groups them under a summary) and `tag` replaces
 * the earlier alert with the same collapse id.
 */
export function fcmMessage({ token, urgency, title, subtitle = null, body, threadId = null, data = {}, rubato = null, collapseId = null }) {
  return {
    message: {
      token,
      data: {
        title,
        message: body,
        ...(subtitle ? { subtitle } : {}),
        body: JSON.stringify({ ...data, ...(rubato ? { rubato } : {}) }),
        channelId: urgency === 'silent' ? `${ANDROID_CHANNEL}-silent` : ANDROID_CHANNEL,
        ...(threadId ? { threadIdentifier: threadId } : {}),
        ...(collapseId ? { tag: collapseId } : {}),
      },
      android: { priority: urgency === 'silent' ? 'NORMAL' : 'HIGH', ...(collapseId ? { collapse_key: collapseId } : {}) },
    },
  };
}

export function fcmRequest(account, accessToken, message) {
  return {
    url: `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
    init: { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(message) },
  };
}

/** FCM answers that mean the registration token is dead, so the relay forgets it. */
export function fcmTokenIsDead(status, error) {
  const code = error?.details?.find?.(detail => detail?.errorCode)?.errorCode ?? error?.status;
  return status === 404 || code === 'UNREGISTERED' || (status === 400 && code === 'INVALID_ARGUMENT' && /token/i.test(error?.message ?? ''));
}
