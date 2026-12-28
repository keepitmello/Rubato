/** JSON values only. Compare strings in place, never serialize a second copy of an image. */
export function samePayload(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => samePayload(v, b[i]));
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) &&
    samePayload((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** One snapshot per request scope. Never advance a cursor without its matching data. */
export type PollSnapshot<T> = { readonly rows: readonly T[]; readonly revision?: string | undefined };
export function pollSnapshot<T>(previous: PollSnapshot<T> | undefined, response: unknown, field: string,
  decode?: (rows: unknown[]) => readonly T[]): PollSnapshot<T> {
  if (!response || typeof response !== "object") throw new Error(`Missing ${field} response`);
  const envelope = response as Record<string, unknown>;
  const revision = typeof envelope.revision === "string" ? envelope.revision : undefined;
  if (previous && (envelope.unchanged === true || (revision !== undefined && previous.revision === revision))) return previous;
  const raw = Array.isArray(response) ? response : envelope[field];
  if (!Array.isArray(raw)) throw new Error(`Missing ${field} list`);
  const values = decode ? decode(raw) : raw as T[];
  if (!previous) return { rows: values, revision };
  // A revision can change for server-side work that has no visible effect. Share unchanged rows too.
  let equal = previous.rows.length === values.length;
  const rows = values.map((value, i) => {
    if (i < previous.rows.length && samePayload(value, previous.rows[i])) return previous.rows[i]!;
    equal = false;
    return value;
  });
  if (equal && previous.revision === revision) return previous;
  return { rows: equal ? previous.rows : rows, revision };
}
