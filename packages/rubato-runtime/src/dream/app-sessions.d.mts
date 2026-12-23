import type { SessionHeader, TranscriptSource } from "./transcript"
export function appSessions(env: NodeJS.ProcessEnv, sinceFor: (header: SessionHeader, threadId: string) => number | undefined): Iterable<TranscriptSource>
