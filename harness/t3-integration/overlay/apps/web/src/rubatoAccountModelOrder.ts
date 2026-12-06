/** Manual account rows stay below ordinary models, including in search/favorites. */
export function rubatoAccountModelRank(slug: string): number {
  if (/^(?:anthropic|openai-codex)\/.+-sub(?:2)?$/.test(slug)) return 1;
  const agyMatch = /^agy\/([^/]+)\/gemini-/.exec(slug);
  if (agyMatch && agyMatch[1] !== "main" && agyMatch[1] !== "default") return 1;
  return 0;
}
