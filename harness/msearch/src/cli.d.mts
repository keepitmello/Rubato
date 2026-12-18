export interface LocalIndexedScopesResult {
  readonly scopes: string[]
  readonly warning?: string
}

export interface LocalSearchItem {
  readonly rel_path?: string
  readonly title?: string
  readonly section?: string
  readonly content?: string
  readonly content_preview?: string
  readonly score?: number
  readonly retrieval_score?: number
  readonly record_kind?: string
  readonly epistemic?: string
  readonly updated_at?: string
  readonly age_days?: number
  readonly mtime?: number
}

export interface LocalSearchResult {
  readonly text: string
  readonly items: LocalSearchItem[]
  readonly intents: unknown[]
  readonly indexedScopes: string[]
  readonly notice: string | null
  readonly warning?: string
}

export function listLocalIndexedScopes(options?: {
  readonly env?: Record<string, string | undefined>
  readonly fetchImpl?: typeof fetch
}): Promise<LocalIndexedScopesResult>

export function executeLocalSearch(options: {
  readonly query: string
  readonly scopes: ReadonlySet<string> | null
  readonly limit?: number
  readonly json?: boolean
  readonly includeIntents?: boolean
  readonly cwd?: string
  readonly env?: Record<string, string | undefined>
  readonly fetchImpl?: typeof fetch
  readonly notice?: string | null
  readonly caller?: string
}): Promise<LocalSearchResult>
