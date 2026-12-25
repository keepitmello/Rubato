const PRIMARY_AGY_ACCOUNT = /^(?:main|default|agy-rubato-lead(?:-main\d*)?)$/i;

/** Manual account rows stay below ordinary models, including in search/favorites. */
export function rubatoAccountModelRank(slug: string): number {
  if (/^(?:anthropic|openai-codex)\/.+-sub(?:2)?$/.test(slug)) return 1;
  const agyMatch = /^agy\/([^/]+)\/[^/]+$/.exec(slug);
  if (agyMatch && !PRIMARY_AGY_ACCOUNT.test(agyMatch[1]!)) return 1;
  return 0;
}
