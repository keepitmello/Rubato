/** The first readable line of public assistant text. Never use tool arguments, logs or raw errors. */
export function panelSummary(text) {
  if (typeof text !== 'string') return null;
  let fence;
  let heading;
  const prose = text.replace(/<(html|script|style|svg|pre)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  for (const raw of prose.split(/\r\n?|\n|\u2028|\u2029/u)) {
    const line = raw.trim();
    const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = undefined;
      continue;
    }
    if (marker) { fence = marker; continue; }
    if (!line || line.startsWith('|') || line.startsWith('<')) continue;
    const clean = line.replace(/^(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+|<[^>]*>|`+|\*\*|~~/g, '')
      .replace(/[\s\p{Cc}]+/gu, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(clean)) continue;
    const chars = Array.from(clean);
    const summary = chars.length > 96 ? `${chars.slice(0, 95).join('').trimEnd()}…` : clean;
    if (/^#{1,6}\s/.test(line)) { heading ??= summary; continue; }
    return summary;
  }
  return heading ?? null;
}
