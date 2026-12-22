import { parseDeviceId } from './quota.mjs';

// The unverified issuer is only a quota hint, never a grant or an upstream credential.
export function issuerDeviceId(auth) {
  if (!auth || auth.length > 8192) return null;
  const payload = /^Bearer +[\w-]+\.([\w-]+)\.[\w-]*$/i.exec(auth)?.[1];
  if (!payload) return null;
  try {
    const raw = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const { iss } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(raw, c => c.charCodeAt(0))));
    const prefix = 'rubato-device:';
    return typeof iss === 'string' && iss.startsWith(prefix) ? parseDeviceId(iss.slice(prefix.length)) : null;
  } catch { return null; }
}

const utf8 = new TextEncoder();
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function inferenceToken(apiKey, secret, nowMs) {
  const iat = Math.floor(nowMs / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const claims = { iss: apiKey, sub: 'agent', iat, nbf: iat, exp: iat + 600, inference: { perform: true } };
  const input = [header, claims].map(value => base64url(utf8.encode(JSON.stringify(value)))).join('.');
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, utf8.encode(input));
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

export function relayTurnDetector({ server, upstream, close, isClosed }) {
  // LiveKit exchanges binary protobuf messages, including PCM audio and chat context.
  for (const [source, target] of [[server, upstream], [upstream, server]]) {
    source.addEventListener('message', ({ data }) => {
      if (isClosed()) return;
      if (typeof data === 'string') return close(1003);
      if (data.byteLength > 1_048_576) return close(1009);
      try { target.send(data); } catch { close(1011); }
    });
  }
}
