import { decode, encode } from '@msgpack/msgpack';
import { enforceBurstLimit, enforceDailyQuota, QuotaError, utcDateBucket } from './quota.mjs';

export const TTS_MAX_BYTES = 16_384;
export const TTS_MAX_CHARS = 2_000;

// Bound collection lengths before the decoder allocates from a MessagePack length prefix.
export function unpack(bytes) {
  return decode(bytes, { maxArrayLength: 128, maxMapLength: 128, maxExtLength: 0 });
}

export function validTtsRequest(body, model) {
  return typeof body?.text === 'string' && (body.model === undefined || body.model === model);
}

// A pooled LiveKit connection can run many start/text/flush/stop sequences.
// Reserve one character at upgrade so an exhausted budget returns HTTP 429, not 101.
export function relayTts({ server, upstream: fish, close, isClosed }, { env, subjects, model, now, openedAt }) {
  let credit = 1;
  let active = false;
  let pending = 0;
  let frames = 0;
  let queue = Promise.resolve();

  async function forward(data) {
    if (isClosed()) return;
    const msg = unpack(data);
    const charges = [];
    let text = '';
    if (msg.event === 'start') {
      if (active || !validTtsRequest(msg.request, model)) return close(1008);
      active = true;
      await enforceBurstLimit(env.VOICE_TTS_LIMIT, subjects);
      charges.push({ metric: 'voice_tts_requests', amount: 1 });
      text = msg.request.text;
    } else if (!active) {
      return close(1008);
    } else if (msg.event === 'text' && typeof msg.text === 'string') {
      text = msg.text;
    } else if (msg.event === 'stop') {
      active = false;
    } else if (msg.event !== 'flush') {
      return close(1008);
    }
    const timestamp = now();
    const chars = [...text].length;
    if (chars > TTS_MAX_CHARS) return close(1009);
    if (chars) {
      const amount = chars - (credit && utcDateBucket(timestamp) === utcDateBucket(openedAt) ? 1 : 0);
      credit = 0;
      if (amount) charges.push({ metric: 'voice_tts_chars', amount });
    }
    await enforceDailyQuota(env.DB, env, subjects, charges, timestamp);
    // Re-encode the validated object so Fish sees exactly the fields we metered.
    if (!isClosed()) fish.send(encode(msg));
  }

  server.addEventListener('message', ({ data }) => {
    if (isClosed()) return;
    if (!data?.byteLength || data.byteLength > TTS_MAX_BYTES) return close(1009);
    if (++pending > 64 || ++frames > 10_000) return close(1008);
    // Serialize async D1 writes: a flush/stop must never overtake the preceding text.
    queue = queue.then(() => forward(data))
      .catch((error) => close(error instanceof QuotaError ? 1008 : 1011))
      .finally(() => { pending--; });
  });
  fish.addEventListener('message', ({ data }) => {
    if (isClosed()) return;
    try {
      // Never forward upstream diagnostics or close reasons to the caller.
      const msg = unpack(data);
      if (msg.event === 'audio' && msg.audio instanceof Uint8Array) {
        server.send(encode({ event: 'audio', audio: msg.audio }));
      } else if (msg.event === 'finish') {
        server.send(encode({ event: 'finish', reason: msg.reason === 'error' ? 'error' : 'stop' }));
      } else if (msg.event === 'error') close(1011);
    } catch { close(1011); }
  });
}
