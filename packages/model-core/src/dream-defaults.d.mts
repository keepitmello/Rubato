interface DefaultDreamCandidate {
  readonly provider: string
  readonly model: string
  readonly thinking?: string
  readonly standaloneOnly?: boolean
}

export const DEFAULT_DREAM_CANDIDATES: readonly DefaultDreamCandidate[]
export function connectedDreamModels(active: ReadonlySet<string>): {model: string; thinking?: string}[]
export function matchesLegacyDreamDefaults(models: unknown): boolean
