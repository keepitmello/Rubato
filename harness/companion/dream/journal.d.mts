export interface JournalHeader {
  id: string
  cwd: string
  startedAt: string
  companion?: string
}
export function journals(roots: readonly string[], options?: {
  profile?: { home: string; id: string }
  skipSession?: (id: string) => boolean
}): Iterable<JournalHeader & { path: string; mtimeMs: number }>
export function journalHeader(file: string): JournalHeader | undefined
export function journalRoots(agent: string): string[]
export function scheduledSessionIds(env?: NodeJS.ProcessEnv): Set<string>
type Entry = Record<string, unknown>
export function humanText(entry: Entry): string | undefined
export function entryTime(entry: Entry): number
export function conversationBranch<T>(file: string, project: (entry: Entry) => T | undefined, options?: { companion?: boolean }): T[]
