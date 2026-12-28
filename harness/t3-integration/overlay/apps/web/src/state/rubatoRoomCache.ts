const formats = {
  clock: { hour: "numeric", minute: "2-digit" },
  title: { dateStyle: "full", timeStyle: "short" },
  rail: { hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
} as const;
const cache = new Map<string, Intl.DateTimeFormat>();
export function roomFormat(locale: string | undefined, style: keyof typeof formats = "clock") {
  const key = `${locale}:${style}`;
  let format = cache.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, formats[style]);
    cache.set(key, format);
  }
  return format;
}

/** Small JSON payloads on legacy or unversioned endpoints. */
export function retainEqual<T>(previous: T, next: T): T {
  return previous === next || JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

export type RoomList<T, K extends string> = T[] | ({ revision?: string; unchanged?: boolean } & Partial<Record<K, T[]>>);
/** One cursor per endpoint and poll lifetime. Never carry revisions across rooms. */
export function roomList<T>(key: "items" | "calls" | "proposals") {
  let revision: string | undefined;
  let rows: T[] = [];
  return {
    get revision() { return revision; },
    accept(answer: RoomList<T, typeof key>) {
      const next = Array.isArray(answer) ? answer : answer[key];
      if (Array.isArray(next)) {
        revision = Array.isArray(answer) ? undefined : answer.revision;
        rows = revision ? next : retainEqual(rows, next);
      }
      return rows;
    },
  };
}
