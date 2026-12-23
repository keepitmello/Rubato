export type LiveMemoryVerdict = { readonly allowed: true } | { readonly allowed: false; readonly reason: string }
export const RUBATO_WRAPPER: string
export function codeRootOf(cliPath: string): string
export function installedRoot(home: string): string | undefined
export function liveMemoryVerdict(options: {
  readonly env: Record<string, string | undefined>
  readonly home: string
  readonly cliPath: string
}): LiveMemoryVerdict
