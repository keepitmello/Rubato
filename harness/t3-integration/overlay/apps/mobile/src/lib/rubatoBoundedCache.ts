/** Cache only short-lived, immutable parsing results. Huge documents bypass the cache. */
export function boundedTextCache<T>(capacity: number, maxChars: number, parse: (text: string) => T) {
  const entries = new Map<string, T>();
  return (text: string): T => {
    if (text.length > maxChars) return parse(text);
    const value = entries.has(text) ? entries.get(text)! : parse(text);
    entries.delete(text);
    entries.set(text, value);
    if (entries.size > capacity) entries.delete(entries.keys().next().value!);
    return value;
  };
}
