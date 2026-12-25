/**
 * Extracts the sending Rubato session's title from a message's `rubato-session` context record,
 * used as a fallback on mobile when `senderThreadId` has no loaded thread shell (e.g. CLI sessions).
 */
export function rubatoSessionMessageTitleOf(context: unknown): string | undefined {
  if (context === null || typeof context !== "object" || Array.isArray(context)) return undefined;
  const records = (context as { readonly records?: unknown }).records;
  if (!Array.isArray(records)) return undefined;
  for (const item of records) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (entry.kind !== "rubato-session") continue;
    const payload =
      entry.payload !== null && typeof entry.payload === "object" && !Array.isArray(entry.payload)
        ? (entry.payload as Record<string, unknown>)
        : null;
    const from =
      payload?.from !== null && typeof payload?.from === "object" && !Array.isArray(payload.from)
        ? (payload.from as Record<string, unknown>)
        : null;
    const title =
      typeof from?.title === "string" && from.title.trim().length > 0
        ? from.title.trim()
        : typeof entry.label === "string" && entry.label.trim().length > 0
          ? entry.label.trim()
          : "";
    return title || undefined;
  }
  return undefined;
}
