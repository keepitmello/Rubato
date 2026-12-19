// Every presentation message leaves this server as one CBOR frame. When a frame
// cannot be encoded — a lone surrogate, or more bytes than the frame limit — the
// transport closes the whole connection and each client reports "Byte transport
// closed". So payloads are repaired and bounded here, at the only boundary that
// can still choose. Inbound commands are never touched: a prompt must reach the
// worker exactly as the person typed it.

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LONE_SURROGATES = new RegExp(LONE_SURROGATE.source, 'g');
const KEPT = 512;

/** One reply, one state publish. Held under the 32 MiB frame the server listens with. */
export const FRAME_BUDGET = 24 * 1024 * 1024;
/** One runtime event inside the replicated state. */
export const EVENT_BUDGET = 1024 * 1024;
/** The whole rolling event window; clients resynchronise from a snapshot when it trims. */
export const EVENTS_BUDGET = 8 * 1024 * 1024;

/** Thrown for a reply that stays over its budget once every string worth eliding is: the request fails, the connection lives. */
export class PayloadTooLargeError extends Error {
  constructor(bytes, budget) {
    super(`Reply of ${bytes} bytes exceeds the ${budget}-byte frame budget`);
    this.name = 'PayloadTooLargeError';
    this.bytes = bytes;
    this.budget = budget;
  }
}

// The cut never splits a surrogate pair: half of an emoji at the cut was a lone surrogate the
// transport refused, closing the connection on Segno's transcript at every app start (2026-12-06).
const elide = (value, bytes) => {
  const end = /[\uD800-\uDBFF]/.test(value[KEPT - 1] ?? '') ? KEPT - 1 : KEPT;
  return `${value.slice(0, end)}… [rubato: elided ${bytes} bytes]`;
};

/**
 * JSON value, encodable text, bounded size — plus the byte cost the caller may need to track.
 * `bytes` stays over `budget` only when the size is in many small strings, which eliding cannot
 * shrink (a 68 MB conversation of short messages, 2026-12-06).
 */
export function measure(value, budget = FRAME_BUDGET) {
  const text = JSON.stringify(value ?? null);
  if (text === undefined) return { value: null, bytes: 4 };
  const carrier = { value: JSON.parse(text) };
  let bytes = Buffer.byteLength(text);
  const strings = [];
  const visit = (holder, key) => {
    const current = holder[key];
    if (typeof current === 'string') {
      if (LONE_SURROGATE.test(current)) holder[key] = current.replace(LONE_SURROGATES, '\uFFFD');
      strings.push({ holder, key, bytes: Buffer.byteLength(holder[key]) });
      return;
    }
    if (current && typeof current === 'object') for (const nested of Object.keys(current)) visit(current, nested);
  };
  visit(carrier, 'value');
  if (bytes > budget) {
    // Largest first: a transcript dies on its attachments, not on its sentences.
    strings.sort((left, right) => right.bytes - left.bytes);
    for (const item of strings) {
      if (bytes <= budget) break;
      const replacement = elide(item.holder[item.key], item.bytes);
      const saved = item.bytes - Buffer.byteLength(replacement);
      // Largest first, so once a cut saves nothing no later one will.
      if (saved <= 0) break;
      bytes -= saved;
      item.holder[item.key] = replacement;
    }
  }
  return { value: carrier.value, bytes };
}

/** `measure`'s value; throws `PayloadTooLargeError` when it cannot be brought within `budget`. */
export const wire = (value, budget = FRAME_BUDGET) => {
  const framed = measure(value, budget);
  if (framed.bytes > budget) throw new PayloadTooLargeError(framed.bytes, budget);
  return framed.value;
};
